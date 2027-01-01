-- migrate:up
-- R-203: the receipt of a submission that waited for its record is signed by
-- the worker once the record is confirmed; nobody has to ask for it again.
--
--   app.worker_submissions_awaiting_receipt   the submissions of a domain whose
--                                             record is confirmed and that have
--                                             no receipt yet
--   app.worker_prepare_submission_receipt     freezes the text to sign
--   app.worker_attach_submission_receipt      binds the signature
--
-- The text and the checks of the key stay in one place: the two functions of the
-- web process and the two of the worker call the same internal ones
-- (evidence.freeze_submission_receipt, evidence.bind_submission_receipt), so the
-- receipt is the same v2 receipt whoever signs it. An incomplete or unreadable
-- record is never listed: a v2 receipt has no value for it. No table, row or
-- signed byte changes.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The caller has checked who asks and that the record is the submitted one.
CREATE FUNCTION evidence.freeze_submission_receipt(
  p_submission_id uuid, p_document_id text, p_evidence_domain_id uuid, p_evidence_package_id text,
  p_head_segment_hash text, p_segments jsonb, p_key_id text, p_key_version text)
RETURNS TABLE (outcome text, issuance_id uuid, receipt_payload text, payload_digest_sha256 text)
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_submission evidence.submission%ROWTYPE;
  v_key evidence.signing_key%ROWTYPE;
  v_time timestamptz;
  v_payload text;
  v_evidence_record text;
BEGIN
  SELECT s.* INTO STRICT v_submission FROM evidence.submission s WHERE s.id = p_submission_id;
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id=p_key_id FOR SHARE;
  -- clock_timestamp, after reconstruction/record and while holding the key:
  -- transaction-start now() would backdate an issuance that waited on locks.
  v_time:=pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_key.key_version<>p_key_version OR v_key.purpose<>'receipt' OR v_key.algorithm<>'Ed25519'
     OR v_key.institution_id<>v_submission.institution_id OR v_key.evidence_domain_id<>p_evidence_domain_id
     OR v_key.revoked_at IS NOT NULL OR v_time<v_key.valid_from
     OR (v_key.valid_to IS NOT NULL AND v_time>=v_key.valid_to) OR v_time<v_submission.requested_at THEN
    RETURN QUERY SELECT 'key_unavailable'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  -- OS-2: the client's statement on any segment of the submitted record.
  v_evidence_record := CASE WHEN EXISTS (
    SELECT 1 FROM evidence.steps_not_received y
      JOIN evidence.receipt c ON c.id = y.receipt_id AND c.evidence_package_id = y.evidence_package_id
      JOIN evidence.segment g ON g.id = c.segment_id AND g.evidence_package_id = c.evidence_package_id
     WHERE y.document_id = p_document_id AND y.evidence_package_id = p_evidence_package_id
       AND y.institution_id = v_submission.institution_id
       AND g.segment_hash IN (SELECT e.segment ->> 'segmentHash'
                                FROM pg_catalog.jsonb_array_elements(p_segments) AS e (segment)))
    THEN 'with_gaps' ELSE 'continuous' END;
  -- Flat, fixed ASCII keys in UTF16 order; to_json escapes each string without
  -- whitespace or Unicode normalization. UTC6 preserves database microseconds.
  v_payload:=pg_catalog.format(
    '{"afterDeadline":%s,"artifactSha256":%s,"assignmentId":%s,"assignmentVersion":%s,"documentId":%s,'
    '"dueAt":%s,"evidenceDomainId":%s,"evidenceHeadSegmentHash":%s,"evidencePackageId":%s,'
    '"evidenceRecord":%s,"principalId":%s,"receiptSchema":"ductus-submission-receipt-v2",'
    '"requestedAt":%s,"revision":%s,"signedAt":%s,"submissionId":%s}',
    v_submission.after_deadline::text,pg_catalog.to_json(v_submission.artifact_hash)::text,
    pg_catalog.to_json(v_submission.assignment_id)::text,v_submission.assignment_version,
    pg_catalog.to_json(p_document_id)::text,
    pg_catalog.to_json(pg_catalog.to_char(v_submission.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    pg_catalog.to_json(p_evidence_domain_id)::text,pg_catalog.to_json(p_head_segment_hash)::text,
    pg_catalog.to_json(p_evidence_package_id)::text,pg_catalog.to_json(v_evidence_record)::text,pg_catalog.to_json(v_submission.principal_id)::text,
    pg_catalog.to_json(pg_catalog.to_char(v_submission.requested_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    v_submission.revision,pg_catalog.to_json(pg_catalog.to_char(v_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    pg_catalog.to_json(v_submission.id)::text);
  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
    (submission_id,institution_id,principal_id,key_id,key_version,signed_at,receipt_payload,payload_digest_sha256)
    VALUES(v_submission.id,v_submission.institution_id,v_submission.principal_id,v_key.key_id,v_key.key_version,v_time,v_payload,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload,'UTF8')),'hex'))
    RETURNING 'prepared'::text,i.id,i.receipt_payload,i.payload_digest_sha256;
END
$$;
REVOKE ALL ON FUNCTION evidence.freeze_submission_receipt(uuid, text, uuid, text, text, jsonb, text, text) FROM PUBLIC;

-- The envelope of attach_receipt_signature: exactly these keys, Ed25519,
-- raw, and 64 signature bytes in canonical unpadded base64url.
CREATE FUNCTION evidence.submission_receipt_signature_valid(p_payload_digest_sha256 text, p_signature jsonb)
RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  -- One check per statement, so no part runs on a value of the wrong type.
  IF p_payload_digest_sha256 IS NULL OR p_payload_digest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_signature IS NULL OR pg_catalog.jsonb_typeof(p_signature) <> 'object' THEN
    RETURN false;
  END IF;
  IF (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_signature) AS k)
     IS DISTINCT FROM ARRAY['algorithm','keyId','keyVersion','signatureBase64Url','signatureEncoding'] THEN
    RETURN false;
  END IF;
  RETURN p_signature->'algorithm' = '"Ed25519"'::jsonb AND p_signature->'signatureEncoding' = '"raw"'::jsonb
     AND pg_catalog.jsonb_typeof(p_signature->'keyId') = 'string'
     AND pg_catalog.jsonb_typeof(p_signature->'keyVersion') = 'string'
     AND pg_catalog.jsonb_typeof(p_signature->'signatureBase64Url') = 'string'
     AND (p_signature->>'signatureBase64Url') ~ '^[A-Za-z0-9_-]{85}[AQgw]$';
END
$$;
REVOKE ALL ON FUNCTION evidence.submission_receipt_signature_valid(text, jsonb) FROM PUBLIC;

-- The caller holds the row of the submission, so two binds of it wait for each other.
CREATE FUNCTION evidence.bind_submission_receipt(p_issuance_id uuid, p_payload_digest_sha256 text, p_signature jsonb)
RETURNS TABLE (outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_issuance evidence.submission_receipt_issuance%ROWTYPE;
  v_key evidence.signing_key%ROWTYPE;
BEGIN
  SELECT i.* INTO STRICT v_issuance FROM evidence.submission_receipt_issuance i WHERE i.id = p_issuance_id;
  -- Held until commit, so a revocation waits for this bind.
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id=v_issuance.key_id FOR SHARE;

  IF EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id) THEN
    RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id;
    RETURN;
  END IF;
  IF p_payload_digest_sha256<>v_issuance.payload_digest_sha256 THEN
    RETURN QUERY SELECT 'digest_mismatch'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF p_signature->>'keyId'<>v_issuance.key_id OR p_signature->>'keyVersion'<>v_issuance.key_version THEN
    RETURN QUERY SELECT 'key_mismatch'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF v_key.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'key_revoked'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  -- Valid at the frozen signedAt and still valid now, by a fresh DB clock.
  IF v_key.valid_from>v_issuance.signed_at
     OR (v_key.valid_to IS NOT NULL AND (v_issuance.signed_at>=v_key.valid_to
         OR pg_catalog.clock_timestamp()>=v_key.valid_to)) THEN
    RETURN QUERY SELECT 'key_not_valid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;

  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
    (submission_id,institution_id,principal_id,issuance_id,key_id,key_version,signed_at,
     receipt_payload,payload_digest_sha256,signature)
    VALUES(v_issuance.submission_id,v_issuance.institution_id,v_issuance.principal_id,v_issuance.id,
      v_issuance.key_id,v_issuance.key_version,v_issuance.signed_at,v_issuance.receipt_payload,
      v_issuance.payload_digest_sha256,p_signature)
    RETURNING 'attached'::text,r.receipt_payload,r.payload_digest_sha256,r.signature;
END
$$;
REVOKE ALL ON FUNCTION evidence.bind_submission_receipt(uuid, text, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.prepare_submission_receipt(p_submission_id uuid, p_key_id text, p_key_version text)
 RETURNS TABLE(outcome text, issuance_id uuid, receipt_payload text, payload_digest_sha256 text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_submission evidence.submission%ROWTYPE;
  v_record record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  IF p_submission_id IS NULL OR p_key_id IS NULL OR p_key_version IS NULL
     OR length(p_key_id) NOT BETWEEN 1 AND 256 OR length(p_key_version) NOT BETWEEN 1 AND 256 THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  SELECT s.* INTO v_submission FROM evidence.submission s
    WHERE s.id=p_submission_id AND s.institution_id=v_actor.institution_id AND app.team_submission_acts_for(s.assignment_id,s.principal_id,v_actor.user_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  -- Match record_submission's lock order: membership before the key.
  PERFORM 1 FROM app.lock_student_assignment(v_submission.assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.recorded_submission_for_receipt(
      v_submission.submission_request_id, v_submission.id)) THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  SELECT * INTO v_record FROM app.read_submission_record(v_submission.submission_request_id);
  IF v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
     OR v_record.content_hash IS DISTINCT FROM v_submission.artifact_hash
     OR v_submission.revision NOT BETWEEN 1 AND 9007199254740991 THEN
    RETURN QUERY SELECT 'unavailable'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  RETURN QUERY SELECT f.* FROM evidence.freeze_submission_receipt(v_submission.id, v_record.document_id,
    v_record.evidence_domain_id, v_record.evidence_package_id, v_record.head_segment_hash, v_record.segments,
    p_key_id, p_key_version) AS f;
END
$function$;

CREATE OR REPLACE FUNCTION app.attach_submission_receipt(p_issuance_id uuid, p_payload_digest_sha256 text, p_signature jsonb)
 RETURNS TABLE(outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_issuance evidence.submission_receipt_issuance%ROWTYPE;
  v_assignment_id uuid;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF p_issuance_id IS NULL OR NOT evidence.submission_receipt_signature_valid(p_payload_digest_sha256, p_signature) THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;

  SELECT i.* INTO v_issuance FROM evidence.submission_receipt_issuance i
    WHERE i.id=p_issuance_id AND i.institution_id=v_actor.institution_id AND app.team_submission_acts_for(
      (SELECT s.assignment_id FROM evidence.submission s WHERE s.id=i.submission_id),i.principal_id,v_actor.user_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  SELECT s.assignment_id INTO v_assignment_id FROM evidence.submission s
    WHERE s.id=v_issuance.submission_id AND s.institution_id=v_issuance.institution_id;
  -- prepare_submission_receipt's lock order: membership, then the key. The
  -- submission row in between serializes two binds of the same submission.
  PERFORM 1 FROM app.lock_student_assignment(v_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  PERFORM 1 FROM evidence.submission s
    WHERE s.id=v_issuance.submission_id AND s.institution_id=v_issuance.institution_id FOR NO KEY UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
    WHERE s.id = v_issuance.submission_id
  ) THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  RETURN QUERY SELECT b.* FROM evidence.bind_submission_receipt(v_issuance.id, p_payload_digest_sha256, p_signature) AS b;
END
$function$;

-- The worker read the record to its end, unbroken, and it gives the submitted
-- text. Before R-203 only such a submission was recorded, so its verdict is enough.
CREATE FUNCTION evidence.submission_record_confirmed(p_submission_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM evidence.submission_reconstruction b
                  WHERE b.submission_id = p_submission_id AND b.status = 'verified')
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_record_check c
                      WHERE c.submission_id = p_submission_id AND c.state IN ('incomplete', 'unreadable'))
$$;
REVOKE ALL ON FUNCTION evidence.submission_record_confirmed(uuid) FROM PUBLIC;

-- A submission whose text is being signed right now, or could not be signed a
-- moment ago, rests for fifteen minutes: the web process is not overtaken and an
-- outage of the signer does not fill the issuance table.
CREATE FUNCTION app.worker_submissions_awaiting_receipt(p_evidence_domain_id uuid, p_limit integer, p_after uuid)
RETURNS TABLE (submission_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_evidence_domain_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'invalid worker request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT s.id
      FROM evidence.submission s
      JOIN evidence.submission_request q ON q.id = s.submission_request_id
      JOIN evidence.package k
        ON k.document_id = q.document_id AND k.institution_id = q.institution_id AND k.principal_id = q.principal_id
     WHERE k.evidence_domain_id = p_evidence_domain_id
       AND (p_after IS NULL OR s.id > p_after)
       AND evidence.submission_record_confirmed(s.id)
       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt_issuance i
                        WHERE i.submission_id = s.id AND i.signed_at > pg_catalog.now() - interval '15 minutes')
       AND NOT evidence.submission_withdrawn(s.id)
     ORDER BY s.id
     LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION app.worker_submissions_awaiting_receipt(uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_submissions_awaiting_receipt(uuid, integer, uuid) TO ductus_worker;

CREATE FUNCTION app.worker_prepare_submission_receipt(
  p_evidence_domain_id uuid, p_submission_id uuid, p_key_id text, p_key_version text)
RETURNS TABLE (outcome text, issuance_id uuid, receipt_payload text, payload_digest_sha256 text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_submission evidence.submission%ROWTYPE;
  v_record record;
BEGIN
  IF p_evidence_domain_id IS NULL OR p_submission_id IS NULL OR p_key_id IS NULL OR p_key_version IS NULL
     OR length(p_key_id) NOT BETWEEN 1 AND 256 OR length(p_key_version) NOT BETWEEN 1 AND 256 THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
  END IF;
  SELECT s.* INTO v_submission FROM evidence.submission s WHERE s.id = p_submission_id;
  SELECT * INTO v_record FROM app.worker_submission_record(p_evidence_domain_id, p_submission_id);
  IF v_submission.id IS NULL OR v_record.outcome IS DISTINCT FROM 'found' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
  END IF;
  -- Nothing is signed that the check has not confirmed.
  IF evidence.submission_record_confirmed(p_submission_id) IS NOT TRUE
     OR evidence.submission_withdrawn(p_submission_id)
     OR v_record.revision IS DISTINCT FROM v_submission.revision
     OR v_record.content_hash IS DISTINCT FROM v_submission.artifact_hash
     OR v_submission.revision NOT BETWEEN 1 AND 9007199254740991 THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
  END IF;
  RETURN QUERY SELECT f.* FROM evidence.freeze_submission_receipt(v_submission.id, v_record.document_id,
    v_record.evidence_domain_id, v_record.evidence_package_id, v_record.head_segment_hash, v_record.segments,
    p_key_id, p_key_version) AS f;
END
$$;
REVOKE ALL ON FUNCTION app.worker_prepare_submission_receipt(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_prepare_submission_receipt(uuid, uuid, text, text) TO ductus_worker;

CREATE FUNCTION app.worker_attach_submission_receipt(
  p_evidence_domain_id uuid, p_issuance_id uuid, p_payload_digest_sha256 text, p_signature jsonb)
RETURNS TABLE (outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_submission_id uuid;
BEGIN
  IF p_evidence_domain_id IS NULL OR p_issuance_id IS NULL
     OR NOT evidence.submission_receipt_signature_valid(p_payload_digest_sha256, p_signature) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::text, NULL::jsonb; RETURN;
  END IF;
  SELECT i.submission_id INTO v_submission_id
    FROM evidence.submission_receipt_issuance i
    JOIN evidence.signing_key k ON k.key_id = i.key_id
   WHERE i.id = p_issuance_id AND k.evidence_domain_id = p_evidence_domain_id;
  -- The submission, then the key: the order of attach_submission_receipt.
  PERFORM 1 FROM evidence.submission s WHERE s.id = v_submission_id FOR NO KEY UPDATE;
  IF NOT FOUND OR evidence.submission_record_confirmed(v_submission_id) IS NOT TRUE
     OR evidence.submission_withdrawn(v_submission_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::jsonb; RETURN;
  END IF;
  RETURN QUERY SELECT b.* FROM evidence.bind_submission_receipt(p_issuance_id, p_payload_digest_sha256, p_signature) AS b;
END
$$;
REVOKE ALL ON FUNCTION app.worker_attach_submission_receipt(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_attach_submission_receipt(uuid, uuid, text, jsonb) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_attach_submission_receipt(uuid, uuid, text, jsonb);
DROP FUNCTION app.worker_prepare_submission_receipt(uuid, uuid, text, text);
DROP FUNCTION app.worker_submissions_awaiting_receipt(uuid, integer, uuid);
CREATE OR REPLACE FUNCTION app.prepare_submission_receipt(p_submission_id uuid, p_key_id text, p_key_version text)
 RETURNS TABLE(outcome text, issuance_id uuid, receipt_payload text, payload_digest_sha256 text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_submission evidence.submission%ROWTYPE;
  v_record record;
  v_key evidence.signing_key%ROWTYPE;
  v_time timestamptz;
  v_payload text;
  v_evidence_record text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  IF p_submission_id IS NULL OR p_key_id IS NULL OR p_key_version IS NULL
     OR length(p_key_id) NOT BETWEEN 1 AND 256 OR length(p_key_version) NOT BETWEEN 1 AND 256 THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  SELECT s.* INTO v_submission FROM evidence.submission s
    WHERE s.id=p_submission_id AND s.institution_id=v_actor.institution_id AND app.team_submission_acts_for(s.assignment_id,s.principal_id,v_actor.user_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  -- Match record_submission's lock order: membership before the key.
  PERFORM 1 FROM app.lock_student_assignment(v_submission.assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.recorded_submission_for_receipt(
      v_submission.submission_request_id, v_submission.id)) THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  SELECT * INTO v_record FROM app.read_submission_record(v_submission.submission_request_id);
  IF v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
     OR v_record.content_hash IS DISTINCT FROM v_submission.artifact_hash
     OR v_submission.revision NOT BETWEEN 1 AND 9007199254740991 THEN
    RETURN QUERY SELECT 'unavailable'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id=p_key_id FOR SHARE;
  -- clock_timestamp, after reconstruction/record and while holding the key:
  -- transaction-start now() would backdate an issuance that waited on locks.
  v_time:=pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_key.key_version<>p_key_version OR v_key.purpose<>'receipt' OR v_key.algorithm<>'Ed25519'
     OR v_key.institution_id<>v_actor.institution_id OR v_key.evidence_domain_id<>v_record.evidence_domain_id
     OR v_key.revoked_at IS NOT NULL OR v_time<v_key.valid_from
     OR (v_key.valid_to IS NOT NULL AND v_time>=v_key.valid_to) OR v_time<v_submission.requested_at THEN
    RETURN QUERY SELECT 'key_unavailable'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
  -- OS-2: the client's statement on any segment of the submitted record.
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM app.replay_steps_not_received_marks(v_record.document_id, ARRAY(
             SELECT e.segment ->> 'segmentHash' FROM pg_catalog.jsonb_array_elements(v_record.segments) AS e (segment))))
         THEN 'with_gaps' ELSE 'continuous' END
    INTO v_evidence_record;
  -- Flat, fixed ASCII keys in UTF16 order; to_json escapes each string without
  -- whitespace or Unicode normalization. UTC6 preserves database microseconds.
  v_payload:=pg_catalog.format(
    '{"afterDeadline":%s,"artifactSha256":%s,"assignmentId":%s,"assignmentVersion":%s,"documentId":%s,'
    '"dueAt":%s,"evidenceDomainId":%s,"evidenceHeadSegmentHash":%s,"evidencePackageId":%s,'
    '"evidenceRecord":%s,"principalId":%s,"receiptSchema":"ductus-submission-receipt-v2",'
    '"requestedAt":%s,"revision":%s,"signedAt":%s,"submissionId":%s}',
    v_submission.after_deadline::text,pg_catalog.to_json(v_submission.artifact_hash)::text,
    pg_catalog.to_json(v_submission.assignment_id)::text,v_submission.assignment_version,
    pg_catalog.to_json(v_record.document_id)::text,
    pg_catalog.to_json(pg_catalog.to_char(v_submission.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    pg_catalog.to_json(v_record.evidence_domain_id)::text,pg_catalog.to_json(v_record.head_segment_hash)::text,
    pg_catalog.to_json(v_record.evidence_package_id)::text,pg_catalog.to_json(v_evidence_record)::text,pg_catalog.to_json(v_submission.principal_id)::text,
    pg_catalog.to_json(pg_catalog.to_char(v_submission.requested_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    v_submission.revision,pg_catalog.to_json(pg_catalog.to_char(v_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
    pg_catalog.to_json(v_submission.id)::text);
  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
    (submission_id,institution_id,principal_id,key_id,key_version,signed_at,receipt_payload,payload_digest_sha256)
    VALUES(v_submission.id,v_actor.institution_id,v_submission.principal_id,v_key.key_id,v_key.key_version,v_time,v_payload,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload,'UTF8')),'hex'))
    RETURNING 'prepared'::text,i.id,i.receipt_payload,i.payload_digest_sha256;
END
$function$;

CREATE OR REPLACE FUNCTION app.attach_submission_receipt(p_issuance_id uuid, p_payload_digest_sha256 text, p_signature jsonb)
 RETURNS TABLE(outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor record;
  v_issuance evidence.submission_receipt_issuance%ROWTYPE;
  v_assignment_id uuid;
  v_key evidence.signing_key%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  -- The envelope of attach_receipt_signature: exactly these keys, Ed25519,
  -- raw, and 64 signature bytes in canonical unpadded base64url.
  IF p_issuance_id IS NULL OR p_payload_digest_sha256 IS NULL OR p_payload_digest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_signature IS NULL OR pg_catalog.jsonb_typeof(p_signature)<>'object' THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_signature) AS k)
     IS DISTINCT FROM ARRAY['algorithm','keyId','keyVersion','signatureBase64Url','signatureEncoding'] THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF p_signature->'algorithm'<>'"Ed25519"'::jsonb OR p_signature->'signatureEncoding'<>'"raw"'::jsonb
     OR pg_catalog.jsonb_typeof(p_signature->'keyId')<>'string'
     OR pg_catalog.jsonb_typeof(p_signature->'keyVersion')<>'string'
     OR pg_catalog.jsonb_typeof(p_signature->'signatureBase64Url')<>'string'
     OR (p_signature->>'signatureBase64Url') !~ '^[A-Za-z0-9_-]{85}[AQgw]$' THEN
    RETURN QUERY SELECT 'invalid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;

  SELECT i.* INTO v_issuance FROM evidence.submission_receipt_issuance i
    WHERE i.id=p_issuance_id AND i.institution_id=v_actor.institution_id AND app.team_submission_acts_for(
      (SELECT s.assignment_id FROM evidence.submission s WHERE s.id=i.submission_id),i.principal_id,v_actor.user_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  SELECT s.assignment_id INTO v_assignment_id FROM evidence.submission s
    WHERE s.id=v_issuance.submission_id AND s.institution_id=v_issuance.institution_id;
  -- prepare_submission_receipt's lock order: membership, then the key. The
  -- submission row in between serializes two binds of the same submission.
  PERFORM 1 FROM app.lock_student_assignment(v_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  PERFORM 1 FROM evidence.submission s
    WHERE s.id=v_issuance.submission_id AND s.institution_id=v_issuance.institution_id FOR NO KEY UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
    WHERE s.id = v_issuance.submission_id
  ) THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  -- Held until commit, so a revocation waits for this bind.
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id=v_issuance.key_id FOR SHARE;

  IF EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id) THEN
    RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id;
    RETURN;
  END IF;
  IF p_payload_digest_sha256<>v_issuance.payload_digest_sha256 THEN
    RETURN QUERY SELECT 'digest_mismatch'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF p_signature->>'keyId'<>v_issuance.key_id OR p_signature->>'keyVersion'<>v_issuance.key_version THEN
    RETURN QUERY SELECT 'key_mismatch'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  IF v_key.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'key_revoked'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
  -- Valid at the frozen signedAt and still valid now, by a fresh DB clock.
  IF v_key.valid_from>v_issuance.signed_at
     OR (v_key.valid_to IS NOT NULL AND (v_issuance.signed_at>=v_key.valid_to
         OR pg_catalog.clock_timestamp()>=v_key.valid_to)) THEN
    RETURN QUERY SELECT 'key_not_valid'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;

  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
    (submission_id,institution_id,principal_id,issuance_id,key_id,key_version,signed_at,
     receipt_payload,payload_digest_sha256,signature)
    VALUES(v_issuance.submission_id,v_issuance.institution_id,v_issuance.principal_id,v_issuance.id,
      v_issuance.key_id,v_issuance.key_version,v_issuance.signed_at,v_issuance.receipt_payload,
      v_issuance.payload_digest_sha256,p_signature)
    RETURNING 'attached'::text,r.receipt_payload,r.payload_digest_sha256,r.signature;
END
$function$;
DROP FUNCTION evidence.bind_submission_receipt(uuid, text, jsonb);
DROP FUNCTION evidence.submission_receipt_signature_valid(text, jsonb);
DROP FUNCTION evidence.freeze_submission_receipt(uuid, text, uuid, text, text, jsonb, text, text);
DROP FUNCTION evidence.submission_record_confirmed(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
RESET ROLE;
