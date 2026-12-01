-- migrate:up
-- V11: the student owner compares the two latest distinct revisions actually
-- submitted for this document. The teacher's private review mark is not read.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.submitted_round_bounds(p_document_id text, p_institution_id uuid, p_owner_id uuid)
RETURNS TABLE (from_revision bigint, to_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN count(*) = 2 THEN min(latest.revision) END, max(latest.revision)
    FROM (
      SELECT DISTINCT s.revision
        FROM evidence.submission_request q
        JOIN evidence.submission s
          ON s.submission_request_id = q.id
         AND s.institution_id = q.institution_id
         AND s.principal_id = q.principal_id
       WHERE q.document_id = p_document_id AND q.institution_id = p_institution_id
         AND q.principal_id = p_owner_id
       ORDER BY s.revision DESC
       LIMIT 2
    ) latest
$$;
REVOKE ALL ON FUNCTION app.submitted_round_bounds(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submitted_round_bounds(text, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.my_submitted_round(p_document_id text)
RETURNS TABLE (from_revision bigint, to_revision bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY SELECT * FROM app.submitted_round_bounds(
    p_document_id, v_scope.institution_id, v_scope.owner_id
  );
END
$$;
REVOKE ALL ON FUNCTION app.my_submitted_round(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submitted_round(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_submitted_round(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submitted_round_bounds(text, uuid, uuid);
RESET ROLE;
