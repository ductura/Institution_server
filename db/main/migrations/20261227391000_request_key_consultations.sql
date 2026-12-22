-- migrate:up
-- The shared request key (20261227380000) on the consultation actions, where a request sent twice
-- leaves two slots, records, additions or tasks. Each function wraps the one without the key, which
-- stays as it is for a caller that sends none:
--   the caller's role on the work, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper. None of the four raises ZD409 itself, so
-- the application can answer it as each route's contract allows.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The actor, when they hold exactly this role on the work.
CREATE FUNCTION collaboration.require_consultation_role(p_document_id text, p_role text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_relation record;
BEGIN
  SELECT * INTO v_relation FROM collaboration.consultation_relation(p_document_id);
  IF v_relation.role IS DISTINCT FROM p_role THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_relation.user_id;
END
$$;

-- Both routes that ask for a slot share the action: the same request through the other one is a
-- repeat, not a second slot. The slot belongs to the work, so a repeat is bound to the work.
CREATE FUNCTION institution.request_consultation_slot_with_key(
  p_document_id text, p_request_key uuid, p_starts_at timestamptz, p_topic text,
  p_preparation_text text, p_changed_paragraphs integer, p_resolved_comments integer
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.consultation-slots.request';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM collaboration.require_consultation_role(p_document_id, 'student');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'starts', pg_catalog.timezone('UTC', p_starts_at), 'topic', p_topic,
    'preparation', p_preparation_text, 'changed', p_changed_paragraphs, 'resolved', p_resolved_comments));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'student');
    SELECT s.id INTO v_id FROM institution.consultation_slot s
      WHERE s.id = v_key.outcome_id AND s.document_id = p_document_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN v_id;
  END IF;
  v_id := institution.request_consultation_slot_detail(
    p_document_id, p_starts_at, p_topic, p_preparation_text, p_changed_paragraphs, p_resolved_comments);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

CREATE FUNCTION collaboration.create_consultation_record_with_key(
  p_document_id text, p_request_key uuid, p_held_on date, p_revision bigint, p_topic text,
  p_agreement text, p_held_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.consultation-records.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  -- The record keeps the minute of the meeting, so the seconds are not part of the content.
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'heldOn', p_held_on, 'revision', p_revision, 'topic', p_topic,
    'agreement', p_agreement,
    'heldAt', pg_catalog.date_trunc('minute', pg_catalog.timezone('UTC', p_held_at))));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    SELECT r.id INTO v_id FROM collaboration.consultation_record r
      WHERE r.id = v_key.outcome_id AND r.document_id = p_document_id AND r.created_by = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN v_id;
  END IF;
  v_id := collaboration.create_consultation_record_v2(
    p_document_id, p_held_on, p_revision, p_topic, p_agreement, p_held_at);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

CREATE FUNCTION collaboration.add_consultation_addition_with_key(
  p_document_id text, p_request_key uuid, p_record_id uuid, p_body text
) RETURNS TABLE (addition_id uuid, addition_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.consultation-additions.post';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'record', p_record_id, 'body', p_body));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    RETURN QUERY SELECT a.id, pg_catalog.date_trunc('minute', a.created_at, 'UTC')
      FROM collaboration.consultation_addition a
      JOIN collaboration.consultation_record r ON r.id = a.record_id
      WHERE a.id = v_key.outcome_id AND a.record_id = p_record_id AND a.author_id = v_user
        AND r.document_id = p_document_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM collaboration.add_consultation_addition(p_document_id, p_record_id, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.addition_id);
  RETURN QUERY SELECT v_new.addition_id, v_new.addition_minute;
END
$$;

CREATE FUNCTION collaboration.add_consultation_task_with_key(
  p_document_id text, p_request_key uuid, p_record_id uuid, p_body text, p_kind text, p_due_on date
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.consultation-tasks.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'record', p_record_id, 'body', p_body, 'kind', p_kind, 'dueOn', p_due_on));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    SELECT t.id INTO v_id
      FROM collaboration.consultation_task t
      JOIN collaboration.consultation_record r ON r.id = t.record_id
      WHERE t.id = v_key.outcome_id AND t.record_id = p_record_id AND t.author_id = v_user
        AND r.document_id = p_document_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN v_id;
  END IF;
  v_id := collaboration.add_consultation_task_v2(p_document_id, p_record_id, p_body, p_kind, p_due_on);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION collaboration.require_consultation_role(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.request_consultation_slot_with_key(text, uuid, timestamptz, text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_consultation_record_with_key(text, uuid, date, bigint, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.add_consultation_addition_with_key(text, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.add_consultation_task_with_key(text, uuid, uuid, text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.request_consultation_slot_with_key(text, uuid, timestamptz, text, text, integer, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.create_consultation_record_with_key(text, uuid, date, bigint, text, text, timestamptz) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.add_consultation_addition_with_key(text, uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.add_consultation_task_with_key(text, uuid, uuid, text, text, date) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.add_consultation_task_with_key(text, uuid, uuid, text, text, date);
DROP FUNCTION collaboration.add_consultation_addition_with_key(text, uuid, uuid, text);
DROP FUNCTION collaboration.create_consultation_record_with_key(text, uuid, date, bigint, text, text, timestamptz);
DROP FUNCTION institution.request_consultation_slot_with_key(text, uuid, timestamptz, text, text, integer, integer);
DROP FUNCTION collaboration.require_consultation_role(text, text);
RESET ROLE;
