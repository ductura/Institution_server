-- REPRO-BRZINA-SRV (part 2): the marks beside the replay look the segments up in
-- the given list as the reads of 20261229210000 do. Three helpers get the same
-- list of segment hashes and answer the same rows in the same order; only the
-- shape of the query changes:
--
--   * app.replay_resolution_marks (app.read_replay_resolutions);
--   * app.replay_restore_marks (app.read_replay_restores and the process summary);
--   * app.replay_steps_not_received_marks (app.read_replay_steps_not_received,
--     the process summary and the submission receipts).
--
-- The list is hashed once and every segment is looked up in it. No table, index,
-- right, owner, setting or signature changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- The resolutions of the caller's institution's segments of this document whose
-- hashes are given, by revision. A receipt is found by its own id alone (the
-- subquery keeps that, OFFSET 0); IS TRUE keeps the list a hashed subplan,
-- whatever the statistics say.
CREATE OR REPLACE FUNCTION app.replay_resolution_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, conflict_base_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.payload_sha256, x.conflict_base_revision
    FROM app.current_actor() a
    JOIN evidence.revision_resolution x ON x.institution_id = a.institution_id
    CROSS JOIN LATERAL (
      SELECT c.payload_sha256, c.evidence_package_id, c.institution_id
        FROM evidence.receipt c
       WHERE c.id = x.receipt_id
      OFFSET 0) r
   WHERE x.document_id = p_document_id
     AND r.evidence_package_id = x.evidence_package_id AND r.institution_id = x.institution_id
     AND (r.payload_sha256 IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
   ORDER BY x.revision
$$;

-- The restores of the given segments, in chain order. Each receipt and restore
-- is one index lookup: the receipt's order follows evidence_receipt_segment_idx,
-- and the revision of a receipt is compared as a whole number, 5.0 as 5 as
-- before. A range of one revision, in order, is the primary key; an equality
-- could be answered from revision_restore_from by reading every restore of the
-- document. A document with no restore reads no segment.
CREATE OR REPLACE FUNCTION app.replay_restore_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.revision, x.restored_from_revision
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pg_catalog.jsonb_typeof(c.receipt_payload::jsonb -> 'revision') = 'number'
                  THEN (c.receipt_payload::jsonb ->> 'revision')::numeric END AS revision
        FROM evidence.receipt c
       WHERE c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
         AND c.institution_id = s.institution_id
       ORDER BY c.created_at, c.id
      OFFSET 0) r
    CROSS JOIN LATERAL (
      SELECT CASE WHEN r.revision BETWEEN 2 AND 9007199254740991 AND r.revision = pg_catalog.trunc(r.revision)
                  THEN r.revision::bigint END AS revision
      OFFSET 0) n
    CROSS JOIN LATERAL (
      SELECT y.revision, y.restored_from_revision
        FROM evidence.revision_restore y
       WHERE y.document_id = p.document_id AND y.institution_id = p.institution_id
         AND y.revision >= n.revision AND y.revision <= n.revision
       ORDER BY y.revision
      OFFSET 0) x
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
     AND EXISTS (SELECT FROM evidence.revision_restore y WHERE y.document_id = p_document_id)
   ORDER BY s.sequence_from
$$;

-- The statements on the given segments, in chain order. The segments that carry
-- one are found from the statements themselves, so only their receipts are
-- read. A document with no statement reads no segment.
CREATE OR REPLACE FUNCTION app.replay_steps_not_received_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, stated_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.stated_by
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    CROSS JOIN LATERAL (
      SELECT c.id
        FROM evidence.receipt c
       WHERE c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
         AND c.institution_id = s.institution_id
       ORDER BY c.created_at, c.id
      OFFSET 0) r
    CROSS JOIN LATERAL (
      SELECT y.stated_by, y.evidence_package_id, y.institution_id, y.document_id
        FROM evidence.steps_not_received y
       WHERE y.receipt_id = r.id
      OFFSET 0) x
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
     AND (s.id IN (
       SELECT m.segment_id
         FROM evidence.steps_not_received y
         CROSS JOIN LATERAL (SELECT c.segment_id FROM evidence.receipt c WHERE c.id = y.receipt_id OFFSET 0) m
        WHERE y.document_id = p_document_id)) IS TRUE
     AND x.evidence_package_id = s.evidence_package_id AND x.institution_id = s.institution_id
     AND x.document_id = p.document_id
     AND EXISTS (SELECT FROM evidence.steps_not_received y WHERE y.document_id = p_document_id)
   ORDER BY s.sequence_from
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.replay_resolution_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, conflict_base_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.payload_sha256, x.conflict_base_revision
    FROM app.current_actor() a
    JOIN evidence.revision_resolution x ON x.institution_id = a.institution_id
    JOIN evidence.receipt r
      ON r.id = x.receipt_id AND r.evidence_package_id = x.evidence_package_id
     AND r.institution_id = x.institution_id
   WHERE x.document_id = p_document_id
     AND r.payload_sha256 = ANY (p_segment_hashes)
   ORDER BY x.revision
$$;

CREATE OR REPLACE FUNCTION app.replay_restore_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.revision, x.restored_from_revision
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt r
      ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
     AND r.institution_id = s.institution_id
    JOIN evidence.revision_restore x
      ON x.document_id = p.document_id AND x.institution_id = p.institution_id
     AND pg_catalog.jsonb_typeof(r.receipt_payload::jsonb -> 'revision') = 'number'
     AND (r.receipt_payload::jsonb ->> 'revision')::numeric = x.revision
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;

CREATE OR REPLACE FUNCTION app.replay_steps_not_received_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, stated_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.stated_by
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt r
      ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
     AND r.institution_id = s.institution_id
    JOIN evidence.steps_not_received x
      ON x.receipt_id = r.id AND x.evidence_package_id = r.evidence_package_id
     AND x.institution_id = r.institution_id AND x.document_id = p.document_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
