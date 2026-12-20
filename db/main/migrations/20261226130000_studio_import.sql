-- migrate:up
-- A receipt for an explicitly confirmed package, separate from a signed work
-- revision. As with collaboration.import_event, the document scope is checked
-- by the RPC, with immutable references to the assignment and student.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.studio_import (
  import_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  package_hash text NOT NULL CHECK (package_hash ~ '^[0-9a-f]{64}$'),
  exported_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  accepted text[] NOT NULL,
  skipped text[] NOT NULL,
  CHECK (cardinality(accepted) + cardinality(skipped) BETWEEN 1 AND 500),
  UNIQUE (institution_id, document_id, package_hash),
  UNIQUE (institution_id, document_id, import_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE TABLE collaboration.studio_import_block (
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  import_id uuid NOT NULL,
  block_id text NOT NULL CHECK (block_id ~ '^blk_[a-f0-9]{32}$'),
  kind text NOT NULL CHECK (kind IN ('text','sketch','image','ink','model','code')),
  block_hash text NOT NULL CHECK (block_hash ~ '^[a-f0-9]{64}$'),
  projection_hash text NOT NULL CHECK (projection_hash ~ '^[a-f0-9]{64}$'),
  history jsonb CHECK (jsonb_typeof(history) = 'array' AND jsonb_array_length(history) <= 50000),
  PRIMARY KEY (institution_id, document_id, block_id),
  FOREIGN KEY (institution_id, document_id, import_id)
    REFERENCES collaboration.studio_import (institution_id, document_id, import_id)
);
ALTER TABLE collaboration.studio_import ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.studio_import FORCE ROW LEVEL SECURITY;
CREATE POLICY studio_import_owner ON collaboration.studio_import TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE collaboration.studio_import_block ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.studio_import_block FORCE ROW LEVEL SECURITY;
CREATE POLICY studio_import_block_owner ON collaboration.studio_import_block TO ductus_identity USING (true) WITH CHECK (true);

CREATE TRIGGER studio_import_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON collaboration.studio_import
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER studio_import_block_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON collaboration.studio_import_block
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();

CREATE FUNCTION collaboration.confirm_studio_import(p_document text, p_metadata jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  receipt collaboration.studio_import%ROWTYPE;
  v_hash text := p_metadata->>'packageHash';
  blocks jsonb := p_metadata->'blocks';
  accepted_ids text[];
  skipped_ids text[];
  repeated boolean;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document);
  PERFORM collaboration.lock_document_for_write(p_document);
  -- Serialize overlapping packages in this work even when their hashes differ.
  PERFORM pg_advisory_xact_lock(hashtextextended('studio_import:' || p_document, 0));
  IF NOT collaboration.work_takes_import(p_document,scope.assignment_id,scope.institution_id) THEN
    RETURN to_jsonb('not_allowed'::text);
  END IF;
  IF v_hash IS NULL OR v_hash !~ '^[a-f0-9]{64}$'
     OR jsonb_typeof(blocks) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF jsonb_array_length(blocks) NOT BETWEEN 1 AND 500 OR
     (SELECT count(DISTINCT b->>'blockId') FROM jsonb_array_elements(blocks) b) <> jsonb_array_length(blocks) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO receipt FROM collaboration.studio_import i
    WHERE i.institution_id = scope.institution_id AND i.document_id = p_document
      AND i.assignment_id = scope.assignment_id AND i.owner_id = scope.owner_id AND i.package_hash = v_hash;
  repeated := FOUND;
  IF NOT repeated THEN
    SELECT coalesce(array_agg(b->>'blockId' ORDER BY ord) FILTER (WHERE s.block_id IS NULL),'{}'),
           coalesce(array_agg(b->>'blockId' ORDER BY ord) FILTER (WHERE s.block_id IS NOT NULL),'{}')
      INTO accepted_ids, skipped_ids
      FROM jsonb_array_elements(blocks) WITH ORDINALITY AS items(b,ord)
      LEFT JOIN collaboration.studio_import_block s ON s.institution_id = scope.institution_id
        AND s.document_id = p_document AND s.block_id = b->>'blockId';

    INSERT INTO collaboration.studio_import
      (institution_id,document_id,assignment_id,owner_id,package_hash,exported_at,accepted,skipped)
      VALUES (scope.institution_id,p_document,scope.assignment_id,scope.owner_id,v_hash,
              (p_metadata->>'exportedAt')::timestamptz,accepted_ids,skipped_ids)
      RETURNING * INTO receipt;
    -- The projection is explicit even for a call made directly to the RPC.
    INSERT INTO collaboration.studio_import_block
      (institution_id,document_id,import_id,block_id,kind,block_hash,projection_hash,history)
      SELECT scope.institution_id,p_document,receipt.import_id,b->>'blockId',b->>'kind',b->>'hash',b->>'projectionHash',
        CASE WHEN jsonb_typeof(b->'history')='array'
        THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('at',e->>'at','hash',e->>'hash','timing',e->>'timing') ORDER BY ord),'[]')
             FROM jsonb_array_elements(b->'history') WITH ORDINALITY AS events(e,ord)) END
      FROM jsonb_array_elements(blocks) b WHERE b->>'blockId' = ANY(accepted_ids);
  END IF;
  RETURN jsonb_build_object('importId',receipt.import_id,'packageHash',receipt.package_hash,
    'acceptedIds',receipt.accepted,'skippedIds',receipt.skipped,'repeated',repeated);
END
$$;

CREATE FUNCTION collaboration.read_studio_import(p_document text, p_block text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document);
  RETURN (SELECT jsonb_build_object('importId',i.import_id,'packageHash',i.package_hash,
     'blockId',s.block_id,'kind',s.kind,'hash',s.block_hash,
     'exportedAt',to_char(i.exported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'importedAt',to_char(i.imported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'history',s.history)
    FROM collaboration.studio_import_block s
    JOIN collaboration.studio_import i USING (institution_id,document_id,import_id)
    WHERE i.institution_id = scope.institution_id AND i.assignment_id = scope.assignment_id AND i.owner_id = scope.owner_id
      AND i.document_id = p_document AND s.block_id = p_block);
END
$$;
-- A signed edit can bind to all originally accepted
-- blocks. Pair each block with its own projected content, never a set of
-- independent hashes. No projected text or attachment is stored.
CREATE FUNCTION collaboration.studio_receipt_matches(
  p_document text, p_import uuid, p_hash text, p_blocks text[],
  p_exported timestamptz, p_projections text[]
) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document);
  IF cardinality(p_blocks) IS NULL OR cardinality(p_blocks) NOT BETWEEN 1 AND 500
     OR cardinality(p_projections) IS DISTINCT FROM cardinality(p_blocks)
     OR array_ndims(p_blocks) IS DISTINCT FROM 1 OR array_ndims(p_projections) IS DISTINCT FROM 1 THEN
    RETURN false;
  END IF;
  RETURN (SELECT count(DISTINCT b.block_id) = cardinality(p_blocks)
    FROM unnest(p_blocks, p_projections) AS requested(block_id, projection_hash)
    JOIN collaboration.studio_import_block b USING (block_id, projection_hash)
    JOIN collaboration.studio_import i USING (institution_id, document_id, import_id)
    WHERE i.institution_id = scope.institution_id AND i.assignment_id = scope.assignment_id AND i.owner_id = scope.owner_id
      AND i.document_id = p_document AND i.import_id = p_import
      AND i.package_hash = p_hash AND i.exported_at = p_exported
      AND cardinality(i.accepted) = cardinality(p_blocks));
END
$$;
REVOKE ALL ON FUNCTION collaboration.studio_receipt_matches(text,uuid,text,text[],timestamptz,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.studio_receipt_matches(text,uuid,text,text[],timestamptz,text[]) TO ductus_app;

REVOKE ALL ON FUNCTION collaboration.confirm_studio_import(text,jsonb), collaboration.read_studio_import(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.confirm_studio_import(text,jsonb), collaboration.read_studio_import(text,text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.studio_receipt_matches(text,uuid,text,text[],timestamptz,text[]);
DROP FUNCTION collaboration.read_studio_import(text,text);
DROP FUNCTION collaboration.confirm_studio_import(text,jsonb);
DROP TABLE collaboration.studio_import_block;
DROP TABLE collaboration.studio_import;
RESET ROLE;
