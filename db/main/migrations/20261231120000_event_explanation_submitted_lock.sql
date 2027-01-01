-- migrate:up
-- R-4 (NF-STUDENT-OBJASNJENJE): what the student explained is part of what they
-- submitted, so while a submission of the work stands no explanation is added
-- and none is replaced, whatever the event (also the notes beside a sign):
-- ZD409 "submitted", the same answer as a trail that moved on. A submission
-- that was withdrawn or returned for revision no longer stands
-- (evidence.submission_withdrawn), so explanations are taken again until the
-- next submission. The state is checked after the access, so nobody but the
-- owner of the work learns it. Reading (app.work_event_explanations), the
-- table and the privileges are unchanged.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.add_work_event_explanation(p_document_id text, p_event_id text, p_context text,
                                               p_text text, p_supersedes uuid)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(app.is_event_explanation_input(p_event_id, p_context, p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_institution OR v_scope.principal_id IS DISTINCT FROM v_user
     OR collaboration.actor_role(v_institution, v_scope.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Waits for a submission of the work in progress (app.record_submission takes
  -- the same row FOR UPDATE), so an explanation is either committed before the
  -- submission or refused by it.
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT * FROM app.event_explanation_append(v_scope.assignment_id, v_user, p_event_id,
                                                          p_context, p_text, p_supersedes);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.add_work_event_explanation(p_document_id text, p_event_id text, p_context text,
                                               p_text text, p_supersedes uuid)
RETURNS TABLE (id uuid, event_id text, context text, text text, supersedes uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(app.is_event_explanation_input(p_event_id, p_context, p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_institution OR v_scope.principal_id IS DISTINCT FROM v_user
     OR collaboration.actor_role(v_institution, v_scope.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.event_explanation_append(v_scope.assignment_id, v_user, p_event_id,
                                                          p_context, p_text, p_supersedes);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
