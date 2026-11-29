-- migrate:up
-- FUN-ROKOVI-LJUSKA-SRV (Ductus#2063; owner 29. 11. 2026., Design Studio
-- c.7262397949): the narrow rail of the shell shows the two or three nearest
-- deadlines on hover, on every page. institution.upcoming_deadlines(p_limit)
-- is that one cheap read: one statement, at most p_limit rows (1..5), nothing
-- written, who asks comes only from the session (institution.require_actor).
--
--   submission  an assignment where the caller is a student (an open
--               membership of its course, or an open mentorship with a
--               confirmed mentor, exactly as student_assignments and
--               student_mentored_assignments read them), with no live
--               submission (app.submission_state_of = 'none': never
--               submitted, withdrawn or returned for revision). The deadline
--               is the caller's effective one (institution.effective_due_at:
--               an extension when there is one, else the version's due_at);
--               only deadlines from the start of today (Europe/Zagreb) on.
--               extended says whether an extension moved it.
--   review      an assignment of a course the caller teaches with at least
--               one live submission of a student the caller may read; the
--               students and the submissions are exactly those of
--               app.assignment_submissions (the teacher's overview), so no
--               one counts a student the overview would not show. There is no
--               deadline of a review in the model (teacher.assignment-follow-up
--               says so), so the deadline is the assignment's own (current
--               version) and pending_count is the number of submitted works;
--               a past deadline is kept, since the works still wait.
--
-- Rows come by deadline, then assignment id, then kind; a person who is a
-- student in one course and a teacher in another gets both kinds in one list.
-- Another institution, someone else's course or someone else's work yields
-- nothing. A limit outside 1..5 is refused (22023).
--
-- An open seminar group place of a teacher is found by user: a partial index,
-- so the course lookup of the review branch does not read every group.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE INDEX seminar_group_teacher_user_open_idx
  ON institution.seminar_group_teacher (user_id) WHERE valid_to IS NULL;

CREATE FUNCTION institution.upcoming_deadlines(p_limit integer)
RETURNS TABLE (
  kind text,
  assignment_id uuid,
  course_id uuid,
  course_name text,
  title text,
  due_at timestamptz,
  extended boolean,
  pending_count integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_today timestamptz;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5 THEN
    RAISE EXCEPTION 'limit must be between 1 and 5' USING ERRCODE = '22023';
  END IF;
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_today := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
  RETURN QUERY
  WITH student_work AS (
    SELECT a.id AS w_id, c.id AS w_course, c.name AS w_course_name, v.title AS w_title,
           v.due_at AS w_version_due, institution.effective_due_at(a.id, v_user) AS w_due
      FROM institution.course_member m
      JOIN institution.course c ON c.id = m.course_id AND c.institution_id = v_institution
      JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE m.user_id = v_user AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL
    UNION ALL
    SELECT a.id, NULL::uuid, NULL::text, v.title, v.due_at, institution.effective_due_at(a.id, v_user)
      FROM institution.mentorship s
      JOIN institution.institution_role r
        ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
       AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
      JOIN institution.assignment a
        ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
  ), student_open AS (
    SELECT 'submission'::text AS u_kind, w.w_id AS u_id, w.w_course AS u_course,
           w.w_course_name AS u_course_name, w.w_title AS u_title, w.w_due AS u_due,
           w.w_due > w.w_version_due AS u_extended, NULL::integer AS u_pending
      FROM student_work w
     WHERE w.w_due >= v_today
       AND NOT EXISTS (
         SELECT 1 FROM app.submission_state_of(w.w_id, v_user) x WHERE x.state <> 'none')
     ORDER BY w.w_due, w.w_id
     LIMIT p_limit
  ), teacher_course AS (
    SELECT tm.course_id AS t_course
      FROM institution.course_member tm
     WHERE tm.user_id = v_user AND tm.institution_id = v_institution
       AND tm.role = 'teacher' AND tm.member_to IS NULL
    UNION
    SELECT gt.course_id
      FROM institution.seminar_group_teacher gt
     WHERE gt.user_id = v_user AND gt.institution_id = v_institution AND gt.valid_to IS NULL
  ), teacher_pending AS (
    SELECT 'review'::text AS u_kind, a.id AS u_id, c.id AS u_course, c.name AS u_course_name,
           v.title AS u_title, v.due_at AS u_due, false AS u_extended, p.n AS u_pending
      FROM teacher_course t
      JOIN institution.course c ON c.id = t.t_course AND c.institution_id = v_institution
      JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
      CROSS JOIN LATERAL (
        SELECT count(*)::integer AS n FROM app.assignment_submissions(a.id) s WHERE s.submitted) p
     WHERE p.n > 0
     ORDER BY v.due_at, a.id
     LIMIT p_limit
  )
  SELECT u.u_kind, u.u_id, u.u_course, u.u_course_name, u.u_title, u.u_due, u.u_extended, u.u_pending
    FROM (SELECT * FROM student_open UNION ALL SELECT * FROM teacher_pending) u
   ORDER BY u.u_due, u.u_id, u.u_kind
   LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION institution.upcoming_deadlines(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.upcoming_deadlines(integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.upcoming_deadlines(integer);
DROP INDEX institution.seminar_group_teacher_user_open_idx;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
