-- FAK-15-SRV, part 3 (20261227494000_course_unit_read.sql): what an administrator reads before setting
-- the faculty (unit) of a course: the units of the institution, and the courses of one academic year
-- with their unit and whether it can still be changed, which agrees with
-- institution.admin_set_course_unit (496). Everything is invented. Ductus#2080: O3, O4, O6.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Čelik (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Dunav (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Cvijet (test)', 'zajednicka.example', true),
  ('delta-test', 'Fakultet Delta (test)', 'jedna.example', false);

CREATE FUNCTION pg_temp.units(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(string_agg(unit_id || '' '' || shares_home_org, '', ''), ''none'')
                                 FROM institution.admin_units()') $$;
CREATE FUNCTION pg_temp.courses(p_actor text, p_year text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(concat_ws('' '', course_name, coalesce(unit_id, ''-''),
    run_by_university, changeable), '', ''), ''none'') FROM institution.admin_course_units(%L)', p_year)) $$;

-- 1. Who may.
SELECT is(pg_temp.units(a), refusal, a || ' does not read the units')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.courses(a, '2026/2027'), refusal, a || ' does not read the courses')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.courses('iva', y), 'ZD422: invalid input', 'the year ' || coalesce(y, 'NULL') || ' is refused')
  FROM (VALUES ('2026/2028'), ('2026'), (''), (NULL)) AS x (y);

-- 2. An institution without a known home organisation has courses and nothing to choose from.
SELECT is(pg_temp.units('iva'), 'none', 'no units for an unknown home organisation');
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 - f t, K2 - f t', 'its courses are undecided; K3 of another institution is not here');
SELECT is(pg_temp.courses('iva', '2027/2028'), 'none', 'a year without a course');

-- 3. A university of three units, in Croatian order; then what has been decided.
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
SELECT is(pg_temp.units('iva'), 'gama-test true, alfa-test true, beta-test true', 'C, Č, D');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_course_unit({k1}, 'alfa-test', false)::text $$), '', 'K1 is decided');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_course_unit({k2}, NULL, true)::text $$), '', 'the university runs K2');
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 alfa-test f t, K2 - t t', 'both read back, both can still be corrected');

-- 4. After the first submission in K1 only a decided unit is closed.
CREATE TEMP TABLE due_date AS SELECT assignment_id, version_no, due_at FROM institution.assignment_version;
GRANT SELECT ON due_date TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
VALUES ('00000000-0000-4000-8000-0000000000e1', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
        pg_temp.id('ana'), 1, pg_temp.h('g'), now());
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                 revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT '00000000-0000-4000-8000-0000000000e1', pg_temp.id('fak_a'), pg_temp.id('ana'), v.assignment_id, v.version_no, 1,
       pg_temp.h('g'), now(), v.due_at, now()
  FROM due_date v WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 2;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 alfa-test f f, K2 - t t', 'K1 is closed and K2 is not');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_course_unit({k1}, 'beta-test', false)::text $$), 'ZD409: conflict',
  'as the change itself answers');
ALTER TABLE institution.course DISABLE TRIGGER course_unit;
UPDATE institution.course SET unit_id = NULL WHERE id = pg_temp.id('k1');
ALTER TABLE institution.course ENABLE TRIGGER course_unit;
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 - f t, K2 - t t', 'an undecided course with a submission can be decided');

-- 5. A course merged into another is left out.
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES ('00000000-0000-4000-8000-0000000005d1', pg_temp.id('fak_a'), 'Spojeni (test)', '2026/2027', 'prohibited', pg_temp.id('vesna'));
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 - f t, K2 - t t, Spojeni (test) - f t', 'a teacher''s course is here');
INSERT INTO audit.teacher_course_event (institution_id, course_id, actor_id, kind, occurred_at)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000005d1', pg_temp.id('vesna'), 'opened', now());
INSERT INTO audit.teacher_course_event (institution_id, course_id, actor_id, kind, target_course_id, occurred_at)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000005d1', pg_temp.id('iva'), 'merged', pg_temp.id('k1'), now());
SELECT is(pg_temp.courses('iva', '2026/2027'), 'K1 - f t, K2 - t t', 'until it is merged');

-- 6. One faculty: its only unit, and no university to choose.
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_b');
SELECT is(pg_temp.units('lea'), 'delta-test false', 'one faculty has one unit');
SELECT is(pg_temp.courses('lea', '2026/2027'), 'K3 - f t', 'and reads its own courses only');

SELECT * FROM finish();
ROLLBACK;
