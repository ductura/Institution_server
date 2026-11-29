-- migrate:up
-- F4S-V4-POTVRDA (Ductus#2059; owner decision 29. 11. 2026.): a submission the
-- student withdrew (P-D3, 20261201100100) or the teacher returned for revision
-- (20261213100600) is no longer confirmed by any read. The predicate is the one
-- every other path already uses, evidence.submission_withdrawn.
--
--   * app.public_receipt_verification (pair of the QR) and
--     app.public_receipt_verification_by_code ("Kod potvrde") answer the same
--     bare "no_match" as for an unknown submission, so the public answer never
--     tells a withdrawn submission from one that does not exist.
--   * app.read_submission_receipt answers "not_found" to the student for such a
--     submission, as for anyone else's; the portable record (package-link and
--     package/{kind}) is then 404.
--
-- Nothing is deleted or changed: the submission, its receipt and its code stay,
-- and the student's history (app.my_submission_history) still lists them.
-- Signatures, owners and grants are those of the functions replaced.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.public_receipt_verification(p_submission_id uuid, p_artifact_sha256 text)
RETURNS TABLE (
  outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb,
  key_base64url text, key_evidence_domain_id uuid, key_purpose text,
  key_valid_from timestamptz, key_valid_to timestamptz, key_revoked_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_submission_id IS NOT NULL AND p_artifact_sha256 IS NOT NULL AND p_artifact_sha256 ~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY
      SELECT 'match'::text, r.receipt_payload, r.payload_digest_sha256, r.signature,
             k.key_base64url, k.evidence_domain_id, k.purpose, k.valid_from, k.valid_to, k.revoked_at
        FROM evidence.submission_receipt r
        JOIN evidence.submission s ON s.id = r.submission_id AND s.institution_id = r.institution_id
        JOIN evidence.signing_key k ON k.key_id = r.key_id AND k.key_version = r.key_version
       WHERE r.submission_id = p_submission_id AND s.artifact_hash = p_artifact_sha256
         AND NOT evidence.submission_withdrawn(s.id);
    IF FOUND THEN RETURN; END IF;
  END IF;
  RETURN QUERY SELECT 'no_match'::text, NULL::text, NULL::text, NULL::jsonb, NULL::text, NULL::uuid,
    NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz;
END
$$;
REVOKE ALL ON FUNCTION app.public_receipt_verification(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_receipt_verification(uuid, text) TO ductus_app;

CREATE OR REPLACE FUNCTION app.public_receipt_verification_by_code(p_code text)
RETURNS TABLE (
  outcome text, submission_id uuid, artifact_sha256 text,
  receipt_payload text, payload_digest_sha256 text, signature jsonb,
  key_base64url text, key_evidence_domain_id uuid, key_purpose text,
  key_valid_from timestamptz, key_valid_to timestamptz, key_revoked_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_code IS NOT NULL AND p_code ~ '^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$' THEN
    RETURN QUERY
      SELECT 'match'::text, s.id, s.artifact_hash, r.receipt_payload, r.payload_digest_sha256, r.signature,
             k.key_base64url, k.evidence_domain_id, k.purpose, k.valid_from, k.valid_to, k.revoked_at
        FROM evidence.submission_confirmation_code c
        JOIN evidence.submission_receipt r
          ON r.submission_id = c.submission_id AND r.institution_id = c.institution_id
        JOIN evidence.submission s ON s.id = r.submission_id AND s.institution_id = r.institution_id
        JOIN evidence.signing_key k ON k.key_id = r.key_id AND k.key_version = r.key_version
       WHERE c.code = p_code AND NOT evidence.submission_withdrawn(s.id);
    IF FOUND THEN RETURN; END IF;
  END IF;
  RETURN QUERY SELECT 'no_match'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::jsonb,
    NULL::text, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz;
END
$$;
REVOKE ALL ON FUNCTION app.public_receipt_verification_by_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_receipt_verification_by_code(text) TO ductus_app;

CREATE OR REPLACE FUNCTION app.read_submission_receipt(p_submission_id uuid)
RETURNS TABLE(outcome text,receipt_payload text,payload_digest_sha256 text,signature jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  -- A withdrawn or returned submission reads as one that is not there.
  PERFORM 1 FROM evidence.submission s
    WHERE s.id=p_submission_id AND s.institution_id=v_actor.institution_id AND s.principal_id=v_actor.user_id
      AND NOT evidence.submission_withdrawn(s.id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
    FROM evidence.submission_receipt r
    WHERE r.submission_id=p_submission_id AND r.institution_id=v_actor.institution_id
      AND r.principal_id=v_actor.user_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'none'::text,NULL::text,NULL::text,NULL::jsonb;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.read_submission_receipt(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_submission_receipt(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Forward only (docs/BACKEND.md §6): going down would confirm withdrawn
-- submissions again; a local database is made again with db:up.
DO $$
BEGIN
  RAISE EXCEPTION 'F4S-V4-POTVRDA (20261221060000) does not go down; recreate the local database';
END
$$;
