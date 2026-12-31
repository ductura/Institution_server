-- R-143: why the steps before a revision were not received, as the client
-- states it: 'offline' (the device had no connection) or 'unclean_close' (the
-- page closed before it sent them). It is a statement of the browser and not
-- a proof, it names no device, and it exists only beside the mark of
-- evidence.steps_not_received. NULL means that the client stated no cause;
-- every row before this migration stays NULL, which is unknown.
--
--   * a new 13-argument app.commit_evidence_segment takes the cause: one
--     without the mark, or an unknown one, is invalid and nothing is written;
--     a retry must state the same cause, absence included;
--   * the 12-argument function stays for the server version that runs while
--     this migration is applied, and states no cause;
--   * the three reads return the cause as a further column. Their bodies, who
--     may call them and what they record are otherwise unchanged.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- NOT VALID: the next migration scans the rows without this table lock.
ALTER TABLE evidence.steps_not_received
  ADD COLUMN interruption_cause text,
  ADD CONSTRAINT steps_not_received_interruption_cause_check
    CHECK (interruption_cause IN ('offline', 'unclean_close')) NOT VALID;

CREATE FUNCTION app.commit_evidence_segment(p_evidence_package_id text, p_client_request_id text, p_expected_revision bigint, p_initial_document_hash text, p_final_document_hash text, p_descriptor jsonb, p_payload_sha256 text, p_storage_ref text, p_snapshot text, p_ai_transfer_links jsonb, p_resolution jsonb, p_steps_not_received boolean, p_interruption_cause text)
 RETURNS TABLE(outcome text, committed_revision bigint, receipt_payload text, receipt_id uuid, signature jsonb, current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint, resolution jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_inner record;
BEGIN
  -- The session first, as in the 11-argument function.
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  -- A cause only explains the mark: without the mark it is refused.
  IF p_steps_not_received IS NULL
     OR (p_interruption_cause IS NOT NULL
         AND (NOT p_steps_not_received OR p_interruption_cause NOT IN ('offline', 'unclean_close'))) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO STRICT v_inner FROM app.commit_evidence_segment(
    p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
    p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links,
    p_resolution);

  IF v_inner.outcome = 'reserved' AND p_steps_not_received THEN
    INSERT INTO evidence.steps_not_received (
      receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at,
      interruption_cause
    )
    SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, d.document_id, d.revision, 'client', d.created_at,
           p_interruption_cause
      FROM evidence.receipt r
      JOIN evidence.package p ON p.id = r.evidence_package_id AND p.institution_id = r.institution_id
      JOIN evidence.document_revision d ON d.document_id = p.document_id AND d.institution_id = p.institution_id
       AND d.revision = v_inner.committed_revision
     WHERE r.id = v_inner.receipt_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the accepted revision has no receipt to mark' USING ERRCODE = 'ZD409';
    END IF;
  ELSIF v_inner.outcome IN ('duplicate_signed', 'duplicate_pending')
        AND (p_steps_not_received IS DISTINCT FROM EXISTS (
               SELECT 1 FROM evidence.steps_not_received x WHERE x.receipt_id = v_inner.receipt_id)
             OR p_interruption_cause IS DISTINCT FROM (
               SELECT x.interruption_cause FROM evidence.steps_not_received x
                WHERE x.receipt_id = v_inner.receipt_id)) THEN
    outcome := 'idempotency_conflict'; RETURN NEXT; RETURN;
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
  resolution := v_inner.resolution;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, text) TO ductus_app;

CREATE OR REPLACE FUNCTION app.commit_evidence_segment(p_evidence_package_id text, p_client_request_id text, p_expected_revision bigint, p_initial_document_hash text, p_final_document_hash text, p_descriptor jsonb, p_payload_sha256 text, p_storage_ref text, p_snapshot text, p_ai_transfer_links jsonb, p_resolution jsonb, p_steps_not_received boolean)
 RETURNS TABLE(outcome text, committed_revision bigint, receipt_payload text, receipt_id uuid, signature jsonb, current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint, resolution jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT * FROM app.commit_evidence_segment(
    p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
    p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links,
    p_resolution, p_steps_not_received, NULL::text)
$$;

-- The reads gain a result column, which CREATE OR REPLACE cannot add: all three
-- are created again below with the same names, arguments and rights, in this
-- same transaction, so no reader finds them missing.
SET LOCAL ROLE ductus_identity;
-- squawk-ignore ban-drop-function
DROP FUNCTION app.read_replay_steps_not_received(text);
-- squawk-ignore ban-drop-function
DROP FUNCTION app.read_process_summary_steps_not_received(text, text);
SET LOCAL ROLE ductus_evidence;
-- squawk-ignore ban-drop-function
DROP FUNCTION app.replay_steps_not_received_marks(text, text[]);
CREATE FUNCTION app.replay_steps_not_received_marks(p_document_id text, p_segment_hashes text[])
 RETURNS TABLE(segment_hash text, stated_by text, interruption_cause text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT s.segment_hash, x.stated_by, x.interruption_cause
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
      SELECT y.stated_by, y.interruption_cause, y.evidence_package_id, y.institution_id, y.document_id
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
REVOKE ALL ON FUNCTION app.replay_steps_not_received_marks(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_steps_not_received_marks(text, text[]) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_replay_steps_not_received(p_document_id text)
 RETURNS TABLE(segment_hash text, stated_by text, interruption_cause text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.stated_by, m.interruption_cause
                 FROM app.replay_steps_not_received_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_steps_not_received(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_steps_not_received(text) TO ductus_app;

CREATE FUNCTION app.read_process_summary_steps_not_received(p_document_id text, p_surface text)
 RETURNS TABLE(segment_hash text, stated_by text, interruption_cause text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_surface IS NULL OR p_surface NOT IN ('process_summary', 'fast_path') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, p_surface);
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.stated_by, m.interruption_cause
                 FROM app.replay_steps_not_received_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_process_summary_steps_not_received(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_process_summary_steps_not_received(text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_steps_not_received(text);
DROP FUNCTION app.read_process_summary_steps_not_received(text, text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_steps_not_received_marks(text, text[]);
CREATE FUNCTION app.replay_steps_not_received_marks(p_document_id text, p_segment_hashes text[])
 RETURNS TABLE(segment_hash text, stated_by text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
REVOKE ALL ON FUNCTION app.replay_steps_not_received_marks(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_steps_not_received_marks(text, text[]) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_replay_steps_not_received(p_document_id text)
 RETURNS TABLE(segment_hash text, stated_by text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.stated_by
                 FROM app.replay_steps_not_received_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_steps_not_received(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_steps_not_received(text) TO ductus_app;

CREATE FUNCTION app.read_process_summary_steps_not_received(p_document_id text, p_surface text)
 RETURNS TABLE(segment_hash text, stated_by text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_surface IS NULL OR p_surface NOT IN ('process_summary', 'fast_path') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, p_surface);
  END IF;
  FOR v_record IN SELECT r.head_segment_hash, r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
    v_head := v_record.head_segment_hash;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL
     OR v_head IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.stated_by
                 FROM app.replay_steps_not_received_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_process_summary_steps_not_received(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_process_summary_steps_not_received(text, text) TO ductus_app;

SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.commit_evidence_segment(p_evidence_package_id text, p_client_request_id text, p_expected_revision bigint, p_initial_document_hash text, p_final_document_hash text, p_descriptor jsonb, p_payload_sha256 text, p_storage_ref text, p_snapshot text, p_ai_transfer_links jsonb, p_resolution jsonb, p_steps_not_received boolean)
 RETURNS TABLE(outcome text, committed_revision bigint, receipt_payload text, receipt_id uuid, signature jsonb, current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint, resolution jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_inner record;
BEGIN
  -- The session first, as in the 11-argument function.
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  IF p_steps_not_received IS NULL THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO STRICT v_inner FROM app.commit_evidence_segment(
    p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
    p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links,
    p_resolution);

  IF v_inner.outcome = 'reserved' AND p_steps_not_received THEN
    INSERT INTO evidence.steps_not_received (
      receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at
    )
    SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, d.document_id, d.revision, 'client', d.created_at
      FROM evidence.receipt r
      JOIN evidence.package p ON p.id = r.evidence_package_id AND p.institution_id = r.institution_id
      JOIN evidence.document_revision d ON d.document_id = p.document_id AND d.institution_id = p.institution_id
       AND d.revision = v_inner.committed_revision
     WHERE r.id = v_inner.receipt_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the accepted revision has no receipt to mark' USING ERRCODE = 'ZD409';
    END IF;
  ELSIF v_inner.outcome IN ('duplicate_signed', 'duplicate_pending')
        AND p_steps_not_received IS DISTINCT FROM EXISTS (
          SELECT 1 FROM evidence.steps_not_received x WHERE x.receipt_id = v_inner.receipt_id) THEN
    outcome := 'idempotency_conflict'; RETURN NEXT; RETURN;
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
  resolution := v_inner.resolution;
  RETURN NEXT;
END
$$;
DROP FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, text);
ALTER TABLE evidence.steps_not_received DROP COLUMN interruption_cause;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;
