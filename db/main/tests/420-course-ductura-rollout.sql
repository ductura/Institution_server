-- SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: the day from which submission of a course goes
-- through Ductura, set by a confirmed administrator of the institution, with
-- the state none / planned / active / finished
-- (20261226120000_course_ductura_rollout.sql). Everything below is invented.
-- Personas of institution.inc: Iva administrator of fak-a, Vesna teacher of K1,
-- Ana and Dora students in K1, Boris in no course, Nina with an unconfirmed
-- teacher role; Lea administrator and Tomo student in K3 of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE TEMP TABLE day_of AS SELECT (now() AT TIME ZONE 'Europe/Zagreb')::date AS today;
CREATE FUNCTION pg_temp.setr(p_actor text, p_course text, p_from text, p_to text, p_term text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.set_course_rollout(%L::uuid, %L::date, %L::date, %L::uuid)::text',
    (SELECT val FROM ref WHERE name = p_course), p_from, p_to, (SELECT val FROM ref WHERE name = p_term)))
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT coalesce(string_agg(course_name || '|' || state, ',' ORDER BY course_name), 'none')
                                 FROM institution.course_rollouts()$q$)
$$;

-- 1. The table: RLS forced, no privilege of the web process.
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'institution.course_ductura_rollout'::regclass), 'RLS is on and forced');
SELECT ok(NOT has_table_privilege('ductus_app', 'institution.course_ductura_rollout', 'SELECT')
          AND NOT has_table_privilege('ductus_app', 'institution.course_ductura_rollout', 'INSERT')
          AND NOT has_table_privilege('ductus_app', 'institution.course_ductura_rollout', 'UPDATE')
          AND NOT has_table_privilege('ductus_app', 'institution.course_ductura_rollout', 'DELETE'),
          'ductus_app has no privilege on the table');
SELECT is(pg_temp.ask('iva', 'SELECT count(*) FROM institution.course_ductura_rollout'),
          '42501: permission denied for table course_ductura_rollout', 'even the administrator reads it only through the functions');

-- 2. Who may: only a confirmed administrator; no session is 401.
SELECT is(pg_temp.listed('iva'), 'K1|none,K2|none', 'Iva sees both courses of fak-a, no date set: none (as before)');
SELECT is(pg_temp.listed('lea'), 'K3|none', 'Lea sees only the course of fak-b');
SELECT alike(pg_temp.listed('vesna'), 'ZD403%', 'a teacher is refused') ;
SELECT alike(pg_temp.listed('ana'), 'ZD403%', 'a student is refused');
SELECT alike(pg_temp.listed('nina'), 'ZD403%', 'an unconfirmed role is refused');
SELECT alike(pg_temp.setr('vesna', 'k1', '2027-01-01', NULL, 'nobody'), 'ZD403%', 'a teacher cannot set a date');
SELECT alike(pg_temp.setr('ana', 'k1', '2027-01-01', NULL, 'nobody'), 'ZD403%', 'a student cannot set a date');

-- 3. Setting: the day ahead is planned, the day behind is active, a closed period finished.
INSERT INTO ref SELECT 'in30', (today + 30)::text FROM day_of;
INSERT INTO ref SELECT 'ago30', (today - 30)::text FROM day_of;
INSERT INTO ref SELECT 'ago10', (today - 10)::text FROM day_of;
SELECT is(pg_temp.setr('iva', 'k1', (SELECT val FROM ref WHERE name = 'in30'), NULL, 'nobody'),
          'ZD404: not found', 'an exam term that does not exist is 404') ;
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'in30'))), '', 'Iva plans K1 ahead');
SELECT is(pg_temp.listed('iva'), 'K1|planned,K2|none', 'K1 is planned');

SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'ago30'))), '', 'Iva moves K1 to a day behind');
SELECT is(pg_temp.listed('iva'), 'K1|active,K2|none', 'K1 is active');
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, %L::date, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'ago30'), (SELECT val FROM ref WHERE name = 'ago10'))),
  '', 'Iva closes K1');
SELECT is(pg_temp.listed('iva'), 'K1|finished,K2|none', 'K1 is finished');

-- 4. A retry writes nothing; a change leaves the old row withdrawn (the trail).
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, %L::date, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'ago30'), (SELECT val FROM ref WHERE name = 'ago10'))),
  '', 'the same date again');
SELECT is((SELECT count(*) FROM institution.course_ductura_rollout WHERE course_id = pg_temp.id('k1')), 3::bigint,
          'three rows for K1: two withdrawn, one standing (a retry wrote nothing)');
SELECT is((SELECT count(*) FROM institution.course_ductura_rollout
            WHERE course_id = pg_temp.id('k1') AND withdrawn_at IS NULL), 1::bigint, 'one standing');

-- 5. Invalid input and other institutions.
SELECT alike(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, %L::date, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k2'), (SELECT val FROM ref WHERE name = 'in30'), (SELECT val FROM ref WHERE name = 'ago10'))),
  'ZD422%', 'an end before the start is 422');
SELECT alike(pg_temp.ask('iva', $q$SELECT institution.set_course_rollout(NULL, '2027-01-01'::date, NULL, NULL)::text$q$), 'ZD422%', 'no course is 422');
SELECT alike(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k2'), '1999-12-31')), 'ZD422%', 'a day before 2000 is 422');
SELECT alike(pg_temp.setr('iva', 'k3', '2027-01-01', NULL, 'nobody'), 'ZD404%', 'a course of another institution is 404');
SELECT alike(pg_temp.setr('iva', 'nobody', '2027-01-01', NULL, 'nobody'), 'ZD404%', 'an unknown course is the same 404');
SELECT is((SELECT count(*) FROM institution.course_ductura_rollout WHERE course_id = pg_temp.id('k3')), 0::bigint, 'nothing was written for K3');

-- 6. An exam term of the own institution links; another institution's does not.
INSERT INTO ref SELECT 'term_a', pg_temp.ask('iva', $q$SELECT institution.add_faculty_exam_term('Zimski rok', '2027-02-01'::date, 'https://fak-a.example/rokovi')::text$q$);
INSERT INTO ref SELECT 'term_b', pg_temp.ask('lea', $q$SELECT institution.add_faculty_exam_term('Zimski rok B', '2027-02-01'::date, 'https://fak-b.example/rokovi')::text$q$);
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, %L::uuid)::text',
  (SELECT val FROM ref WHERE name = 'k2'), (SELECT val FROM ref WHERE name = 'in30'), (SELECT val FROM ref WHERE name = 'term_a'))),
  '', 'K2 is linked to the term of fak-a');
SELECT alike(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, %L::uuid)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'in30'), (SELECT val FROM ref WHERE name = 'term_b'))),
  'ZD404%', 'the exam term of another institution is 404');

-- 6b. A withdrawn exam term is not a standing one (404); no session is 401.
SELECT is(pg_temp.ask('iva', format('SELECT institution.withdraw_faculty_exam_term(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'term_a'))), '', 'Iva withdraws the term');
SELECT alike(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, %L::uuid)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'in30'), (SELECT val FROM ref WHERE name = 'term_a'))),
  'ZD404%', 'a withdrawn exam term is 404');
SELECT is(pg_temp.listed('anon'), 'ZD401: not authenticated', 'no list without a session');
SELECT is(pg_temp.ask('anon', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k1'), (SELECT val FROM ref WHERE name = 'in30'))), 'ZD401: not authenticated', 'no set without a session');
SELECT is(pg_temp.ask('anon', format('SELECT institution.clear_course_rollout(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'k1'))),
  'ZD401: not authenticated', 'no clear without a session');

-- 6c. The edges of the state: it starts today and is still active on its last day.
INSERT INTO ref SELECT 'today', today::text FROM day_of;
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, NULL, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k2'), (SELECT val FROM ref WHERE name = 'today'))), '', 'K2 starts today');
SELECT is(pg_temp.listed('iva'), 'K1|finished,K2|active', 'a date that starts today is active');
SELECT is(pg_temp.ask('iva', format('SELECT institution.set_course_rollout(%L::uuid, %L::date, %L::date, NULL)::text',
  (SELECT val FROM ref WHERE name = 'k2'), (SELECT val FROM ref WHERE name = 'ago10'), (SELECT val FROM ref WHERE name = 'today'))), '', 'K2 ends today');
SELECT is(pg_temp.listed('iva'), 'K1|finished,K2|active', 'a date whose last day is today is still active');

-- 7. Clearing: back to none; a second clear, another institution's course and unknown are 404.
SELECT is(pg_temp.ask('iva', format('SELECT institution.clear_course_rollout(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'k2'))),
          '', 'Iva clears K2');
SELECT is(pg_temp.listed('iva'), 'K1|finished,K2|none', 'K2 is none again');
SELECT alike(pg_temp.ask('iva', format('SELECT institution.clear_course_rollout(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'k2'))),
            'ZD404%', 'clearing twice is 404');
SELECT alike(pg_temp.ask('iva', format('SELECT institution.clear_course_rollout(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'k3'))),
            'ZD404%', 'another institution''s course is 404');
SELECT alike(pg_temp.ask('vesna', format('SELECT institution.clear_course_rollout(%L::uuid)::text', (SELECT val FROM ref WHERE name = 'k1'))),
            'ZD403%', 'a teacher cannot clear');
SELECT is((SELECT count(*) FROM institution.course_ductura_rollout WHERE withdrawn_by IS NOT NULL AND withdrawn_at IS NOT NULL
            AND withdrawn_by = pg_temp.id('iva')), 5::bigint, 'withdrawn rows keep who withdrew them');

-- 8. The trail is immutable.
SELECT throws_ok($q$UPDATE institution.course_ductura_rollout SET starts_on = starts_on + 1$q$, 'ZD403', NULL, 'a row is not rewritten');
SELECT throws_ok($q$DELETE FROM institution.course_ductura_rollout$q$, 'ZD403', NULL, 'a row is not deleted');
SELECT throws_ok($q$TRUNCATE institution.course_ductura_rollout$q$, 'ZD403', NULL, 'the table is not truncated');

SELECT * FROM finish();
ROLLBACK;
