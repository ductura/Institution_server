-- FAK-16-SRV: a student of two faculties of one institution has a study at each, and one open
-- mentorship at each (identity.student_unit_study_change, institution.mentorship.unit_id,
-- institution.mentorship_request.unit_id). Personas of institution.inc, all invented: Iva administers
-- fak-a, Lea fak-b; Vesna and Marko teach at fak-a; Ana, Dora and Boris are students of fak-a, Tomo of
-- fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();
-- The fixture's own mentorships of Ana and Boris end; of Dora's, one has ended already.
UPDATE institution.mentorship SET ended_at = now() WHERE ended_at IS NULL;

-- An assignment points to its current version, a deferred key.
SET CONSTRAINTS ALL DEFERRED;
-- fak-a is a university of two faculties on one home organisation; Gama belongs to another one.
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');

-- The change of one study by p_actor: "true", "false" or "SQLSTATE: message".
CREATE FUNCTION pg_temp.study(p_actor text, p_target text, p_unit text, p_level text, p_year integer, p_years integer)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.set_student_unit_study({%s}, %L, %L, %L, %L)::text',
    p_target, p_unit, p_level, p_year, p_years))
$$;
CREATE FUNCTION pg_temp.of_student(p_actor text, p_target text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(unit_id || ' ' || study_level || ' ' || year_of_study || '/' || program_years, ', '), 'none')
          FROM app.institution_unit_studies({%s}) $q$, p_target))
$$;
-- What the caller sees of their own: unit, whether they may ask, and what is open there.
CREATE FUNCTION pg_temp.mine(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws(' ', unit_id, CASE WHEN eligible THEN 'may' ELSE 'not yet' END,
                                         CASE WHEN request_id IS NOT NULL THEN 'request' END,
                                         CASE WHEN mentorship_id IS NOT NULL THEN 'mentorship' END), ', '), 'none')
      FROM app.my_unit_studies() $q$)
$$;
CREATE FUNCTION pg_temp.request(p_actor text, p_unit text, p_teacher text, p_type text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.request_unit_mentorship(%L, {%s}, %L)::text', p_unit, p_teacher, p_type))
$$;
CREATE FUNCTION pg_temp.approve(p_actor text, p_request text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.approve_mentorship_request_once({%s})::text', p_request))
$$;

-- 1. Catalogue.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'identity.student_unit_study_change'::regclass),
  't|t|ductus_identity', 'the table belongs to the identity owner, with RLS enabled and forced');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy
      WHERE polrelid = 'identity.student_unit_study_change'::regclass $$,
  $$ VALUES ('student_unit_study_change_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_evidence', 'ductus_test_stranger', 'public']) r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r, 'identity.student_unit_study_change', p) $$,
  'no runtime role reads or writes the table');
SELECT matches(pg_temp.ask('iva', q), '^42501:', 'refused to the web role: ' || q)
  FROM unnest(ARRAY['SELECT count(*) FROM identity.student_unit_study_change',
                    'DELETE FROM identity.student_unit_study_change RETURNING 1']) q;
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND p.proowner::regrole::text = 'ductus_identity'
          AND has_function_privilege('ductus_app', p.oid, 'EXECUTE'), f || ': definer, empty path, called by the web role')
  FROM unnest(ARRAY['app.set_student_unit_study(uuid,text,text,integer,integer)', 'app.institution_unit_studies(uuid)',
                    'app.my_unit_studies()', 'app.request_unit_mentorship(text,uuid,text)', 'app.teacher_request_units()']) f
  JOIN pg_proc p ON p.oid = f::regprocedure;
SELECT is_empty(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'ductus_retention', 'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['app.set_student_unit_study(uuid,text,text,integer,integer)', 'app.institution_unit_studies(uuid)',
                              'app.my_unit_studies()', 'app.request_unit_mentorship(text,uuid,text)', 'app.teacher_request_units()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$, 'nobody else calls any of them');
SELECT is_empty(
  $$ SELECT f FROM unnest(ARRAY['identity.unit_studies(uuid)', 'institution.only_study_unit(uuid)',
       'institution.check_mentorship_free(uuid,text,text,boolean)',
       'institution.write_mentorship_request(uuid,text,text)']) f
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'ductus_auth', 'public']) r
      WHERE has_function_privilege(r, f, 'EXECUTE') $$, 'the helpers are the owner''s alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'the migration leaves no right to create in ' || s)
  FROM unnest(ARRAY['identity', 'institution', 'app']) s;
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'identity.student_unit_study_change'), '4',
  'it leaves with the institution, as the study status does');

-- 2. Who records a study: an administrator in office, for a student of their institution, never
-- themself.
SELECT is(pg_temp.study(c.actor, 'ana', 'alfa-test', 'graduate', 1, 2), c.result, format('%s records for Ana: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'),
  ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  -- Lea's institution has no such unit.
  ('lea', 'ZD422: invalid input')
) AS c (actor, result);
SELECT is(pg_temp.of_student(c.actor, 'ana'), c.result, format('%s reads Ana''s studies: %s', c.actor, c.result))
FROM (VALUES
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
  ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'),
  ('marko', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('lea', 'ZD404: not found'), ('iva', 'none')
) AS c (actor, result);
SELECT is(pg_temp.study('iva', 'iva', 'alfa-test', 'graduate', 1, 2), 'ZD403: forbidden', 'nobody records their own study');
SELECT is(pg_temp.study('iva', p, 'alfa-test', 'graduate', 1, 2), 'ZD404: not found', p || ' reads as no student of the institution')
  FROM unnest(ARRAY['tomo', 'nobody']) p;
SELECT is(pg_temp.study('iva', 'ana', c.unit, c.level, c.year, c.years), 'ZD422: invalid input', c.label)
FROM (VALUES
  ('gama-test', 'graduate', 1, 2, 'a unit of another home organisation'), ('nema', 'graduate', 1, 2, 'an unknown unit'),
  (NULL, 'graduate', 1, 2, 'no unit'), ('alfa-test', 'doctoral', 1, 2, 'an unknown level'),
  ('alfa-test', 'graduate', 3, 2, 'a year past the last'), ('alfa-test', 'graduate', 0, 2, 'year zero'),
  ('alfa-test', 'graduate', 1, 9, 'nine years'), ('alfa-test', 'graduate', NULL, 2, 'a level without a year'),
  ('alfa-test', NULL, 1, 2, 'a year without a level')
) AS c (unit, level, year, years, label);
SELECT is((SELECT count(*) FROM identity.student_unit_study_change), 0::bigint, 'none of them wrote anything');

-- 3. A study is recorded, repeated, changed and ended; every change stays.
SELECT is(pg_temp.study('iva', 'dora', 'alfa-test', NULL, NULL, NULL), 'false', 'ending a study nobody recorded changes nothing');
SELECT is(pg_temp.study('iva', 'dora', 'alfa-test', 'undergraduate', 2, 3), 'true', 'Dora studies at Alfa');
SELECT is(pg_temp.study('iva', 'dora', 'alfa-test', 'undergraduate', 2, 3), 'false', 'the same again changes nothing');
SELECT is(pg_temp.study('iva', 'dora', 'alfa-test', 'undergraduate', 3, 3), 'true', 'next year');
SELECT is(pg_temp.of_student('iva', 'dora'), 'alfa-test undergraduate 3/3', 'the newest holds');
SELECT is(pg_temp.study('iva', 'dora', 'alfa-test', NULL, NULL, NULL), 'true', 'the study ends');
SELECT is(pg_temp.of_student('iva', 'dora'), 'none', 'and no longer stands');
SELECT is((SELECT count(*) FROM identity.student_unit_study_change WHERE user_id = pg_temp.id('dora') AND actor_id = pg_temp.id('iva')),
  3::bigint, 'the trail keeps all three, with who recorded them');
SELECT throws_ok(q, 'ZD403', NULL, 'append-only: ' || q)
  FROM unnest(ARRAY['UPDATE identity.student_unit_study_change SET program_years = 5', 'DELETE FROM identity.student_unit_study_change',
                    'TRUNCATE identity.student_unit_study_change']) q;

-- 4. The criterion: two studies, the mentor of each has the rights of that one only, and no second
-- mentorship opens at the same faculty.
SELECT is(pg_temp.study('iva', 'ana', 'alfa-test', 'graduate', 1, 2), 'true', 'Ana studies at Alfa');
SELECT is(pg_temp.study('iva', 'ana', 'beta-test', 'undergraduate', 3, 3), 'true', 'and at Beta');
SELECT is(pg_temp.mine('ana'), 'alfa-test may, beta-test may', 'she sees both');
SELECT is(pg_temp.mine('boris'), 'none', 'and nobody else hers');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.request_mentorship({vesna}, 'master_thesis')::text $$), 'ZD409: conflict',
  'a request that names no study is refused: the student says which (O1)');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.open_mentorship({ana}, 'master_thesis', NULL)::text $$), 'ZD409: conflict',
  'nor does a teacher open one without knowing which');
INSERT INTO ref SELECT 'rq_alfa', pg_temp.request('ana', 'alfa-test', 'vesna', 'master_thesis');
SELECT is(pg_temp.request('ana', 'alfa-test', 'marko', 'bachelor_thesis'), 'ZD409: conflict',
  'a second open request at the same faculty, even of another kind and to another teacher');
INSERT INTO ref SELECT 'rq_beta', pg_temp.request('ana', 'beta-test', 'marko', 'master_thesis');
SELECT is(pg_temp.mine('ana'), 'alfa-test may request, beta-test may request', 'one request at each');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(unit_id || ' ' || unit_name, ', ') FROM app.teacher_request_units() $$),
  'alfa-test Fakultet Alfa (test)', 'Vesna sees at which faculty hers is');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(unit_id, ', ') FROM app.teacher_request_units() $$), 'beta-test', 'Marko his');
SELECT is(pg_temp.ask(p, $$ SELECT count(*)::text FROM app.teacher_request_units() $$), '0', p || ' sees none')
  FROM unnest(ARRAY['ana', 'dora', 'lea', 'anon']) p;
SELECT is(pg_temp.approve('marko', 'rq_alfa'), 'ZD403: forbidden', 'the other mentor confirms no request but his own');
INSERT INTO ref SELECT 'm_alfa', pg_temp.approve('vesna', 'rq_alfa');
INSERT INTO ref SELECT 'm_beta', pg_temp.approve('marko', 'rq_beta');
SELECT results_eq(
  $$ SELECT p.name, m.unit_id, m.work_type FROM institution.mentorship m JOIN person p ON p.id = m.mentor_id
      WHERE m.student_id = pg_temp.id('ana') AND m.ended_at IS NULL ORDER BY m.unit_id $$,
  $$ VALUES ('vesna', 'alfa-test', 'master_thesis'), ('marko', 'beta-test', 'master_thesis') $$,
  'one open mentorship at each, both of the same kind');
SELECT is(pg_temp.mine('ana'), 'alfa-test may mentorship, beta-test may mentorship', 'Ana sees both');
SELECT is(pg_temp.request('ana', u, t, k), 'ZD409: conflict', format('no other mentorship at %s: %s, %s', u, t, k))
  FROM (VALUES ('alfa-test', 'marko', 'master_thesis'), ('alfa-test', 'vesna', 'bachelor_thesis'),
               ('beta-test', 'vesna', 'master_thesis'), ('beta-test', 'marko', 'specialist_thesis')) AS c (u, t, k);
SELECT throws_ok(format(
    $$ INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by, unit_id)
       VALUES (%L, %L, %L, 'doctoral_thesis', %L, 'alfa-test') $$,
    pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), pg_temp.id('marko')),
  '23505', NULL, 'the index refuses it as well');
SELECT is(pg_temp.ask(c.actor, format($$ SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM (SELECT id FROM institution.mentorship) m
    JOIN (VALUES ('alfa', {m_alfa}::uuid), ('beta', {m_beta}::uuid)) r (name, id) ON r.id = m.id $$)), c.result,
  format('%s reads of the two mentorships: %s', c.actor, coalesce(c.result, 'nothing')))
FROM (VALUES ('ana', 'alfa, beta'), ('vesna', 'alfa'), ('marko', 'beta'), ('boris', NULL), ('lea', NULL)) AS c (actor, result);
INSERT INTO ref SELECT 'z_' || m.unit_id, a.id FROM institution.assignment a JOIN institution.mentorship m ON m.id = a.mentorship_id
 WHERE m.student_id = pg_temp.id('ana') AND m.unit_id IS NOT NULL;
SELECT is(pg_temp.ask(c.actor, $$ SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM institution.assignment a
    JOIN (VALUES ('alfa', {z_alfa-test}::uuid), ('beta', {z_beta-test}::uuid)) r (name, id) ON r.id = a.id $$), c.result,
  format('%s reads of the two works: %s', c.actor, coalesce(c.result, 'nothing')))
FROM (VALUES ('ana', 'alfa, beta'), ('vesna', 'alfa'), ('marko', 'beta'), ('boris', NULL), ('lea', NULL)) AS c (actor, result);

-- 5. A student without a recorded study keeps the rule of before: one per kind of work.
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('boris'), pg_temp.id('fak_a'), 'institution', 'graduate', 1, 2)
ON CONFLICT (user_id) DO UPDATE SET study_level = 'graduate', year_of_study = 1, program_years = 2;
SELECT is(pg_temp.ask('boris', 'SELECT app.actor_mentorship_eligible()::text'), 'true', 'Boris may ask by the one status');
SELECT is(pg_temp.request('boris', 'alfa-test', 'vesna', 'master_thesis'), 'ZD403: forbidden', 'but not for a faculty he has no study at');
SELECT is(pg_temp.request('boris', NULL, 'vesna', 'master_thesis'), 'ZD422: invalid input', 'nor for no faculty');
INSERT INTO ref SELECT 'm_old', pg_temp.ask('vesna', $$ SELECT app.open_mentorship({boris}, 'master_thesis', NULL)::text $$);
SELECT is((SELECT coalesce(unit_id, 'none') FROM institution.mentorship WHERE id = pg_temp.id('m_old')),
  'none', 'his mentorship names no faculty');
SELECT is(pg_temp.ask('marko', $$ SELECT app.open_mentorship({boris}, 'master_thesis', NULL)::text $$), 'ZD409: conflict', 'a second of the kind');
-- A study recorded later: what is open without a faculty still stands in the way of its kind.
SELECT is(pg_temp.study('iva', 'boris', 'alfa-test', 'undergraduate', 1, 3), 'true', 'Boris now has a study at Alfa');
SELECT is(pg_temp.ask('boris', 'SELECT app.actor_mentorship_eligible()::text'), 'false', 'whose first year decides instead of the status');
SELECT is(pg_temp.request('boris', 'alfa-test', 'marko', 'bachelor_thesis'), 'ZD403: forbidden', 'so he may not ask yet');
SELECT is(pg_temp.ask('boris', $$ SELECT institution.request_mentorship({marko}, 'bachelor_thesis')::text $$), 'ZD403: forbidden',
  'nor by the request that names no study');
SELECT is(pg_temp.study('iva', 'boris', 'alfa-test', 'undergraduate', 3, 3), 'true', 'two years on');
SELECT is(pg_temp.request('boris', 'alfa-test', 'marko', 'master_thesis'), 'ZD409: conflict', 'the kind that is open without a faculty');
INSERT INTO ref SELECT 'rq_boris', pg_temp.ask('boris', $$ SELECT institution.request_mentorship({marko}, 'bachelor_thesis')::text $$);
SELECT is((SELECT unit_id FROM institution.mentorship_request WHERE id = pg_temp.id('rq_boris')), 'alfa-test',
  'another kind may, and the only study is taken without being named');
INSERT INTO ref SELECT 'm_boris', pg_temp.approve('marko', 'rq_boris');
SELECT is((SELECT unit_id FROM institution.mentorship WHERE id = pg_temp.id('m_boris')), 'alfa-test', 'and the mentorship keeps it');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.open_mentorship({boris}, 'bachelor_thesis', NULL)::text $$), 'ZD409: conflict',
  'a teacher opens no second one at Alfa either');
-- A study that ended does not close what is open, and frees no place.
SELECT is(pg_temp.study('iva', 'boris', 'alfa-test', NULL, NULL, NULL), 'true', 'the study at Alfa ends');
SELECT is((SELECT ended_at IS NULL FROM institution.mentorship WHERE id = pg_temp.id('m_boris')), true, 'his mentorship goes on');

-- 6. The rules and the keeping period of a mentored work are those of its faculty.
SELECT is(pg_temp.study('iva', 'dora', 'beta-test', 'graduate', 2, 2), 'true', 'Dora studies at Beta');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.open_mentorship({dora}, 'master_thesis', NULL)::text $$), '^[0-9a-f(]', 'Vesna opens her mentorship');
INSERT INTO ref SELECT 'm_dora', m.id FROM institution.mentorship m WHERE m.student_id = pg_temp.id('dora') AND m.unit_id = 'beta-test';
INSERT INTO ref SELECT 'z_dora', a.id FROM institution.assignment a WHERE a.mentorship_id = pg_temp.id('m_dora');
SELECT is(pg_temp.ask_as('ductus_evidence', 'dora',
    $$ SELECT unit_id FROM app.assignment_retention_rule({z_dora}, 1) $$), NULL, 'Beta keeps nothing by a rule yet');
INSERT INTO institution.retention_rule (institution_id, unit_id, work_type, kind, years, starts, list_name, list_mark, changed_by, changed_at)
VALUES (pg_temp.id('fak_a'), 'beta-test', 'master_thesis', 'years', 7, 'closed', 'Popis Beta (test)', '8.1', pg_temp.id('iva'), now()),
       (pg_temp.id('fak_a'), 'alfa-test', 'master_thesis', 'years', 5, 'closed', 'Popis Alfa (test)', '8.1', pg_temp.id('iva'), now());
SELECT is(pg_temp.ask_as('ductus_evidence', 'dora',
    $$ SELECT unit_id || ' ' || years FROM app.assignment_retention_rule({z_dora}, 1) $$), 'beta-test 7',
  'the rule of Beta, not of Alfa');

SELECT * FROM finish();
ROLLBACK;
