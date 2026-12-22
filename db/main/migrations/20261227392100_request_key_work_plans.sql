-- migrate:up
-- The shared request key (20261227380000) on a voice comment and on both kinds of revision plan, in
-- the form of 20261227391000: the teacher's role on the work, the key, then the function without the
-- key. None of the three raises ZD409 itself, so the application can answer it as each route's
-- contract allows.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The recording goes into the digest as its sha256.
CREATE FUNCTION collaboration.create_voice_comment_with_key(
  p_document_id text, p_request_key uuid, p_anchor jsonb, p_audio bytea, p_media_type text, p_duration_ms integer
) RETURNS TABLE (voice_comment_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.voice-comments.post';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'anchor', p_anchor, 'mediaType', p_media_type, 'durationMs', p_duration_ms,
    'audio', pg_catalog.encode(pg_catalog.sha256(p_audio), 'hex')));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    RETURN QUERY SELECT v.id, v.created_at FROM collaboration.voice_comment v
      WHERE v.id = v_key.outcome_id AND v.document_id = p_document_id AND v.author_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM collaboration.create_voice_comment(p_document_id, p_anchor, p_audio, p_media_type, p_duration_ms);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.voice_comment_id);
  RETURN QUERY SELECT v_new.voice_comment_id, v_new.created_at;
END
$$;

-- What both plan functions answer, for a plan the caller wrote on this work.
CREATE FUNCTION collaboration.own_revision_plan(p_document_id text, p_plan_id uuid, p_author_id uuid)
RETURNS TABLE (plan_id uuid, plan_minute timestamptz, item_id uuid, item_position smallint)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT p.id, pg_catalog.date_trunc('minute', p.created_at, 'UTC'), i.id, i.position
    FROM collaboration.revision_plan p
    JOIN collaboration.revision_plan_item i ON i.plan_id = p.id AND i.institution_id = p.institution_id
    WHERE p.id = p_plan_id AND p.document_id = p_document_id AND p.author_id = p_author_id
    ORDER BY i.position;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.create_revision_plan_with_key(
  p_document_id text, p_request_key uuid, p_revision bigint, p_items jsonb
) RETURNS TABLE (plan_id uuid, plan_minute timestamptz, item_id uuid, item_position smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.revision-plans.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'revision', p_revision, 'items', p_items));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    v_id := v_key.outcome_id;
  ELSE
    SELECT DISTINCT made.plan_id INTO STRICT v_id
      FROM collaboration.create_revision_plan(p_document_id, p_revision, p_items) made;
    PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  END IF;
  RETURN QUERY SELECT * FROM collaboration.own_revision_plan(p_document_id, v_id, v_user);
END
$$;

CREATE FUNCTION collaboration.create_marked_revision_plan_with_key(
  p_document_id text, p_request_key uuid, p_revision bigint, p_items jsonb
) RETURNS TABLE (plan_id uuid, plan_minute timestamptz, item_id uuid, item_position smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.marked-revision-plans.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  v_user := collaboration.require_consultation_role(p_document_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'revision', p_revision, 'items', p_items));
  IF v_key.replayed THEN
    PERFORM collaboration.require_consultation_role(p_document_id, 'teacher');
    v_id := v_key.outcome_id;
  ELSE
    SELECT DISTINCT made.plan_id INTO STRICT v_id
      FROM collaboration.create_marked_revision_plan(p_document_id, p_revision, p_items) made;
    PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  END IF;
  RETURN QUERY SELECT * FROM collaboration.own_revision_plan(p_document_id, v_id, v_user);
END
$$;

REVOKE ALL ON FUNCTION collaboration.create_voice_comment_with_key(text, uuid, jsonb, bytea, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.own_revision_plan(text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_revision_plan_with_key(text, uuid, bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_marked_revision_plan_with_key(text, uuid, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.create_voice_comment_with_key(text, uuid, jsonb, bytea, text, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.create_revision_plan_with_key(text, uuid, bigint, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.create_marked_revision_plan_with_key(text, uuid, bigint, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.create_marked_revision_plan_with_key(text, uuid, bigint, jsonb);
DROP FUNCTION collaboration.create_revision_plan_with_key(text, uuid, bigint, jsonb);
DROP FUNCTION collaboration.own_revision_plan(text, uuid, uuid);
DROP FUNCTION collaboration.create_voice_comment_with_key(text, uuid, jsonb, bytea, text, integer);
RESET ROLE;
