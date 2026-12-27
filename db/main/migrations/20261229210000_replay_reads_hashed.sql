-- REPRO-BRZINA-SRV: the reads beside the replay take time in proportion to the
-- length of the record. Three helpers get the same list of segment hashes and
-- answer the same rows in the same order; only the shape of the query changes:
--
--   * app.replay_segment_sessions (app.read_replay_sessions);
--   * app.replay_segment_revisions (app.read_replay_suggestions);
--   * app.replay_arrival_flags (app.read_replay_sessions_with_arrivals).
--
-- The list is hashed once and every segment is looked up in it. Record of
-- 20,000 segments, PostgreSQL 16, tables analysed: sessions 2.9 s to 0.08 s,
-- suggestions 3.8 s to 0.1 s, sessions with arrivals 5.8 s to 0.17 s. No table,
-- index, right, owner, setting or signature changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- The session and acceptance minute of the caller's institution's segments of
-- this document whose hashes are given, in chain order. IS TRUE keeps the
-- list a hashed subplan of the one scan, whatever the statistics say; a join
-- could be planned as a loop over the list.
CREATE OR REPLACE FUNCTION app.replay_segment_sessions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, session_id text, accepted_at text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, s.session_id,
         pg_catalog.to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
   ORDER BY s.sequence_from
$$;

-- The signed revisions of the given segments, in chain order. Each receipt,
-- revision and previous revision is one index lookup: the subqueries keep
-- their order (OFFSET 0), the receipt's follows evidence_receipt_segment_idx,
-- and the revision is compared as the number of its canonical text, so the
-- same texts match as before.
CREATE OR REPLACE FUNCTION app.replay_segment_revisions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, base_hash text, result_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, r.revision, b.content_hash, r.content_hash
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
     AND s.document_id = p.document_id AND s.principal_id = p.principal_id
    CROSS JOIN LATERAL (
      SELECT x.principal_id, x.receipt_payload::jsonb AS payload
        FROM evidence.receipt x
       WHERE x.segment_id = s.id AND x.evidence_package_id = s.evidence_package_id
         AND x.institution_id = s.institution_id AND x.status = 'signed'
       ORDER BY x.created_at, x.id
      OFFSET 0) c
    CROSS JOIN LATERAL (
      SELECT x.revision, x.content_hash, x.principal_id
        FROM evidence.document_revision x
       WHERE x.document_id = p.document_id AND x.institution_id = p.institution_id
         AND x.revision = CASE WHEN c.payload->>'revision' ~ '^(0|[1-9][0-9]{0,15})$'
                               THEN (c.payload->>'revision')::bigint END
      OFFSET 0) r
    CROSS JOIN LATERAL (
      SELECT x.content_hash, x.principal_id
        FROM evidence.document_revision x
       WHERE x.document_id = p.document_id AND x.institution_id = p.institution_id
         AND x.revision = r.revision - 1
      OFFSET 0) b
   WHERE p.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
     AND c.principal_id = s.principal_id AND r.principal_id = p.principal_id AND b.principal_id = r.principal_id
     AND c.payload->>'documentId' = p.document_id
     AND c.payload->>'evidencePackageId' = p.id
     AND c.payload->>'segmentId' = s.id
     AND c.payload->>'segmentHash' = s.segment_hash
     AND s.descriptor->>'evidenceSchema' IN (
       'ductus-evidence-segment-v2', 'ductus-evidence-segment-v3', 'ductus-evidence-segment-v4')
     AND c.payload->>'evidenceSchema' = s.descriptor->>'evidenceSchema'
   ORDER BY s.sequence_from
$$;

-- The arrival flag of the given segments. The flag is the expression of
-- evidence.segment_arrival, read from the same row instead of joining the
-- table to itself; pgTAP 544 holds the two equal.
CREATE OR REPLACE FUNCTION app.replay_arrival_flags(p_document_id text, p_hashes text[])
RETURNS TABLE (segment_hash text, received_offline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash,
         coalesce(s.accepted_at - (s.descriptor->>'observedEndedAt')::timestamptz > interval '5 minutes', false)
    FROM app.current_actor() actor
    JOIN evidence.segment s ON s.institution_id = actor.institution_id
   WHERE s.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_hashes) AS h (segment_hash))) IS TRUE
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.replay_segment_sessions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, session_id text, accepted_at text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, s.session_id,
         pg_catalog.to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;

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

CREATE OR REPLACE FUNCTION app.replay_arrival_flags(p_document_id text, p_hashes text[])
RETURNS TABLE (segment_hash text, received_offline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, a.received_offline
    FROM app.current_actor() actor
    JOIN evidence.segment s ON s.institution_id = actor.institution_id
    JOIN evidence.segment_arrival a
      ON a.evidence_package_id = s.evidence_package_id AND a.segment_id = s.id
     AND a.institution_id = s.institution_id AND a.document_id = s.document_id
   WHERE s.document_id = p_document_id AND s.segment_hash = ANY (p_hashes)
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
