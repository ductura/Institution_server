-- SRV-VRACANJE-VERZIJE-DNEVNIK (srv-vracanje-verzije-dnevnik; Daniel 13. 12.
-- 2026, Studio II, prototype point 3): a restore of an earlier version is
-- shown in the replay as a restore, naming the revision it came from, never as
-- typing or a paste. The editor writes a restore as one change of the whole
-- sheet (source `unattributed`, never `paste`, so the process summary lists no
-- paste for it), and the evidence format (v4) has no place for "restored from":
-- the server keeps that in evidence.revision_restore (20261214100000, INT-21 C),
-- next to the revision, and so far shows it only in the versions list.
--
-- This migration only reads it for the replay; no table, row, byte or
-- signature of the record changes:
--   * app.replay_restore_marks: for the caller's institution's segments of one
--     document whose hashes are given, each segment whose receipt names a
--     revision recorded as a restore, with that revision and the revision it
--     restored the text of;
--   * app.read_replay_restores: the readers, the logging and the submission
--     cut of app.read_replay_source (20261028121000), as
--     app.read_replay_resolutions (20261220870000) and
--     app.read_replay_sessions (20261221800000) have them.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The restores of the caller's institution's segments of this document whose
-- hashes are given, one row per segment whose receipt names a revision that
-- evidence.revision_restore records. The institution comes from the session;
-- the caller has already checked that the actor may read the document and
-- passes the hashes of the record up to its cut.
CREATE FUNCTION app.replay_restore_marks(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, x.revision, x.restored_from_revision
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt r
      ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
     AND r.institution_id = s.institution_id
    JOIN evidence.revision_restore x
      ON x.document_id = p.document_id AND x.institution_id = p.institution_id
     AND pg_catalog.jsonb_typeof(r.receipt_payload::jsonb -> 'revision') = 'number'
     AND (r.receipt_payload::jsonb ->> 'revision')::numeric = x.revision
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
REVOKE ALL ON FUNCTION app.replay_restore_marks(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_restore_marks(text, text[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session. A caller who may not read the document, a
-- malformed id, a missing document and a record that is not exactly one
-- package get no rows. A teacher's read is logged as replay, as
-- app.read_replay_source; the owning student's is not. Only segments up to
-- the cut of app.process_summary_record are answered.
CREATE FUNCTION app.read_replay_restores(p_document_id text)
RETURNS TABLE (segment_hash text, revision bigint, restored_from_revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_hashes text[];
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
  FOR v_record IN SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.revision, m.restored_from_revision
                 FROM app.replay_restore_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_restores(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_restores(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_restores(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_restore_marks(text, text[]);
RESET ROLE;
