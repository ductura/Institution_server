-- migrate:up
-- F4S-V4-SEGMENT (evidence: the bounds of a segment and of a resolution). Two
-- answers of the acceptance get stricter, and nothing else changes:
--
-- 1. evidence.validate_segment_descriptor_v2 refuses a segment whose
--    observedEndedAt lies more than two minutes past now(), the time of the
--    acceptance. The web process refuses it already (MAX_OBSERVED_AHEAD_MS);
--    now the database does too, for every overload that validates through it
--    (v2, v3, v4). It reads now(), so it is STABLE instead of IMMUTABLE; no
--    index, constraint or default uses it.
-- 2. The 11-argument app.commit_evidence_segment stores keep_local only when a
--    revision in (M, expected] was written by a segment of another session;
--    otherwise the commit answers 'invalid' and writes nothing. Retries and
--    every other answer are the same as in 20261220900000.
--
-- Both bodies are otherwise the live ones of 20261028000000 and
-- 20261220900000 verbatim; signatures, owners, SECURITY DEFINER, search_path
-- and grants are unchanged.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION evidence.validate_segment_descriptor_v2(p_descriptor jsonb, p_payload_sha256 text)
RETURNS TABLE (
  sequence_from bigint, sequence_to bigint, event_count integer, payload_bytes integer,
  observed_started_at timestamptz, observed_ended_at timestamptz
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_started timestamptz;
  v_ended timestamptz;
BEGIN
  IF pg_catalog.jsonb_typeof(p_descriptor) IS DISTINCT FROM 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_descriptor)) <> 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(p_descriptor) AS k(key)
       WHERE key NOT IN (
         'evidencePackageId', 'documentId', 'sessionId', 'segmentId', 'evidenceSchema',
         'canonicalization', 'hashAlgorithm', 'evidenceProfileId', 'sequenceFrom', 'sequenceTo',
         'eventCount', 'observedStartedAt', 'observedEndedAt', 'segmentHash',
         'predecessorSegmentHash', 'payloadBytes'
       )
     )
     OR EXISTS (
       SELECT 1 FROM (VALUES
         ('evidencePackageId'), ('documentId'), ('sessionId'), ('segmentId'), ('evidenceSchema'),
         ('canonicalization'), ('hashAlgorithm'), ('evidenceProfileId'), ('sequenceFrom'), ('sequenceTo'),
         ('eventCount'), ('observedStartedAt'), ('observedEndedAt'), ('segmentHash'),
         ('predecessorSegmentHash'), ('payloadBytes')
       ) AS required(key) WHERE NOT (p_descriptor ? required.key)
     )
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidencePackageId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'documentId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sessionId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'segmentId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidenceSchema') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'canonicalization') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'hashAlgorithm') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidenceProfileId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sequenceFrom') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sequenceTo') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'eventCount') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'observedStartedAt') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'observedEndedAt') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'segmentHash') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'payloadBytes') <> 'number' THEN
    RETURN;
  END IF;

  IF length(p_descriptor->>'evidencePackageId') NOT BETWEEN 1 AND 128
     OR p_descriptor->>'evidencePackageId' !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR length(p_descriptor->>'documentId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'documentId' <> pg_catalog.btrim(p_descriptor->>'documentId')
     OR p_descriptor->>'documentId' ~ '[[:cntrl:]]'
     OR length(p_descriptor->>'sessionId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'sessionId' <> pg_catalog.btrim(p_descriptor->>'sessionId')
     OR p_descriptor->>'sessionId' ~ '[[:cntrl:]]'
     OR length(p_descriptor->>'segmentId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'segmentId' <> pg_catalog.btrim(p_descriptor->>'segmentId')
     OR p_descriptor->>'segmentId' ~ '[[:cntrl:]]'
     OR p_descriptor->>'evidenceSchema' NOT IN ('ductus-evidence-segment-v2', 'ductus-evidence-segment-v3')
     OR p_descriptor->>'canonicalization' <> 'RFC8785-JCS'
     OR p_descriptor->>'hashAlgorithm' <> 'sha256'
     OR length(p_descriptor->>'evidenceProfileId') NOT BETWEEN 1 AND 120
     OR p_descriptor->>'evidenceProfileId' <> pg_catalog.btrim(p_descriptor->>'evidenceProfileId')
     OR p_descriptor->>'evidenceProfileId' ~ '[[:cntrl:]]'
     OR p_descriptor->>'segmentHash' !~ '^[0-9a-f]{64}$'
     OR p_descriptor->>'segmentHash' <> p_payload_sha256
     OR (p_descriptor->'predecessorSegmentHash' <> 'null'::jsonb
         AND (pg_catalog.jsonb_typeof(p_descriptor->'predecessorSegmentHash') <> 'string'
              OR p_descriptor->>'predecessorSegmentHash' !~ '^[0-9a-f]{64}$'))
     -- jsonb keeps an integral number written with a fraction (1.0) in that
     -- form; only plain digits may reach the bigint/integer casts below.
     OR p_descriptor->>'sequenceFrom' !~ '^[0-9]+$'
     OR p_descriptor->>'sequenceTo' !~ '^[0-9]+$'
     OR p_descriptor->>'eventCount' !~ '^[0-9]+$'
     OR p_descriptor->>'payloadBytes' !~ '^[0-9]+$'
     OR (p_descriptor->>'sequenceFrom')::numeric <> trunc((p_descriptor->>'sequenceFrom')::numeric)
     OR (p_descriptor->>'sequenceTo')::numeric <> trunc((p_descriptor->>'sequenceTo')::numeric)
     OR (p_descriptor->>'eventCount')::numeric <> trunc((p_descriptor->>'eventCount')::numeric)
     OR (p_descriptor->>'payloadBytes')::numeric <> trunc((p_descriptor->>'payloadBytes')::numeric)
     OR (p_descriptor->>'sequenceFrom')::numeric NOT BETWEEN 1 AND 9007199254740991
     OR (p_descriptor->>'sequenceTo')::numeric NOT BETWEEN 1 AND 9007199254740991
     OR (p_descriptor->>'eventCount')::numeric NOT BETWEEN 1 AND 5000
     OR (p_descriptor->>'payloadBytes')::numeric NOT BETWEEN 1 AND 2097152
     OR (p_descriptor->>'sequenceTo')::numeric - (p_descriptor->>'sequenceFrom')::numeric
        <> (p_descriptor->>'eventCount')::numeric - 1
     OR p_descriptor->>'observedStartedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[.]000Z$'
     OR p_descriptor->>'observedEndedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[.]000Z$' THEN
    RETURN;
  END IF;

  BEGIN
    v_started := (p_descriptor->>'observedStartedAt')::timestamptz;
    v_ended := (p_descriptor->>'observedEndedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;
  IF pg_catalog.to_char(v_started AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"') <> p_descriptor->>'observedStartedAt'
     OR pg_catalog.to_char(v_ended AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"') <> p_descriptor->>'observedEndedAt'
     OR v_ended < v_started
     -- F4S-07: the client names the time; the end may lie at most two
     -- minutes past the acceptance (the web process: MAX_OBSERVED_AHEAD_MS).
     OR v_ended > pg_catalog.now() + interval '2 minutes' THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT (p_descriptor->>'sequenceFrom')::bigint, (p_descriptor->>'sequenceTo')::bigint,
    (p_descriptor->>'eventCount')::integer, (p_descriptor->>'payloadBytes')::integer, v_started, v_ended;
END
$$;

CREATE OR REPLACE FUNCTION app.commit_evidence_segment(
  p_evidence_package_id text,
  p_client_request_id text,
  p_expected_revision bigint,
  p_initial_document_hash text,
  p_final_document_hash text,
  p_descriptor jsonb,
  p_payload_sha256 text,
  p_storage_ref text,
  p_snapshot text,
  p_ai_transfer_links jsonb,
  p_resolution jsonb
) RETURNS TABLE (
  outcome text,
  committed_revision bigint,
  receipt_payload text,
  receipt_id uuid,
  signature jsonb,
  current_revision bigint,
  document_hash text,
  head_segment_hash text,
  last_sequence_to bigint,
  resolution jsonb
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_base numeric;
  v_wanted jsonb;
  v_stored jsonb;
  v_inner record;
  v_receipt record;
  v_created_at timestamptz;
  v_marking boolean := false;
BEGIN
  -- The session first, as in the 10-argument function.
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- The resolution: NULL, or exactly {kind, conflictBaseRevision}.
  IF p_resolution IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_resolution) <> 'object'
       OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_resolution)) <> 2
       OR p_resolution->'kind' IS DISTINCT FROM '"keep_local"'::jsonb
       OR pg_catalog.jsonb_typeof(p_resolution->'conflictBaseRevision') IS DISTINCT FROM 'number'
       OR p_expected_revision IS NULL THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    v_base := (p_resolution->>'conflictBaseRevision')::numeric;
    IF v_base <> pg_catalog.trunc(v_base) OR v_base < 0 OR v_base >= p_expected_revision THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    v_wanted := pg_catalog.jsonb_build_object('kind', 'keep_local', 'conflictBaseRevision', v_base::bigint);
  END IF;

  -- One savepoint for the commit and its resolution. Only an error of the
  -- resolution row is caught; the inner call's own errors (ZD409, ZD422)
  -- propagate unchanged.
  BEGIN
    SELECT * INTO v_inner FROM app.commit_evidence_segment(
      p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
      p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links);

    IF v_inner.outcome = 'reserved' AND v_wanted IS NOT NULL THEN
      v_marking := true;
      SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, p.document_id
        INTO STRICT v_receipt
        FROM evidence.receipt r
        JOIN evidence.package p ON p.id = r.evidence_package_id AND p.institution_id = r.institution_id
       WHERE r.id = v_inner.receipt_id;
      SELECT d.created_at INTO STRICT v_created_at
        FROM evidence.document_revision d
       WHERE d.document_id = v_receipt.document_id AND d.institution_id = v_receipt.institution_id
         AND d.revision = v_inner.committed_revision;
      -- F4S-09: keep_local stands only on a revision after M that another
      -- session wrote; over the session's own revisions it resolved no
      -- conflict. The same reading as the web process (commit-history.ts),
      -- here over every segment of the document; refused, it undoes the commit.
      IF NOT EXISTS (
        SELECT 1
          FROM evidence.package k
          JOIN evidence.segment g ON g.evidence_package_id = k.id AND g.institution_id = k.institution_id
          JOIN evidence.receipt r ON r.segment_id = g.id AND r.evidence_package_id = g.evidence_package_id
           AND r.institution_id = g.institution_id
         WHERE k.document_id = v_receipt.document_id AND k.institution_id = v_receipt.institution_id
           AND r.id <> v_receipt.id
           AND g.session_id <> p_descriptor->>'sessionId'
           AND ((r.receipt_payload)::jsonb->>'revision')::bigint > (v_wanted->>'conflictBaseRevision')::bigint
           AND ((r.receipt_payload)::jsonb->>'revision')::bigint <= p_expected_revision
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'integrity_constraint_violation',
          MESSAGE = 'keep_local without a revision of another session';
      END IF;
      INSERT INTO evidence.revision_resolution (
        receipt_id, evidence_package_id, institution_id, principal_id, document_id,
        revision, conflict_base_revision, kind, created_at
      ) VALUES (
        v_receipt.id, v_receipt.evidence_package_id, v_receipt.institution_id, v_receipt.principal_id,
        v_receipt.document_id, v_inner.committed_revision, (v_wanted->>'conflictBaseRevision')::bigint,
        'keep_local', v_created_at
      );
      v_marking := false;
    END IF;
  EXCEPTION WHEN integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    IF NOT v_marking THEN
      RAISE;
    END IF;
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END;

  IF v_inner.outcome IN ('duplicate_signed', 'duplicate_pending') THEN
    SELECT pg_catalog.jsonb_build_object('kind', x.kind, 'conflictBaseRevision', x.conflict_base_revision)
      INTO v_stored
      FROM evidence.revision_resolution x
     WHERE x.receipt_id = v_inner.receipt_id;
    IF v_stored IS DISTINCT FROM v_wanted THEN
      outcome := 'idempotency_conflict'; RETURN NEXT; RETURN;
    END IF;
  END IF;

  outcome := v_inner.outcome;
  committed_revision := v_inner.committed_revision;
  receipt_payload := v_inner.receipt_payload;
  receipt_id := v_inner.receipt_id;
  signature := v_inner.signature;
  current_revision := v_inner.current_revision;
  document_hash := v_inner.document_hash;
  head_segment_hash := v_inner.head_segment_hash;
  last_sequence_to := v_inner.last_sequence_to;
  resolution := CASE WHEN v_inner.outcome IN ('reserved', 'duplicate_signed', 'duplicate_pending')
                     THEN v_wanted END;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The definitions of 20261028000000 and 20261220900000 again.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION evidence.validate_segment_descriptor_v2(p_descriptor jsonb, p_payload_sha256 text)
RETURNS TABLE (
  sequence_from bigint, sequence_to bigint, event_count integer, payload_bytes integer,
  observed_started_at timestamptz, observed_ended_at timestamptz
)
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_started timestamptz;
  v_ended timestamptz;
BEGIN
  IF pg_catalog.jsonb_typeof(p_descriptor) IS DISTINCT FROM 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_descriptor)) <> 16
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(p_descriptor) AS k(key)
       WHERE key NOT IN (
         'evidencePackageId', 'documentId', 'sessionId', 'segmentId', 'evidenceSchema',
         'canonicalization', 'hashAlgorithm', 'evidenceProfileId', 'sequenceFrom', 'sequenceTo',
         'eventCount', 'observedStartedAt', 'observedEndedAt', 'segmentHash',
         'predecessorSegmentHash', 'payloadBytes'
       )
     )
     OR EXISTS (
       SELECT 1 FROM (VALUES
         ('evidencePackageId'), ('documentId'), ('sessionId'), ('segmentId'), ('evidenceSchema'),
         ('canonicalization'), ('hashAlgorithm'), ('evidenceProfileId'), ('sequenceFrom'), ('sequenceTo'),
         ('eventCount'), ('observedStartedAt'), ('observedEndedAt'), ('segmentHash'),
         ('predecessorSegmentHash'), ('payloadBytes')
       ) AS required(key) WHERE NOT (p_descriptor ? required.key)
     )
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidencePackageId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'documentId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sessionId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'segmentId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidenceSchema') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'canonicalization') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'hashAlgorithm') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'evidenceProfileId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sequenceFrom') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'sequenceTo') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'eventCount') <> 'number'
     OR pg_catalog.jsonb_typeof(p_descriptor->'observedStartedAt') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'observedEndedAt') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'segmentHash') <> 'string'
     OR pg_catalog.jsonb_typeof(p_descriptor->'payloadBytes') <> 'number' THEN
    RETURN;
  END IF;

  IF length(p_descriptor->>'evidencePackageId') NOT BETWEEN 1 AND 128
     OR p_descriptor->>'evidencePackageId' !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR length(p_descriptor->>'documentId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'documentId' <> pg_catalog.btrim(p_descriptor->>'documentId')
     OR p_descriptor->>'documentId' ~ '[[:cntrl:]]'
     OR length(p_descriptor->>'sessionId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'sessionId' <> pg_catalog.btrim(p_descriptor->>'sessionId')
     OR p_descriptor->>'sessionId' ~ '[[:cntrl:]]'
     OR length(p_descriptor->>'segmentId') NOT BETWEEN 1 AND 256
     OR p_descriptor->>'segmentId' <> pg_catalog.btrim(p_descriptor->>'segmentId')
     OR p_descriptor->>'segmentId' ~ '[[:cntrl:]]'
     OR p_descriptor->>'evidenceSchema' NOT IN ('ductus-evidence-segment-v2', 'ductus-evidence-segment-v3')
     OR p_descriptor->>'canonicalization' <> 'RFC8785-JCS'
     OR p_descriptor->>'hashAlgorithm' <> 'sha256'
     OR length(p_descriptor->>'evidenceProfileId') NOT BETWEEN 1 AND 120
     OR p_descriptor->>'evidenceProfileId' <> pg_catalog.btrim(p_descriptor->>'evidenceProfileId')
     OR p_descriptor->>'evidenceProfileId' ~ '[[:cntrl:]]'
     OR p_descriptor->>'segmentHash' !~ '^[0-9a-f]{64}$'
     OR p_descriptor->>'segmentHash' <> p_payload_sha256
     OR (p_descriptor->'predecessorSegmentHash' <> 'null'::jsonb
         AND (pg_catalog.jsonb_typeof(p_descriptor->'predecessorSegmentHash') <> 'string'
              OR p_descriptor->>'predecessorSegmentHash' !~ '^[0-9a-f]{64}$'))
     -- jsonb keeps an integral number written with a fraction (1.0) in that
     -- form; only plain digits may reach the bigint/integer casts below.
     OR p_descriptor->>'sequenceFrom' !~ '^[0-9]+$'
     OR p_descriptor->>'sequenceTo' !~ '^[0-9]+$'
     OR p_descriptor->>'eventCount' !~ '^[0-9]+$'
     OR p_descriptor->>'payloadBytes' !~ '^[0-9]+$'
     OR (p_descriptor->>'sequenceFrom')::numeric <> trunc((p_descriptor->>'sequenceFrom')::numeric)
     OR (p_descriptor->>'sequenceTo')::numeric <> trunc((p_descriptor->>'sequenceTo')::numeric)
     OR (p_descriptor->>'eventCount')::numeric <> trunc((p_descriptor->>'eventCount')::numeric)
     OR (p_descriptor->>'payloadBytes')::numeric <> trunc((p_descriptor->>'payloadBytes')::numeric)
     OR (p_descriptor->>'sequenceFrom')::numeric NOT BETWEEN 1 AND 9007199254740991
     OR (p_descriptor->>'sequenceTo')::numeric NOT BETWEEN 1 AND 9007199254740991
     OR (p_descriptor->>'eventCount')::numeric NOT BETWEEN 1 AND 5000
     OR (p_descriptor->>'payloadBytes')::numeric NOT BETWEEN 1 AND 2097152
     OR (p_descriptor->>'sequenceTo')::numeric - (p_descriptor->>'sequenceFrom')::numeric
        <> (p_descriptor->>'eventCount')::numeric - 1
     OR p_descriptor->>'observedStartedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[.]000Z$'
     OR p_descriptor->>'observedEndedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[.]000Z$' THEN
    RETURN;
  END IF;

  BEGIN
    v_started := (p_descriptor->>'observedStartedAt')::timestamptz;
    v_ended := (p_descriptor->>'observedEndedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;
  IF pg_catalog.to_char(v_started AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"') <> p_descriptor->>'observedStartedAt'
     OR pg_catalog.to_char(v_ended AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"') <> p_descriptor->>'observedEndedAt'
     OR v_ended < v_started THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT (p_descriptor->>'sequenceFrom')::bigint, (p_descriptor->>'sequenceTo')::bigint,
    (p_descriptor->>'eventCount')::integer, (p_descriptor->>'payloadBytes')::integer, v_started, v_ended;
END
$$;

CREATE OR REPLACE FUNCTION app.commit_evidence_segment(
  p_evidence_package_id text,
  p_client_request_id text,
  p_expected_revision bigint,
  p_initial_document_hash text,
  p_final_document_hash text,
  p_descriptor jsonb,
  p_payload_sha256 text,
  p_storage_ref text,
  p_snapshot text,
  p_ai_transfer_links jsonb,
  p_resolution jsonb
) RETURNS TABLE (
  outcome text,
  committed_revision bigint,
  receipt_payload text,
  receipt_id uuid,
  signature jsonb,
  current_revision bigint,
  document_hash text,
  head_segment_hash text,
  last_sequence_to bigint,
  resolution jsonb
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_base numeric;
  v_wanted jsonb;
  v_stored jsonb;
  v_inner record;
  v_receipt record;
  v_created_at timestamptz;
  v_marking boolean := false;
BEGIN
  -- The session first, as in the 10-argument function.
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- The resolution: NULL, or exactly {kind, conflictBaseRevision}.
  IF p_resolution IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_resolution) <> 'object'
       OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_resolution)) <> 2
       OR p_resolution->'kind' IS DISTINCT FROM '"keep_local"'::jsonb
       OR pg_catalog.jsonb_typeof(p_resolution->'conflictBaseRevision') IS DISTINCT FROM 'number'
       OR p_expected_revision IS NULL THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    v_base := (p_resolution->>'conflictBaseRevision')::numeric;
    IF v_base <> pg_catalog.trunc(v_base) OR v_base < 0 OR v_base >= p_expected_revision THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    v_wanted := pg_catalog.jsonb_build_object('kind', 'keep_local', 'conflictBaseRevision', v_base::bigint);
  END IF;

  -- One savepoint for the commit and its resolution. Only an error of the
  -- resolution row is caught; the inner call's own errors (ZD409, ZD422)
  -- propagate unchanged.
  BEGIN
    SELECT * INTO v_inner FROM app.commit_evidence_segment(
      p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
      p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links);

    IF v_inner.outcome = 'reserved' AND v_wanted IS NOT NULL THEN
      v_marking := true;
      SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, p.document_id
        INTO STRICT v_receipt
        FROM evidence.receipt r
        JOIN evidence.package p ON p.id = r.evidence_package_id AND p.institution_id = r.institution_id
       WHERE r.id = v_inner.receipt_id;
      SELECT d.created_at INTO STRICT v_created_at
        FROM evidence.document_revision d
       WHERE d.document_id = v_receipt.document_id AND d.institution_id = v_receipt.institution_id
         AND d.revision = v_inner.committed_revision;
      INSERT INTO evidence.revision_resolution (
        receipt_id, evidence_package_id, institution_id, principal_id, document_id,
        revision, conflict_base_revision, kind, created_at
      ) VALUES (
        v_receipt.id, v_receipt.evidence_package_id, v_receipt.institution_id, v_receipt.principal_id,
        v_receipt.document_id, v_inner.committed_revision, (v_wanted->>'conflictBaseRevision')::bigint,
        'keep_local', v_created_at
      );
      v_marking := false;
    END IF;
  EXCEPTION WHEN integrity_constraint_violation OR no_data_found OR too_many_rows THEN
    IF NOT v_marking THEN
      RAISE;
    END IF;
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END;

  IF v_inner.outcome IN ('duplicate_signed', 'duplicate_pending') THEN
    SELECT pg_catalog.jsonb_build_object('kind', x.kind, 'conflictBaseRevision', x.conflict_base_revision)
      INTO v_stored
      FROM evidence.revision_resolution x
     WHERE x.receipt_id = v_inner.receipt_id;
    IF v_stored IS DISTINCT FROM v_wanted THEN
      outcome := 'idempotency_conflict'; RETURN NEXT; RETURN;
    END IF;
  END IF;

  outcome := v_inner.outcome;
  committed_revision := v_inner.committed_revision;
  receipt_payload := v_inner.receipt_payload;
  receipt_id := v_inner.receipt_id;
  signature := v_inner.signature;
  current_revision := v_inner.current_revision;
  document_hash := v_inner.document_hash;
  head_segment_hash := v_inner.head_segment_hash;
  last_sequence_to := v_inner.last_sequence_to;
  resolution := CASE WHEN v_inner.outcome IN ('reserved', 'duplicate_signed', 'duplicate_pending')
                     THEN v_wanted END;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
