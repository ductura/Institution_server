-- migrate:up
-- LEKTA-IZVOZ-VERZIJE (DAN-1677; attack plan Ductus#2089, addition 2): whether
-- the rules an export of one version follows are known, so that the student and
-- the teacher learn why Word and ODT are not offered before they ask for them.
--
--   app.work_export_rules_state   for whoever may export that version, admitted
--                                 as app.read_work_export admits them: not a
--                                 work of a practice assignment, and only a
--                                 version app.work_export_rows shows
--
-- not_found: everything else, the same for a missing work and version. Then as
-- app.submission_rules_of (20261227580000) names the submission: in_force
-- without one, or with the rules it was submitted under; found: the rules that
-- were there when recording began; not_recorded: a submission without a record.
-- Neither the profile, the release, a time nor the submission leaves it. ZD401
-- without a session, ZD422 for a revision below 1. It gives no text, so it
-- writes no opening to the access log, which read_work_export does.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_export_rules_state(p_document_id text, p_revision bigint DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_rules record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NOT NULL AND p_revision < 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL
     OR EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id AND a.is_practice)
     OR NOT EXISTS (SELECT 1 FROM app.work_export_rows(p_document_id, p_revision)) THEN
    RETURN 'not_found';
  END IF;
  SELECT r.submission_id, r.rules_source INTO v_rules
    FROM app.submission_rules_of(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id,
                                 p_document_id, p_revision) r;
  RETURN CASE
    WHEN v_rules.submission_id IS NULL THEN 'in_force'
    WHEN v_rules.rules_source IS NULL THEN 'not_recorded'
    WHEN v_rules.rules_source = 'found' THEN 'found'
    ELSE 'in_force'
  END;
END
$$;
REVOKE ALL ON FUNCTION app.work_export_rules_state(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_export_rules_state(text, bigint) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_export_rules_state(text, bigint);
