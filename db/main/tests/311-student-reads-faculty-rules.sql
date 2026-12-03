-- SRV-ED-PRAVA-STUDENT (ED-CIJELI, WEB #1424): a student of the institution
-- reads its faculty rules through two definer functions; the table and its
-- policy stay the administrator's. Access comes from the relation (C-23): an
-- open student membership of a course of the own institution. Personas of
-- institution.inc: Ana and Dora students in K1 of fak-a, Boris in no course,
-- Vesna teacher of K1, Iva administrator of fak-a; Tomo student in K3 and Lea
-- administrator of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Two versions in fak-a and one in fak-b, published by their administrators.
SELECT is(pg_temp.ask('iva', $$SELECT institution.publish_faculty_rule_version('essay', 0, 'prohibited', '{}', 'basic', false)$$), '1', 'Iva publishes essay v1');
SELECT is(pg_temp.ask('iva', $$SELECT institution.publish_faculty_rule_version('essay', 1, 'partially_allowed', '{formatting}', 'basic', false)$$), '2', 'Iva publishes essay v2');
SELECT is(pg_temp.ask('lea', $$SELECT institution.publish_faculty_rule_version('seminar_paper', 0, 'encouraged', '{translation}', 'extended', true)$$), '1', 'Lea publishes seminar_paper v1');

-- 1. The catalogue: two definers, executable by the web process only.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('actor_reads_faculty_rules_as_student', 'student_faculty_rule_versions')),
  'actor_reads_faculty_rules_as_student definer app | student_faculty_rule_versions definer app',
  'both functions are definers, executable by ductus_app and not by PUBLIC'
);

-- 2. A student of the institution reads its versions, and only its own.
SELECT is(pg_temp.ask('ana', 'SELECT institution.actor_reads_faculty_rules_as_student()'), 'true', 'Ana, student in K1, may read');
SELECT is(pg_temp.ask('ana', $$SELECT string_agg(work_type || ':' || version_no || ':' || ai_policy, ',' ORDER BY work_type, version_no) FROM institution.student_faculty_rule_versions()$$),
  'essay:1:prohibited,essay:2:partially_allowed', 'Ana reads both versions of fak-a and nothing of fak-b');
SELECT is(pg_temp.ask('tomo', $$SELECT string_agg(work_type || ':' || version_no, ',') FROM institution.student_faculty_rule_versions()$$),
  'seminar_paper:1', 'Tomo of fak-b reads only fak-b');

-- 3. The table itself stays closed to the student (policy unchanged).
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.faculty_rule_version'), '0', 'Ana still reads nothing from the table directly');

-- 4. No relation, no rules: a student in no course, a teacher, a closed membership.
SELECT is(pg_temp.ask('boris', 'SELECT institution.actor_reads_faculty_rules_as_student()'), 'false', 'Boris, in no course, may not');
SELECT is(pg_temp.ask('boris', 'SELECT count(*) FROM institution.student_faculty_rule_versions()'), '0', 'Boris reads nothing');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*) FROM institution.student_faculty_rule_versions()'), '0', 'Vesna, a teacher, reads nothing through the student function');
SELECT is(pg_temp.ask('iva', 'SELECT institution.actor_reads_faculty_rules_as_student()'), 'false', 'Iva, an administrator who is no student, is not a student reader');
SELECT is(pg_temp.ask('anon', 'SELECT count(*) FROM institution.student_faculty_rule_versions()'), '0', 'a request without a session reads nothing');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.ask('dora', 'SELECT count(*) FROM institution.student_faculty_rule_versions()'), '0', 'Dora, whose membership is closed, reads nothing');

-- 5. The administrator's read does not change.
SELECT is(pg_temp.ask('iva', $$SELECT count(*) FROM institution.faculty_rule_version WHERE institution_id = '{fak_a}'$$), '2', 'Iva still reads both versions through the policy');
SELECT is(pg_temp.ask('iva', $$SELECT count(*) FROM institution.faculty_rule_version WHERE institution_id = '{fak_b}'$$), '0', 'and nothing of fak-b');

SELECT * FROM finish();
ROLLBACK;
