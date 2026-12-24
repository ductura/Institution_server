-- FAK-15-SRV, part 1 (20261227490000_course_unit.sql): a course carries the unit of its faculty.
-- The only unit of the home organisation is written by itself whoever opens the course; a shared or
-- unknown home organisation leaves it unknown, and no unit of another home organisation gets in.
-- Units, institutions and persons are invented (fixtures/institution.inc). Ductus#2080: 1.2, 1.6 to
-- 1.8, 2.3, 5.2, 5.6, 6.7, 7.6.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(24);

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false),
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true);

-- 1. A home organisation of one unit.
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_a');
CREATE FUNCTION pg_temp.unit_of(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT coalesce(unit_id, '-') FROM institution.course WHERE name = p_name $$;

SELECT unalike(pg_temp.ask('vesna', $$ SELECT institution.create_course('Prvi (test)', '2026/2027', 'prohibited')::text $$),
  '_____: %', 'a teacher opens a course');
SELECT is(pg_temp.unit_of('Prvi (test)'), 'gama-test', 'and it has the only unit of the home organisation');
SELECT unalike(pg_temp.ask('vesna', $$ SELECT t::text FROM institution.teacher_open_course('Drugi (test)', '2026/2027', 'prohibited') t $$),
  '_____: %', 'a teacher opens a course on the second path');
SELECT is(pg_temp.unit_of('Drugi (test)'), 'gama-test', 'the second path writes the same unit');
SELECT unalike(pg_temp.ask('iva', $$ SELECT institution.admin_create_course('Treci (test)', '2026/2027', 'prohibited', {vesna})::text $$),
  '_____: %', 'an administrator opens a course for a teacher');
SELECT is(pg_temp.unit_of('Treci (test)'), 'gama-test', 'the administrator''s path writes the same unit');

-- 2. The database refuses what no route may send.
SELECT throws_ok(format($$ INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by, unit_id)
    VALUES (%L, 'Podmetnut (test)', '2026/2027', 'prohibited', %L, %L) $$, pg_temp.id('fak_a'), pg_temp.id('vesna'), unit),
  '23514', 'a course has a unit of its own institution', description)
FROM (VALUES ('alfa-test', 'a unit of another home organisation is refused'),
             ('nepostojeca', 'a unit outside the directory is refused'),
             ('', 'an empty text is refused'),
             ('Gama-test', 'a capital letter is no other spelling'),
             ('gama-test ', 'nor is a space at the end'),
             ('gama-test-zavrsni', 'a profile id is no unit')) AS cases(unit, description);
SELECT is((SELECT count(*)::int FROM institution.course WHERE name = 'Podmetnut (test)'), 0, 'no refused course is left behind');
SELECT throws_ok($$ UPDATE institution.course SET unit_id = NULL WHERE name = 'Prvi (test)' $$,
  '23514', 'the unit of a course is never emptied', 'a unit once written is not emptied');
SELECT is(substr(pg_temp.ask('vesna', $$ UPDATE institution.course SET unit_id = 'gama-test' RETURNING 'x' $$), 1, 5),
  '42501', 'the application actor does not write it directly');
SELECT is(substr(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.faculty_unit $$), 1, 5),
  '42501', 'the application actor does not read the directory directly');

-- 3. A shared home organisation: nothing is picked.
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_b');
SELECT unalike(pg_temp.ask('petra', $$ SELECT institution.create_course('Zajednicki (test)', '2026/2027', 'prohibited')::text $$),
  '_____: %', 'a teacher of a shared home organisation opens a course');
SELECT is(pg_temp.unit_of('Zajednicki (test)'), '-', 'its unit stays unknown');
SELECT lives_ok($$ UPDATE institution.course SET unit_id = 'beta-test' WHERE name = 'Zajednicki (test)' $$,
  'a unit of the shared home organisation fits');
SELECT throws_ok($$ UPDATE institution.course SET unit_id = 'gama-test' WHERE name = 'Zajednicki (test)' $$,
  '23514', 'a course has a unit of its own institution', 'a unit of another one does not');

-- 4. Outside the directory, and a directory that changes.
UPDATE identity.institution SET aai_home_org = 'nepoznata.example' WHERE id = pg_temp.id('fak_b');
-- The session ended with the change of the home organisation, so the owner inserts.
SELECT lives_ok(format($$ INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
    VALUES (%L, 'Nepoznati (test)', '2026/2027', 'prohibited', %L) $$, pg_temp.id('fak_b'), pg_temp.id('petra')),
  'a course opens where the directory does not know the home organisation');
SELECT is(pg_temp.unit_of('Nepoznati (test)'), '-', 'and no unit is invented');
UPDATE institution.faculty_unit SET shares_home_org = true WHERE id = 'gama-test';
UPDATE institution.course SET name = 'Prvi, preimenovan (test)' WHERE name = 'Prvi (test)';
SELECT is(pg_temp.unit_of('Prvi, preimenovan (test)'), 'gama-test', 'a course keeps its unit when the home organisation becomes shared');
SELECT throws_ok($$ DELETE FROM institution.faculty_unit WHERE id = 'gama-test' $$, '23503', NULL,
  'a unit that a course carries cannot be deleted');

SELECT * FROM finish();
ROLLBACK;
