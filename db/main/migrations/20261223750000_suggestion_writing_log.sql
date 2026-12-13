-- SRV-PRIJEDLOG-DNEVNIK (srv-prijedlog-dnevnik; owner 13. 12. 2026, Ductura
-- Studio II, prototype point 1, "dodaj sve 3"): the writing log of a work
-- names, as an event of its own, a teacher's suggestion the student owner
-- accepted ("prihvaćen prijedlog mentora"): the id of the suggestion, the role
-- its author holds in the relation to the work, never the author, and its
-- anchor. The state just before the application stays reachable as the
-- version "before the suggestion": the revision before the one that holds it.
--
-- Nothing is written here, and no table, row, byte or signature of the record
-- changes. The student stays the one writer of the document and its chain;
-- the teacher writes neither. The event exists only where the chain itself
-- holds it: an application recorded at the acceptance (20261223230000) and
-- bound by the student's own evidence commit to the v4 revision whose
-- canonical hashes before and after are exactly the recorded ones. That
-- binding names the revision; this migration only reads it for the replay:
--   * app.replay_segment_revisions: for the caller's institution's segments
--     of one document whose hashes are given, the revision each committed and
--     the canonical hashes of that revision and of the one before it, read
--     from evidence.document_revision, never from a caller;
--   * app.read_replay_suggestions: the readers, the logging and the
--     submission cut of app.read_replay_sessions (20261221800000), and for
--     each listed segment whose revision holds a bound application of an
--     accepted suggestion with exactly those hashes: the segment, the
--     suggestion, the author's role, the anchor and the revision before.
-- A stale suggestion (its quote changed) is refused at the acceptance as
-- before (409) and leaves no application, so no event. No authorship is
-- inferred: the event says what the student accepted, nothing of who wrote
-- the rest of the text.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The revision each of the caller's institution's segments of this document
-- committed (its receipt's revision, the one the commit wrote with it), with
-- the canonical hashes of that revision and of the one before it. The caller
-- has already checked that the actor may read the document and passes the
-- hashes of the record up to its cut. A segment of revision 0 or without a
-- revision before it has no row.
CREATE FUNCTION app.replay_segment_revisions(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, base_hash text, result_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.segment_hash, r.revision, b.content_hash, r.content_hash
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt c ON c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
     AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
    JOIN evidence.document_revision r ON r.document_id = p.document_id
     AND r.institution_id = p.institution_id
     AND r.revision::text = (c.receipt_payload::jsonb->>'revision')
     AND (c.receipt_payload::jsonb->>'documentId') = p.document_id
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
REVOKE ALL ON FUNCTION app.replay_segment_revisions(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_segment_revisions(text, text[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session. A caller who may not read the document, a
-- malformed id, a missing document and a record that is not exactly one
-- package get no rows. A teacher's read is logged as replay, as
-- app.read_replay_sessions; the owning student's is not. Only segments up to
-- the cut of app.process_summary_record are answered. The same rows for the
-- owner and every teacher of the work (PRODUCT §5 rule 5). The author is
-- named only by the role through which a suggestion can be written at all
-- (create_suggestion, 20261220190000: a teacher of the work), never by id.
CREATE FUNCTION app.read_replay_suggestions(p_document_id text)
RETURNS TABLE (
  segment_hash text, suggestion_id uuid, author_role text, anchor jsonb,
  revision bigint, before_revision bigint
)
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
  RETURN QUERY
    SELECT m.segment_hash, a.suggestion_id, 'teacher'::text, s.anchor, m.revision, m.revision - 1
      FROM app.replay_segment_revisions(p_document_id, v_hashes) m
      JOIN collaboration.suggestion_application a
        ON a.document_id = p_document_id AND a.institution_id = v_scope.institution_id
       AND a.revision = m.revision
       AND a.base_hash = m.base_hash AND a.result_hash = m.result_hash
      JOIN collaboration.suggestion s
        ON s.id = a.suggestion_id AND s.institution_id = a.institution_id
       AND s.document_id = a.document_id AND s.state = 'accepted'
     ORDER BY m.revision, a.suggestion_id;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_suggestions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_suggestions(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_suggestions(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_segment_revisions(text, text[]);
RESET ROLE;
