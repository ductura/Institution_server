-- OS-2 (1): the process summary reads which segments of the record carried the
-- client's statement that earlier steps were not received
-- (evidence.steps_not_received, 20261229130000). The marks are those of
-- app.replay_steps_not_received_marks (20261229160000).
--
-- app.read_replay_steps_not_received already answers them, but logs a teacher's
-- read as a replay, and opening the summary is no replay. This read has the
-- readers and the submission cut of app.read_process_summary_source, and logs
-- the surface its caller names: process_summary for the summary and its
-- details, fast_path for the teacher's fast path. The read of the summary itself
-- logs the same surface first, so one opening keeps one row.
-- It only reads; no table, row or signed byte of the record changes.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session; ZD422 for a surface other than the two, for
-- every signed-in caller alike and before the document is looked up. A caller
-- who may not read the document, a malformed id, a missing document and a
-- record that is not exactly one package get no rows.
CREATE FUNCTION app.read_process_summary_steps_not_received(p_document_id text, p_surface text)
RETURNS TABLE (segment_hash text, stated_by text)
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
  FOR v_record IN SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r LOOP
    v_packages := v_packages + 1;
    v_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1 OR v_hashes IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT m.segment_hash, m.stated_by
                 FROM app.replay_steps_not_received_marks(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_process_summary_steps_not_received(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_process_summary_steps_not_received(text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_process_summary_steps_not_received(text, text);
RESET ROLE;
