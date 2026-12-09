-- REPRO-SESIJE-SRV (reprodukcija-granice-sesija-srv, D-239; owner 9. 12. 2026,
-- "želim sve"): the replay names the writing sessions of a work. A session is
-- a run of consecutive segments of the record that one opening of the work
-- wrote: the client names it in every segment (session_id, written once with
-- the segment and never changed), and the server stamps each segment with the
-- moment it accepted it (accepted_at). Both are already in evidence.segment;
-- nothing is written, and no table, row, byte or signature of the record
-- changes. This migration only reads them for the replay:
--   * app.replay_segment_sessions: for the caller's institution's segments of
--     one document whose hashes are given, the session and the server's
--     acceptance minute, one row per segment;
--   * app.read_replay_sessions: the readers, the logging and the submission
--     cut of app.read_replay_source (20261028121000), as
--     app.read_replay_resolutions (20261220870000) has them.
-- The time is the whole UTC minute, in the form a receipt's acceptedAt has
-- (20261028000000): the replay shows when a session began and ended, never a
-- pace (D-239: no speed, pause or rhythm is computed from it).
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The session and acceptance minute of the caller's institution's segments of
-- this document whose hashes are given, one row per segment. The institution
-- comes from the session; the caller has already checked that the actor may
-- read the document and passes the hashes of the record up to its cut.
CREATE FUNCTION app.replay_segment_sessions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, session_id text, accepted_at text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, s.session_id,
         pg_catalog.to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
REVOKE ALL ON FUNCTION app.replay_segment_sessions(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_segment_sessions(text, text[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session. A caller who may not read the document, a
-- malformed id, a missing document and a record that is not exactly one
-- package get no rows. A teacher's read is logged as replay, as
-- app.read_replay_source; the owning student's is not. Only segments up to
-- the cut of app.process_summary_record are answered.
CREATE FUNCTION app.read_replay_sessions(p_document_id text)
RETURNS TABLE (segment_hash text, session_id text, accepted_at text)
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
  RETURN QUERY SELECT m.segment_hash, m.session_id, m.accepted_at
                 FROM app.replay_segment_sessions(p_document_id, v_hashes) m;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_sessions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_sessions(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_sessions(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_segment_sessions(text, text[]);
RESET ROLE;
