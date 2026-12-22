-- migrate:up
-- The shared request key (20261227380000) on the name of a saved point (20261221430000). Without it a
-- request sent again after a lost answer names the next revision too, when the work moved on in
-- between: a point the student never asked for, and a name is never changed. The function wraps the
-- one without the key, which stays as it is for a caller that sends none:
--   the caller's right to the work, on a repeat too and again after the wait for the key;
--   the key; a repeat answers the outcome and the revision of the first time;
--   the action itself, unchanged. When it keeps nothing (no saved revision), the key is not kept
--   either, so the same press still works once the work is saved.
-- A named point has no id of its own: what is recorded with the key is its revision in the lower half
-- of the uuid and, in the upper half, 0 for saved and 1 for already_saved.
-- The same key with other content is ZD409 from the helper; the route answers its own 422.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.record_revision_point_with_key(p_document_id text, p_request_key uuid, p_name text)
RETURNS TABLE (outcome text, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.checkpoints.post';
  v_key record;
  v_hex text;
  v_outcome text;
  v_revision bigint;
BEGIN
  PERFORM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM collaboration.document_scope(p_document_id) s
                  WHERE collaboration.actor_role(s.institution_id, s.assignment_id, s.principal_id) = 'student') THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
    RETURN;
  END IF;
  BEGIN
    SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
      pg_catalog.jsonb_build_object('document', p_document_id, 'name', p_name));
    IF NOT v_key.replayed THEN
      SELECT r.outcome, r.revision INTO v_outcome, v_revision
        FROM app.record_revision_point(p_document_id, p_name) r;
      IF v_revision IS NULL THEN
        -- Undoes the key alone: nothing else was written.
        RAISE EXCEPTION 'nothing kept' USING ERRCODE = 'ZD204';
      END IF;
      PERFORM institution.record_request_key(c_action, p_request_key,
        pg_catalog.lpad(CASE v_outcome WHEN 'saved' THEN '0' ELSE '1' END
                        || pg_catalog.lpad(pg_catalog.to_hex(v_revision), 16, '0'), 32, '0')::uuid);
    END IF;
  EXCEPTION WHEN SQLSTATE 'ZD204' THEN
    NULL;
  END;
  IF v_key.replayed THEN
    -- A relation that ended while this waited must not learn from the key.
    IF NOT EXISTS (SELECT 1 FROM collaboration.document_scope(p_document_id) s
                    WHERE collaboration.actor_role(s.institution_id, s.assignment_id, s.principal_id) = 'student') THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::bigint;
      RETURN;
    END IF;
    v_hex := pg_catalog.replace(v_key.outcome_id::text, '-', '');
    v_outcome := CASE pg_catalog.substr(v_hex, 16, 1) WHEN '0' THEN 'saved' ELSE 'already_saved' END;
    v_revision := ('x' || pg_catalog.right(v_hex, 16))::bit(64)::bigint;
  END IF;
  RETURN QUERY SELECT v_outcome, v_revision;
END
$$;

REVOKE ALL ON FUNCTION app.record_revision_point_with_key(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_revision_point_with_key(text, uuid, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION app.record_revision_point_with_key(text, uuid, text);
