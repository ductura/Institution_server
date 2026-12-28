-- migrate:up
-- IP-17: the starting document of a chain is read and hashed once per chain, not
-- once per segment. The signatures, the rights and the rows are the same as
-- before, so old and new code work with either body.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.worker_package_chain(p_evidence_domain_id uuid, p_evidence_package_id text)
RETURNS TABLE (chain_position bigint, segment_hash text, head_segment_hash text, initial_document text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL OR p_evidence_package_id IS NULL
     OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    WITH chain AS MATERIALIZED (
      SELECT k.id, k.institution_id, k.head_segment_hash, s.body AS initial_document
        FROM evidence.package k
        LEFT JOIN evidence.document_checkpoint s
          ON s.document_id = k.document_id AND s.institution_id = k.institution_id AND s.revision = 0
         AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(s.body, 'UTF8')), 'hex') = s.content_hash
       WHERE k.id = p_evidence_package_id AND k.evidence_domain_id = p_evidence_domain_id)
    SELECT pg_catalog.row_number() OVER (ORDER BY g.sequence_from)::bigint,
           g.segment_hash, p.head_segment_hash,
           p.initial_document
      FROM chain p
      JOIN evidence.segment g ON g.evidence_package_id = p.id AND g.institution_id = p.institution_id
     ORDER BY g.sequence_from;
END
$$;

CREATE OR REPLACE FUNCTION app.worker_package_signed_chain(p_evidence_domain_id uuid, p_evidence_package_id text)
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
    WITH chain AS MATERIALIZED (
      SELECT k.id, k.institution_id, k.head_segment_hash, s.body AS initial_document
        FROM evidence.package k
        LEFT JOIN evidence.document_checkpoint s
          ON s.document_id = k.document_id AND s.institution_id = k.institution_id AND s.revision = 0
         AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(s.body, 'UTF8')), 'hex') = s.content_hash
       WHERE k.id = p_evidence_package_id AND k.evidence_domain_id = p_evidence_domain_id)
    SELECT pg_catalog.row_number() OVER (ORDER BY g.sequence_from)::bigint,
           p.institution_id, g.segment_hash, p.head_segment_hash,
           r.receipt_payload, r.signature,
           p.initial_document
      FROM chain p
      JOIN evidence.segment g ON g.evidence_package_id = p.id AND g.institution_id = p.institution_id
      LEFT JOIN LATERAL (
        SELECT x.receipt_payload, x.signature
          FROM evidence.receipt x
         WHERE x.segment_id = g.id AND x.evidence_package_id = g.evidence_package_id
           AND x.institution_id = g.institution_id AND x.status = 'signed'
         ORDER BY x.created_at, x.id
         LIMIT 1) r ON true
     ORDER BY g.sequence_from;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.worker_package_chain(p_evidence_domain_id uuid, p_evidence_package_id text)
RETURNS TABLE (chain_position bigint, segment_hash text, head_segment_hash text, initial_document text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL OR p_evidence_package_id IS NULL
     OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY g.sequence_from)::bigint,
           g.segment_hash, p.head_segment_hash,
           (SELECT d.body FROM evidence.document_checkpoint d
             WHERE d.document_id = p.document_id AND d.institution_id = p.institution_id AND d.revision = 0
               AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(d.body, 'UTF8')), 'hex') = d.content_hash)
      FROM evidence.package p
      JOIN evidence.segment g ON g.evidence_package_id = p.id AND g.institution_id = p.institution_id
     WHERE p.id = p_evidence_package_id AND p.evidence_domain_id = p_evidence_domain_id
     ORDER BY g.sequence_from;
END
$$;

CREATE OR REPLACE FUNCTION app.worker_package_signed_chain(p_evidence_domain_id uuid, p_evidence_package_id text)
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
