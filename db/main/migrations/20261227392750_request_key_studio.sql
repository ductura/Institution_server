-- migrate:up
-- The shared request key (20261227380000) on the two shared parts of the Studio where a request sent
-- twice leaves two entries: a new entry of the exchange (op create) and a new round of the mutual
-- assessment (op open). Every other operation names a row and is refused by its revision or state.
-- Each function wraps the one without the key, which stays as it is and gets the same command:
--   the caller's relation and side, on a repeat too and again after the wait for the key;
--   the key; a repeat ends there, before the limit of entries is counted;
--   the write itself. Nothing is answered, so the key keeps no id.
-- The same key with another work, lane or command is ZD409 from the helper; both routes declare 409.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The command as jsonb when it is an object with the one operation that takes a key; the write
-- function checks everything else.
CREATE FUNCTION collaboration.keyed_studio_command(p_command text, p_limit integer, p_op text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  cmd jsonb;
BEGIN
  IF p_command IS NULL OR pg_catalog.octet_length(p_command) > p_limit
     OR p_command IS NOT JSON OBJECT WITH UNIQUE KEYS THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    cmd := p_command::jsonb;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  IF cmd->'op' IS DISTINCT FROM pg_catalog.to_jsonb(p_op) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN cmd;
END
$$;

-- The right to add an entry to a lane, as write_studio_exchange reads it: a recording is the
-- teacher's and the portfolio the student's; studio_participants decides the other two lanes.
CREATE FUNCTION collaboration.require_studio_exchange_author(p_document_id text, p_lane text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM collaboration.studio_participants(p_document_id, p_lane);
  IF (p_lane = 'audio' AND NOT s.is_teacher) OR (p_lane = 'portfolio' AND s.is_teacher) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.write_studio_exchange_with_key(
  p_document_id text, p_lane text, p_command text, p_request_key uuid
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.studio-exchange.post';
  v_key record;
BEGIN
  PERFORM collaboration.require_studio_exchange_author(p_document_id, p_lane);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'lane', p_lane,
      'command', collaboration.keyed_studio_command(p_command, 460000, 'create')));
  IF v_key.replayed THEN
    PERFORM collaboration.require_studio_exchange_author(p_document_id, p_lane);
    RETURN;
  END IF;
  PERFORM collaboration.write_studio_exchange(p_document_id, p_lane, p_command);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
END
$$;

-- The right to open a round, as write_studio_assessment reads it.
CREATE FUNCTION collaboration.require_studio_assessment_teacher(p_document_id text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM collaboration.studio_assessment_scope(p_document_id);
  IF s.is_teacher IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.write_studio_assessment_with_key(
  p_document_id text, p_command text, p_request_key uuid
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.studio-assessments.post';
  v_key record;
BEGIN
  PERFORM collaboration.require_studio_assessment_teacher(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id,
      'command', collaboration.keyed_studio_command(p_command, 16384, 'open')));
  IF v_key.replayed THEN
    PERFORM collaboration.require_studio_assessment_teacher(p_document_id);
    RETURN;
  END IF;
  PERFORM collaboration.write_studio_assessment(p_document_id, p_command);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
END
$$;

REVOKE ALL ON FUNCTION collaboration.keyed_studio_command(text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.require_studio_exchange_author(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.require_studio_assessment_teacher(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.write_studio_exchange_with_key(text, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.write_studio_assessment_with_key(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.write_studio_exchange_with_key(text, text, text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.write_studio_assessment_with_key(text, text, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.write_studio_assessment_with_key(text, text, uuid);
DROP FUNCTION collaboration.write_studio_exchange_with_key(text, text, text, uuid);
DROP FUNCTION collaboration.require_studio_assessment_teacher(text);
DROP FUNCTION collaboration.require_studio_exchange_author(text, text);
DROP FUNCTION collaboration.keyed_studio_command(text, integer, text);
RESET ROLE;
