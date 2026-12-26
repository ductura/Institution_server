-- IDN-1-SRV: an administrator of the institution confirms the level, year and length of study of a
-- student neither AAI nor ISVU has given them for (app.confirm_study_status,
-- app.institution_study_status, audit.study_confirmation_event). The rule of who may ask for a
-- mentor is app.actor_mentorship_eligible(), unchanged (346-student-study-status.sql).
-- Personas of institution.inc, all invented: Iva administers fak-a, Lea fak-b; Marko and Vesna
-- teach; Nina's teacher role is pending; Ana, Dora and Boris are students of fak-a, Tomo of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'), 'Iva', 'Testić');

-- "changed" of one confirmation by p_actor, or "SQLSTATE: message".
CREATE FUNCTION pg_temp.confirm(p_actor text, p_target text, p_level text, p_year integer, p_years integer)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.confirm_study_status({%s}, %L, %s, %s)::text',
    p_target, p_level, coalesce(p_year::text, 'NULL'), coalesce(p_years::text, 'NULL')))
$$;
-- The status p_actor reads: source level year/years confirmed-by, "none" without one.
CREATE FUNCTION pg_temp.reads(p_actor text, p_target text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(source || ' ' || study_level || ' ' || year_of_study || '/' || program_years, 'none')
               || ' ' || coalesce(given_name || ' ' || family_name, confirmed_by::text, '-')
          FROM app.institution_study_status({%s}) $q$, p_target))
$$;
-- The login callback (ductus_auth) records what the attribute gave.
CREATE FUNCTION pg_temp.login(p_token text, p_level text, p_year integer, p_years integer)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_hash bytea := sha256(convert_to((SELECT token FROM tok WHERE name = p_token), 'UTF8'));
  v_result text;
BEGIN
  SET LOCAL ROLE ductus_auth;
  v_result := identity.record_login_study_status(v_hash, p_level, p_year, p_years)::text;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.eligible(p_actor text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, 'SELECT app.actor_mentorship_eligible()::text') $$;
CREATE FUNCTION pg_temp.events(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(e.study_level || ' ' || e.year_of_study || '/' || e.program_years || ' ' || a.name, ', '
                             ORDER BY e.occurred_at), '')
    FROM audit.study_confirmation_event e JOIN person a ON a.id = e.actor_id
   WHERE e.user_id = pg_temp.id(p_name)
$$;

-- 1. Privileges and shape.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND pg_get_userbyid(p.proowner) = 'ductus_identity',
  f || ': definer of the identity owner with an empty path')
  FROM unnest(ARRAY['app.confirm_study_status(uuid,text,integer,integer)', 'app.institution_study_status(uuid)']) f
  JOIN pg_proc p ON p.oid = f::regprocedure;
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role calls ' || f)
  FROM unnest(ARRAY['app.confirm_study_status(uuid,text,integer,integer)', 'app.institution_study_status(uuid)']) f;
SELECT is_empty(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'ductus_retention', 'ductus_auth',
                         'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['app.confirm_study_status(uuid,text,integer,integer)', 'app.institution_study_status(uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  'nobody else calls either');
SELECT is_empty(
  $$ SELECT p.proname::text FROM pg_proc p, unnest(p.proargnames[1:p.pronargs]) a
      WHERE p.oid IN ('app.confirm_study_status(uuid,text,integer,integer)'::regprocedure,
                      'app.institution_study_status(uuid)'::regprocedure) AND a LIKE '%institution%' $$,
  'no argument names the institution (U1)');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity',
  'the trail: forced RLS, owned by the identity owner')
  FROM pg_class c WHERE c.oid = 'audit.study_confirmation_event'::regclass;
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy
      WHERE polrelid = 'audit.study_confirmation_event'::regclass $$,
  $$ VALUES ('study_confirmation_event_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_evidence', 'ductus_test_stranger', 'public']) r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r, 'audit.study_confirmation_event', p) $$,
  'no runtime role reads or writes the trail');

-- 2. Who: only an administrator in office, for a student of their own institution, never themself.
SELECT is(pg_temp.confirm(c.actor, 'ana', 'undergraduate', 3, 3), c.result,
  format('%s confirms Ana''s study: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('lea', 'ZD404: not found')
) AS c (actor, result);
SELECT is(pg_temp.reads(c.actor, 'ana'), c.result, format('%s reads Ana''s study: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('lea', 'ZD404: not found'), ('iva', 'none -')
) AS c (actor, result);
-- Iva is a student too (the fixture gives everyone the affiliation), and still not for herself.
SELECT is(pg_temp.confirm('iva', 'iva', 'graduate', 1, 2), 'ZD403: forbidden', 'nobody confirms their own study');
SELECT is(pg_temp.confirm('iva', 'tomo', 'graduate', 1, 2), 'ZD404: not found', 'a student of another institution');
SELECT is(pg_temp.reads('iva', 'tomo'), 'ZD404: not found', 'nor is their status read');
SELECT is(pg_temp.confirm('iva', 'nobody', 'graduate', 1, 2), 'ZD404: not found', 'a person who does not exist');
SELECT is(pg_temp.reads('iva', 'nobody'), 'ZD404: not found', 'reads the same');
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('vesna');
SELECT is(pg_temp.confirm('iva', 'vesna', 'graduate', 1, 2), 'ZD404: not found', 'a person who is no student');
SELECT is(pg_temp.reads('iva', 'vesna'), 'ZD404: not found', 'reads the same');

-- 3. Input.
SELECT is(pg_temp.confirm('iva', 'ana', c.level, c.year, c.years), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('doctoral', 1, 3, 'an unknown level'), (NULL, 1, 3, 'no level'), ('graduate', NULL, 2, 'no year'),
  ('graduate', 1, NULL, 'no length'), ('graduate', 0, 2, 'year zero'), ('graduate', 3, 2, 'a year past the programme'),
  ('integrated', 1, 9, 'a programme of nine years'), ('integrated', 100000, 100000, 'a year beyond the column')
) AS c (level, year, years, what);
SELECT is(pg_temp.ask('iva', $$ SELECT app.confirm_study_status(NULL, 'graduate', 1, 2)::text $$), 'ZD422: invalid input',
  'no person');
SELECT is(pg_temp.ask('iva', 'SELECT source FROM app.institution_study_status(NULL)'), 'ZD422: invalid input',
  'nor for the read');
SELECT is((SELECT count(*)::int FROM identity.student_study_status), 0, 'nothing refused wrote a status');
SELECT is((SELECT count(*)::int FROM audit.study_confirmation_event), 0, 'nor a trail row');

-- 4. Without data a student may not ask for a mentor; one the institution confirmed may, by the same rule.
SELECT is(pg_temp.eligible('ana'), 'false', 'Ana, not confirmed, may not ask for a mentor');
SELECT is(pg_temp.confirm('iva', 'ana', 'undergraduate', 2, 3), 'true', 'Iva confirms the second of three years');
SELECT is(pg_temp.eligible('ana'), 'false', 'which is not the last: the rule is the same');
SELECT is(pg_temp.confirm('iva', 'ana', 'undergraduate', 3, 3), 'true', 'Iva corrects it to the third');
SELECT is(pg_temp.eligible('ana'), 'true', 'Ana may ask for a mentor');
SELECT is(pg_temp.eligible('dora'), 'false', 'Dora, not confirmed, still may not');
SELECT is(pg_temp.confirm('iva', 'ana', 'undergraduate', 3, 3), 'false', 'the same again changes nothing');
SELECT is(pg_temp.reads('iva', 'ana'), 'institution undergraduate 3/3 Iva Testić', 'the source and who confirmed are kept');
SELECT is(pg_temp.events('ana'), 'undergraduate 2/3 iva, undergraduate 3/3 iva',
  'two changes, two trail rows; the unchanged call wrote none');
SELECT ok((SELECT e.occurred_at = t.recorded_at FROM identity.student_study_status t
             JOIN audit.study_confirmation_event e USING (user_id) WHERE t.user_id = pg_temp.id('ana')
            ORDER BY e.occurred_at DESC LIMIT 1), 'the row carries the time of its confirmation');

-- 5. What AAI or ISVU sends applies at once and is never replaced by a confirmation.
SELECT is(pg_temp.login('ana', NULL, NULL, NULL), 'false', 'a login without the attribute');
SELECT is(pg_temp.reads('iva', 'ana'), 'institution undergraduate 3/3 Iva Testić', 'keeps the confirmation');
SELECT is(pg_temp.login('ana', 'undergraduate', 2, 3), 'true', 'a login that gives the second year');
SELECT is(pg_temp.reads('iva', 'ana'), 'aai undergraduate 2/3 -', 'replaces it, with nobody named');
SELECT is(pg_temp.eligible('ana'), 'false', 'and applies at once');
SELECT is(pg_temp.confirm('iva', 'ana', 'undergraduate', 3, 3), 'ZD409: conflict', 'over AAI a confirmation is refused');
SELECT is(pg_temp.confirm('iva', 'ana', 'undergraduate', 2, 3), 'ZD409: conflict', 'also of the same values');
SELECT is(pg_temp.reads('iva', 'ana'), 'aai undergraduate 2/3 -', 'the status of AAI stays');
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('dora'), pg_temp.id('fak_a'), 'isvu', 'graduate', 1, 2);
SELECT is(pg_temp.confirm('iva', 'dora', 'graduate', 2, 2), 'ZD409: conflict', 'over ISVU a confirmation is refused');
SELECT is(pg_temp.reads('iva', 'dora'), 'isvu graduate 1/2 -', 'the status of ISVU stays');
SELECT is(pg_temp.events('ana') || pg_temp.events('dora'), 'undergraduate 2/3 iva, undergraduate 3/3 iva',
  'nothing refused left a trail row, and the earlier confirmations stay on record');
SELECT is(pg_temp.login('ana', NULL, NULL, NULL), 'false', 'AAI gives the attribute no more');
SELECT is(pg_temp.reads('iva', 'ana'), 'none -', 'the old confirmation does not come back by itself');
SELECT is(pg_temp.confirm('iva', 'ana', 'graduate', 1, 2), 'true', 'a new one is possible again');

-- 6. An administrator without a released name is named by the account alone.
DELETE FROM identity.person_name WHERE user_id = pg_temp.id('iva');
SELECT is(pg_temp.reads('iva', 'ana'), 'institution graduate 1/2 ' || pg_temp.id('iva'), 'the account stays on record');

-- 7. An administrator whose office has ended confirms and reads nothing.
SELECT is(pg_temp.ask('iva', 'SELECT institution.admin_appoint_admin({boris})::text'), 'true', 'Iva appoints Boris');
SELECT is(pg_temp.confirm('boris', 'dora', 'graduate', 2, 2), 'ZD409: conflict', 'Boris reaches the same student');
SELECT is(pg_temp.reads('boris', 'boris'), 'none -', 'Boris may read his own status, as any student''s');
SELECT is(pg_temp.confirm('boris', 'ana', 'graduate', 2, 2), 'true', 'Boris corrects what Iva confirmed');
SELECT is(pg_temp.reads('iva', 'ana'), 'institution graduate 2/2 ' || pg_temp.id('boris'),
  'the last of two administrators is named, not the first');
-- Two confirmations at once may leave a trail row newer than the one whose values the status kept.
INSERT INTO audit.study_confirmation_event
  (institution_id, user_id, study_level, year_of_study, program_years, actor_id, occurred_at)
SELECT t.institution_id, t.user_id, 'graduate', 1, 2, pg_temp.id('iva'), t.recorded_at + interval '1 second'
  FROM identity.student_study_status t WHERE t.user_id = pg_temp.id('ana');
SELECT is(pg_temp.reads('iva', 'ana'), 'institution graduate 2/2 ' || pg_temp.id('boris'),
  'the values are named after the one who confirmed them');
UPDATE institution.institution_role SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('boris') AND role = 'admin' AND revoked_at IS NULL;
SELECT is(pg_temp.confirm('boris', 'ana', 'graduate', 2, 2), 'ZD403: forbidden', 'past the end date he confirms nothing');
SELECT is(pg_temp.reads('boris', 'ana'), 'ZD403: forbidden', 'nor reads');

-- 8. The trail is append-only, also for its owner, and part of the institution's exit package.
SELECT throws_ok($$ UPDATE audit.study_confirmation_event SET year_of_study = 1 $$, NULL, NULL, 'a trail row is never changed');
SELECT throws_ok($$ DELETE FROM audit.study_confirmation_event $$, NULL, NULL, 'nor deleted');
SELECT throws_ok($$ TRUNCATE audit.study_confirmation_event $$, NULL, NULL, 'nor truncated');
SELECT results_eq(
  $$ SELECT data_class, cardinality(redact) FROM app.institution_exit_sources() WHERE source = 'audit.study_confirmation_event' $$,
  $$ VALUES (26, 0) $$, 'the trail leaves with the institution');
SELECT is(pg_temp.ask('ana', $$ INSERT INTO identity.student_study_status
    (user_id, institution_id, source, study_level, year_of_study, program_years)
    VALUES ({ana}, {fak_a}, 'institution', 'graduate', 1, 2) RETURNING source $$),
  '42501: permission denied for table student_study_status', 'the web process writes no status directly');

SELECT * FROM finish();
ROLLBACK;
