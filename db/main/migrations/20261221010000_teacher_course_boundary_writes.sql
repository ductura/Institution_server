-- migrate:up
-- F4S-PRISTUP (C-23; the historical boundary of 20261113090000): the course
-- teacher's writes and reads of one student's work follow the same boundary
-- as reading the work. A teacher of the course reaches the work of a student
-- only if it was not started before her open teacher membership began
-- (institution.actor_course_work), or through a seminar group of hers
-- (institution.actor_group_work), exactly as collaboration.actor_role. Five
-- definer functions of ductus_identity checked only institution.work_relation:
--
--   app.work_return_context                 the bridge of the return for
--                                           revision (20261213100600) and of
--                                           its due date (20261220340000)
--   institution.grant_late_submission_exception, late_submission_exceptions
--                                           (20261219290000)
--   institution.extend_assignment_deadline, deadline_extensions
--                                           (20261121106000)
--
-- Each one now also asks for the boundary. A teacher outside it reads the
-- same answer as somebody with no part in the work: not_found from the
-- bridge, ZD403 from a write, and no row in a list. An extension for the
-- whole assignment (p_student_id null) is a decision on the assignment, not
-- on one work, and keeps its check. A mentorship assignment and a work not
-- yet started are not narrowed (actor_course_work is true for them).
--
-- Only a narrowing: the boundary is asked in addition to the old check, so
-- nobody gains anything. Today the only teacher row of a course is its
-- creator's, written before any work on it, so no answer changes in
-- production. Same signatures, owners and grants; no table, policy or grant
-- to ductus_app is added. institution.work_teachers (20261220450000) already
-- applies the boundary itself and is not changed.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261213100600, with the boundary on the teacher branch.
CREATE OR REPLACE FUNCTION app.work_return_context(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (relation text, student_is_student boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
           WHEN institution.work_relation(c.user_id, a.id) = 'teacher'
                AND (institution.actor_course_work(a.id, p_student_id)
                     OR institution.actor_group_work(a.id, p_student_id)) THEN 'teacher'
           WHEN c.user_id = p_student_id THEN 'owner'
         END,
         institution.work_relation(p_student_id, a.id) = 'student'
    FROM institution.assignment a
    JOIN app.current_actor() c ON a.institution_id = c.institution_id
   WHERE a.id = p_assignment_id
$$;

-- As 20261219290000, with the boundary for the named student.
CREATE OR REPLACE FUNCTION institution.grant_late_submission_exception(p_assignment_id uuid, p_student_id uuid,
                                                                       p_until_at timestamptz, p_reason_id text)
RETURNS TABLE (id uuid, student_id uuid, until_at timestamptz, reason_id text, created_by uuid,
               created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_floor timestamptz;
  v_latest timestamptz;
  v_id uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR p_student_id IS NULL OR p_until_at IS NULL
     OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR NOT isfinite(p_until_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher'
     OR institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student'
     OR NOT (institution.actor_course_work(p_assignment_id, p_student_id)
             OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_floor := greatest(statement_timestamp(), institution.effective_due_at(p_assignment_id, p_student_id));
  SELECT max(e.until_at) INTO v_latest FROM institution.late_submission_exception e
   WHERE e.assignment_id = p_assignment_id AND e.student_id = p_student_id AND e.institution_id = v_institution;
  IF p_until_at <= greatest(v_floor, v_latest) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.late_submission_exception AS e
    (institution_id, assignment_id, student_id, until_at, reason_id, created_by)
  VALUES (v_institution, p_assignment_id, p_student_id, p_until_at, p_reason_id, v_user)
  RETURNING e.id, e.created_at INTO v_id, v_created;
  INSERT INTO audit.late_submission_exception_event
    (institution_id, assignment_id, student_id, exception_id, action, actor_id, occurred_at)
  VALUES (v_institution, p_assignment_id, p_student_id, v_id, 'granted', v_user, v_created);
  RETURN QUERY SELECT v_id, p_student_id, p_until_at, p_reason_id, v_user, v_created;
END
$$;

-- As 20261219290000; a row of a student outside the boundary is left out.
CREATE OR REPLACE FUNCTION institution.late_submission_exceptions(p_assignment_id uuid)
RETURNS TABLE (id uuid, student_id uuid, until_at timestamptz, reason_id text, created_by uuid,
               created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT e.id, e.student_id, e.until_at, CASE WHEN e.created_by = v_user THEN e.reason_id END,
           e.created_by, e.created_at
      FROM institution.late_submission_exception e
     WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
       AND (institution.actor_course_work(p_assignment_id, e.student_id)
            OR institution.actor_group_work(p_assignment_id, e.student_id))
     ORDER BY e.seq;
END
$$;

-- As 20261121106000, with the boundary when one student is named.
CREATE OR REPLACE FUNCTION institution.extend_assignment_deadline(p_assignment_id uuid, p_student_id uuid,
                                                                  p_due_at timestamptz, p_reason_id text)
RETURNS TABLE (id uuid, student_id uuid, previous_due_at timestamptz, due_at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz, earlier_submissions boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_previous timestamptz;
  v_earlier boolean;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_due_at IS NULL OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement', 'all'), false)
     OR (p_reason_id = 'all' AND p_student_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher'
     OR (p_student_id IS NOT NULL
         AND (institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student'
              OR NOT (institution.actor_course_work(p_assignment_id, p_student_id)
                      OR institution.actor_group_work(p_assignment_id, p_student_id)))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_previous := institution.effective_due_at(p_assignment_id, p_student_id);
  IF v_previous IS NULL OR p_due_at <= v_previous THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT m.user_id FROM institution.course_member m
              JOIN institution.assignment a ON a.course_id = m.course_id AND a.institution_id = m.institution_id
             WHERE a.id = p_assignment_id AND m.role = 'student'
            UNION
            SELECT t.student_id FROM institution.mentorship t
              JOIN institution.assignment a ON a.mentorship_id = t.id AND a.institution_id = t.institution_id
             WHERE a.id = p_assignment_id) s (user_id)
     WHERE (p_student_id IS NULL OR s.user_id = p_student_id)
       AND (SELECT x.state FROM app.submission_state_of(p_assignment_id, s.user_id) x) IS DISTINCT FROM 'none'
  ) INTO v_earlier;
  RETURN QUERY
    INSERT INTO institution.deadline_extension AS e
      (institution_id, assignment_id, student_id, previous_due_at, due_at, reason_id, created_by)
    VALUES (v_institution, p_assignment_id, p_student_id, v_previous, p_due_at, p_reason_id, v_user)
    RETURNING e.id, e.student_id, e.previous_due_at, e.due_at, e.reason_id, e.created_by, e.created_at,
              coalesce(v_earlier, false);
END
$$;

-- As 20261121106000; an extension for one student outside the boundary is
-- left out, one for the whole assignment stays.
CREATE OR REPLACE FUNCTION institution.deadline_extensions(p_assignment_id uuid)
RETURNS TABLE (id uuid, student_id uuid, previous_due_at timestamptz, due_at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT e.id, e.student_id, e.previous_due_at, e.due_at,
           CASE WHEN e.created_by = v_user THEN e.reason_id END, e.created_by, e.created_at
      FROM institution.deadline_extension e
     WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
       AND (e.student_id IS NULL
            OR institution.actor_course_work(p_assignment_id, e.student_id)
            OR institution.actor_group_work(p_assignment_id, e.student_id))
     ORDER BY e.seq;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;

-- migrate:down
-- Forward only: going down would open the boundary again. Staging and
-- production only go forward (docs/BACKEND.md §6); a local database is made
-- again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'F4S-PRISTUP (20261221010000) does not go down; recreate the local database';
END
$$;
