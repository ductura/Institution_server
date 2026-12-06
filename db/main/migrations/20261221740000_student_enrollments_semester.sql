-- migrate:up
-- KOL-SRV-UPISI-SEMESTAR (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija", variant b; for
-- KOL-WEB-SEMESTAR): the list "Moji kolegiji" groups the courses by semester and shows their ECTS,
-- so institution.student_enrollments() (20261221420000) now also answers the semester and the ECTS
-- of each course from institution.course_profile (KOL-SRV-MODEL, 20261221720000). A course without
-- a profile row, and a profile that does not state them, answer null; nothing is invented.
--
-- No new right. The rows are exactly those of 20261221420000: the same predicate (the caller's open
-- student memberships in the caller's institution), joins and order; the profile is a LEFT JOIN on
-- the course of each row already returned, so no course is added and none is left out. The caller
-- reads the same two fields of the same courses through institution.course_page (relation
-- 'student'). No table, policy or grant on a table changes.
--
-- A new result column changes the return type, which CREATE OR REPLACE cannot do, so the function
-- is dropped and created again (as 20261220890000 did) with the same body, the same owner,
-- LANGUAGE plpgsql STABLE SECURITY DEFINER with an empty search_path, the same grant (EXECUTE for
-- ductus_app, nothing for PUBLIC) and the new columns last.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-function
DROP FUNCTION institution.student_enrollments();
CREATE FUNCTION institution.student_enrollments()
RETURNS TABLE (
  course_id uuid,
  course_name text,
  academic_year text,
  group_id uuid,
  group_name text,
  enrolled_at timestamptz,
  semester text,
  ects numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT c.id, c.name, c.academic_year, g.id, g.name, m.member_from, p.semester, p.ects
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    LEFT JOIN institution.seminar_group_member s
      ON s.course_id = c.id AND s.user_id = v_user AND s.institution_id = v_institution
     AND s.valid_to IS NULL
    LEFT JOIN institution.seminar_group g
      ON g.id = s.group_id AND g.course_id = c.id AND g.institution_id = v_institution
    LEFT JOIN institution.course_profile p
      ON p.course_id = c.id AND p.institution_id = v_institution
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY c.name COLLATE "hr-x-icu", c.id;
END
$$;
REVOKE ALL ON FUNCTION institution.student_enrollments() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_enrollments() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- Back to the function of 20261221420000, without semester and ects.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-function
DROP FUNCTION institution.student_enrollments();
CREATE FUNCTION institution.student_enrollments()
RETURNS TABLE (
  course_id uuid,
  course_name text,
  academic_year text,
  group_id uuid,
  group_name text,
  enrolled_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT c.id, c.name, c.academic_year, g.id, g.name, m.member_from
    FROM institution.course_member m
    JOIN institution.course c
      ON c.id = m.course_id AND c.institution_id = v_institution
    LEFT JOIN institution.seminar_group_member s
      ON s.course_id = c.id AND s.user_id = v_user AND s.institution_id = v_institution
     AND s.valid_to IS NULL
    LEFT JOIN institution.seminar_group g
      ON g.id = s.group_id AND g.course_id = c.id AND g.institution_id = v_institution
   WHERE m.user_id = v_user AND m.institution_id = v_institution
     AND m.role = 'student' AND m.member_to IS NULL
   ORDER BY c.name COLLATE "hr-x-icu", c.id;
END
$$;
REVOKE ALL ON FUNCTION institution.student_enrollments() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_enrollments() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
