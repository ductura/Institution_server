-- R-194: an impossible transition of the record of origin leaves a row of fault.
-- Additive.
--
-- The table of transitions stands in server/domain/forensics/evidence-transition.ts
-- and docs/contracts/submission-attempt-states.md. The server refuses what is
-- outside it, as before; this migration only keeps that it did.
--
--   evidence.refused_transition        one row per work, revision and kind.
--                   Only appended. It holds no text, no hash and no person, and
--                   nobody reads it through the application: it is a fault of
--                   the record, never a finding about the student.
--   app.record_refused_transition      ductus_app: the student whose work it is
--                   (a team: its member), through app.evidence_commit_context.
--                   The database compares the facts of the segment with its own
--                   state, in the order of the table, so a refusal the state
--                   does not confirm is never written. A stale base is an
--                   ordinary conflict of two devices and no fault.
--
-- A repeated refusal of the same kind at the same revision adds no row, so a
-- client that keeps retrying writes at most three rows per revision.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.refused_transition (
  document_id text NOT NULL,
  institution_id uuid NOT NULL,
  revision bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('chain_conflict', 'sequence_back', 'not_continuous')),
  refused_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (document_id, institution_id, revision, kind),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);
CREATE TRIGGER refused_transition_immutable BEFORE UPDATE OR DELETE ON evidence.refused_transition
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER refused_transition_no_truncate BEFORE TRUNCATE ON evidence.refused_transition
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.refused_transition ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.refused_transition FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_refused_transition_owner ON evidence.refused_transition
  TO ductus_evidence USING (true) WITH CHECK (true);

-- Outcomes: the kind kept (also when its row already stands); allowed for a
-- transition the state does not refuse as a fault, a stale base and a known key
-- among them; otherwise the refusal of app.evidence_commit_context.
CREATE FUNCTION app.record_refused_transition(
  p_document_id text, p_client_transaction_id text, p_base_revision bigint,
  p_predecessor_segment_hash text, p_sequence_from bigint, p_initial_document_hash text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_context record;
  v_kind text;
BEGIN
  IF p_base_revision IS NULL OR p_sequence_from IS NULL OR p_initial_document_hash IS NULL THEN
    RETURN 'invalid';
  END IF;
  SELECT * INTO v_context FROM app.evidence_commit_context(p_document_id, p_client_transaction_id);
  IF v_context.outcome IS DISTINCT FROM 'ok' THEN
    RETURN coalesce(v_context.outcome, 'not_found');
  END IF;
  v_kind := CASE
    WHEN v_context.transaction_known OR p_base_revision <> v_context.current_revision THEN NULL
    WHEN p_predecessor_segment_hash IS DISTINCT FROM v_context.head_segment_hash THEN 'chain_conflict'
    WHEN p_sequence_from <= v_context.last_sequence_to THEN 'sequence_back'
    WHEN p_sequence_from <> v_context.last_sequence_to + 1
      OR p_initial_document_hash <> v_context.document_hash THEN 'not_continuous'
  END;
  IF v_kind IS NULL THEN
    RETURN 'allowed';
  END IF;
  INSERT INTO evidence.refused_transition (document_id, institution_id, revision, kind)
  VALUES (p_document_id, v_context.institution_id, v_context.current_revision, v_kind)
  ON CONFLICT DO NOTHING;
  RETURN v_kind;
END
$$;
REVOKE ALL ON FUNCTION app.record_refused_transition(text, text, bigint, text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_refused_transition(text, text, bigint, text, bigint, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line constant text := '    (''evidence.submission_record_check'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-194: institution_exit_sources does not contain the expected line once';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''evidence.refused_transition'', 16, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line constant text := '    (''evidence.refused_transition'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.strpos(v_def, v_line) = 0 THEN
    RAISE EXCEPTION 'R-194: institution_exit_sources does not contain the added line';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.record_refused_transition(text, text, bigint, text, bigint, text);
DROP TABLE evidence.refused_transition;
RESET ROLE;
