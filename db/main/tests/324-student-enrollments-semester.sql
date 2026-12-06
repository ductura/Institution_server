-- KOL-SRV-UPISI-SEMESTAR (Ductus#2064): institution.student_enrollments() also answers the
-- semester and ECTS of each listed course from institution.course_profile (KOL-SRV-MODEL), null
-- when the course has no profile or the profile does not state them. The rows themselves do not
-- change: a profile never adds a course the caller is no open student of, of the own institution
-- or another. Personas of institution.inc: Ana and Dora students in K1, Marko teacher of K2 (fak-a,
-- no student), Tomo student in K3 (fak-b), Vesna teacher of K1, Boris in no course.
-- Synthetic data only.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(17);

-- The rows as "course semester ects", in the function's own order; '-' for none.
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(
             concat_ws(' ', coalesce((SELECT name FROM ref WHERE val = e.course_id::text), '?'),
                       coalesce(e.semester, 'null'), coalesce(e.ects::text, 'null')), ' | '), '-')
      FROM institution.student_enrollments() e $q$)
$$;

-- 1. The result: the columns of 20261221420000, then semester and ects; the same definer.
SELECT is(
  pg_get_function_result('institution.student_enrollments()'::regprocedure),
  'TABLE(course_id uuid, course_name text, academic_year text, group_id uuid, group_name text, '
  || 'enrolled_at timestamp with time zone, semester text, ects numeric)',
  'the earlier columns in their order, then semester and ects'
);
SELECT is(
  (SELECT pg_get_userbyid(p.proowner) || ' ' || p.prosecdef::text || ' ' || p.provolatile::text || ' '
          || coalesce('search_path=""' = ANY (p.proconfig), false)::text
     FROM pg_proc p WHERE p.oid = 'institution.student_enrollments()'::regprocedure),
  'ductus_identity true s true',
  'still a stable definer of the identity role with an empty search_path'
);
SELECT ok(
  has_function_privilege('ductus_app', 'institution.student_enrollments()', 'EXECUTE')
  AND NOT has_function_privilege('ductus_test_stranger', 'institution.student_enrollments()', 'EXECUTE'),
  'only the web role executes it, not PUBLIC'
);
SELECT ok(
  NOT has_table_privilege('ductus_app', 'institution.course_profile', 'SELECT'),
  'the web role still has no privilege on the profile table'
);

-- 2. No profile: null, never a default.
SELECT is(pg_temp.listed('ana'), 'k1 null null', 'Ana reads K1 without a profile: semester and ECTS null');

-- 3. Profiles of K1, of K2 (which Ana is no student of) and of K3 (fak-b).
INSERT INTO institution.course_profile (institution_id, course_id, ects, semester)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 16.5, 'full_year'),
       (pg_temp.id('fak_a'), pg_temp.id('k2'), 5, 'winter'),
       (pg_temp.id('fak_b'), pg_temp.id('k3'), 6, 'summer');

SELECT is(pg_temp.listed(v.actor), v.seen, v.actor || ' ' || v.what)
FROM (VALUES
  (1, 'ana', 'k1 full_year 16.5', 'reads K1 with its profile, and not K2 although it has one'),
  (2, 'dora', 'k1 full_year 16.5', 'reads the same K1'),
  (3, 'tomo', 'k3 summer 6.0', 'of fak-b reads K3 with its profile, nothing of fak-a'),
  (4, 'marko', '-', 'teaches K2 and is no student: reads nothing, its profile neither'),
  (5, 'vesna', '-', 'teaches K1 and is no student: reads nothing'),
  (6, 'boris', '-', 'in no course reads an empty list')
) AS v (n, actor, seen, what)
ORDER BY v.n;
SELECT is(pg_temp.listed('anon'), 'ZD401: not authenticated', 'without a session the read is refused');

-- 4. The same values as the course page gives the same student.
SELECT is(
  pg_temp.ask('ana', $q$ SELECT p.semester || ' ' || p.ects FROM institution.course_page({k1}) p $q$),
  'full_year 16.5',
  'institution.course_page answers Ana the same semester and ECTS of K1'
);

-- 5. A profile that states only one of them: the other is null.
UPDATE institution.course_profile SET semester = NULL WHERE course_id = pg_temp.id('k1');
SELECT is(pg_temp.listed('ana'), 'k1 null 16.5', 'a profile without a semester: semester null');
UPDATE institution.course_profile SET semester = 'winter', ects = NULL WHERE course_id = pg_temp.id('k1');
SELECT is(pg_temp.listed('ana'), 'k1 winter null', 'a profile without ECTS: ECTS null');

-- 6. A closed membership still hides the course, its profile too.
SELECT is(pg_temp.ask('vesna', 'SELECT institution.remove_student({k1}, {dora})::text'), 'true',
          'Vesna removes Dora from K1');
SELECT is(pg_temp.listed('dora'), '-', 'Dora, removed from K1, reads nothing of it');

SELECT * FROM finish();
ROLLBACK;
