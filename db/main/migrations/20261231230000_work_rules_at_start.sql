-- migrate:up
-- R-155: the rules a work is read by are those its assignment was created with. The rows are
-- already frozen: institution.assignment_version is immutable, and version 1 names the faculty
-- rule version (20261220630000) and the evidence profile in force at that moment. This function
-- only reads version 1 for whoever may read the work; no table, no write.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- faculty_rule_version is null when the faculty had no rule for the kind of work at the start.
CREATE FUNCTION app.work_rules_at_start(p_document_id text)
RETURNS TABLE (faculty_rule_version integer, evidence_profile text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT v.faculty_rule_version, v.evidence_profile
      FROM institution.assignment_version v
     WHERE v.assignment_id = v_access.assignment_id AND v.version_no = 1;
END
$$;

REVOKE ALL ON FUNCTION app.work_rules_at_start(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_rules_at_start(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_rules_at_start(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
