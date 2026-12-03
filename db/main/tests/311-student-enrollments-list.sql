-- SRV-STUDENT-KOLEGIJI (Ductus#2063): institution.student_enrollments, the
-- read behind student.enrollments.list. A student reads the own open student
-- memberships of the own institution, also of a course without an assignment
-- yet, with the course's academic year, when the membership began and the
-- own open seminar group. Another student's memberships, a teacher's, another
-- institution's and a closed membership are never read.
-- Every person, course, group and code below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(20);

-- K4 of fak-a has no assignment; Ana enrols in it with its code below. K1:
-- group A holds Ana, group B Dora.
INSERT INTO ref VALUES
  ('k4', '00000000-0000-4000-8000-0000000000c4'),
  ('ga', '00000000-0000-4000-8000-0000000000e1'), ('gb', '00000000-0000-4000-8000-0000000000e2');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), 'Čitanje izvora', '2025/2026', 'prohibited', pg_temp.id('vesna'));
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher');
INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, active, created_by)
VALUES (pg_temp.id('k4'), pg_temp.code_hash('KOD-K4-PRAZNI'), now() + interval '30 days', true, pg_temp.id('vesna'));
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa A', pg_temp.id('vesna')),
       (pg_temp.id('gb'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa B', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna')),
       (pg_temp.id('gb'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));

-- The rows as "course[:group]", in the function's own order.
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(
             coalesce((SELECT name FROM ref WHERE val = e.course_id::text), '?')
             || coalesce(':' || e.group_name, ''), ' | '), '-')
      FROM institution.student_enrollments() e $q$)
$$;

-- 1. Before the code: who reads which membership.
SELECT is(pg_temp.listed(v.actor), v.seen, v.actor || ' ' || v.what)
FROM (VALUES
  (1, 'ana', 'k1:Grupa A', 'reads K1 with her own group, not Dora''s'),
  (2, 'dora', 'k1:Grupa B', 'reads K1 with her own group, not Ana''s'),
  (3, 'tomo', 'k3', 'of fak-b reads K3 only, nothing of fak-a'),
  (4, 'boris', '-', 'in no course reads an empty list'),
  (5, 'vesna', '-', 'teaches K1 and K4 and is no student: reads nothing'),
  (6, 'iva', '-', 'the administrator, without a membership, reads nothing'),
  (7, 'lea', '-', 'the administrator of fak-b reads nothing of fak-a')
) AS v (n, actor, seen, what)
ORDER BY v.n;
SELECT is(pg_temp.listed('anon'), 'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.listed('expired'), 'ZD401: not authenticated', 'with an expired session as well');

-- 2. The finding of 3 Dec: a course enrolled with a code but without an
-- assignment is listed, and the assignment list still leaves it out.
SELECT is(pg_temp.ask('ana', $q$ SELECT outcome FROM institution.enroll_with_code('KOD-K4-PRAZNI') $q$),
          'enrolled_no_assignment', 'Ana enrols in K4 with its code: a course without an assignment');
SELECT is(pg_temp.listed('ana'), 'k4 | k1:Grupa A',
          'Ana reads K4 without a group, then K1: by name in hr collation (Č before K)');
SELECT is(
  pg_temp.ask('ana', $q$ SELECT count(*)::text FROM institution.student_assignments() s WHERE s.course_id = {k4} $q$),
  '0', 'student_assignments() has no row of K4, which has no assignment');
SELECT is(pg_temp.listed('dora'), 'k1:Grupa B', 'Dora still reads only K1');

-- 3. The fields.
SELECT is(
  pg_temp.ask('ana', $q$
    SELECT string_agg(concat_ws(' ', e.course_name, e.academic_year, coalesce(e.group_id::text, 'none'),
             e.enrolled_at = (SELECT m.member_from FROM institution.course_member m
                               WHERE m.course_id = e.course_id AND m.user_id = {ana} AND m.member_to IS NULL)),
             ' | ')
      FROM institution.student_enrollments() e $q$),
  'Čitanje izvora 2025/2026 none t | K1 2026/2027 ' || pg_temp.id('ga') || ' t',
  'Ana: name, academic year, group id and the start of her open membership'
);

-- 4. A closed group place and a closed membership.
UPDATE institution.seminar_group_member SET valid_to = now() WHERE user_id = pg_temp.id('ana');
SELECT is(pg_temp.listed('ana'), 'k4 | k1', 'with her group place closed Ana reads K1 without a group');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.remove_student({k1}, {dora})::text'), 'true',
          'Vesna removes Dora from K1');
SELECT is(pg_temp.listed('dora'), '-', 'Dora, removed from K1, reads nothing');
SELECT is(pg_temp.listed('ana'), 'k4 | k1', 'Ana still reads both of her courses');

-- 5. Owner, rights and search_path.
SELECT is(
  (SELECT pg_get_userbyid(p.proowner) || ' ' || p.prosecdef::text || ' ' || p.provolatile::text || ' '
          || coalesce('search_path=""' = ANY (p.proconfig), false)::text
     FROM pg_proc p WHERE p.oid = 'institution.student_enrollments()'::regprocedure),
  'ductus_identity true s true',
  'a stable definer of the identity role with an empty search_path'
);
SELECT ok(
  has_function_privilege('ductus_app', 'institution.student_enrollments()', 'EXECUTE')
  AND NOT has_function_privilege('ductus_test_stranger', 'institution.student_enrollments()', 'EXECUTE'),
  'only the web role executes it, not PUBLIC'
);

SELECT * FROM finish();
ROLLBACK;
