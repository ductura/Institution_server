-- R-169: the UTC offset of the student's device when it made a segment. A
-- segment carries the times of the device clock in UTC, and the server the time
-- it accepted it; neither says what the clock on the wall showed. The client
-- states the offset with the commit, in minutes east of UTC, and the database
-- keeps it with the revision it belongs to, append only, so that the replay can
-- show both times with their zone.
--
-- The row is a statement of the client (stated_by = 'client'); the server
-- cannot check it. It is an offset only: no name of a zone or a place. It
-- orders nothing: the order of the record stays the sequence number and the
-- hash chain, whatever a device's clock or offset says.
--
-- Nothing live changes. The 12-argument app.commit_evidence_segment stays as
-- 20261229130000 left it. A new 13-argument overload is a thin wrapper:
--   * p_device_utc_offset_minutes is NULL (not stated, nothing is stored) or a
--     quarter of an hour from -720 to 840; anything else is invalid and
--     nothing is written;
--   * it calls the 12-argument function and passes every answer through;
--   * on reserved with an offset it stores the row for the new revision, in the
--     same transaction: a row that cannot be written undoes the commit;
--   * on a retry (duplicate_signed, duplicate_pending) the stored offset must
--     equal the one sent, absence included, or the answer is an idempotency
--     conflict.
-- app.read_replay_device_offsets answers the offsets of one record for the
-- replay, with the readers, the logging, the submission cut and the check of
-- the record's head of app.read_replay_steps_not_received.
--
-- app.institution_exit_sources() gains the table (class 13), and the nightly
-- check of the append-only triggers (evidence.owner_separation_problems)
-- expects its two. The row references its receipt and its revision without a
-- cascade, so neither can be removed while the offset stays behind.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- At most one row per revision. No access but the owner's: written only by
-- the RPC below.
CREATE TABLE evidence.device_utc_offset (
  receipt_id uuid PRIMARY KEY,
  evidence_package_id text NOT NULL,
  institution_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  document_id text NOT NULL,
  revision bigint NOT NULL,
  utc_offset_minutes integer NOT NULL
    CHECK (utc_offset_minutes BETWEEN -720 AND 840 AND utc_offset_minutes % 15 = 0),
  stated_by text NOT NULL CHECK (stated_by = 'client'),
  created_at timestamptz NOT NULL,
  UNIQUE (document_id, institution_id, revision),
  FOREIGN KEY (receipt_id, evidence_package_id, institution_id)
    REFERENCES evidence.receipt (id, evidence_package_id, institution_id),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);
ALTER TABLE evidence.device_utc_offset ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.device_utc_offset FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_device_utc_offset_owner ON evidence.device_utc_offset
  TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER device_utc_offset_append_only
  BEFORE UPDATE OR DELETE ON evidence.device_utc_offset
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER device_utc_offset_no_truncate
  BEFORE TRUNCATE ON evidence.device_utc_offset
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- The 12-argument acceptance plus the offset. No defaults: the web process
-- names the overload it calls.
CREATE FUNCTION app.commit_evidence_segment(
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
  p_resolution jsonb,
  p_steps_not_received boolean,
  p_device_utc_offset_minutes integer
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
  v_inner record;
BEGIN
  -- The session first, as in the 12-argument function.
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  IF p_device_utc_offset_minutes NOT BETWEEN -720 AND 840 OR p_device_utc_offset_minutes % 15 <> 0 THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO STRICT v_inner FROM app.commit_evidence_segment(
    p_evidence_package_id, p_client_request_id, p_expected_revision, p_initial_document_hash,
    p_final_document_hash, p_descriptor, p_payload_sha256, p_storage_ref, p_snapshot, p_ai_transfer_links,
    p_resolution, p_steps_not_received);

  IF v_inner.outcome = 'reserved' AND p_device_utc_offset_minutes IS NOT NULL THEN
    INSERT INTO evidence.device_utc_offset (
      receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision,
      utc_offset_minutes, stated_by, created_at
    )
    SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, d.document_id, d.revision,
           p_device_utc_offset_minutes, 'client', d.created_at
      FROM evidence.receipt r
      JOIN evidence.package p ON p.id = r.evidence_package_id AND p.institution_id = r.institution_id
      JOIN evidence.document_revision d ON d.document_id = p.document_id AND d.institution_id = p.institution_id
       AND d.revision = v_inner.committed_revision
     WHERE r.id = v_inner.receipt_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the accepted revision has no receipt for the offset' USING ERRCODE = 'ZD409';
    END IF;
  ELSIF v_inner.outcome IN ('duplicate_signed', 'duplicate_pending')
        AND p_device_utc_offset_minutes IS DISTINCT FROM (
          SELECT x.utc_offset_minutes FROM evidence.device_utc_offset x WHERE x.receipt_id = v_inner.receipt_id) THEN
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
REVOKE ALL ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, integer) TO ductus_app;

-- The offsets of the caller's institution's segments of one document whose
-- hashes are given. The institution comes from the session; the caller has
-- already checked that the actor may read the document and passes the hashes of
-- the record up to its cut. Almost every segment has an offset, so the read
-- starts from the document's offsets and takes each one's receipt and segment
-- by key.
CREATE FUNCTION app.replay_device_offset_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, utc_offset_minutes integer, stated_by text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.utc_offset_minutes, x.stated_by
    FROM app.current_actor() a
    JOIN evidence.device_utc_offset x ON x.institution_id = a.institution_id
    CROSS JOIN LATERAL (
      SELECT c.segment_id
        FROM evidence.receipt c
       WHERE c.id = x.receipt_id AND c.evidence_package_id = x.evidence_package_id
         AND c.institution_id = x.institution_id
      OFFSET 0) r
    CROSS JOIN LATERAL (
      SELECT g.segment_hash, g.sequence_from
        FROM evidence.segment g
       WHERE g.id = r.segment_id AND g.evidence_package_id = x.evidence_package_id
         AND g.institution_id = x.institution_id AND g.document_id = x.document_id
      OFFSET 0) s
   WHERE x.document_id = p_document_id
     AND (s.segment_hash IN (SELECT h.segment_hash FROM pg_catalog.unnest(p_segment_hashes) AS h (segment_hash))) IS TRUE
   ORDER BY s.sequence_from
$$;
REVOKE ALL ON FUNCTION app.replay_device_offset_marks(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_device_offset_marks(text, text[]) TO ductus_identity;

-- The nightly check expects the two triggers; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '      (''submission'', ''evidence_submission_closes_package'', ''evidence.close_submitted_packages'', 5),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-169: owner_separation_problems does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '      (''device_utc_offset'', ''device_utc_offset_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''device_utc_offset'', ''device_utc_offset_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n'
    || v_line);
END
$$;

SET LOCAL ROLE ductus_identity;
-- The institution's exit package gains the new table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''evidence.revision_restore'', 13, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-169: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''evidence.device_utc_offset'', 13, ''{}''::text[]),' || E'\n');
END
$$;

-- ZD401 without an open session. A caller who may not read the document, a
-- malformed id, a missing document and a record that is not exactly one
-- package get no rows. A teacher's read is logged as replay, as
-- app.read_replay_source; the owning student's is not. Only segments up to
-- the cut of app.process_summary_record are answered, and none when its head is
-- not the last of them.
CREATE FUNCTION app.read_replay_device_offsets(p_document_id text)
RETURNS TABLE (segment_hash text, utc_offset_minutes integer, stated_by text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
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
  RETURN QUERY SELECT m.segment_hash, m.utc_offset_minutes, m.stated_by
                 FROM app.replay_device_offset_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_device_offsets(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_device_offsets(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_device_offsets(text);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.device_utc_offset'', 13, ''{}''::text[]),' || E'\n', '');
END
$$;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_device_offset_marks(text, text[]);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    '      (''device_utc_offset'', ''device_utc_offset_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''device_utc_offset'', ''device_utc_offset_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n', '');
END
$$;
DROP FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean, integer);
DROP TABLE evidence.device_utc_offset;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
