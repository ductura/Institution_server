-- migrate:up
-- RITAM-ROK-SRV C3 (Ductus#2084, 4.5-6 and 6.6): show only the rule bound
-- at the last click for this document. No dates, identity or work content.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- Do not use evidence.submission_withdrawn: that also covers a return for
-- revision, whose rule still holds until the next click. A withdrawal leaves
-- no rule, not even that of an earlier returned attempt. A click without a
-- rule (including one before C2) never falls back to the faculty's setting.
CREATE FUNCTION app.document_retention_at_click(p_document_id text)
RETURNS TABLE (outcome text, kind text, years integer, starts text, list_name text, list_mark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH latest AS (
    SELECT q.id, q.institution_id
      FROM app.current_actor() a
      JOIN evidence.submission_request q ON q.institution_id = a.institution_id
     WHERE q.document_id = p_document_id
     ORDER BY q.attempt DESC LIMIT 1
  ), holding AS (
    SELECT l.id, l.institution_id FROM latest l
     WHERE NOT EXISTS (
       SELECT 1 FROM evidence.submission s
       JOIN evidence.submission_withdrawal w ON w.submission_id = s.id
       WHERE s.submission_request_id = l.id AND s.institution_id = l.institution_id
     )
  )
  SELECT CASE WHEN h.id IS NULL THEN 'not_submitted'
              WHEN r.request_id IS NULL THEN 'not_set' ELSE 'bound' END,
         r.kind, r.years, r.starts, r.list_name, r.list_mark
    FROM (VALUES (1)) AS one(n)
    LEFT JOIN holding h ON true
    LEFT JOIN evidence.submission_request_retention r
      ON r.request_id = h.id AND r.institution_id = h.institution_id
$$;
REVOKE ALL ON FUNCTION app.document_retention_at_click(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_retention_at_click(text) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_work_retention(p_document_id text)
RETURNS TABLE (outcome text, kind text, years integer, starts text, list_name text, list_mark text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_actor.institution_id IS DISTINCT FROM v_scope.institution_id THEN
    RETURN;
  END IF;
  -- The student must still be entitled to this principal's submissions.
  -- In particular, holding the team's document after leaving is not enough.
  IF institution.actor_has_role('admin')
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NOT NULL
     OR app.my_submission_principal(v_scope.assignment_id) = v_scope.principal_id THEN
    RETURN QUERY SELECT * FROM app.document_retention_at_click(p_document_id);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.read_work_retention(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_work_retention(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_work_retention(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.document_retention_at_click(text);
RESET ROLE;
