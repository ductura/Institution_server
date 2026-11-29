-- migrate:up
-- FUN-PLANER-BAZA (meduroci-zadatka-baza): the teacher of a course sets the milestones
-- (interim deadlines) of a course assignment.
--
-- SRV-1103 tied institution.work_milestone to an assignment, but its rows were written only
-- by the template trigger of a mentorship assignment (SRV-1521) and by the mentor
-- (app.add_work_milestone), so a course assignment had no milestones and nobody could set
-- them. This step adds, for a course assignment only:
--
--   app.read_assignment_milestones(assignment)            the list, in order
--   app.replace_assignment_milestones(assignment, list)   replaces the whole list
--
-- Who may (C-23, from the relation, never from the role alone): the teacher of the course
-- of the assignment (institution.actor_assignment_role = 'teacher'). Anybody else, a
-- student of the course, a teacher of another course or of another institution, and the
-- mentor of a mentorship assignment (whose milestones stay with SRV-1520/SRV-1521) gets
-- the same ZD404 as for an assignment that does not exist.
--
-- The list: at most 20 objects {id?, title, description?, dueAt}. The position is the
-- order in the array. An id names a milestone of this assignment that is kept (else ZD422);
-- an object without an id is a new milestone; a milestone of the assignment missing from
-- the list is removed, with its deadlines per work (work_milestone_deadline). A milestone
-- that some work ever submitted or has a state for (work_milestone_progress or
-- work_milestone_event) is not removed (ZD409). dueAt is non-decreasing and inside
-- [opens_at, due_at] of the current version of the assignment (ZD422). `submits` keeps its
-- default. The students read the result at once through app.read_work_milestones.
--
-- Until Daniel decides otherwise the milestones of a course assignment are deadlines only:
-- no mentor approves them, so app.submit_work_milestone refuses a milestone of an
-- assignment without a mentorship (ZD409). The mentorship flow is unchanged.
--
-- No new table; nothing goes to the evidence record, the process summary or the
-- submission. Errors carry no input: ZD401 no session, ZD404 not there or no part in it,
-- ZD409 conflict, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- ZD404 unless the caller teaches the course of this course assignment.
CREATE FUNCTION institution.require_course_assignment_teacher(p_assignment_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid;
BEGIN
  PERFORM institution.require_actor();
  SELECT a.institution_id INTO v_institution_id
    FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.mentorship_id IS NULL AND a.course_id IS NOT NULL;
  IF v_institution_id IS NULL
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_institution_id;
END
$$;

CREATE FUNCTION app.read_assignment_milestones(p_assignment_id uuid)
RETURNS TABLE (id uuid, "position" integer, title text, description text, due_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid;
BEGIN
  v_institution_id := institution.require_course_assignment_teacher(p_assignment_id);
  RETURN QUERY
    SELECT m.id, m.position, m.title, m.description, m.due_at
      FROM institution.work_milestone m
     WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
     ORDER BY m.position;
END
$$;

CREATE FUNCTION app.replace_assignment_milestones(p_assignment_id uuid, p_milestones jsonb)
RETURNS TABLE (id uuid, "position" integer, title text, description text, due_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid;
  v_opens_at timestamptz;
  v_closes_at timestamptz;
  v_item jsonb;
  v_ord integer;
  v_key text;
  v_due timestamptz;
  v_prev timestamptz;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_row record;
  v_park integer;
BEGIN
  v_institution_id := institution.require_course_assignment_teacher(p_assignment_id);
  -- One writer of the list of an assignment at a time. The row is locked first and the
  -- current version read by a second statement: after waiting for a new version to be
  -- published, a locking join would recheck the new current_version against the old
  -- version row and find nothing.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution_id
     FOR UPDATE;
  SELECT v.opens_at, v.due_at INTO v_opens_at, v_closes_at
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;

  IF p_milestones IS NULL OR pg_catalog.jsonb_typeof(p_milestones) <> 'array'
     OR pg_catalog.jsonb_array_length(p_milestones) > 20 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  FOR v_item, v_ord IN SELECT e, o::integer FROM pg_catalog.jsonb_array_elements(p_milestones) WITH ORDINALITY AS x(e, o) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    FOR v_key IN SELECT k FROM pg_catalog.jsonb_object_keys(v_item) k LOOP
      IF v_key NOT IN ('id', 'title', 'description', 'dueAt') THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
    END LOOP;
    IF pg_catalog.jsonb_typeof(v_item -> 'title') IS DISTINCT FROM 'string'
       OR NOT institution.is_milestone_title(v_item ->> 'title')
       OR (v_item ? 'description' AND (pg_catalog.jsonb_typeof(v_item -> 'description') <> 'string'
                                       OR pg_catalog.char_length(v_item ->> 'description') > 2000))
       OR pg_catalog.jsonb_typeof(v_item -> 'dueAt') IS DISTINCT FROM 'string'
       -- An instant with its offset only: no 'now', 'tomorrow' or local time.
       OR (v_item ->> 'dueAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    BEGIN
      v_due := (v_item ->> 'dueAt')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END;
    IF v_due < v_opens_at OR v_due > v_closes_at OR v_due < v_prev THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_prev := v_due;
    IF v_item ? 'id' THEN
      IF pg_catalog.jsonb_typeof(v_item -> 'id') <> 'string'
         OR (v_item ->> 'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
      v_id := (v_item ->> 'id')::uuid;
      IF v_id = ANY (v_ids) OR NOT EXISTS (
           SELECT 1 FROM institution.work_milestone m
            WHERE m.id = v_id AND m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id) THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
      v_ids := v_ids || v_id;
    END IF;
  END LOOP;

  -- The milestones of the assignment are locked before their state is checked and their
  -- deadlines removed, so app.set_work_milestone_due (FOR SHARE) and
  -- app.submit_work_milestone (FOR UPDATE) wait for this replacement.
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
   ORDER BY m.id
     FOR UPDATE;
  -- A milestone that a work submitted or has a state for stays.
  IF EXISTS (
       SELECT 1 FROM institution.work_milestone m
        WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
          AND m.id <> ALL (v_ids)
          AND (EXISTS (SELECT 1 FROM institution.work_milestone_progress p
                        WHERE p.milestone_id = m.id AND p.institution_id = m.institution_id)
               OR EXISTS (SELECT 1 FROM institution.work_milestone_event e
                           WHERE e.milestone_id = m.id AND e.institution_id = m.institution_id))) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  DELETE FROM institution.work_milestone_deadline d
   USING institution.work_milestone m
   WHERE d.milestone_id = m.id AND d.institution_id = m.institution_id
     AND m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
     AND m.id <> ALL (v_ids);
  DELETE FROM institution.work_milestone m
   WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
     AND m.id <> ALL (v_ids);

  -- The unique position is checked per row, so the kept milestones first move to free
  -- places above 20 (at most 20 of them stay, so 80 places are enough), then to their own.
  FOR v_row IN SELECT m.id FROM institution.work_milestone m
                WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id LOOP
    SELECT min(s) INTO v_park FROM pg_catalog.generate_series(21, 100) s
     WHERE NOT EXISTS (SELECT 1 FROM institution.work_milestone m
                        WHERE m.assignment_id = p_assignment_id AND m.position = s);
    UPDATE institution.work_milestone m SET position = v_park
     WHERE m.id = v_row.id AND m.institution_id = v_institution_id;
  END LOOP;
  FOR v_item, v_ord IN SELECT e, o::integer FROM pg_catalog.jsonb_array_elements(p_milestones) WITH ORDINALITY AS x(e, o) LOOP
    IF v_item ? 'id' THEN
      UPDATE institution.work_milestone m
         SET position = v_ord, title = v_item ->> 'title',
             description = coalesce(v_item ->> 'description', ''), due_at = (v_item ->> 'dueAt')::timestamptz
       WHERE m.id = (v_item ->> 'id')::uuid AND m.institution_id = v_institution_id;
    ELSE
      INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, description, due_at)
      VALUES (v_institution_id, p_assignment_id, v_ord, v_item ->> 'title',
              coalesce(v_item ->> 'description', ''), (v_item ->> 'dueAt')::timestamptz);
    END IF;
  END LOOP;

  RETURN QUERY
    SELECT m.id, m.position, m.title, m.description, m.due_at
      FROM institution.work_milestone m
     WHERE m.institution_id = v_institution_id AND m.assignment_id = p_assignment_id
     ORDER BY m.position;
END
$$;

-- As 20261213100000, and a milestone of an assignment without a mentorship is a
-- deadline only: nobody approves it, so it is not submitted (ZD409).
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

REVOKE ALL ON FUNCTION institution.require_course_assignment_teacher(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_assignment_milestones(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.replace_assignment_milestones(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_assignment_milestones(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.replace_assignment_milestones(uuid, jsonb) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- The body of 20261213100000.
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
DROP FUNCTION app.replace_assignment_milestones(uuid, jsonb);
DROP FUNCTION app.read_assignment_milestones(uuid);
DROP FUNCTION institution.require_course_assignment_teacher(uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
