-- OPORAVAK-SLANJA (2a-1): the record that earlier steps from the student's
-- device were not received before this revision. When the client sends the
-- student's text again after a part of the writing was not received, it says
-- so with the commit. The database keeps that statement with the revision it
-- belongs to, append only, so that the break stays visible in the record.
--
-- The row is a statement of the client (stated_by = 'client'): the server
-- cannot know what a device never delivered. It names no cause, no number and
-- no text, and concludes nothing about the student. That the change itself is
-- recorded as unattributed is checked by the web process, which reads the
-- events; the database holds only their descriptor.
--
-- Nothing live changes. The 11-argument app.commit_evidence_segment stays as
-- 20261221070000 left it. A new 12-argument overload is a thin wrapper:
--   * p_steps_not_received is true or false; NULL is invalid and nothing is
--     written;
--   * it calls the 11-argument function and passes every answer through;
--   * on reserved with true it stores the row for the new revision, in the
--     same transaction: a row that cannot be written undoes the commit;
--   * on a retry (duplicate_signed, duplicate_pending) the stored mark must
--     equal the one sent, absence included, or the answer is an idempotency
--     conflict.
-- The replay does not read the table yet; that is a separate step.
--
-- app.institution_exit_sources() gains the table (class 13, as the table of
-- resolutions), and the nightly check of the append-only triggers
-- (evidence.owner_separation_problems) expects its two. The row references its
-- receipt and its revision without a cascade, so neither can be removed while
-- the mark stays behind.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- At most one row per revision. No access but the owner's: written only by
-- the RPC below.
CREATE TABLE evidence.steps_not_received (
  receipt_id uuid PRIMARY KEY,
  evidence_package_id text NOT NULL,
  institution_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  document_id text NOT NULL,
  revision bigint NOT NULL,
  stated_by text NOT NULL CHECK (stated_by = 'client'),
  created_at timestamptz NOT NULL,
  UNIQUE (document_id, institution_id, revision),
  FOREIGN KEY (receipt_id, evidence_package_id, institution_id)
    REFERENCES evidence.receipt (id, evidence_package_id, institution_id),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);
ALTER TABLE evidence.steps_not_received ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.steps_not_received FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_steps_not_received_owner ON evidence.steps_not_received
  TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER steps_not_received_append_only
  BEFORE UPDATE OR DELETE ON evidence.steps_not_received
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER steps_not_received_no_truncate
  BEFORE TRUNCATE ON evidence.steps_not_received
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- The 11-argument acceptance plus the mark. No defaults: the web process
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
  p_steps_not_received boolean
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
REVOKE ALL ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean) TO ductus_app;

-- The nightly check expects the two triggers; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '      (''submission'', ''evidence_submission_closes_package'', ''evidence.close_submitted_packages'', 5),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'OPORAVAK-SLANJA: owner_separation_problems does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '      (''steps_not_received'', ''steps_not_received_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''steps_not_received'', ''steps_not_received_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n'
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
    RAISE EXCEPTION 'OPORAVAK-SLANJA: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''evidence.steps_not_received'', 13, ''{}''::text[]),' || E'\n');
END
$$;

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
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.steps_not_received'', 13, ''{}''::text[]),' || E'\n', '');
END
$$;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    '      (''steps_not_received'', ''steps_not_received_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''steps_not_received'', ''steps_not_received_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n', '');
END
$$;
DROP FUNCTION app.commit_evidence_segment(text, text, bigint, text, text, jsonb, text, text, text, jsonb, jsonb, boolean);
DROP TABLE evidence.steps_not_received;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
