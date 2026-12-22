-- migrate:up
-- The shared request key (20261227290000) on six actions around a student's work, where a request
-- sent twice leaves a second entry in the record. Each function wraps the one without the key, which
-- stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper. Of the six only add_work_milestone raises
-- ZD409 itself, and its route declares a conflict.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, assistant, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.add_submission_note_with_key(p_assignment_id uuid, p_request_key uuid, p_text text)
RETURNS TABLE (id uuid, text text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'student.submission-notes.post';
  v_user uuid;
  v_institution uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'assignment', p_assignment_id, 'text', p_text));
  IF v_key.replayed THEN
    -- A relation that ended while this waited must not learn from the key.
    IF collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY SELECT n.id, n.text, n.created_at FROM app.submission_notes_of(p_assignment_id, v_user) n
                  WHERE n.id = v_key.outcome_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new FROM app.add_submission_note(p_assignment_id, p_text);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.id);
  RETURN QUERY SELECT v_new.id, v_new.text, v_new.created_at;
END
$$;

-- The right to a proof, as add_source_proof reads it.
CREATE FUNCTION institution.require_source_proof_author(p_assignment_id uuid, p_source_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student'
     OR NOT EXISTS (SELECT 1 FROM institution.work_source w
                     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id
                       AND w.student_id = v_user AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_user;
END
$$;

-- The same picture on another page is another proof, so only the key tells a repeat apart.
CREATE FUNCTION institution.add_source_proof_with_key(
  p_assignment_id uuid, p_request_key uuid, p_source_id uuid, p_page text, p_note text, p_image bytea
) RETURNS TABLE (id uuid, page text, note text, byte_size integer, sha256 text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'student.source-proofs.post';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  v_user := institution.require_source_proof_author(p_assignment_id, p_source_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'assignment', p_assignment_id, 'source', p_source_id, 'page', p_page, 'note', p_note,
    'image', pg_catalog.encode(pg_catalog.sha256(p_image), 'hex')));
  IF v_key.replayed THEN
    PERFORM institution.require_source_proof_author(p_assignment_id, p_source_id);
    RETURN QUERY SELECT s.id, s.page, s.note, s.byte_size, s.sha256, s.created_at
      FROM institution.source_proof s
     WHERE s.id = v_key.outcome_id AND s.assignment_id = p_assignment_id AND s.student_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM institution.add_source_proof(p_assignment_id, p_source_id, p_page, p_note, p_image);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.id);
  RETURN QUERY SELECT v_new.id, v_new.page, v_new.note, v_new.byte_size, v_new.sha256, v_new.created_at;
END
$$;

CREATE FUNCTION app.work_origin_record_with_key(
  p_document_id text, p_request_key uuid, p_kind text, p_characters integer
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.origin-changes.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_actor();
  PERFORM app.origin_work_access(p_document_id, true);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'kind', p_kind, 'characters', p_characters));
  IF v_key.replayed THEN
    PERFORM app.origin_work_access(p_document_id, true);
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.work_origin_record(p_document_id, p_kind, p_characters);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- The rhythm has no id of its own to hand out: the key holds the work when the rhythm was kept and
-- nothing when the course does not keep it. `recorded` is the first answer for a repeat as well;
-- `replayed` says that this call wrote nothing.
CREATE FUNCTION app.input_rhythm_record_with_key(p_document_id text, p_request_key uuid, p_gaps_ms integer[])
RETURNS TABLE (recorded boolean, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.input-rhythm.post';
  v_access record;
  v_key record;
  v_kept boolean;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'gaps', p_gaps_ms));
  IF v_key.replayed THEN
    PERFORM app.origin_work_access(p_document_id, true);
    RETURN QUERY SELECT v_key.outcome_id IS NOT NULL, true;
    RETURN;
  END IF;
  v_kept := app.input_rhythm_record(p_document_id, p_gaps_ms);
  PERFORM institution.record_request_key(c_action, p_request_key,
    CASE WHEN v_kept THEN v_access.assignment_id END);
  RETURN QUERY SELECT v_kept, false;
END
$$;

CREATE FUNCTION assistant.create_ai_transfer_with_key(
  p_document_id text, p_request_key uuid, p_response_id uuid, p_text text
) RETURNS TABLE (transfer_id uuid, record_sha256 text, record_text text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'work.ai-transfer.post';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  PERFORM collaboration.import_owner_scope(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'response', p_response_id, 'text', p_text));
  IF v_key.replayed THEN
    PERFORM collaboration.import_owner_scope(p_document_id);
    RETURN QUERY SELECT t.transfer_id, t.record_sha256, t.record_text
      FROM assistant.ai_transfer t
     WHERE t.transfer_id = v_key.outcome_id AND t.document_id = p_document_id AND t.student_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new FROM assistant.create_ai_transfer(p_document_id, p_response_id, p_text);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.transfer_id);
  RETURN QUERY SELECT v_new.transfer_id, v_new.record_sha256, v_new.record_text;
END
$$;

-- The answer is the whole plan, so a repeat answers with the plan as it now is. The key holds the
-- milestone it added: the last one, since the plan is locked until the end of the transaction.
CREATE FUNCTION app.add_work_milestone_with_key(
  p_document_id text, p_request_key uuid, p_title text, p_due_at timestamptz, p_submits text
) RETURNS TABLE (id uuid, "position" integer, title text, due_at timestamptz, submits text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'work.milestone-plan.add.post';
  v_ctx record;
  v_key record;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
  IF v_ctx.o_role <> 'teacher' OR NOT v_ctx.o_mentor THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'title', p_title, 'due', extract(epoch FROM p_due_at), 'submits', p_submits));
  IF v_key.replayed THEN
    SELECT * INTO v_ctx FROM institution.work_milestone_context(p_document_id);
    IF v_ctx.o_role <> 'teacher' OR NOT v_ctx.o_mentor THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY SELECT * FROM app.read_work_milestone_plan(p_document_id);
    RETURN;
  END IF;
  PERFORM app.add_work_milestone(p_document_id, p_title, p_due_at, p_submits);
  PERFORM institution.record_request_key(c_action, p_request_key, (
    SELECT m.id FROM institution.work_milestone m
     WHERE m.institution_id = v_ctx.o_institution_id AND m.assignment_id = v_ctx.o_assignment_id
     ORDER BY m.position DESC LIMIT 1));
  RETURN QUERY SELECT * FROM app.read_work_milestone_plan(p_document_id);
END
$$;

REVOKE ALL ON FUNCTION app.add_submission_note_with_key(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.require_source_proof_author(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_source_proof_with_key(uuid, uuid, uuid, text, text, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.work_origin_record_with_key(text, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.input_rhythm_record_with_key(text, uuid, integer[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION assistant.create_ai_transfer_with_key(text, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.add_work_milestone_with_key(text, uuid, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_submission_note_with_key(uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.add_source_proof_with_key(uuid, uuid, uuid, text, text, bytea) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.work_origin_record_with_key(text, uuid, text, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.input_rhythm_record_with_key(text, uuid, integer[]) TO ductus_app;
GRANT EXECUTE ON FUNCTION assistant.create_ai_transfer_with_key(text, uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.add_work_milestone_with_key(text, uuid, text, timestamptz, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, assistant, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.add_work_milestone_with_key(text, uuid, text, timestamptz, text);
DROP FUNCTION assistant.create_ai_transfer_with_key(text, uuid, uuid, text);
DROP FUNCTION app.input_rhythm_record_with_key(text, uuid, integer[]);
DROP FUNCTION app.work_origin_record_with_key(text, uuid, text, integer);
DROP FUNCTION institution.add_source_proof_with_key(uuid, uuid, uuid, text, text, bytea);
DROP FUNCTION institution.require_source_proof_author(uuid, uuid);
DROP FUNCTION app.add_submission_note_with_key(uuid, uuid, text);
RESET ROLE;
