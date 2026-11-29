-- FUN-RUBRIKA-KOPIJA-BAZA (20261221100000): a copy of an assignment carries the source's rubric.
-- The copy gets version 1 of its own rubric with the criteria and levels of the latest version of
-- the source's rubric; the source is unchanged, no mark of a level comes along, a source without a
-- rubric gives a copy without one, and a replay of the same key answers the first copy with the
-- rubric it got then. Who may copy is unchanged (C-23). Every person, course and date below is
-- invented (fixtures/institution.inc: Z1 of K1, Vesna teaches K1, Marko K2, Ana and Dora study in
-- K1; Petra and Tomo are of another institution).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

CREATE FUNCTION pg_temp.crit(p_id text, p_title text DEFAULT 'Izmišljena tema') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'title', p_title, 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Treba doraditi', 'descriptor', 'Izmišljeni opis niže razine.'),
    jsonb_build_object('label', 'Dobro', 'descriptor', ''),
    jsonb_build_object('label', 'Vrlo dobro', 'descriptor', E'Prvi redak.\nDrugi redak.')))
$$;
CREATE FUNCTION pg_temp.pub(p_actor text, p_assignment text, p_expected int, p_list jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT version::text FROM app.publish_assignment_rubric(%L::uuid, %s, %L::jsonb)',
    pg_temp.id(p_assignment), p_expected, p_list))
$$;
-- 'ok' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.copy(p_actor text, p_source text, p_course text, p_key text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM institution.copy_assignment(%s, %s, %s::uuid, NULL, NULL) AS id',
      p_source, p_course, p_key)) AS r) x
$$;
-- Every rubric version of an assignment, with its criteria, as stored.
CREATE FUNCTION pg_temp.rubric(p_assignment uuid) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s:%s:%s:%s', version, institution_id, created_by, criteria), ';' ORDER BY version), 'none')
    FROM institution.assignment_rubric_version WHERE assignment_id = p_assignment
$$;

-- Z1's rubric: version 1 (a, b), then version 2 (b, c) is the latest.
SELECT is(pg_temp.pub('vesna', 'z1', 0, jsonb_build_array(pg_temp.crit('a'), pg_temp.crit('b'))), '1',
  'Vesna sets a rubric for Z1');
SELECT is(pg_temp.pub('vesna', 'z1', 1, jsonb_build_array(pg_temp.crit('b', 'Izmišljena struktura'), pg_temp.crit('c'))), '2',
  'and a second version of it');
-- Vesna's mark of a level on Ana's work under Z1, so that a copy has one to leave out.
INSERT INTO collaboration.work_rubric_level (institution_id, document_id, assignment_id, owner_id, author_id,
                                             rubric_version, criterion_id, level, note)
VALUES (pg_temp.id('fak_a'), 'izmisljeni-rad-ane', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
        2, 'b', 1, 'Izmišljena bilješka.');
CREATE TEMP TABLE before_copy AS
SELECT pg_temp.rubric(pg_temp.id('z1')) AS rubric,
       (SELECT count(*) FROM collaboration.work_rubric_level) AS marks;

-- Refusals are as before and write no rubric: a teacher without a right on the target course,
-- a teacher of the target but not of the source, another institution.
SELECT is(pg_temp.copy('vesna', '{z1}', '{k2}', quote_literal(gen_random_uuid())), 'ZD403',
  'Vesna cannot copy into K2, which she does not teach');
SELECT is(pg_temp.copy('marko', '{z1}', '{k2}', quote_literal(gen_random_uuid())), 'ZD403',
  'Marko teaches the target but not the source: refused');
SELECT is(pg_temp.copy('petra', '{z1}', '{k1}', quote_literal(gen_random_uuid())), 'ZD403',
  'Petra, of another institution, is refused');
SELECT is(pg_temp.copy('ana', '{z1}', '{k1}', quote_literal(gen_random_uuid())), 'ZD403',
  'Ana, a student of K1, is refused');
SELECT is((SELECT count(*) FROM institution.assignment), 3::bigint, 'no refusal wrote an assignment');
SELECT is((SELECT count(DISTINCT assignment_id) FROM institution.assignment_rubric_version), 1::bigint,
  'no refusal wrote a rubric');

-- The copy: version 1 of its own rubric, with the criteria of Z1's latest version.
INSERT INTO ref VALUES ('key1', '00000000-0000-4000-8000-00000000c1f1');
SELECT is(pg_temp.copy('vesna', '{z1}', '{k1}', '{key1}'), 'ok', 'Vesna copies Z1 into K1');
INSERT INTO ref
SELECT 'copy1', id::text FROM institution.assignment WHERE request_id = pg_temp.id('key1');
SELECT results_eq(
  $$ SELECT version, institution_id, created_by, criteria FROM institution.assignment_rubric_version
      WHERE assignment_id = pg_temp.id('copy1') $$,
  $$ SELECT 1, institution_id, pg_temp.id('vesna'), criteria FROM institution.assignment_rubric_version
      WHERE assignment_id = pg_temp.id('z1') AND version = 2 $$,
  'the copy has one rubric version, 1, with the criteria and levels of Z1''s latest version');
SELECT is((SELECT string_agg(c ->> 'id', ',') FROM institution.assignment_rubric_version r,
                  jsonb_array_elements(r.criteria) c WHERE r.assignment_id = pg_temp.id('copy1')),
  'b,c', 'its criteria are b and c, not those of Z1''s first version');
SELECT is(pg_temp.ask('vesna', format(
  'SELECT string_agg(version::text, %L) FROM app.read_assignment_rubric_teacher(%L::uuid)', ',', pg_temp.id('copy1'))),
  '1', 'Vesna reads the copy''s rubric at version 1');
SELECT is(pg_temp.ask('ana', format(
  'SELECT string_agg(version::text, %L) FROM app.read_assignment_rubric_student(%L::uuid)', ',', pg_temp.id('copy1'))),
  '1', 'Ana, a student of K1, reads it as of any assignment of her course');
SELECT is(pg_temp.pub('vesna', 'copy1', 1, jsonb_build_array(pg_temp.crit('d'))), '2',
  'the copy''s rubric goes on from version 1 like any other');

-- No mark of a level and the source unchanged.
SELECT is((SELECT count(*) FROM collaboration.work_rubric_level WHERE assignment_id = pg_temp.id('copy1')), 0::bigint,
  'no mark of a level came with the copy');
SELECT is(pg_temp.rubric(pg_temp.id('z1')), (SELECT rubric FROM before_copy), 'Z1''s rubric is unchanged');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_level), (SELECT marks FROM before_copy),
  'the marks on Z1 are unchanged');

-- A replay of the same key, after Z1's rubric changed: the same copy, no conflict, no other rubric.
CREATE TEMP TABLE copy_rubric AS SELECT pg_temp.rubric(pg_temp.id('copy1')) AS rubric;
SELECT is(pg_temp.pub('vesna', 'z1', 2, jsonb_build_array(pg_temp.crit('e'))), '3',
  'Vesna changes Z1''s rubric after the copy');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.copy_assignment({z1}, {k1}, {key1}, NULL, NULL)'),
  pg_temp.id('copy1')::text, 'the same key answers the same copy, without a conflict');
SELECT is(pg_temp.rubric(pg_temp.id('copy1')), (SELECT rubric FROM copy_rubric),
  'the replay wrote no rubric version: the copy keeps the rubric carried the first time');
SELECT is((SELECT count(*) FROM institution.assignment WHERE created_by = pg_temp.id('vesna')), 2::bigint,
  'the replay wrote no further assignment');

-- A source without a rubric gives a copy without one.
INSERT INTO ref VALUES ('z4', '00000000-0000-4000-8000-0000000001a4'), ('key2', '00000000-0000-4000-8000-00000000c1f2');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z4'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z4'), 1, 'Z4', 'Upute za izmišljeni zadatak bez rubrike.', 'essay', now(), now() + interval '7 days',
  'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
SELECT is(pg_temp.copy('vesna', '{z4}', '{k1}', '{key2}'), 'ok', 'Vesna copies Z4, which has no rubric');
SELECT is(pg_temp.rubric((SELECT id FROM institution.assignment WHERE request_id = pg_temp.id('key2'))), 'none',
  'the copy of an assignment without a rubric has none');

SELECT * FROM finish();
ROLLBACK;
