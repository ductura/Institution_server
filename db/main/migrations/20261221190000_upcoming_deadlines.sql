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
--   review      an assignment of a course the caller teaches with works that
--               wait for the caller's review: live submissions of students the
--               caller may read (exactly those of app.assignment_submissions,
--               the teacher's overview) whose submitted revision the caller
--               has not marked reviewed (N-05, collaboration.work_review by
--               collaboration.mark_work_reviewed: a mark at that revision or a
--               later one). pending_count is how many. The model has no
--               deadline of a review (teacher.assignment-follow-up says so), so
--               the deadline is the assignment's own (current version).
--
-- Order: deadlines from the start of today on first, nearest first; then the
-- past deadlines of review rows, latest first, so an old assignment whose works
-- still wait never pushes a coming deadline out of the list. Ties by
-- assignment id, then kind. A person who is a student in one course and a
-- teacher in another gets both kinds in one list. Another institution,
-- someone else's course or someone else's work yields nothing. A limit outside
-- 1..5 is refused (22023).
--
-- Cost: the review candidates (the assignments of the caller's courses, no
-- function call) are taken in that order and counted one by one until p_limit
-- of them have a work waiting; the rest are never counted. Two indexes: a
-- teacher's open seminar group places by user, and a teacher's review marks by
-- teacher, assignment and student (the primary key of work_review is by
-- document).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE INDEX seminar_group_teacher_user_open_idx
  ON institution.seminar_group_teacher (user_id) WHERE valid_to IS NULL;
CREATE INDEX work_review_teacher_idx
  ON collaboration.work_review (teacher_id, assignment_id, owner_id);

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
  v_review uuid[] := '{}';
  v_pending integer[] := '{}';
  v_candidate record;
  v_count integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5 THEN
    RAISE EXCEPTION 'limit must be between 1 and 5' USING ERRCODE = '22023';
  END IF;
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_today := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');

  -- Review rows: the candidates in the order of the answer, counted until
  -- p_limit of them have a work waiting.
  FOR v_candidate IN
    SELECT a.id AS c_id, v.due_at AS c_due
      FROM (SELECT tm.course_id AS t_course
              FROM institution.course_member tm
             WHERE tm.user_id = v_user AND tm.institution_id = v_institution
               AND tm.role = 'teacher' AND tm.member_to IS NULL
            UNION
            SELECT gt.course_id
              FROM institution.seminar_group_teacher gt
             WHERE gt.user_id = v_user AND gt.institution_id = v_institution AND gt.valid_to IS NULL) t
      JOIN institution.assignment a ON a.course_id = t.t_course AND a.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     ORDER BY v.due_at < v_today, CASE WHEN v.due_at >= v_today THEN v.due_at END, v.due_at DESC, a.id
  LOOP
    SELECT count(*)::integer INTO v_count
      FROM app.assignment_submissions(v_candidate.c_id) s
     WHERE s.submitted
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.work_review w
          WHERE w.teacher_id = v_user AND w.assignment_id = v_candidate.c_id
            AND w.owner_id = s.student_id AND w.institution_id = v_institution
            AND w.reviewed_revision >= s.revision);
    IF v_count > 0 THEN
      v_review := v_review || v_candidate.c_id;
      v_pending := v_pending || v_count;
      EXIT WHEN pg_catalog.cardinality(v_review) >= p_limit;
    END IF;
  END LOOP;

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
  ), teacher_pending AS (
    SELECT 'review'::text AS u_kind, a.id AS u_id, c.id AS u_course, c.name AS u_course_name,
           v.title AS u_title, v.due_at AS u_due, false AS u_extended, r.n AS u_pending
      FROM unnest(v_review, v_pending) AS r (id, n)
      JOIN institution.assignment a ON a.id = r.id AND a.institution_id = v_institution
      JOIN institution.course c ON c.id = a.course_id AND c.institution_id = v_institution
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  )
  SELECT u.u_kind, u.u_id, u.u_course, u.u_course_name, u.u_title, u.u_due, u.u_extended, u.u_pending
    FROM (SELECT * FROM student_open UNION ALL SELECT * FROM teacher_pending) u
   ORDER BY u.u_due < v_today, CASE WHEN u.u_due >= v_today THEN u.u_due END, u.u_due DESC,
            u.u_id, u.u_kind
   LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION institution.upcoming_deadlines(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.upcoming_deadlines(integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.upcoming_deadlines(integer);
DROP INDEX institution.seminar_group_teacher_user_open_idx;
DROP INDEX collaboration.work_review_teacher_idx;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;
