-- UVOZ-DOCX-POHRANA-V4-SRV: the private link of one verified import to its
-- signed V4 evidence. The confirmer supplies the server-verified manifest and
-- calls the binder after ordinary evidence acceptance and receipt signing,
-- in that same transaction. The binder cannot attach to an older receipt.
-- Only hashes and evidence identifiers survive here, with the evidence;
-- neither file bytes, document contents nor the file name is stored by it.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;

-- Reuse the current student/assignment gate under the identity owner. The
-- evidence owner gets only this check, no extra access to collaboration.
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.docx_v4_import_allowed(p_document_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce((SELECT i.outcome = 'allowed' FROM collaboration.import_gate(p_document_id) i), false)
$$;
REVOKE ALL ON FUNCTION app.docx_v4_import_allowed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.docx_v4_import_allowed(text) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
CREATE TABLE evidence.docx_v4_import_revision_link (
  institution_id uuid NOT NULL,
  import_id uuid NOT NULL CHECK (import_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  document_id text NOT NULL,
  principal_id uuid NOT NULL,
  base_revision bigint NOT NULL CHECK (base_revision BETWEEN 0 AND 9007199254740990),
  initial_document_hash text NOT NULL CHECK (initial_document_hash ~ '^[0-9a-f]{64}$'),
  revision bigint NOT NULL CHECK (revision = base_revision + 1),
  final_document_hash text NOT NULL CHECK (final_document_hash ~ '^[0-9a-f]{64}$'),
  evidence_package_id text NOT NULL,
  segment_id text NOT NULL,
  segment_hash text NOT NULL CHECK (segment_hash ~ '^[0-9a-f]{64}$'),
  receipt_id uuid NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  imported_content_sha256 text NOT NULL CHECK (imported_content_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (institution_id, import_id),
  UNIQUE (segment_id, evidence_package_id, institution_id),
  UNIQUE (receipt_id, evidence_package_id, institution_id),
  FOREIGN KEY (document_id, institution_id, principal_id)
    REFERENCES evidence.document (id, institution_id, principal_id),
  FOREIGN KEY (document_id, institution_id, base_revision, initial_document_hash)
    REFERENCES evidence.document_revision (document_id, institution_id, revision, content_hash),
  FOREIGN KEY (document_id, institution_id, revision, final_document_hash)
    REFERENCES evidence.document_revision (document_id, institution_id, revision, content_hash),
  FOREIGN KEY (segment_id, evidence_package_id, institution_id, principal_id)
    REFERENCES evidence.segment (id, evidence_package_id, institution_id, principal_id),
  FOREIGN KEY (receipt_id, evidence_package_id, institution_id)
    REFERENCES evidence.receipt (id, evidence_package_id, institution_id)
);
ALTER TABLE evidence.docx_v4_import_revision_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.docx_v4_import_revision_link FORCE ROW LEVEL SECURITY;
CREATE POLICY docx_v4_import_link_owner ON evidence.docx_v4_import_revision_link
  TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER docx_v4_import_link_append_only
  BEFORE UPDATE OR DELETE ON evidence.docx_v4_import_revision_link
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER docx_v4_import_link_no_truncate
  BEFORE TRUNCATE ON evidence.docx_v4_import_revision_link
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

CREATE FUNCTION evidence.bind_docx_v4_import_revision(
  p_import_id uuid, p_document_id text, p_base_revision bigint, p_initial_document_hash text,
  p_revision bigint, p_final_document_hash text, p_evidence_package_id text, p_segment_id text,
  p_segment_hash text, p_receipt_id uuid, p_manifest_sha256 text, p_imported_content_sha256 text,
  p_manifest_text text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_manifest jsonb;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL
     OR p_import_id IS NULL
     OR p_import_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_segment_id IS DISTINCT FROM 'docx-import-v4-' || p_import_id::text
     OR p_base_revision IS NULL OR p_base_revision NOT BETWEEN 0 AND 9007199254740990
     OR p_revision IS DISTINCT FROM p_base_revision + 1
     OR p_manifest_text IS NULL OR pg_catalog.octet_length(p_manifest_text) NOT BETWEEN 2 AND 4096
     OR p_manifest_sha256 IS DISTINCT FROM pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(p_manifest_text, 'UTF8')), 'hex')
     OR p_imported_content_sha256 IS NULL OR p_imported_content_sha256 !~ '^[0-9a-f]{64}$'
  THEN
    RETURN false;
  END IF;
  BEGIN
    v_manifest := p_manifest_text::jsonb;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  IF pg_catalog.jsonb_typeof(v_manifest) IS DISTINCT FROM 'object'
     OR v_manifest->>'manifestSchema' IS DISTINCT FROM 'ductus-import-manifest-v2'
     OR v_manifest->>'importId' IS DISTINCT FROM p_import_id::text
     OR v_manifest->>'documentId' IS DISTINCT FROM p_document_id
     OR v_manifest->>'importKind' IS DISTINCT FROM 'file-upload'
     OR v_manifest->>'fileFormat' IS DISTINCT FROM 'docx'
     OR v_manifest->'contentSchemaVersion' IS DISTINCT FROM '4'::jsonb
     OR v_manifest->>'contentSha256' IS DISTINCT FROM p_imported_content_sha256
  THEN
    RETURN false;
  END IF;

  -- The acceptance already holds the package/assignment/document locks.
  -- Check their exact writes, including the receipt's transition to signed.
  -- Do not take a new lock at odds with the normal acceptance order.
  PERFORM 1
    FROM evidence.receipt r
    JOIN evidence.segment s ON s.id = r.segment_id AND s.evidence_package_id = r.evidence_package_id
      AND s.institution_id = r.institution_id AND s.principal_id = r.principal_id
    JOIN evidence.document d ON d.id = s.document_id
      AND d.institution_id = s.institution_id AND d.principal_id = s.principal_id
    JOIN evidence.document_revision new_revision ON new_revision.document_id = d.id
      AND new_revision.institution_id = d.institution_id AND new_revision.principal_id = d.principal_id
      AND new_revision.revision = d.current_revision AND new_revision.content_hash = d.current_content_hash
    JOIN evidence.document_revision base ON base.document_id = d.id
      AND base.institution_id = d.institution_id AND base.principal_id = d.principal_id
      AND base.revision = new_revision.base_revision
    WHERE r.id = p_receipt_id AND r.evidence_package_id = p_evidence_package_id
      AND r.institution_id = v_actor.institution_id AND r.principal_id = v_actor.user_id
      AND r.status = 'signed' AND r.client_request_id = p_segment_id
      AND r.payload_sha256 = p_segment_hash
      AND s.id = p_segment_id AND s.segment_hash = p_segment_hash AND s.event_count = 1
      AND s.descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4'
      AND r.receipt_payload::jsonb->>'evidenceSchema' = 'ductus-evidence-segment-v4'
      AND r.receipt_payload::jsonb->>'revision' = p_revision::text
      AND r.receipt_payload::jsonb->>'documentId' = p_document_id
      AND r.receipt_payload::jsonb->>'segmentId' = p_segment_id
      AND r.receipt_payload::jsonb->>'segmentHash' = p_segment_hash
      AND d.id = p_document_id
      AND new_revision.revision = p_revision AND new_revision.content_hash = p_final_document_hash
      AND base.revision = p_base_revision AND base.content_hash = p_initial_document_hash
      AND evidence.inserted_by_current_transaction(new_revision.xmin)
      AND evidence.inserted_by_current_transaction(s.xmin)
      AND evidence.inserted_by_current_transaction(r.xmin);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT app.docx_v4_import_allowed(p_document_id) THEN
    RETURN false;
  END IF;

  INSERT INTO evidence.docx_v4_import_revision_link (
    institution_id, import_id, document_id, principal_id, base_revision, initial_document_hash,
    revision, final_document_hash, evidence_package_id, segment_id, segment_hash, receipt_id,
    manifest_sha256, imported_content_sha256
  ) VALUES (
    v_actor.institution_id, p_import_id, p_document_id, v_actor.user_id, p_base_revision,
    p_initial_document_hash, p_revision, p_final_document_hash, p_evidence_package_id, p_segment_id,
    p_segment_hash, p_receipt_id, p_manifest_sha256, p_imported_content_sha256
  ) ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$$;

-- The duplicate path verifies the durable link only. The work may meanwhile
-- have advanced or stopped taking imports but the same owner's link persists.
CREATE FUNCTION evidence.matches_docx_v4_import_revision(
  p_import_id uuid, p_document_id text, p_base_revision bigint, p_initial_document_hash text,
  p_revision bigint, p_final_document_hash text, p_evidence_package_id text, p_segment_id text,
  p_segment_hash text, p_receipt_id uuid, p_manifest_sha256 text, p_imported_content_sha256 text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM evidence.docx_v4_import_revision_link l
    JOIN app.current_actor() a ON a.institution_id = l.institution_id AND a.user_id = l.principal_id
    WHERE l.import_id = p_import_id AND l.document_id = p_document_id
      AND l.base_revision = p_base_revision AND l.initial_document_hash = p_initial_document_hash
      AND l.revision = p_revision AND l.final_document_hash = p_final_document_hash
      AND l.evidence_package_id = p_evidence_package_id AND l.segment_id = p_segment_id
      AND l.segment_hash = p_segment_hash AND l.receipt_id = p_receipt_id
      AND l.manifest_sha256 = p_manifest_sha256
      AND l.imported_content_sha256 = p_imported_content_sha256
  )
$$;

REVOKE ALL ON FUNCTION evidence.bind_docx_v4_import_revision(
  uuid, text, bigint, text, bigint, text, text, text, text, uuid, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION evidence.matches_docx_v4_import_revision(
  uuid, text, bigint, text, bigint, text, text, text, text, uuid, text, text
) FROM PUBLIC;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION evidence.matches_docx_v4_import_revision(
  uuid, text, bigint, text, bigint, text, text, text, text, uuid, text, text
);
DROP FUNCTION evidence.bind_docx_v4_import_revision(
  uuid, text, bigint, text, bigint, text, text, text, text, uuid, text, text, text
);
DROP TABLE evidence.docx_v4_import_revision_link;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.docx_v4_import_allowed(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
