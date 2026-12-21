-- migrate:up
-- A teacher preparing a bulk return needs the identity of each attempt, including
-- when the student submits an unchanged revision again. Keep the existing list
-- contracts intact. The work list and its current submission use one snapshot.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.assignment_submission_ids(p_assignment_id uuid)
RETURNS TABLE(student_id uuid, document_id text, revision bigint, submission_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT w.student_id, w.document_id, s.revision, s.id
    FROM app.assignment_works(p_assignment_id) w
    CROSS JOIN app.current_actor() a
    -- Pick the latest attempt before looking for its record. While that record
    -- is pending, no earlier submission can stand in for it.
    LEFT JOIN LATERAL (
      SELECT r.id
        FROM evidence.submission_request r
       WHERE r.institution_id = a.institution_id AND r.assignment_id = p_assignment_id
         AND r.principal_id = w.student_id AND r.document_id = w.document_id
       ORDER BY r.attempt DESC LIMIT 1
    ) q ON true
    LEFT JOIN evidence.submission s
      ON s.institution_id = a.institution_id AND s.submission_request_id = q.id
     AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY w.student_id, w.document_id
$$;

REVOKE ALL ON FUNCTION app.assignment_submission_ids(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_submission_ids(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.assignment_submission_ids(uuid);
