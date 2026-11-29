-- identity.student_affiliation, the eleven-argument open_session and the
-- student condition of institution.enroll_with_code, of the roster import and
-- of app.open_student_work (F4S-V4-STUDENT): only a person whose last login
-- released the student affiliation is enrolled as a student or opens a work;
-- the login itself stands either way.
-- Synthetic fixtures only: every person, name and organisation is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT no_plan();

-- The fixture gives every person the row; this file starts from none.
DELETE FROM identity.student_affiliation;

-- The fixture has institutions without a home organisation or an issuer;
-- the login needs both.
UPDATE identity.institution SET aai_home_org = 'fak-a.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'fak-b.example' WHERE id = pg_temp.id('fak_b');
INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES
  (pg_temp.id('fak_a'), 'https://issuer.test'),
  (pg_temp.id('fak_b'), 'https://issuer.test');

-- One login of a fixture person as ductus_auth through the eleven-argument
-- form; 'ok' or the SQLSTATE and message of the refusal.
CREATE FUNCTION pg_temp.login(p_who text, p_student boolean, p_source text DEFAULT NULL, p_org text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_org text;
  v_hash bytea := sha256(convert_to(gen_random_uuid()::text, 'UTF8'));
  v_result text := 'ok';
BEGIN
  SELECT faculty || '.example' INTO STRICT v_org FROM person WHERE name = p_who;
  SET LOCAL ROLE ductus_auth;
  BEGIN
    PERFORM identity.open_session('https://issuer.test', 'sub-' || p_who, p_who || '@' || v_org,
                                  coalesce(p_org, v_org), v_hash, NULL, NULL, NULL, p_source, NULL, p_student);
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE || ': ' || SQLERRM;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.student(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce((SELECT (institution_id = (SELECT institution_id FROM person WHERE name = p_name))::text
                     FROM identity.student_affiliation WHERE user_id = pg_temp.id(p_name)), 'none')
$$;
CREATE FUNCTION pg_temp.enroll(p_actor text, p_code text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT e::text FROM institution.enroll_with_code(%L) e', p_code))
$$;
CREATE FUNCTION pg_temp.open(p_actor text, p_assignment text, p_start boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.open_student_work(%L::uuid, %L::boolean)',
                                     pg_temp.id(p_assignment), p_start))
$$;
CREATE FUNCTION pg_temp.works(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM evidence.project WHERE principal_id = pg_temp.id(p_name))
         || ' ' || (SELECT count(*) FROM evidence.document WHERE principal_id = pg_temp.id(p_name))
$$;
CREATE FUNCTION pg_temp.state(p_name text, p_course text) RETURNS text
LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM institution.course_member
           WHERE user_id = pg_temp.id(p_name) AND course_id = pg_temp.id(p_course) AND member_to IS NULL)
         || ' ' || (SELECT count(*) FROM institution.enrollment_attempt WHERE user_id = pg_temp.id(p_name))
$$;
CREATE FUNCTION pg_temp.preview(p_who text) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format(
    $q$ SELECT institution.preview_roster_import(%L, 'merlin', %L::jsonb)::text $q$, pg_temp.id('k2'),
    jsonb_build_array(jsonb_build_object('identifier', p_who || '@fak-a.example', 'givenName', 'Izmišljeno',
                                         'familyName', 'Ime'))))::jsonb
$$;

-- 1. The catalogue: a forced-RLS table of ductus_identity with the owner
-- policy alone, the fact and its time, never a value.
SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) = 'ductus_identity'
   FROM pg_class c WHERE c.oid = 'identity.student_affiliation'::regclass),
  'student_affiliation has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT bag_eq(
  $$ SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
     WHERE schemaname = 'identity' AND tablename = 'student_affiliation' $$,
  ARRAY['student_affiliation_owner ALL to ductus_identity'],
  'the only policy on student_affiliation is the owner policy'
);
SELECT columns_are('identity', 'student_affiliation', ARRAY['user_id', 'institution_id', 'confirmed_at'],
  'student_affiliation keeps the account, the institution and the time, never a value');
SELECT col_is_pk('identity', 'student_affiliation', 'user_id', 'one row per account');
SELECT is(
  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
   WHERE c.conrelid = 'identity.student_affiliation'::regclass AND c.contype = 'f'),
  'FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account(id, institution_id)',
  'the row belongs to an account of its institution and does not cascade'
);
SELECT t FROM (VALUES ('identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean)'))
  AS x (f)
JOIN pg_proc p ON p.oid = x.f::regprocedure
CROSS JOIN LATERAL (VALUES
  (ok(p.prosecdef, x.f || ' is SECURITY DEFINER')),
  (is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', x.f || ' belongs to ductus_identity')),
  (is(p.proconfig, ARRAY['search_path=""'], x.f || ' runs with an empty search_path'))
) AS v (t);
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
                            WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                            UNION ALL SELECT 'public') AS r (rolname)
     WHERE has_function_privilege(r.rolname,
             'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean)', 'EXECUTE')
           <> (r.rolname = 'ductus_auth') $$,
  'the eleven-argument login runs only for ductus_auth, PUBLIC never'
);

-- 2. Nobody reads or writes the table directly.
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || c FROM (SELECT rolname::text FROM pg_roles
                                        WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                                        UNION ALL SELECT 'public') AS r (rolname)
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS c
     WHERE has_table_privilege(r.rolname, 'identity.student_affiliation', c) $$,
  'no role but the owner, nor PUBLIC, holds any privilege on student_affiliation'
);
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM identity.student_affiliation'),
  '42501: permission denied for table student_affiliation', 'the web process cannot read it');

-- 3. The login keeps or removes the fact; a refused login changes nothing.
-- Marko signs in here, so the other persons stay under the limit of five live
-- sessions and their fixture sessions stay open for pg_temp.ask.
SELECT is(pg_temp.login('marko', true), 'ok', 'Marko signs in as a student');
SELECT is(pg_temp.student('marko'), 'true', 'and holds the row, of his own institution');
SELECT is(pg_temp.login('marko', false), 'ok', 'a login without the student affiliation still signs him in');
SELECT is(pg_temp.student('marko'), 'none', 'but removes the row');
SELECT is(pg_temp.login('marko', true) || ' ' || pg_temp.login('marko', NULL), 'ok ok', 'NULL signs in too');
SELECT is(pg_temp.student('marko'), 'none', 'and removes the row as false does');
SELECT is(pg_temp.login('boris', true), 'ok', 'Boris signs in as a student');
SELECT matches(pg_temp.login('boris', false, NULL, 'fak-b.example'), '^ZD', 'a login of the wrong home organisation is refused');
SELECT is(pg_temp.student('boris'), 'true', 'and leaves the row as it was');

-- 4. Enrolment by code: without the row the caller is refused with ZD403
-- before any code is read; no attempt is counted and no membership written.
SELECT is(pg_temp.login('nina', false, 'hrEduPersonAffiliation'), 'ok', 'Nina signs in with a staff affiliation only');
SELECT is(pg_temp.student('nina'), 'none', 'she holds no student row');
SELECT is(pg_temp.enroll('nina', 'KOD-K1-TEST'), 'ZD403: forbidden', 'Nina is refused with the working code of K1');
SELECT is(pg_temp.enroll('nina', 'WRONG-CODE-1'), 'ZD403: forbidden', 'and with a wrong code: the answer says nothing about a code');
SELECT is(pg_temp.enroll('nina', 'KOD-K2-ISTEKAO'), 'ZD403: forbidden', 'or with an expired one');
SELECT is(pg_temp.state('nina', 'k1'), '0 0', 'no membership of K1 and no attempt counted');
SELECT is(pg_temp.enroll('dora', 'KOD-K1-TEST'), 'ZD403: forbidden', 'a member of K1 without the row is refused too');
SELECT is(pg_temp.enroll('lea', 'KOD-K3-TEST'), 'ZD403: forbidden', 'as is an administrator of fak-b without it');
-- With the row the same code works as before.
SELECT is(pg_temp.enroll('boris', 'KOD-K1-TEST'), format('(enrolled,%s)', pg_temp.id('k1')),
  'Boris, signed in as a student, enrols in K1');
SELECT is(pg_temp.state('boris', 'k1'), '1 0', 'Boris is a member of K1');
SELECT is(pg_temp.enroll('boris', 'WRONG-CODE-1'), '(invalid_code,)', 'a wrong code of a student is invalid_code, as before');
-- A later login without the affiliation ends the right to enrol again, not the membership.
SELECT is(pg_temp.login('boris', false), 'ok', 'Boris signs in without the student affiliation');
SELECT is(pg_temp.enroll('boris', 'KOD-K3-TEST'), 'ZD403: forbidden', 'and is refused');
SELECT is(pg_temp.state('boris', 'k1'), '1 1', 'he stays a member of K1; only the earlier wrong code was counted');
SELECT is(pg_temp.login('nina', true, 'hrEduPersonAffiliation'), 'ok', 'Nina signs in with both affiliations');
SELECT is(pg_temp.enroll('nina', 'KOD-K1-TEST'), format('(enrolled,%s)', pg_temp.id('k1')),
  'and enrols in K1');

-- 5. The roster import: an account without the row is ineligible in the
-- preview and skipped at the confirmation.
SELECT is(pg_temp.preview('dora') -> 'statuses', '["ineligible_account"]'::jsonb,
  'Dora without the row is ineligible for K2');
SELECT is(pg_temp.login('dora', true), 'ok', 'Dora signs in as a student');
CREATE TEMP TABLE pending AS SELECT pg_temp.preview('dora') AS answer;
GRANT SELECT ON pending TO PUBLIC;
SELECT is((SELECT answer -> 'statuses' FROM pending), '["new"]'::jsonb, 'with the row she is new in K2');
SELECT is(pg_temp.login('dora', false), 'ok', 'Dora signs in without the student affiliation before the confirmation');
SELECT is(pg_temp.ask('iva', format('SELECT institution.confirm_roster_import(%L)::text',
                                    (SELECT answer ->> 'import_id' FROM pending)))::jsonb,
  '{"enrolled": 0, "already_enrolled": 0, "skipped": 1, "already_confirmed": false}'::jsonb,
  'the confirmation skips her');
SELECT is(pg_temp.state('dora', 'k2'), '0 0', 'Dora is no member of K2');

-- 6. Opening a work: without the row a member of the course reads not_found,
-- as for an assignment that is not theirs, and nothing is written; this holds
-- for a work already started too. The helper runs only for ductus_evidence.
INSERT INTO evidence.domain (id, institution_id, region)
VALUES ('d0000000-0000-4000-8000-0000000000a1', pg_temp.id('fak_a'), 'eu-central-1');
SELECT t FROM (VALUES ('app.actor_student_affiliated()')) AS x (f)
JOIN pg_proc p ON p.oid = x.f::regprocedure
CROSS JOIN LATERAL (VALUES
  (ok(p.prosecdef, x.f || ' is SECURITY DEFINER')),
  (is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', x.f || ' belongs to ductus_identity')),
  (is(p.proconfig, ARRAY['search_path=""'], x.f || ' runs with an empty search_path'))
) AS v (t);
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
                            WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                            UNION ALL SELECT 'public') AS r (rolname)
     WHERE has_function_privilege(r.rolname, 'app.actor_student_affiliated()', 'EXECUTE')
           <> (r.rolname = 'ductus_evidence') $$,
  'actor_student_affiliated runs only for ductus_evidence, PUBLIC never'
);
SELECT is(pg_temp.ask('ana', 'SELECT app.actor_student_affiliated()::text'),
  '42501: permission denied for function actor_student_affiliated', 'the web process cannot call it');
SELECT is(pg_temp.student('ana'), 'none', 'Ana, a member of K1 who acknowledged Z1, holds no row');
SELECT is(pg_temp.open('ana', 'z1', true), 'not_found', 'Ana without the row cannot start her work for Z1');
SELECT is(pg_temp.open('ana', 'z1', false), 'not_found', 'nor look for it');
SELECT is(pg_temp.works('ana'), '0 0', 'no project and no document was written');
SELECT is(pg_temp.login('ana', true), 'ok', 'Ana signs in as a student');
SELECT is(pg_temp.open('ana', 'z1', false), 'not_started', 'with the row she reads not_started, as before');
SELECT is(pg_temp.open('ana', 'z1', true), 'opened', 'and starts her work');
SELECT is(pg_temp.works('ana'), '1 1', 'one project and one document');
SELECT is(pg_temp.login('ana', false), 'ok', 'Ana signs in without the student affiliation');
SELECT is(pg_temp.open('ana', 'z1', true), 'not_found', 'and can no longer open the work she started');
SELECT is(pg_temp.works('ana'), '1 1', 'the work stays as it was');
SELECT is(pg_temp.login('ana', true) || ' ' || pg_temp.open('ana', 'z1', false), 'ok opened',
  'the next login as a student opens it again');

SELECT * FROM finish();
ROLLBACK;
