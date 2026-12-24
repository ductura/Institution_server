-- migrate:up
-- LEKTA-IZVOZ-VERZIJE (DAN-1677; attack plan Ductus#2089): an export of one
-- version of a work follows the rules that version was submitted under, also
-- when the submission was returned, withdrawn or replaced (D-339), as its
-- citation style already does (20261227479000).
--
--   app.submission_rules_of   the submission an export follows: the latest one
--                             of that revision, whatever became of it; without
--                             one, or without a revision, the one that holds
--   app.work_export_rules     the same for whoever may export the work,
--                             admitted as app.work_export_format admits them
--
-- One row always. not_found: the caller may not export the work, the same for
-- a missing one. none: no submission decides, the work follows the rules of
-- now. submitted: the submission, for the server only, which reads it before
-- and after the text and answers no export when it changed between; a null
-- rules_source is a submission without a record. ZD401 without a session.
-- Nothing is written and no existing function changes: the server before this
-- migration keeps working. app.work_submitted_rules has no caller after it.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.submission_rules_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_document_id text, p_revision bigint
) RETURNS TABLE (submission_id uuid, rules_source text, lekta_release text, profile_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, r.rules_source, r.lekta_release, r.rules_profile_id
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   CROSS JOIN LATERAL (
     SELECT coalesce(r.document_id = p_document_id AND s.revision = p_revision, false) AS asked) v
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND (v.asked OR NOT evidence.submission_withdrawn(s.id))
   ORDER BY v.asked DESC, s.requested_at DESC, s.id DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.submission_rules_of(uuid, uuid, uuid, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_rules_of(uuid, uuid, uuid, text, bigint) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_export_rules(p_document_id text, p_revision bigint)
RETURNS TABLE (outcome text, submission_id uuid, rules_source text, lekta_release text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'submitted'::text, r.*
      FROM app.submission_rules_of(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id,
                                   p_document_id, p_revision) r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'none'::text, NULL::uuid, NULL::text, NULL::text, NULL::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.work_export_rules(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_export_rules(text, bigint) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_export_rules(text, bigint);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submission_rules_of(uuid, uuid, uuid, text, bigint);
SET LOCAL ROLE ductus_migrator;
