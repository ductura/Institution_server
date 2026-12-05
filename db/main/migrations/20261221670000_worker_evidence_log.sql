-- EVID-DNEVNI-ZIG: the daily signed checkpoint of the evidence log (D-93,
-- SRV-1311) runs in the worker. These two reads are all it needs from the
-- database. Both are read-only and give no person and no text of a work: only
-- the receipt id (the submission id), the signing time and the SHA-256 of the
-- receipt payload (D-92). The institution comes from the evidence domain,
-- never from a parameter.
--
-- * app.worker_evidence_domain_institution gives the institution of one
--   evidence domain (NULL for an unknown domain);
-- * app.worker_evidence_log_entries lists the receipts of that institution
--   signed in the half-open interval [p_from, p_to), oldest first, with the
--   signing time in the format of the receipt payload's signedAt.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.worker_evidence_domain_institution(p_evidence_domain_id uuid)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  IF p_evidence_domain_id IS NULL THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  SELECT d.institution_id INTO v_institution FROM evidence.domain d WHERE d.id = p_evidence_domain_id;
  RETURN v_institution;
END
$$;
REVOKE ALL ON FUNCTION app.worker_evidence_domain_institution(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_evidence_domain_institution(uuid) TO ductus_worker;

-- Receipts of the domain's institution with p_from <= signed_at < p_to. An
-- unknown domain gives no row.
CREATE FUNCTION app.worker_evidence_log_entries(
  p_evidence_domain_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (receipt_id uuid, accepted_at text, digest text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_from >= p_to THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT r.submission_id,
           pg_catalog.to_char(r.signed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           r.payload_digest_sha256
      FROM evidence.domain d
      JOIN evidence.submission_receipt r ON r.institution_id = d.institution_id
     WHERE d.id = p_evidence_domain_id
       AND r.signed_at >= p_from AND r.signed_at < p_to
     ORDER BY r.signed_at, r.submission_id;
END
$$;
REVOKE ALL ON FUNCTION app.worker_evidence_log_entries(uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_evidence_log_entries(uuid, timestamptz, timestamptz) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_evidence_log_entries(uuid, timestamptz, timestamptz);
DROP FUNCTION app.worker_evidence_domain_institution(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
