-- migrate:up
-- FUN-ETAPE-PREDAJA-BAZA (etape-kolegija-predaja-odobrenje-baza; Daniel 29. 11., FUN2-P1):
-- the milestones of a course assignment are submitted and reviewed, as those of a
-- mentorship.
--
-- Until now (20261213100000, 20261221140000) a milestone of a course assignment was a
-- deadline only: app.submit_work_milestone refused it (ZD409) and only the mentor
-- (o_mentor) could ask for a revision or approve (ZD403 for the teacher of a course).
-- Daniel decided otherwise. The workflow and its tables stay as they are:
--
--   not_submitted -> submitted -> revision_requested -> approved
--                         ^------------------'
--
-- Who may (C-23, from the relation, never from the role alone):
--   submit            the student owner of the work, now on a course assignment too
--   request-revision  the mentor of the work, as before, or the teacher of the course of
--                     the assignment (institution.actor_assignment_role = 'teacher') who
--                     reaches the work through the course (institution.actor_course_work,
--                     the boundary of collaboration.actor_role); a comment is required
--   approve           the same
-- Nobody else with a part in the work writes a transition (ZD403): a teacher who reaches it
-- only through a seminar group, a student, a teacher of a mentorship who is no mentor. A
-- person without any part in the work still reads as ZD404 (work_milestone_context), as in
-- SRV-1520. The mentorship rules are unchanged; delete, rename and the list of a course
-- assignment (app.replace_assignment_milestones) are unchanged.
--
-- The three functions keep their signatures, owner and grants (CREATE OR REPLACE). No
-- table, policy or grant is added. Errors carry no input: ZD401 no session, ZD403 not
-- allowed, ZD404 not there or no part in the work, ZD409 wrong state, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261221140000, without its refusal of a milestone of an assignment without a
-- mentorship: the student owner submits a course milestone too.
CREATE OR REPLACE FUNCTION app.submit_work_milestone(p_document_id text, p_milestone_id uuid)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_state text;
  v_revision bigint;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  v_revision := collaboration.document_import_revision(p_document_id);
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT p.state INTO v_state FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  IF v_state IN ('submitted', 'approved') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_milestone_progress
    (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'submitted', v_revision, v_at)
  ON CONFLICT (milestone_id, institution_id, document_id) DO UPDATE
    SET state = 'submitted', submitted_revision = EXCLUDED.submitted_revision,
        submitted_at = EXCLUDED.submitted_at, revision_comment = NULL, revision_due_at = NULL,
        revision_requested_at = NULL;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'submitted', v_ctx.o_user_id, v_revision, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

-- As 20261213100000; the reviewer is the mentor, or the teacher of the course of a course
-- assignment who reaches the work through the course.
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

-- As 20261213100000, with the same reviewer as app.request_work_milestone_revision.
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

-- The grants of 20261213100000, restated: CREATE OR REPLACE keeps them.
REVOKE ALL ON FUNCTION app.submit_work_milestone(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.request_work_milestone_revision(text, uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.approve_work_milestone(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_work_milestone(text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.request_work_milestone_revision(text, uuid, text, timestamptz) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.approve_work_milestone(text, uuid, text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- The body of 20261221140000: a course milestone is a deadline only.
CREATE OR REPLACE FUNCTION app.submit_work_milestone(p_document_id text, p_milestone_id uuid)
RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_state text;
  v_revision bigint;
  v_at timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = v_ctx.o_institution_id
     AND m.assignment_id = v_ctx.o_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT v_ctx.o_mentor THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  v_revision := collaboration.document_import_revision(p_document_id);
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT p.state INTO v_state FROM institution.work_milestone_progress p
   WHERE p.milestone_id = p_milestone_id AND p.institution_id = v_ctx.o_institution_id
     AND p.document_id = p_document_id
     FOR UPDATE;
  IF v_state IN ('submitted', 'approved') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_milestone_progress
    (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'submitted', v_revision, v_at)
  ON CONFLICT (milestone_id, institution_id, document_id) DO UPDATE
    SET state = 'submitted', submitted_revision = EXCLUDED.submitted_revision,
        submitted_at = EXCLUDED.submitted_at, revision_comment = NULL, revision_due_at = NULL,
        revision_requested_at = NULL;
  INSERT INTO institution.work_milestone_event
    (institution_id, document_id, milestone_id, kind, actor_id, revision, occurred_at)
  VALUES (v_ctx.o_institution_id, p_document_id, p_milestone_id, 'submitted', v_ctx.o_user_id, v_revision, v_at);
  RETURN QUERY SELECT * FROM app.read_work_milestone_states(p_document_id) r WHERE r.id = p_milestone_id;
END
$$;

-- The body of 20261213100000: the mentor only.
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
  IF v_ctx.o_role <> 'teacher' OR NOT v_ctx.o_mentor THEN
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

-- The body of 20261213100000: the mentor only.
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
  IF v_ctx.o_role <> 'teacher' OR NOT v_ctx.o_mentor THEN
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
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
