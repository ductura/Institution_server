-- FAK-15-SRV, part 2 (20261227493000_course_unit_set.sql): an administrator says which faculty (unit)
-- runs a course or that the university runs it, corrects it until the first submission, and every
-- change leaves a row in audit.course_unit_event; a course of a new academic year takes what its
-- source has. The race with a submission is in tests/db/course-unit-submission-race. Units,
-- institutions and persons are invented (fixtures/evidence-acceptance.inc). Ductus#2080: O3, O4, O6.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. The trail: owner, forced RLS, no right for anyone else, and the functions.
SELECT row_eq(
  $$ SELECT relowner::regrole::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'audit.course_unit_event'::regclass $$,
  ROW('ductus_identity'::text, true, true), 'the identity role owns the trail and RLS is enabled and forced');
SELECT bag_eq(
  $$ SELECT polname::text, polroles::regrole[]::text FROM pg_policy WHERE polrelid = 'audit.course_unit_event'::regclass $$,
  $$ VALUES ('course_unit_event_owner', '{ductus_identity}') $$, 'the only policy is the owner''s');
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p.priv
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
             UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
      WHERE has_table_privilege(r.rolname, 'audit.course_unit_event', p.priv) $$,
  'no role but the owner holds a right on the trail');
SELECT is(has_function_privilege('ductus_app', f, 'EXECUTE')::text, app, 'ductus_app and ' || f)
  FROM (VALUES ('institution.admin_set_course_unit(uuid,text,boolean)', 'true'),
               ('institution.admin_carry_course_unit(uuid,uuid)', 'true'),
               ('institution.write_course_unit(institution.course,text,boolean,uuid,uuid)', 'false'),
               ('app.any_assignment_submitted(uuid[])', 'false')) AS x (f, app);
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'), 'the migration leaves no right to create');

-- 2. Fakultet A is a university of two units on one home organisation; K1 and K2 are old courses.
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');

CREATE FUNCTION pg_temp.unit_of(p_course text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN run_by_university THEN 'university' ELSE coalesce(unit_id, 'unknown') END
    FROM institution.course WHERE id = pg_temp.id(p_course) $$;
-- "done", or the refusal.
CREATE FUNCTION pg_temp.set_unit(p_actor text, p_course text, p_unit text, p_university boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT institution.admin_set_course_unit(%L, %L, %L)::text',
    pg_temp.id(p_course), p_unit, p_university)), ''), 'done') $$;
CREATE FUNCTION pg_temp.trail() RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.course_unit_event $$;

SELECT is(pg_temp.unit_of('k1'), 'unknown', 'an old course of a shared home organisation is not decided');

-- 3. Who may, and what may be written.
SELECT is(pg_temp.set_unit(a, 'k1', 'alfa-test', false), refusal, a || ' does not set the unit of K1')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('lea', 'ZD404: not found'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.set_unit('iva', 'k3', 'alfa-test', false), 'ZD404: not found', 'nor does an administrator for another institution');
SELECT is(pg_temp.set_unit('iva', 'k1', unit, university), 'ZD422: invalid input', what)
  FROM (VALUES ('gama-test', false, 'a unit of another home organisation is refused'),
               ('nepostojeca', false, 'a unit outside the directory is refused'),
               ('', false, 'an empty text is refused'),
               (NULL, false, 'a course is never made undecided'),
               ('alfa-test', true, 'a unit and the university together are refused'),
               ('alfa-test', NULL, 'an unsaid university is refused')) AS x (unit, university, what);
SELECT is(pg_temp.unit_of('k1') || ' ' || pg_temp.trail(), 'unknown 0', 'the refused calls changed nothing and left no row');

-- 4. Setting, repeating and correcting.
SELECT is(pg_temp.set_unit('iva', 'k1', 'alfa-test', false), 'done', 'the administrator sets the unit of K1');
SELECT is(pg_temp.set_unit('iva', 'k1', 'alfa-test', false), 'done', 'the same again is no error');
SELECT is(pg_temp.unit_of('k1') || ' ' || pg_temp.trail(), 'alfa-test 1', 'and leaves no second row');
SELECT is(pg_temp.set_unit('iva', 'k1', NULL, true), 'done', 'a wrong unit is corrected: the university runs the course');
SELECT is(pg_temp.unit_of('k1'), 'university', 'which is not the same as undecided');
SELECT is(pg_temp.set_unit('iva', 'k1', 'beta-test', false), 'done', 'and corrected again to a unit');
SELECT results_eq(
  $$ SELECT from_unit_id, from_university, to_unit_id, to_university FROM audit.course_unit_event
      WHERE course_id = pg_temp.id('k1') AND actor_id = pg_temp.id('iva') AND source_course_id IS NULL
      ORDER BY occurred_at $$,
  $$ VALUES (NULL, false, 'alfa-test', false), ('alfa-test', false, NULL::text, true), (NULL, true, 'beta-test', false) $$,
  'the trail holds who, from what and to what');

-- 5. The table refuses what the function does not send.
SELECT throws_ok(format('UPDATE institution.course SET %s WHERE id = %L', change, pg_temp.id('k1')), '23514', message, what)
  FROM (VALUES ('run_by_university = true', 'only a university of several units runs a course, and then without a unit',
                'a course with a unit is not the university''s'),
               ('unit_id = NULL', 'the unit of a course is never emptied', 'a unit is not emptied')) AS x (change, message, what);
SELECT throws_ok($$ UPDATE audit.course_unit_event SET to_unit_id = 'alfa-test' $$, NULL, NULL, 'a row of the trail is never changed');
SELECT throws_ok($$ DELETE FROM audit.course_unit_event $$, NULL, NULL, 'nor deleted');
SELECT throws_ok($$ TRUNCATE audit.course_unit_event $$, NULL, NULL, 'nor truncated');

-- 6. The first submission closes the correction; an undecided course may still be decided.
CREATE FUNCTION pg_temp.submit(p_id uuid, p_z text, p_version integer, p_project text, p_doc text, p_who text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES (p_doc, pg_temp.id('fak_a'), 1, 0, pg_temp.id(p_who), pg_temp.h('g'));
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                           principal_id, revision, content_hash, requested_at)
  VALUES (p_id, pg_temp.id('fak_a'), pg_temp.id(p_z), p_version, p_project, p_doc, pg_temp.id(p_who), 1, pg_temp.h('g'), now());
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                   revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT p_id, pg_temp.id('fak_a'), pg_temp.id(p_who), v.assignment_id, v.version_no, 1, pg_temp.h('g'), now(), v.due_at, now()
    FROM due_date v WHERE v.assignment_id = pg_temp.id(p_z) AND v.version_no = p_version;
END
$$;
CREATE TEMP TABLE due_date AS SELECT assignment_id, version_no, due_at FROM institution.assignment_version;
GRANT SELECT ON due_date TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
SELECT pg_temp.submit('00000000-0000-4000-8000-0000000000e1', 'z1', 2, 'project-a', 'doc-a', 'ana');
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.set_unit('iva', 'k1', 'alfa-test', false), 'ZD409: conflict', 'after the first submission the unit stays');
SELECT is(pg_temp.set_unit('iva', 'k1', NULL, true), 'ZD409: conflict', 'and is not given to the university');
SELECT is(pg_temp.set_unit('iva', 'k1', 'beta-test', false), 'done', 'the same unit again is still no error');
SELECT is(pg_temp.unit_of('k1') || ' ' || pg_temp.trail(), 'beta-test 3', 'nothing changed');
SELECT is(pg_temp.set_unit('iva', 'k2', 'alfa-test', false), 'done', 'a submission in K1 does not close K2');
-- K1 as an old course whose works were submitted before anyone decided (O3).
ALTER TABLE institution.course DISABLE TRIGGER course_unit;
UPDATE institution.course SET unit_id = NULL WHERE id = pg_temp.id('k1');
ALTER TABLE institution.course ENABLE TRIGGER course_unit;
SELECT is(pg_temp.set_unit('iva', 'k1', 'alfa-test', false), 'done', 'an undecided course with submissions is decided');
SELECT is(pg_temp.set_unit('iva', 'k1', 'beta-test', false), 'ZD409: conflict', 'once');

-- 7. A course opened for the new academic year.
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
SELECT ('00000000-0000-4000-8000-0000000005c' || n)::uuid, pg_temp.id('fak_a'), 'Nova godina ' || n || ' (test)', '2027/2028',
       'prohibited', pg_temp.id('iva') FROM generate_series(1, 3) n;
CREATE FUNCTION pg_temp.carry(p_actor text, p_source uuid, p_target integer) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT institution.admin_carry_course_unit(%L, %L)::text', p_source,
    '00000000-0000-4000-8000-0000000005c' || p_target)), ''), 'done') $$;
CREATE FUNCTION pg_temp.new_unit(p_target integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN run_by_university THEN 'university' ELSE coalesce(unit_id, 'unknown') END FROM institution.course
   WHERE id = ('00000000-0000-4000-8000-0000000005c' || p_target)::uuid $$;
SELECT is(pg_temp.new_unit(1), 'unknown', 'the trigger alone does not know the unit of the new course');
SELECT is(pg_temp.carry('vesna', pg_temp.id('k1'), 1), 'ZD403: forbidden', 'a teacher does not carry it over');
SELECT is(pg_temp.carry('lea', pg_temp.id('k1'), 1), 'ZD404: not found', 'nor does another institution');
SELECT is(pg_temp.carry('iva', pg_temp.id('k3'), 1), 'ZD404: not found', 'a course of another institution is no source');
SELECT is(pg_temp.carry('iva', pg_temp.id('k1'), 1), 'done', 'the administrator carries it over');
SELECT is(pg_temp.new_unit(1), 'alfa-test', 'the new course has the unit of its source');
SELECT is((SELECT source_course_id FROM audit.course_unit_event WHERE course_id = '00000000-0000-4000-8000-0000000005c1'),
  pg_temp.id('k1'), 'and the trail names the source');
SELECT is(pg_temp.set_unit('iva', 'k2', NULL, true), 'done', 'K2 has no submission, so it may go to the university');
SELECT is(pg_temp.carry('iva', pg_temp.id('k2'), 1), 'done', 'a course that has its own is no error');
SELECT is(pg_temp.new_unit(1), 'alfa-test', 'and keeps it');
SELECT is(pg_temp.carry('iva', pg_temp.id('k2'), 2), 'done', 'a course of the university is a source too');
SELECT is(pg_temp.new_unit(2), 'university', 'and the university is carried over');
SELECT is(pg_temp.carry('iva', '00000000-0000-4000-8000-0000000005c3', 2), 'done',
  'an undecided source is no error');
SELECT is(pg_temp.new_unit(2), 'university', 'and empties nothing');
SELECT is(pg_temp.carry('iva', '00000000-0000-4000-8000-0000000005c3', 3), 'done', 'nor for an undecided course');
SELECT is(pg_temp.new_unit(3), 'unknown', 'which stays undecided');

-- 8. An institution that is one faculty: its unit writes itself and the university runs nothing.
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_b');
SELECT throws_ok(format($$ INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by, run_by_university)
    VALUES (%L, 'Sveucilisni (test)', '2026/2027', 'prohibited', %L, true) $$, pg_temp.id('fak_b'), pg_temp.id('petra')),
  '23514', 'only a university of several units runs a course, and then without a unit', 'one faculty has no university course');
SELECT is(pg_temp.set_unit('lea', 'k3', NULL, true), 'ZD422: invalid input', 'nor can its administrator make one');
SELECT is(pg_temp.set_unit('lea', 'k3', 'gama-test', false), 'done', 'its own unit is set');
SELECT is(pg_temp.unit_of('k3'), 'gama-test', 'and written');

SELECT * FROM finish();
ROLLBACK;
