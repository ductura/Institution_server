-- migrate:up
-- The shared request key (20261227380000) on what is written beside the text of a work: a comment, a
-- reply, a suggestion and a revision request, where a request sent twice leaves two of them.
--
-- A comment and a suggestion are checked against the text the teacher was shown, and the application
-- does part of that between the calls. A repeat must not be judged by a text that changed after the
-- first request, so the key is taken before those checks, in the same transaction:
--   take_work_request_key: the caller's role, the key, and on a repeat what was written;
--   the checks and the function without the key, as before;
--   record_work_request_key: the id of what was written, only when it is the caller's own.
-- A refusal in between has to raise, so the key is not kept without its outcome.
--
-- A reply and a revision request have no such checks and are one call each. Every function without
-- the key stays as it is for a caller that sends none.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The actor and their role on the work, for the action. The refusals are those of the function the
-- action calls: a suggestion tells a work the caller has no relation to (ZD404) from a wrong role.
CREATE FUNCTION collaboration.work_request_relation(
  p_action text, p_document_id text, OUT user_id uuid, OUT role text
)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  IF p_action IS NULL OR p_action NOT IN (
       'collaboration.comments.create', 'collaboration.placed-comment', 'collaboration.suggestions') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.user_id INTO user_id FROM institution.require_actor() a;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF role IS NULL AND p_action = 'collaboration.suggestions' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF role IS NULL OR (role <> 'teacher' AND p_action <> 'collaboration.comments.create') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- One row: the outcome of the first request, or nulls when this one is the first. base_hash is only
-- for a suggestion.
CREATE FUNCTION collaboration.take_work_request_key(
  p_action text, p_document_id text, p_request_key uuid, p_content jsonb
) RETURNS TABLE (outcome_id uuid, base_hash text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_key record;
BEGIN
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_content IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(p_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'content', p_content));
  IF NOT v_key.replayed THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_action = 'collaboration.suggestions' THEN
    RETURN QUERY SELECT s.id, s.base_hash FROM collaboration.suggestion s
      WHERE s.id = v_key.outcome_id AND s.document_id = p_document_id AND s.author_id = v_actor.user_id;
  ELSE
    RETURN QUERY SELECT t.id, NULL::text FROM collaboration.comment_thread t
      WHERE t.id = v_key.outcome_id AND t.document_id = p_document_id AND t.created_by = v_actor.user_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.record_work_request_key(
  p_action text, p_document_id text, p_request_key uuid, p_outcome_id uuid
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM collaboration.work_request_relation(p_action, p_document_id);
  IF p_action = 'collaboration.suggestions' THEN
    PERFORM 1 FROM collaboration.suggestion s
      WHERE s.id = p_outcome_id AND s.document_id = p_document_id AND s.author_id = v_actor.user_id;
  ELSE
    PERFORM 1 FROM collaboration.comment_thread t
      WHERE t.id = p_outcome_id AND t.document_id = p_document_id AND t.created_by = v_actor.user_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM institution.record_request_key(p_action, p_request_key, p_outcome_id);
END
$$;

-- A repeat is answered also after the thread was resolved: the reply is already there.
CREATE FUNCTION collaboration.reply_comment_with_key(
  p_thread_id uuid, p_request_key uuid, p_body text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'collaboration.comments.reply';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM institution.require_actor() a;
  PERFORM collaboration.thread_for_actor(p_thread_id, false);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'thread', p_thread_id, 'body', p_body));
  IF v_key.replayed THEN
    PERFORM collaboration.thread_for_actor(p_thread_id, false);
    SELECT c.id INTO v_id FROM collaboration.comment c
      WHERE c.id = v_key.outcome_id AND c.thread_id = p_thread_id AND c.author_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN v_id;
  END IF;
  v_id := collaboration.reply_comment(p_thread_id, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- A repeat gets the request as it is now, so its version and state can be used for the next step.
CREATE FUNCTION collaboration.create_revision_request_with_key(
  p_document_id text, p_request_key uuid, p_anchor jsonb, p_instruction text, p_requested_revision bigint,
  p_due_at timestamptz
) RETURNS TABLE (request_id uuid, row_seq bigint, version integer, state text, due_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'collaboration.revision-requests.create';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'anchor', p_anchor, 'instruction', p_instruction,
    'requestedRevision', p_requested_revision, 'dueAt', p_due_at AT TIME ZONE 'UTC'));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    RETURN QUERY SELECT r.id, r.row_seq, r.version, r.state, r.due_at
      FROM collaboration.revision_request r
      WHERE r.id = v_key.outcome_id AND r.document_id = p_document_id AND r.created_by = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new FROM collaboration.create_revision_request(
    p_document_id, p_anchor, p_instruction, p_requested_revision, p_due_at);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.request_id);
  RETURN QUERY SELECT v_new.request_id, v_new.row_seq, v_new.version, v_new.state, v_new.due_at;
END
$$;

REVOKE ALL ON FUNCTION collaboration.work_request_relation(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.take_work_request_key(text, text, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.record_work_request_key(text, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.reply_comment_with_key(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_revision_request_with_key(text, uuid, jsonb, text, bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.take_work_request_key(text, text, uuid, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.record_work_request_key(text, text, uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.reply_comment_with_key(uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.create_revision_request_with_key(text, uuid, jsonb, text, bigint, timestamptz) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.create_revision_request_with_key(text, uuid, jsonb, text, bigint, timestamptz);
DROP FUNCTION collaboration.reply_comment_with_key(uuid, uuid, text);
DROP FUNCTION collaboration.record_work_request_key(text, text, uuid, uuid);
DROP FUNCTION collaboration.take_work_request_key(text, text, uuid, jsonb);
DROP FUNCTION collaboration.work_request_relation(text, text);
RESET ROLE;
