-- SRV-DNEVNIK-WORKER-PRAVA (owner's decision of 13 Dec 2026, Ductus#2071
-- c.7665396995): the two reads the nightly chain check of the writing record
-- (server/evidence/nightly-check, job evidence_nightly_chain_check) needs from
-- the worker's own login. Both run for the evidence domain the worker is
-- configured for, are read-only (STABLE, no write anywhere) and give no
-- person, no document id and no text of a student's work beyond what the
-- existing worker reads already give (the receipt text and the stored
-- revision 0, as app.worker_package_chain and app.worker_receipt_object do).
--
-- * app.worker_packages_with_segments_between lists the packages of the
--   domain that accepted at least one segment in [p_from, p_to), by package
--   id in byte order (COLLATE "C", the order the job checks), one page at a
--   time after a cursor. A window is at most two days: the job checks the day
--   before its slot, and the worker asks for that day and the one before it,
--   because no time of signing is recorded for a receipt: a segment still
--   waiting for the signer at midnight is checked by the next slot.
-- * app.worker_package_signed_chain gives the accepted segments of one
--   package in chain order with the first signed receipt of each (NULL while
--   none is signed, as the evidence export reads it), the head the package
--   recorded, its institution (the storage the caller reads the segment bytes
--   from) and the document it started from (revision 0, only while it still
--   hashes to its key). An unknown package and one of another domain give no
--   row alike.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.worker_packages_with_segments_between(
  p_evidence_domain_id uuid, p_from timestamptz, p_to timestamptz, p_after_package_id text, p_limit integer)
RETURNS TABLE (evidence_package_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL
     OR p_from IS NULL OR p_to IS NULL OR NOT pg_catalog.isfinite(p_from) OR NOT pg_catalog.isfinite(p_to)
     OR p_to <= p_from OR p_to - p_from > interval '2 days'
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500
     OR (p_after_package_id IS NOT NULL AND p_after_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$') THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.id
      FROM evidence.package p
     WHERE p.evidence_domain_id = p_evidence_domain_id
       AND (p_after_package_id IS NULL OR p.id COLLATE "C" > p_after_package_id COLLATE "C")
       AND EXISTS (
         SELECT 1 FROM evidence.segment g
          WHERE g.evidence_package_id = p.id AND g.institution_id = p.institution_id
            AND g.accepted_at >= p_from AND g.accepted_at < p_to)
     ORDER BY p.id COLLATE "C"
     LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION app.worker_packages_with_segments_between(uuid, timestamptz, timestamptz, text, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_packages_with_segments_between(uuid, timestamptz, timestamptz, text, integer)
  TO ductus_worker;

-- The accepted chain of one package of the domain, first accepted first, with
-- the first signed receipt of each segment. The institution, the head and the
-- starting document repeat on every row (the last is the revision 0 text, a
-- few hundred bytes; NULL when none is stored or it no longer hashes to its
-- key).
CREATE FUNCTION app.worker_package_signed_chain(p_evidence_domain_id uuid, p_evidence_package_id text)
RETURNS TABLE (chain_position bigint, institution_id uuid, segment_hash text, head_segment_hash text,
               receipt_payload text, receipt_signature jsonb, initial_document text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL OR p_evidence_package_id IS NULL
     OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY g.sequence_from)::bigint,
           p.institution_id, g.segment_hash, p.head_segment_hash,
           r.receipt_payload, r.signature,
           (SELECT d.body FROM evidence.document_checkpoint d
             WHERE d.document_id = p.document_id AND d.institution_id = p.institution_id AND d.revision = 0
               AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(d.body, 'UTF8')), 'hex') = d.content_hash)
      FROM evidence.package p
      JOIN evidence.segment g ON g.evidence_package_id = p.id AND g.institution_id = p.institution_id
      LEFT JOIN LATERAL (
        SELECT x.receipt_payload, x.signature
          FROM evidence.receipt x
         WHERE x.segment_id = g.id AND x.evidence_package_id = g.evidence_package_id
           AND x.institution_id = g.institution_id AND x.status = 'signed'
         ORDER BY x.created_at, x.id
         LIMIT 1) r ON true
     WHERE p.id = p_evidence_package_id AND p.evidence_domain_id = p_evidence_domain_id
     ORDER BY g.sequence_from;
END
$$;
REVOKE ALL ON FUNCTION app.worker_package_signed_chain(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_package_signed_chain(uuid, text) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_package_signed_chain(uuid, text);
DROP FUNCTION app.worker_packages_with_segments_between(uuid, timestamptz, timestamptz, text, integer);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
