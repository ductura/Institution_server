-- VR-2b (Ductus#2104, T1-T12): the process summary details say in which writing
-- session an earlier version was restored, so that no writing pace is computed
-- from a restored text. The marks are those of evidence.revision_restore
-- (20261214100000), read by app.replay_restore_marks (20261223810000).
--
-- app.read_replay_restores already answers them, but logs a teacher's read as a
-- replay, and opening the summary is no replay. This read has the readers, the
-- logging surface and the submission cut of app.read_process_summary_source,
-- which the same request calls first: within one opening the log keeps one row.
-- It only reads; no table, row or signed byte of the record changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session. A caller who may not read the document, a
-- malformed id, a missing document and a record that is not exactly one
-- package get no rows.
CREATE FUNCTION app.read_process_summary_restores(p_document_id text)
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
                                      v_scope.principal_id, 'process_summary');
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
REVOKE ALL ON FUNCTION app.read_process_summary_restores(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_process_summary_restores(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_process_summary_restores(text);
RESET ROLE;
