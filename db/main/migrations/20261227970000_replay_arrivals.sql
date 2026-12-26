-- R-132: keep the original session RPC for older readers. The new reader
-- adds only the transport flag already computed by evidence.segment_arrival.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.replay_arrival_flags(p_document_id text, p_hashes text[])
RETURNS TABLE (segment_hash text, received_offline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, a.received_offline
    FROM app.current_actor() actor
    JOIN evidence.segment s ON s.institution_id = actor.institution_id
    JOIN evidence.segment_arrival a
      ON a.evidence_package_id = s.evidence_package_id AND a.segment_id = s.id
     AND a.institution_id = s.institution_id AND a.document_id = s.document_id
   WHERE s.document_id = p_document_id AND s.segment_hash = ANY (p_hashes)
$$;
REVOKE ALL ON FUNCTION app.replay_arrival_flags(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_arrival_flags(text, text[]) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
-- Only hashes already visible through the caller's logged, submission-cut
-- read. A missing flag stays NULL so the server refuses an incomplete page.
CREATE FUNCTION app.read_replay_sessions_with_arrivals(p_document_id text)
RETURNS TABLE (segment_hash text, session_id text, accepted_at text, received_offline boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH visible AS MATERIALIZED (
    SELECT * FROM app.read_replay_sessions(p_document_id) WITH ORDINALITY
  )
  SELECT v.segment_hash, v.session_id, v.accepted_at, f.received_offline
    FROM visible v
    LEFT JOIN app.replay_arrival_flags(p_document_id, ARRAY(SELECT segment_hash FROM visible)) f
      ON f.segment_hash = v.segment_hash
   ORDER BY v.ordinality
$$;
REVOKE ALL ON FUNCTION app.read_replay_sessions_with_arrivals(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_sessions_with_arrivals(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_sessions_with_arrivals(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_arrival_flags(text, text[]);
RESET ROLE;
