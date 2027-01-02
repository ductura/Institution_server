-- migrate:up
-- R-203: the receipt of a submission whose record of origin is incomplete or
-- unreadable. It confirms the submitted text, its time and its deadline, and
-- says of the record only that its continuity is not confirmed: receipt schema
-- v4 (docs/contracts/submission-receipt-v4.md). Such a submission had no receipt.
--
--   evidence.submission_receipt_unconfirmed    the bound v4 receipts, append-only
--   app.my_unconfirmed_submission_receipt      ductus_app: the student's own one
--
-- The worker lists, prepares and attaches it with the functions it already has;
-- a submission gets one receipt, and its kind is the one that the check of the
-- record allows; the web process makes no v2 for an unconfirmed record either. A withdrawal names the digest of whichever receipt is bound.
-- The v2 table, its rows and its readers do not change.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The columns of evidence.submission_receipt, in its order.
CREATE TABLE evidence.submission_receipt_unconfirmed (
  submission_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  issuance_id uuid NOT NULL UNIQUE,
  key_id text NOT NULL,
  key_version text NOT NULL,
  signed_at timestamptz NOT NULL,
  receipt_payload text NOT NULL
    CHECK (receipt_payload::jsonb ->> 'receiptSchema' IS NOT DISTINCT FROM 'ductus-submission-receipt-v4'),
  payload_digest_sha256 text NOT NULL,
  signature jsonb NOT NULL,
  FOREIGN KEY (issuance_id, submission_id, institution_id, principal_id)
    REFERENCES evidence.submission_receipt_issuance (id, submission_id, institution_id, principal_id),
  CHECK (payload_digest_sha256 = encode(sha256(convert_to(receipt_payload, 'UTF8')), 'hex')),
  CHECK (signature ->> 'keyId' = key_id AND signature ->> 'keyVersion' = key_version)
);
CREATE TRIGGER submission_receipt_unconfirmed_immutable BEFORE UPDATE OR DELETE
  ON evidence.submission_receipt_unconfirmed
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_receipt_unconfirmed_no_truncate BEFORE TRUNCATE
  ON evidence.submission_receipt_unconfirmed
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();
-- The same notices as for a v2 receipt: the student's and the teachers'.
CREATE TRIGGER submission_receipt_unconfirmed_notify AFTER INSERT
  ON evidence.submission_receipt_unconfirmed
  FOR EACH ROW EXECUTE FUNCTION app.notify_bound_receipt();
ALTER TABLE evidence.submission_receipt_unconfirmed ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_receipt_unconfirmed FORCE ROW LEVEL SECURITY;
CREATE POLICY submission_receipt_unconfirmed_owner ON evidence.submission_receipt_unconfirmed
  TO ductus_evidence USING (true) WITH CHECK (true);

-- The check is done and did not confirm the record. Never true together with
-- submission_record_confirmed; both are false while the check waits.
CREATE FUNCTION evidence.submission_record_unconfirmed(p_submission_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM evidence.submission_record_check c
                  WHERE c.submission_id = p_submission_id AND c.state IN ('incomplete', 'unreadable'))
      OR EXISTS (SELECT 1 FROM evidence.submission_reconstruction b
                  WHERE b.submission_id = p_submission_id AND b.status = 'mismatch')
$$;
REVOKE ALL ON FUNCTION evidence.submission_record_unconfirmed(uuid) FROM PUBLIC;

DO $patch$
DECLARE
  v_patch record;
  v_body text;
BEGIN
  FOR v_patch IN SELECT * FROM (VALUES
    (1, 'evidence.freeze_submission_receipt(uuid,text,uuid,text,text,jsonb,text,text)',
$old$  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
$old$,
$new$  -- R-203: without a confirmed record no head is named and no gap is claimed.
  IF p_head_segment_hash IS NULL THEN
    v_payload:=pg_catalog.format(
      '{"afterDeadline":%s,"artifactSha256":%s,"assignmentId":%s,"assignmentVersion":%s,"documentId":%s,'
      '"dueAt":%s,"evidenceDomainId":%s,"evidencePackageId":%s,"evidenceRecord":"continuity_not_confirmed",'
      '"principalId":%s,"receiptSchema":"ductus-submission-receipt-v4",'
      '"requestedAt":%s,"revision":%s,"signedAt":%s,"submissionId":%s}',
      v_submission.after_deadline::text,pg_catalog.to_json(v_submission.artifact_hash)::text,
      pg_catalog.to_json(v_submission.assignment_id)::text,v_submission.assignment_version,
      pg_catalog.to_json(p_document_id)::text,
      pg_catalog.to_json(pg_catalog.to_char(v_submission.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      pg_catalog.to_json(p_evidence_domain_id)::text,pg_catalog.to_json(p_evidence_package_id)::text,
      pg_catalog.to_json(v_submission.principal_id)::text,
      pg_catalog.to_json(pg_catalog.to_char(v_submission.requested_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      v_submission.revision,pg_catalog.to_json(pg_catalog.to_char(v_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      pg_catalog.to_json(v_submission.id)::text);
  END IF;
  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
$new$),
    (2, 'evidence.bind_submission_receipt(uuid,text,jsonb)',
$old$  IF EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id) THEN
    RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id;
    RETURN;
  END IF;
$old$,
$new$  -- R-203: one receipt for a submission, of either kind.
  RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id
    UNION ALL SELECT 'existing'::text,u.receipt_payload,u.payload_digest_sha256,u.signature
      FROM evidence.submission_receipt_unconfirmed u WHERE u.submission_id=v_issuance.submission_id;
  IF FOUND THEN
    RETURN;
  END IF;
$new$),
    (3, 'evidence.bind_submission_receipt(uuid,text,jsonb)',
$old$  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
$old$,
$new$  IF v_issuance.receipt_payload::jsonb ->> 'receiptSchema' = 'ductus-submission-receipt-v4' THEN
    RETURN QUERY INSERT INTO evidence.submission_receipt_unconfirmed AS u
      (submission_id,institution_id,principal_id,issuance_id,key_id,key_version,signed_at,
       receipt_payload,payload_digest_sha256,signature)
      VALUES(v_issuance.submission_id,v_issuance.institution_id,v_issuance.principal_id,v_issuance.id,
        v_issuance.key_id,v_issuance.key_version,v_issuance.signed_at,v_issuance.receipt_payload,
        v_issuance.payload_digest_sha256,p_signature)
      RETURNING 'attached'::text,u.receipt_payload,u.payload_digest_sha256,u.signature;
    RETURN;
  END IF;
  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
$new$),
    (4, 'app.worker_submissions_awaiting_receipt(uuid,integer,uuid)',
$old$       AND evidence.submission_record_confirmed(s.id)
$old$,
$new$       AND (evidence.submission_record_confirmed(s.id) OR evidence.submission_record_unconfirmed(s.id))
$new$),
    (5, 'app.worker_submissions_awaiting_receipt(uuid,integer,uuid)',
$old$       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id = s.id)
$old$,
$new$       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt_unconfirmed u WHERE u.submission_id = s.id)
$new$),
    (6, 'app.worker_prepare_submission_receipt(uuid,uuid,text,text)',
$old$  SELECT * INTO v_record FROM app.worker_submission_record(p_evidence_domain_id, p_submission_id);
$old$,
$new$  -- R-203: the record is incomplete or unreadable, so nothing is taken from it.
  IF evidence.submission_record_unconfirmed(p_submission_id) THEN
    SELECT k.id AS evidence_package_id, k.document_id INTO v_record
      FROM evidence.submission_request q
      JOIN evidence.package k
        ON k.document_id = q.document_id AND k.institution_id = q.institution_id AND k.principal_id = q.principal_id
     WHERE q.id = v_submission.submission_request_id AND k.evidence_domain_id = p_evidence_domain_id
     ORDER BY k.created_at DESC, k.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
    END IF;
    IF evidence.submission_withdrawn(p_submission_id)
       OR v_submission.revision NOT BETWEEN 1 AND 9007199254740991 THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
    END IF;
    RETURN QUERY SELECT f.* FROM evidence.freeze_submission_receipt(v_submission.id, v_record.document_id,
      p_evidence_domain_id, v_record.evidence_package_id, NULL, '[]'::jsonb, p_key_id, p_key_version) AS f;
    RETURN;
  END IF;
  SELECT * INTO v_record FROM app.worker_submission_record(p_evidence_domain_id, p_submission_id);
$new$),
    (7, 'app.worker_attach_submission_receipt(uuid,uuid,text,jsonb)',
$old$  IF NOT FOUND OR evidence.submission_record_confirmed(v_submission_id) IS NOT TRUE
$old$,
$new$  -- R-203: and the kind of receipt that the record allows now.
  IF NOT FOUND OR (SELECT i.receipt_payload::jsonb ->> 'receiptSchema'
                     FROM evidence.submission_receipt_issuance i WHERE i.id = p_issuance_id)
       IS DISTINCT FROM (CASE
         WHEN evidence.submission_record_confirmed(v_submission_id) THEN 'ductus-submission-receipt-v2'
         WHEN evidence.submission_record_unconfirmed(v_submission_id) THEN 'ductus-submission-receipt-v4' END)
$new$),
    (8, 'app.prepare_submission_receipt(uuid,text,text)',
$old$  IF v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
$old$,
$new$  -- R-203: and no receipt v2 for a record that the check found incomplete or unreadable.
  IF evidence.submission_record_unconfirmed(v_submission.id)
     OR v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
$new$),
    (9, 'app.attach_submission_receipt(uuid,text,jsonb)',
$old$  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
$old$,
$new$  IF evidence.submission_record_unconfirmed(v_issuance.submission_id) OR NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
$new$),
    (10, 'app.withdraw_submission(uuid,text,text)',
$old$   WHERE r.submission_id = v_submission.id AND r.institution_id = v_submission.institution_id;
  IF NOT FOUND THEN
$old$,
$new$   WHERE r.submission_id = v_submission.id AND r.institution_id = v_submission.institution_id;
  IF NOT FOUND THEN
    -- R-203: the same columns; the withdrawal names the digest of this receipt.
    SELECT u.* INTO v_receipt
      FROM evidence.submission_receipt_unconfirmed u
     WHERE u.submission_id = v_submission.id AND u.institution_id = v_submission.institution_id;
  END IF;
  IF NOT FOUND THEN
$new$),
    (11, 'evidence.owner_separation_problems()',
$old$      ('submission_receipt_issuance', 'submission_receipt_issuance_no_truncate', 'evidence.reject_append_only_change', 34),
$old$,
$new$      ('submission_receipt_issuance', 'submission_receipt_issuance_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_notify', 'app.notify_bound_receipt', 5),
$new$)
  ) AS p (position, signature, old_text, new_text) ORDER BY p.position LOOP
    v_body := pg_catalog.pg_get_functiondef(v_patch.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_patch.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'R-203: unexpected body of % (%)', v_patch.signature, v_patch.position;
    END IF;
    EXECUTE pg_catalog.replace(v_body, v_patch.old_text, v_patch.new_text);
  END LOOP;
END
$patch$;

-- As submission_confirmation_code_of: the caller has checked the relation.
CREATE FUNCTION app.unconfirmed_submission_receipt_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.receipt_payload, u.payload_digest_sha256, u.signature
    FROM app.current_actor() a
    JOIN evidence.submission x
      ON x.assignment_id = p_assignment_id AND x.institution_id = a.institution_id
     AND x.principal_id = p_student_id AND NOT evidence.submission_withdrawn(x.id)
    JOIN evidence.submission_receipt_unconfirmed u
      ON u.submission_id = x.id AND u.institution_id = x.institution_id AND u.principal_id = x.principal_id
   WHERE a.institution_id IS NOT NULL
   ORDER BY x.requested_at DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.unconfirmed_submission_receipt_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unconfirmed_submission_receipt_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_unconfirmed_submission_receipt(p_assignment_id uuid)
RETURNS TABLE (outcome text, receipt_payload text, payload_digest_sha256 text, signature jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, r.receipt_payload, r.payload_digest_sha256, r.signature
    FROM (SELECT 1) AS one
    LEFT JOIN app.unconfirmed_submission_receipt_of(p_assignment_id, v_principal) r ON true;
END
$$;
REVOKE ALL ON FUNCTION app.my_unconfirmed_submission_receipt(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_unconfirmed_submission_receipt(uuid) TO ductus_app;

DO $patch$
DECLARE
  v_patch record;
  v_body text;
BEGIN
  FOR v_patch IN SELECT * FROM (VALUES
    (1, 'app.institution_exit_sources()',
$old$    ('evidence.submission_receipt_issuance', 27, '{}'::text[]),
$old$,
$new$    ('evidence.submission_receipt_issuance', 27, '{}'::text[]),
    ('evidence.submission_receipt_unconfirmed', 27, '{}'::text[]),
$new$)
  ) AS p (position, signature, old_text, new_text) ORDER BY p.position LOOP
    v_body := pg_catalog.pg_get_functiondef(v_patch.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_patch.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'R-203: unexpected body of % (%)', v_patch.signature, v_patch.position;
    END IF;
    EXECUTE pg_catalog.replace(v_body, v_patch.old_text, v_patch.new_text);
  END LOOP;
END
$patch$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $patch$
DECLARE
  v_patch record;
  v_body text;
BEGIN
  FOR v_patch IN SELECT * FROM (VALUES
    (1, 'app.institution_exit_sources()',
$old$    ('evidence.submission_receipt_issuance', 27, '{}'::text[]),
    ('evidence.submission_receipt_unconfirmed', 27, '{}'::text[]),
$old$,
$new$    ('evidence.submission_receipt_issuance', 27, '{}'::text[]),
$new$)
  ) AS p (position, signature, old_text, new_text) ORDER BY p.position LOOP
    v_body := pg_catalog.pg_get_functiondef(v_patch.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_patch.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'R-203: unexpected body of % (%)', v_patch.signature, v_patch.position;
    END IF;
    EXECUTE pg_catalog.replace(v_body, v_patch.old_text, v_patch.new_text);
  END LOOP;
END
$patch$;
DROP FUNCTION app.my_unconfirmed_submission_receipt(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.unconfirmed_submission_receipt_of(uuid, uuid);
DO $patch$
DECLARE
  v_patch record;
  v_body text;
BEGIN
  FOR v_patch IN SELECT * FROM (VALUES
    (1, 'evidence.freeze_submission_receipt(uuid,text,uuid,text,text,jsonb,text,text)',
$old$  -- R-203: without a confirmed record no head is named and no gap is claimed.
  IF p_head_segment_hash IS NULL THEN
    v_payload:=pg_catalog.format(
      '{"afterDeadline":%s,"artifactSha256":%s,"assignmentId":%s,"assignmentVersion":%s,"documentId":%s,'
      '"dueAt":%s,"evidenceDomainId":%s,"evidencePackageId":%s,"evidenceRecord":"continuity_not_confirmed",'
      '"principalId":%s,"receiptSchema":"ductus-submission-receipt-v4",'
      '"requestedAt":%s,"revision":%s,"signedAt":%s,"submissionId":%s}',
      v_submission.after_deadline::text,pg_catalog.to_json(v_submission.artifact_hash)::text,
      pg_catalog.to_json(v_submission.assignment_id)::text,v_submission.assignment_version,
      pg_catalog.to_json(p_document_id)::text,
      pg_catalog.to_json(pg_catalog.to_char(v_submission.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      pg_catalog.to_json(p_evidence_domain_id)::text,pg_catalog.to_json(p_evidence_package_id)::text,
      pg_catalog.to_json(v_submission.principal_id)::text,
      pg_catalog.to_json(pg_catalog.to_char(v_submission.requested_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      v_submission.revision,pg_catalog.to_json(pg_catalog.to_char(v_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,
      pg_catalog.to_json(v_submission.id)::text);
  END IF;
  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
$old$,
$new$  RETURN QUERY INSERT INTO evidence.submission_receipt_issuance AS i
$new$),
    (2, 'evidence.bind_submission_receipt(uuid,text,jsonb)',
$old$  -- R-203: one receipt for a submission, of either kind.
  RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id
    UNION ALL SELECT 'existing'::text,u.receipt_payload,u.payload_digest_sha256,u.signature
      FROM evidence.submission_receipt_unconfirmed u WHERE u.submission_id=v_issuance.submission_id;
  IF FOUND THEN
    RETURN;
  END IF;
$old$,
$new$  IF EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id) THEN
    RETURN QUERY SELECT 'existing'::text,r.receipt_payload,r.payload_digest_sha256,r.signature
      FROM evidence.submission_receipt r WHERE r.submission_id=v_issuance.submission_id;
    RETURN;
  END IF;
$new$),
    (3, 'evidence.bind_submission_receipt(uuid,text,jsonb)',
$old$  IF v_issuance.receipt_payload::jsonb ->> 'receiptSchema' = 'ductus-submission-receipt-v4' THEN
    RETURN QUERY INSERT INTO evidence.submission_receipt_unconfirmed AS u
      (submission_id,institution_id,principal_id,issuance_id,key_id,key_version,signed_at,
       receipt_payload,payload_digest_sha256,signature)
      VALUES(v_issuance.submission_id,v_issuance.institution_id,v_issuance.principal_id,v_issuance.id,
        v_issuance.key_id,v_issuance.key_version,v_issuance.signed_at,v_issuance.receipt_payload,
        v_issuance.payload_digest_sha256,p_signature)
      RETURNING 'attached'::text,u.receipt_payload,u.payload_digest_sha256,u.signature;
    RETURN;
  END IF;
  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
$old$,
$new$  RETURN QUERY INSERT INTO evidence.submission_receipt AS r
$new$),
    (4, 'app.worker_submissions_awaiting_receipt(uuid,integer,uuid)',
$old$       AND (evidence.submission_record_confirmed(s.id) OR evidence.submission_record_unconfirmed(s.id))
$old$,
$new$       AND evidence.submission_record_confirmed(s.id)
$new$),
    (5, 'app.worker_submissions_awaiting_receipt(uuid,integer,uuid)',
$old$       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt_unconfirmed u WHERE u.submission_id = s.id)
$old$,
$new$       AND NOT EXISTS (SELECT 1 FROM evidence.submission_receipt r WHERE r.submission_id = s.id)
$new$),
    (6, 'app.worker_prepare_submission_receipt(uuid,uuid,text,text)',
$old$  -- R-203: the record is incomplete or unreadable, so nothing is taken from it.
  IF evidence.submission_record_unconfirmed(p_submission_id) THEN
    SELECT k.id AS evidence_package_id, k.document_id INTO v_record
      FROM evidence.submission_request q
      JOIN evidence.package k
        ON k.document_id = q.document_id AND k.institution_id = q.institution_id AND k.principal_id = q.principal_id
     WHERE q.id = v_submission.submission_request_id AND k.evidence_domain_id = p_evidence_domain_id
     ORDER BY k.created_at DESC, k.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
    END IF;
    IF evidence.submission_withdrawn(p_submission_id)
       OR v_submission.revision NOT BETWEEN 1 AND 9007199254740991 THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text; RETURN;
    END IF;
    RETURN QUERY SELECT f.* FROM evidence.freeze_submission_receipt(v_submission.id, v_record.document_id,
      p_evidence_domain_id, v_record.evidence_package_id, NULL, '[]'::jsonb, p_key_id, p_key_version) AS f;
    RETURN;
  END IF;
  SELECT * INTO v_record FROM app.worker_submission_record(p_evidence_domain_id, p_submission_id);
$old$,
$new$  SELECT * INTO v_record FROM app.worker_submission_record(p_evidence_domain_id, p_submission_id);
$new$),
    (7, 'app.worker_attach_submission_receipt(uuid,uuid,text,jsonb)',
$old$  -- R-203: and the kind of receipt that the record allows now.
  IF NOT FOUND OR (SELECT i.receipt_payload::jsonb ->> 'receiptSchema'
                     FROM evidence.submission_receipt_issuance i WHERE i.id = p_issuance_id)
       IS DISTINCT FROM (CASE
         WHEN evidence.submission_record_confirmed(v_submission_id) THEN 'ductus-submission-receipt-v2'
         WHEN evidence.submission_record_unconfirmed(v_submission_id) THEN 'ductus-submission-receipt-v4' END)
$old$,
$new$  IF NOT FOUND OR evidence.submission_record_confirmed(v_submission_id) IS NOT TRUE
$new$),
    (8, 'app.prepare_submission_receipt(uuid,text,text)',
$old$  -- R-203: and no receipt v2 for a record that the check found incomplete or unreadable.
  IF evidence.submission_record_unconfirmed(v_submission.id)
     OR v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
$old$,
$new$  IF v_record.outcome IS DISTINCT FROM 'found' OR v_record.revision IS DISTINCT FROM v_submission.revision
$new$),
    (9, 'app.attach_submission_receipt(uuid,text,jsonb)',
$old$  IF evidence.submission_record_unconfirmed(v_issuance.submission_id) OR NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
$old$,
$new$  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
$new$),
    (10, 'app.withdraw_submission(uuid,text,text)',
$old$   WHERE r.submission_id = v_submission.id AND r.institution_id = v_submission.institution_id;
  IF NOT FOUND THEN
    -- R-203: the same columns; the withdrawal names the digest of this receipt.
    SELECT u.* INTO v_receipt
      FROM evidence.submission_receipt_unconfirmed u
     WHERE u.submission_id = v_submission.id AND u.institution_id = v_submission.institution_id;
  END IF;
  IF NOT FOUND THEN
$old$,
$new$   WHERE r.submission_id = v_submission.id AND r.institution_id = v_submission.institution_id;
  IF NOT FOUND THEN
$new$),
    (11, 'evidence.owner_separation_problems()',
$old$      ('submission_receipt_issuance', 'submission_receipt_issuance_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_immutable', 'evidence.reject_append_only_change', 27),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_no_truncate', 'evidence.reject_append_only_change', 34),
      ('submission_receipt_unconfirmed', 'submission_receipt_unconfirmed_notify', 'app.notify_bound_receipt', 5),
$old$,
$new$      ('submission_receipt_issuance', 'submission_receipt_issuance_no_truncate', 'evidence.reject_append_only_change', 34),
$new$)
  ) AS p (position, signature, old_text, new_text) ORDER BY p.position LOOP
    v_body := pg_catalog.pg_get_functiondef(v_patch.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_patch.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'R-203: unexpected body of % (%)', v_patch.signature, v_patch.position;
    END IF;
    EXECUTE pg_catalog.replace(v_body, v_patch.old_text, v_patch.new_text);
  END LOOP;
END
$patch$;
DROP FUNCTION evidence.submission_record_unconfirmed(uuid);
DROP TABLE evidence.submission_receipt_unconfirmed;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
RESET ROLE;
