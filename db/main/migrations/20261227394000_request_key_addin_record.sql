-- migrate:up
-- A record of the add-in that is sent twice is kept once. The add-in has a token and no session, so
-- the shared request key (20261227380000), which belongs to an actor, does not fit; the record's own
-- primary key does. The id is derived from the link and the request key, so a repeat meets the row it
-- already wrote, under the lock on the link and before the limit of one snapshot in ten seconds.
--   Other content under the same key is ZD409.
--   The old function is the same action without a key.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A hash in the shape of a version 4 UUID, which is what the contract gives as an id. Keyed by the
-- link, so one link cannot meet or probe a record of another.
CREATE FUNCTION institution.addin_record_key_id(p_link_id uuid, p_request_key uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = ''
AS $$
  SELECT overlay(overlay(h.hex PLACING '4' FROM 13 FOR 1) PLACING '8' FROM 17 FOR 1)::uuid
    FROM (SELECT left(encode(pg_catalog.sha256(convert_to(
            'addin_record:' || p_link_id || ':' || p_request_key, 'UTF8')), 'hex'), 32) AS hex) h
$$;

CREATE FUNCTION app.addin_record_add_with_key(
  p_token_hash text, p_request_key uuid, p_kind text, p_trigger text, p_body text, p_characters integer
) RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
  v_record institution.addin_record;
  v_characters integer;
  v_id uuid;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock orders a record against a revocation of the same link, and against its own repeat.
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.paired_at IS NOT NULL
     FOR UPDATE;
  IF v_link.id IS NULL
     OR NOT institution.addin_link_open(v_link) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_kind = 'snapshot' THEN
    IF p_trigger IS NULL OR p_trigger NOT IN ('interval', 'save') OR p_body IS NULL OR p_characters IS NOT NULL
       OR char_length(p_body) > 1000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := char_length(p_body);
  ELSIF p_kind = 'paste' THEN
    IF p_trigger IS NOT NULL OR p_body IS NOT NULL OR p_characters IS NULL
       OR p_characters NOT BETWEEN 1 AND 10000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := p_characters;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_request_key IS NOT NULL THEN
    v_id := institution.addin_record_key_id(v_link.id, p_request_key);
    SELECT * INTO v_record FROM institution.addin_record r WHERE r.id = v_id AND r.link_id = v_link.id;
    IF FOUND THEN
      IF (v_record.kind, v_record.trigger, v_record.body, v_record.characters)
         IS DISTINCT FROM (p_kind, p_trigger, p_body, v_characters) THEN
        RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
      END IF;
      RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
      RETURN;
    END IF;
  END IF;
  IF p_kind = 'snapshot'
     AND EXISTS (SELECT 1 FROM institution.addin_record r
                  WHERE r.link_id = v_link.id AND r.institution_id = v_link.institution_id
                    AND r.kind = 'snapshot'
                    AND r.received_at > pg_catalog.statement_timestamp() - interval '10 seconds') THEN
    RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
  END IF;
  INSERT INTO institution.addin_record (id, institution_id, link_id, kind, trigger, body, characters)
  VALUES (coalesce(v_id, gen_random_uuid()), v_link.institution_id, v_link.id, p_kind, p_trigger, p_body, v_characters)
  RETURNING * INTO v_record;
  RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
END
$$;

CREATE OR REPLACE FUNCTION app.addin_record_add(
  p_token_hash text, p_kind text, p_trigger text, p_body text, p_characters integer
) RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM app.addin_record_add_with_key(p_token_hash, NULL, p_kind, p_trigger, p_body, p_characters)
$$;

REVOKE ALL ON FUNCTION institution.addin_record_key_id(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.addin_record_add_with_key(text, uuid, text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.addin_record_add_with_key(text, uuid, text, text, text, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.addin_record_add(p_token_hash text, p_kind text, p_trigger text, p_body text,
                                     p_characters integer)
RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
  v_record institution.addin_record;
  v_characters integer;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock orders a record against a revocation of the same link.
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.paired_at IS NOT NULL
     FOR UPDATE;
  IF v_link.id IS NULL
     OR NOT institution.addin_link_open(v_link) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_kind = 'snapshot' THEN
    IF p_trigger IS NULL OR p_trigger NOT IN ('interval', 'save') OR p_body IS NULL OR p_characters IS NOT NULL
       OR char_length(p_body) > 1000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.addin_record r
                WHERE r.link_id = v_link.id AND r.institution_id = v_link.institution_id
                  AND r.kind = 'snapshot'
                  AND r.received_at > pg_catalog.statement_timestamp() - interval '10 seconds') THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    v_characters := char_length(p_body);
  ELSIF p_kind = 'paste' THEN
    IF p_trigger IS NOT NULL OR p_body IS NOT NULL OR p_characters IS NULL
       OR p_characters NOT BETWEEN 1 AND 10000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := p_characters;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.addin_record (institution_id, link_id, kind, trigger, body, characters)
  VALUES (v_link.institution_id, v_link.id, p_kind, p_trigger, p_body, v_characters)
  RETURNING * INTO v_record;
  RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
END
$$;
DROP FUNCTION app.addin_record_add_with_key(text, uuid, text, text, text, integer);
DROP FUNCTION institution.addin_record_key_id(uuid, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
