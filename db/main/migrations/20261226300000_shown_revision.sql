-- migrate:up
-- The versions list may confirm its first row against a displayed snapshot.
-- No revision leaves the live channel. No search of historical hashes.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;
-- Internal predicate only. Check the current checkpoint, or the exact active
-- submission even if the head has advanced. Never substitute a live draft for it.
CREATE FUNCTION app.shown_checkpoint_matches(p_document_id text, p_revision bigint, p_submitted boolean, p_hash text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.document d ON d.id = p_document_id AND d.institution_id = a.institution_id
      JOIN evidence.document_checkpoint c
        ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = p_revision
     WHERE c.content_hash = p_hash AND c.revision > 0
       AND CASE WHEN p_submitted THEN EXISTS (
         SELECT 1 FROM evidence.submission_request r
         JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
         WHERE r.document_id = d.id AND r.institution_id = d.institution_id
           AND s.revision = c.revision AND s.artifact_hash = p_hash AND NOT evidence.submission_withdrawn(s.id)
       ) ELSE d.current_revision = c.revision AND d.current_content_hash = p_hash
              AND NOT app.document_submitted(p_document_id) END
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = p_hash
  )
$$;
REVOKE ALL ON FUNCTION app.shown_checkpoint_matches(text, bigint, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.shown_checkpoint_matches(text, bigint, boolean, text) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
-- Delegate the full access decision, submission cut and one audit entry to
-- read_work_versions. The additional bit is only possible on its first row.
-- The live and evidence checks in this SELECT share one statement snapshot.
CREATE FUNCTION app.read_shown_versions(p_document_id text, p_submitted boolean, p_hash text)
RETURNS TABLE (outcome text, kind text, revision bigint, saved_minute timestamptz, after_deadline boolean,
               restored_from_revision bigint, shown boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT v.outcome, v.kind, v.revision, v.saved_minute, v.after_deadline, v.restored_from_revision,
         CASE WHEN v.n = 1 AND v.outcome = 'found' AND (v.kind = 'submission') = p_submitted
                AND p_hash ~ '^[0-9a-f]{64}$'
              THEN (p_submitted OR EXISTS (
                SELECT 1 FROM collaboration.live_state l
                JOIN app.current_actor() a ON l.institution_id = a.institution_id
                WHERE l.document_id = p_document_id AND l.content_hash = p_hash
              )) AND app.shown_checkpoint_matches(p_document_id, v.revision, p_submitted, p_hash)
              ELSE false END
    FROM app.read_work_versions(p_document_id, NULL) WITH ORDINALITY
      AS v (outcome, kind, revision, saved_minute, after_deadline, restored_from_revision, n)
   ORDER BY v.n
$$;
REVOKE ALL ON FUNCTION app.read_shown_versions(text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_shown_versions(text, boolean, text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_shown_versions(text, boolean, text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.shown_checkpoint_matches(text, bigint, boolean, text);
