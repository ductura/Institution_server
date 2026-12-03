-- migrate:up
-- SRV-STUDENT-KOLEGIJI (Ductus#2063): the courses a student is enrolled in,
-- for student.enrollments.list. institution.student_assignments() joins the
-- assignments, so a course enrolled with a code but without an assignment yet
-- appears in no list and the student cannot find it again. This sibling gives
-- every open student membership of the caller in the caller's institution:
-- the course, its academic year, when the membership began and the caller's
-- own open seminar group (at most one per course, seminar_group_member_open_idx).
--
-- No new right: it is the membership predicate of student_assignments() and
-- the group it already names to the same caller (its groups column). SECURITY
-- DEFINER only because ductus_app may not read a seminar group's name
-- (seminar_group_read); no other student, no teacher and no code is read.
-- Who asks comes only from the session (ZD401 without one); nothing is written.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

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
  -- ZD401 without a live session.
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

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_enrollments();
RESET ROLE;
