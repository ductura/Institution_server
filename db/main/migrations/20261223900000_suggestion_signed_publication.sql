-- A commit freezes the exact suggestion candidate while its receipt may
-- still be pending. revision/bound_at are private correlation, not public
-- evidence. Both public readers publish only after that revision's own
-- receipt is signed. A later head or equal content cannot stand in for it.
-- The candidate writer and worker keep their existing authority and logic.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- Only the identity owner's origin reader needs this receipt predicate.
-- It proves a historical revision, never the current package head, inside
-- the caller's institution. The reader checks the relationship and hashes.
CREATE FUNCTION app.suggestion_revision_signed(p_document_id text, p_revision bigint)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.document_revision r ON r.institution_id = a.institution_id
      JOIN evidence.document d ON d.id = r.document_id AND d.institution_id = r.institution_id
       AND d.principal_id = r.principal_id
      JOIN evidence.package p ON p.document_id = r.document_id AND p.institution_id = r.institution_id
       AND p.principal_id = r.principal_id
      JOIN evidence.receipt c ON c.evidence_package_id = p.id AND c.institution_id = p.institution_id
       AND c.principal_id = p.principal_id
      JOIN evidence.segment s ON s.id = c.segment_id AND s.evidence_package_id = c.evidence_package_id
       AND s.institution_id = c.institution_id AND s.principal_id = c.principal_id
       AND s.document_id = r.document_id
     WHERE r.document_id = p_document_id AND r.revision = p_revision AND p_revision >= 1
       AND c.status = 'signed'
       AND c.receipt_payload::jsonb->>'documentId' = r.document_id
       AND c.receipt_payload::jsonb->>'revision' = r.revision::text
       AND c.receipt_payload::jsonb->>'evidencePackageId' = p.id
       AND c.receipt_payload::jsonb->>'segmentId' = s.id
       AND c.receipt_payload::jsonb->>'segmentHash' = s.segment_hash
       AND s.descriptor->>'evidenceSchema' IN (
         'ductus-evidence-segment-v2', 'ductus-evidence-segment-v3', 'ductus-evidence-segment-v4')
       AND c.receipt_payload::jsonb->>'evidenceSchema' = s.descriptor->>'evidenceSchema'
  )
$$;
REVOKE ALL ON FUNCTION app.suggestion_revision_signed(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.suggestion_revision_signed(text, bigint) TO ductus_identity;

-- The replay already joins each listed segment to its own receipt. Require
-- that exact receipt to be signed and keep its revision and canonical hashes;
-- another signed receipt for the same work or content is never substituted.
CREATE OR REPLACE FUNCTION app.replay_segment_revisions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, base_hash text, result_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, r.revision, b.content_hash, r.content_hash
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
     AND s.document_id = p.document_id AND s.principal_id = p.principal_id
    JOIN evidence.receipt c ON c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
     AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
    JOIN evidence.document_revision r ON r.document_id = p.document_id
     AND r.institution_id = p.institution_id AND r.principal_id = p.principal_id
     AND r.revision::text = (c.receipt_payload::jsonb->>'revision')
     AND (c.receipt_payload::jsonb->>'documentId') = p.document_id
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
     AND b.principal_id = r.principal_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
     AND c.status = 'signed'
     AND c.receipt_payload::jsonb->>'evidencePackageId' = p.id
     AND c.receipt_payload::jsonb->>'segmentId' = s.id
     AND c.receipt_payload::jsonb->>'segmentHash' = s.segment_hash
     AND s.descriptor->>'evidenceSchema' IN (
       'ductus-evidence-segment-v2', 'ductus-evidence-segment-v3', 'ductus-evidence-segment-v4')
     AND c.receipt_payload::jsonb->>'evidenceSchema' = s.descriptor->>'evidenceSchema'
   ORDER BY s.sequence_from
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.suggestion_origin_ranges(p_document_id text, p_revision bigint)
RETURNS TABLE (suggestion_id uuid, node_id text, range_start integer, range_end integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 OR p_revision > 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT app.suggestion_revision_signed(p_document_id, p_revision) THEN
    RETURN;
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  RETURN QUERY
    SELECT a.suggestion_id, a.node_id, a.range_start, a.range_end
      FROM collaboration.suggestion_application a
      JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
       AND a.revision = p_revision AND s.state = 'accepted'
       AND a.result_hash = v_rev.result_hash AND a.base_hash = v_rev.base_hash
     ORDER BY a.node_id, a.range_start, a.suggestion_id;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases go forward. Restore the previous readers
-- before dropping their private helper. Candidate writes never changed.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.suggestion_origin_ranges(p_document_id text, p_revision bigint)
RETURNS TABLE (suggestion_id uuid, node_id text, range_start integer, range_end integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 OR p_revision > 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rev FROM app.suggestion_revision_hashes(p_document_id, p_revision);
  RETURN QUERY
    SELECT a.suggestion_id, a.node_id, a.range_start, a.range_end
      FROM collaboration.suggestion_application a
      JOIN collaboration.suggestion s ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
     WHERE a.document_id = p_document_id AND a.institution_id = scope.institution_id
       AND a.revision = p_revision AND s.state = 'accepted'
       AND a.result_hash = v_rev.result_hash AND a.base_hash = v_rev.base_hash
     ORDER BY a.node_id, a.range_start, a.suggestion_id;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.replay_segment_revisions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, base_hash text, result_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, r.revision, b.content_hash, r.content_hash
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt c ON c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
     AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
    JOIN evidence.document_revision r ON r.document_id = p.document_id
     AND r.institution_id = p.institution_id
     AND r.revision::text = (c.receipt_payload::jsonb->>'revision')
     AND (c.receipt_payload::jsonb->>'documentId') = p.document_id
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
DROP FUNCTION app.suggestion_revision_signed(text, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
