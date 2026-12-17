-- A document's schema and its evidence segment's schema are independent.
-- An ordinary suggestion replacement is an editor event: even on a v4
-- document it must use segment-v2 (evidenceSchemaForEvents). A v4 header
-- without a v4 feature is refused by the canonical segment verifier.
--
-- Admit each supported committed segment format to the existing exact-hash
-- binding. Owner, institution, current head, preceding/result hashes, one
-- accepted application per revision and receipt/segment joins stay intact.
-- The receipt must name the same segment schema as its descriptor. No event
-- source, verifier or permission changes; applied-suggestion stays reserved.
-- `is_v4` is the legacy OUT column name used by the existing binding function.
-- Retain its signature, but its boolean now means a supported committed
-- segment. Origin and replay readers already recheck the two bound hashes.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.suggestion_revision_hashes(
  p_document_id text, p_revision bigint,
  OUT base_hash text, OUT result_hash text, OUT is_head boolean, OUT is_v4 boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT b.content_hash, r.content_hash, d.current_revision = r.revision,
         -- The head receipt of the work's package is the one of its newest
         -- revision: one row through the package's document index and two
         -- primary keys, whatever the length of the history.
         EXISTS (
           SELECT 1 FROM evidence.package p
             JOIN evidence.receipt c ON c.id = p.head_receipt_id
              AND c.evidence_package_id = p.id AND c.institution_id = p.institution_id
             JOIN evidence.segment s ON s.id = c.segment_id
              AND s.evidence_package_id = c.evidence_package_id
              AND s.institution_id = c.institution_id
            WHERE p.document_id = r.document_id AND p.institution_id = r.institution_id
              AND (c.receipt_payload::jsonb->>'documentId') = r.document_id
              AND (c.receipt_payload::jsonb->>'revision') = r.revision::text
              AND s.descriptor->>'evidenceSchema' IN (
                'ductus-evidence-segment-v2', 'ductus-evidence-segment-v3', 'ductus-evidence-segment-v4')
              AND c.receipt_payload::jsonb->>'evidenceSchema' = s.descriptor->>'evidenceSchema')
    FROM evidence.document_revision r
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
    JOIN evidence.document d ON d.id = r.document_id AND d.institution_id = r.institution_id
   WHERE r.document_id = p_document_id AND r.revision = p_revision AND p_revision >= 1
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; deployed databases go forward.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.suggestion_revision_hashes(
  p_document_id text, p_revision bigint,
  OUT base_hash text, OUT result_hash text, OUT is_head boolean, OUT is_v4 boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT b.content_hash, r.content_hash, d.current_revision = r.revision,
         -- The head receipt of the work's package is the one of its newest
         -- revision: one row through the package's document index and two
         -- primary keys, whatever the length of the history.
         EXISTS (
           SELECT 1 FROM evidence.package p
             JOIN evidence.receipt c ON c.id = p.head_receipt_id
              AND c.evidence_package_id = p.id AND c.institution_id = p.institution_id
             JOIN evidence.segment s ON s.id = c.segment_id
              AND s.evidence_package_id = c.evidence_package_id
              AND s.institution_id = c.institution_id
            WHERE p.document_id = r.document_id AND p.institution_id = r.institution_id
              AND (c.receipt_payload::jsonb->>'documentId') = r.document_id
              AND (c.receipt_payload::jsonb->>'revision') = r.revision::text
              AND s.descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4')
    FROM evidence.document_revision r
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
    JOIN evidence.document d ON d.id = r.document_id AND d.institution_id = r.institution_id
   WHERE r.document_id = p_document_id AND r.revision = p_revision AND p_revision >= 1
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
