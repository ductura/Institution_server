-- migrate:up
-- ARH-S8e: a decision of a teacher is answered from the relation as it is when
-- it is written. These six ask for the relation again after their last wait and
-- hold the caller's role and membership (or mentorship) until the end:
--
--   app.approve_work_milestone, app.request_work_milestone_revision
--   institution.extend_assignment_deadline
--   institution.grant_late_submission_exception
--   institution.decide_deadline_request
--   institution.grant_team_deadline
--
-- The order of the locks is the request, the assignment or the milestone, the
-- caller's role, the caller's membership (or mentorship) and the student's, the
-- last ones FOR SHARE, as in collaboration.work_grade_teacher: no lock of the
-- assignment is asked for while the caller's rows are held. The work is read in
-- a statement after those locks, so it sees what they waited for. A caller out
-- of the relation gets the answer of a call made after it ended: ZD404 for a
-- milestone, ZD403 for a deadline. Same signatures, owners and grants as before.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261221200000.
CREATE OR REPLACE FUNCTION app.approve_work_milestone(p_document_id text, p_milestone_id uuid, p_message text)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_progress institution.work_milestone_progress;
  v_submitted boolean;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'teacher'
     OR NOT (v_ctx.o_mentor
             OR coalesce(institution.actor_assignment_role(v_ctx.o_assignment_id) = 'teacher'
                         AND institution.actor_course_work(v_ctx.o_assignment_id,
                               (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)),
                         false)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_message IS NOT NULL AND (NOT collaboration.is_comment_body(p_message) OR char_length(p_message) > 1000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_progress FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  v_submitted := FOUND AND v_progress.state = 'submitted';
  -- After the waits: the caller's rows, held until the change is written, then the work.
  IF NOT institution.lock_assignment_teacher(v_ctx.o_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT institution.actor_course_work(v_ctx.o_assignment_id,
              (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT v_submitted THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.work_milestone_progress p
     SET state = 'approved', approved_at = v_at, approval_message = p_message
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, note, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'approved', v_ctx.o_user_id,
          v_progress.submitted_revision, p_message, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

-- As 20261221200000.
CREATE OR REPLACE FUNCTION app.request_work_milestone_revision(
  p_document_id text, p_milestone_id uuid, p_comment text, p_revision_due_at timestamptz
)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_progress institution.work_milestone_progress;
  v_submitted boolean;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'teacher'
     OR NOT (v_ctx.o_mentor
             OR coalesce(institution.actor_assignment_role(v_ctx.o_assignment_id) = 'teacher'
                         AND institution.actor_course_work(v_ctx.o_assignment_id,
                               (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)),
                         false)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_comment IS NULL OR NOT collaboration.is_comment_body(p_comment)
     OR (p_revision_due_at IS NOT NULL AND (p_revision_due_at < '0001-01-01T00:00:00Z'
                                            OR p_revision_due_at >= '10000-01-01T00:00:00Z')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_progress FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  v_submitted := FOUND AND v_progress.state = 'submitted';
  -- After the waits: the caller's rows, held until the change is written, then the work.
  IF NOT institution.lock_assignment_teacher(v_ctx.o_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT institution.actor_course_work(v_ctx.o_assignment_id,
              (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT v_submitted THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.work_milestone_progress p
     SET state = 'revision_requested', revision_comment = p_comment,
         revision_due_at = p_revision_due_at, revision_requested_at = v_at
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, note, due_at, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'revision_requested', v_ctx.o_user_id,
          v_progress.submitted_revision, p_comment, p_revision_due_at, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

-- As 20261221010000.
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
  -- After the wait: the caller's rows, held until the row is written, then the work.
  IF NOT institution.lock_assignment_teacher(p_assignment_id)
     OR (p_student_id IS NOT NULL
         AND NOT institution.lock_assignment_student(p_assignment_id, p_student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_student_id IS NOT NULL
     AND NOT (institution.actor_course_work(p_assignment_id, p_student_id)
              OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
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

-- As 20261221010000.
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
  -- After the wait: the caller's rows, held until the row is written, then the work.
  IF NOT institution.lock_assignment_teacher(p_assignment_id)
     OR NOT institution.lock_assignment_student(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT (institution.actor_course_work(p_assignment_id, p_student_id)
          OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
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

-- As 20261221860000.
CREATE OR REPLACE FUNCTION institution.decide_deadline_request(p_assignment_id uuid, p_request_id uuid, p_decision text,
                                                    p_reason_id text, p_response text)
RETURNS TABLE (id uuid, student_id uuid, kind text, proposed_at timestamptz, reason text, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, record_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_response text := nullif(btrim(p_response, E' \t\n\r'), '');
  v_request institution.deadline_request;
  v_record uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.* INTO v_request FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The assignment next, as an approval locks it for the extension or the exception.
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  -- After the waits: the caller's rows, held until the decision is written, then the work.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT (institution.actor_course_work(p_assignment_id, v_request.student_id)
          OR institution.actor_group_work(p_assignment_id, v_request.student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(p_decision IN ('approve', 'decline'), false)
     OR (p_decision = 'approve' AND NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false))
     OR (p_decision = 'decline' AND p_reason_id IS NOT NULL)
     OR char_length(v_response) > 500 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_request.state <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_decision = 'approve' AND v_request.kind = 'extension' THEN
    SELECT e.id INTO v_record FROM institution.extend_assignment_deadline(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  ELSIF p_decision = 'approve' THEN
    SELECT e.id INTO v_record FROM institution.grant_late_submission_exception(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  END IF;
  UPDATE institution.deadline_request r
     SET state = CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'declined' END,
         response = v_response, decided_by = v_user, decided_at = statement_timestamp(),
         extension_id = CASE WHEN v_request.kind = 'extension' THEN v_record END,
         exception_id = CASE WHEN v_request.kind = 'late_exception' THEN v_record END
   WHERE r.id = p_request_id;
  RETURN QUERY
    SELECT r.id, r.student_id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, coalesce(r.extension_id, r.exception_id)
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

-- As 20261224060000.
CREATE OR REPLACE FUNCTION institution.grant_team_deadline(p_assignment_id uuid, p_team_id uuid, p_kind text,
                                                p_at timestamptz, p_reason_id text)
RETURNS TABLE (id uuid, team_id uuid, kind text, previous_at timestamptz, at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_due timestamptz;
  v_floor timestamptz;
  v_id uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR p_at IS NULL
     OR NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR NOT isfinite(p_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher'
     OR NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
                     WHERE m.team_id = p_team_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- After the wait: the caller's rows, held until the row is written, then the works of the team.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
                     WHERE m.team_id = p_team_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_due := institution.team_due_at(p_assignment_id, p_team_id);
  IF p_kind = 'extension' THEN
    v_floor := v_due;
  ELSE
    SELECT greatest(statement_timestamp(), v_due, max(g.at)) INTO v_floor
      FROM institution.team_deadline_grant g
     WHERE g.assignment_id = p_assignment_id AND g.team_id = p_team_id
       AND g.institution_id = v_institution AND g.kind = 'late_exception';
  END IF;
  IF v_floor IS NULL OR p_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.team_deadline_grant AS g
    (institution_id, assignment_id, team_id, kind, previous_at, at, reason_id, created_by)
  VALUES (v_institution, p_assignment_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END,
          p_at, p_reason_id, v_user)
  RETURNING g.id, g.created_at INTO v_id, v_created;
  RETURN QUERY SELECT v_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END, p_at, p_reason_id,
                      v_user, v_created;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The bodies named above.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.approve_work_milestone(p_document_id text, p_milestone_id uuid, p_message text)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_progress institution.work_milestone_progress;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'teacher'
     OR NOT (v_ctx.o_mentor
             OR coalesce(institution.actor_assignment_role(v_ctx.o_assignment_id) = 'teacher'
                         AND institution.actor_course_work(v_ctx.o_assignment_id,
                               (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)),
                         false)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_message IS NOT NULL AND (NOT collaboration.is_comment_body(p_message) OR char_length(p_message) > 1000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_progress FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  IF NOT FOUND OR v_progress.state <> 'submitted' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.work_milestone_progress p
     SET state = 'approved', approved_at = v_at, approval_message = p_message
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, note, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'approved', v_ctx.o_user_id,
          v_progress.submitted_revision, p_message, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

CREATE OR REPLACE FUNCTION app.request_work_milestone_revision(
  p_document_id text, p_milestone_id uuid, p_comment text, p_revision_due_at timestamptz
)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_progress institution.work_milestone_progress;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'teacher'
     OR NOT (v_ctx.o_mentor
             OR coalesce(institution.actor_assignment_role(v_ctx.o_assignment_id) = 'teacher'
                         AND institution.actor_course_work(v_ctx.o_assignment_id,
                               (SELECT s.principal_id FROM collaboration.document_scope(p_document_id) s)),
                         false)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_comment IS NULL OR NOT collaboration.is_comment_body(p_comment)
     OR (p_revision_due_at IS NOT NULL AND (p_revision_due_at < '0001-01-01T00:00:00Z'
                                            OR p_revision_due_at >= '10000-01-01T00:00:00Z')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_progress FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  IF NOT FOUND OR v_progress.state <> 'submitted' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.work_milestone_progress p
     SET state = 'revision_requested', revision_comment = p_comment,
         revision_due_at = p_revision_due_at, revision_requested_at = v_at
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, note, due_at, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'revision_requested', v_ctx.o_user_id,
          v_progress.submitted_revision, p_comment, p_revision_due_at, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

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

CREATE OR REPLACE FUNCTION institution.decide_deadline_request(p_assignment_id uuid, p_request_id uuid, p_decision text,
                                                    p_reason_id text, p_response text)
RETURNS TABLE (id uuid, student_id uuid, kind text, proposed_at timestamptz, reason text, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, record_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_response text := nullif(btrim(p_response, E' \t\n\r'), '');
  v_request institution.deadline_request;
  v_record uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.* INTO v_request FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id
     FOR UPDATE;
  IF NOT FOUND OR NOT (institution.actor_course_work(p_assignment_id, v_request.student_id)
                       OR institution.actor_group_work(p_assignment_id, v_request.student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(p_decision IN ('approve', 'decline'), false)
     OR (p_decision = 'approve' AND NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false))
     OR (p_decision = 'decline' AND p_reason_id IS NOT NULL)
     OR char_length(v_response) > 500 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_request.state <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_decision = 'approve' AND v_request.kind = 'extension' THEN
    SELECT e.id INTO v_record FROM institution.extend_assignment_deadline(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  ELSIF p_decision = 'approve' THEN
    SELECT e.id INTO v_record FROM institution.grant_late_submission_exception(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  END IF;
  UPDATE institution.deadline_request r
     SET state = CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'declined' END,
         response = v_response, decided_by = v_user, decided_at = statement_timestamp(),
         extension_id = CASE WHEN v_request.kind = 'extension' THEN v_record END,
         exception_id = CASE WHEN v_request.kind = 'late_exception' THEN v_record END
   WHERE r.id = p_request_id;
  RETURN QUERY
    SELECT r.id, r.student_id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, coalesce(r.extension_id, r.exception_id)
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

CREATE OR REPLACE FUNCTION institution.grant_team_deadline(p_assignment_id uuid, p_team_id uuid, p_kind text,
                                                p_at timestamptz, p_reason_id text)
RETURNS TABLE (id uuid, team_id uuid, kind text, previous_at timestamptz, at timestamptz, reason_id text,
               created_by uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_due timestamptz;
  v_floor timestamptz;
  v_id uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR p_at IS NULL
     OR NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR NOT isfinite(p_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher'
     OR NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
                     WHERE m.team_id = p_team_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id AND a.institution_id = v_institution
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_due := institution.team_due_at(p_assignment_id, p_team_id);
  IF p_kind = 'extension' THEN
    v_floor := v_due;
  ELSE
    SELECT greatest(statement_timestamp(), v_due, max(g.at)) INTO v_floor
      FROM institution.team_deadline_grant g
     WHERE g.assignment_id = p_assignment_id AND g.team_id = p_team_id
       AND g.institution_id = v_institution AND g.kind = 'late_exception';
  END IF;
  IF v_floor IS NULL OR p_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.team_deadline_grant AS g
    (institution_id, assignment_id, team_id, kind, previous_at, at, reason_id, created_by)
  VALUES (v_institution, p_assignment_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END,
          p_at, p_reason_id, v_user)
  RETURNING g.id, g.created_at INTO v_id, v_created;
  RETURN QUERY SELECT v_id, p_team_id, p_kind, CASE WHEN p_kind = 'extension' THEN v_due END, p_at, p_reason_id,
                      v_user, v_created;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
