-- migrate:up
-- R-48, M8 v1: the server reader's ordered node IDs are part of contentSha256.
-- The editor assigns different IDs. Keep no text and never fill in an old preview.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.import_preview_nodes (
  import_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  owner_id uuid NOT NULL,
  FOREIGN KEY (import_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.import_event (import_id, institution_id, document_id, owner_id),
  node_ids uuid[] NOT NULL CHECK (
    array_ndims(node_ids) = 1 AND array_lower(node_ids, 1) = 1
    AND cardinality(node_ids) > 0 AND array_position(node_ids, NULL) IS NULL
  )
);
ALTER TABLE collaboration.import_preview_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.import_preview_nodes FORCE ROW LEVEL SECURITY;
CREATE POLICY import_preview_nodes_owner ON collaboration.import_preview_nodes
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE TRIGGER import_preview_nodes_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON collaboration.import_preview_nodes FOR EACH STATEMENT
  EXECUTE FUNCTION collaboration.refuse_import_rewrite();

-- Include the projection with its parent event in the institution's existing export class.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''collaboration.import_event'', 13, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-48: expected one import event source in institution_exit_sources';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''collaboration.import_preview_nodes'', 13, ''{}''::text[]),' || E'\n');
END
$$;

-- Only the server reader supplies the IDs. The original APIs keep their shape.
CREATE FUNCTION collaboration.prepare_import_with_nodes(
  p_document_id text, p_import_id uuid, p_manifest text, p_manifest_sha256 text,
  p_file_name text, p_node_ids uuid[]
) RETURNS TABLE (outcome text, base_revision bigint, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  prepared record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  IF actor.user_id IS DISTINCT FROM scope.owner_id OR actor.institution_id IS DISTINCT FROM scope.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Each UUID takes at least 36 bytes in the 2 MiB canonical preview (M8 L2).
  IF p_import_id IS NULL OR p_node_ids IS NULL OR array_ndims(p_node_ids) IS DISTINCT FROM 1
     OR array_lower(p_node_ids, 1) IS DISTINCT FROM 1 OR cardinality(p_node_ids) > 2097152 / 36
     OR (SELECT count(DISTINCT id) FROM unnest(p_node_ids) id
          WHERE id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
        <> cardinality(p_node_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Same ordering as prepare_import_once, including calls through the old RPCs.
  PERFORM pg_advisory_xact_lock(hashtextextended('import_event:' || p_import_id, 0));
  PERFORM collaboration.lock_import_order(p_document_id);
  IF EXISTS (SELECT 1 FROM collaboration.import_event e
              WHERE e.import_id = p_import_id AND e.institution_id = actor.institution_id) THEN
    -- A legacy request retried after rollout gets its original result, without IDs.
    IF NOT EXISTS (
      SELECT 1 FROM collaboration.import_event e
        LEFT JOIN collaboration.import_preview_nodes n USING (import_id, institution_id, document_id, owner_id)
       WHERE e.import_id = p_import_id AND e.institution_id = actor.institution_id
         AND e.owner_id = actor.user_id AND e.document_id = p_document_id
         AND e.assignment_id = scope.assignment_id AND (n.import_id IS NULL OR n.node_ids = p_node_ids)
    ) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN QUERY SELECT * FROM collaboration.prepare_import_once(
      p_document_id, p_import_id, p_manifest, p_manifest_sha256, p_file_name);
    RETURN;
  END IF;

  -- Only a new insert may acquire IDs. Never attach them on a retry.
  SELECT * INTO STRICT prepared FROM collaboration.prepare_import(
    p_document_id, p_import_id, p_manifest, p_manifest_sha256, p_file_name);
  IF prepared.outcome = 'prepared' THEN
    INSERT INTO collaboration.import_preview_nodes(import_id, institution_id, document_id, owner_id, node_ids)
    VALUES (p_import_id, actor.institution_id, p_document_id, actor.user_id, p_node_ids);
  END IF;
  RETURN QUERY SELECT prepared.outcome, prepared.base_revision, prepared.prepared_at;
END
$$;

-- Inputs for the server content check, not an acceptance. The commit still
-- checks the live head and single use. A lost response can be retried after
-- the head moves. The owner must still have access to the work on every call.
CREATE FUNCTION collaboration.confirmed_import_nodes(
  p_document_id text, p_import_id uuid, p_manifest_sha256 text, p_base_revision bigint
) RETURNS TABLE (preview_node_ids uuid[], content_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  RETURN QUERY
    SELECT n.node_ids, e.manifest::jsonb ->> 'contentSha256'
      FROM collaboration.import_event e
      JOIN collaboration.import_preview_nodes n USING (import_id, institution_id, document_id, owner_id)
      JOIN collaboration.import_confirmation c USING (import_id, institution_id, document_id, owner_id)
     WHERE e.import_id = p_import_id AND e.institution_id = actor.institution_id
       AND e.institution_id = scope.institution_id AND e.document_id = p_document_id
       AND e.assignment_id = scope.assignment_id AND e.owner_id = actor.user_id
       AND e.owner_id = scope.owner_id AND e.manifest_sha256 = p_manifest_sha256
       AND e.base_revision = p_base_revision;
END
$$;

REVOKE ALL ON FUNCTION collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[]),
  collaboration.confirmed_import_nodes(text,uuid,text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[]),
  collaboration.confirmed_import_nodes(text,uuid,text,bigint) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
LOCK TABLE collaboration.import_preview_nodes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM collaboration.import_preview_nodes) THEN
    RAISE EXCEPTION 'import history exists' USING ERRCODE = 'ZD409';
  END IF;
END
$$;
DROP FUNCTION collaboration.confirmed_import_nodes(text,uuid,text,bigint);
DROP FUNCTION collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[]);
DROP TABLE collaboration.import_preview_nodes;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''collaboration.import_preview_nodes'', 13, ''{}''::text[]),' || E'\n', '');
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
