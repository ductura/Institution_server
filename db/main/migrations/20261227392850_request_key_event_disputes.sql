-- migrate:up
-- The shared request key (20261227380000) on a student's amendment or dispute of a process summary
-- event. The records are append-only, so one sent twice stays twice for good.
-- The function wraps app.add_work_event_dispute, which stays as it is:
--   the caller owns the work and is its student now, on a repeat too and again after the wait;
--   the key; a repeat answers the stored record;
--   the write itself; the id of the record, kept with the key.
-- The same key with other content is ZD409 from the helper; the route declares no 409 and answers 422.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The right to add a record, as add_work_event_dispute and add_event_dispute read it together.
CREATE FUNCTION app.require_event_dispute_author(
  p_document_id text, OUT assignment_id uuid, OUT student_id uuid
) LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_scope record;
BEGIN
  SELECT r.user_id, r.institution_id INTO student_id, v_institution FROM institution.require_actor() r;
  IF p_document_id IS NULL OR pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_institution OR v_scope.principal_id IS DISTINCT FROM student_id
     OR collaboration.actor_role(v_institution, v_scope.assignment_id, student_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  assignment_id := v_scope.assignment_id;
END
$$;

CREATE FUNCTION app.add_work_event_dispute_with_key(
  p_document_id text, p_request_key uuid, p_kind text, p_event_id text, p_text text
) RETURNS TABLE (id uuid, kind text, event_id text, text text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'work.event-disputes.post';
  v_author record;
  v_key record;
  v_record record;
BEGIN
  SELECT * INTO v_author FROM app.require_event_dispute_author(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'kind', p_kind, 'event', p_event_id, 'text', p_text));
  IF v_key.replayed THEN
    SELECT * INTO v_author FROM app.require_event_dispute_author(p_document_id);
    RETURN QUERY SELECT r.id, r.kind, r.event_id, r.text, r.created_at
      FROM app.event_disputes_of(v_author.assignment_id, v_author.student_id) r
     WHERE r.id = v_key.outcome_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_record FROM app.add_work_event_dispute(p_document_id, p_kind, p_event_id, p_text);
  PERFORM institution.record_request_key(c_action, p_request_key, v_record.id);
  RETURN QUERY SELECT v_record.id, v_record.kind, v_record.event_id, v_record.text, v_record.created_at;
END
$$;

REVOKE ALL ON FUNCTION app.require_event_dispute_author(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.add_work_event_dispute_with_key(text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_work_event_dispute_with_key(text, uuid, text, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.add_work_event_dispute_with_key(text, uuid, text, text, text);
DROP FUNCTION app.require_event_dispute_author(text);
RESET ROLE;
