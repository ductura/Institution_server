-- migrate:up
-- The submission a teacher was shown, under anonymous grading (S8c). A write on a submission names
-- the exact one the teacher saw (20261227350000), so a teacher needs a value for it also while names
-- are hidden. The permanent id would tie the row to its author for good; the teacher gets a label
-- with the same life as the labels of students and works: opaque, different at each enabling, gone at
-- reveal. The label goes back to the id before the write compares it with the live submission.
--
--   document_submissions(document)            every submission of the document, also earlier and
--                                             withdrawn ones; internal
--   shown_submission_refs(assignment, ids)    the value to send for each submission. While hidden, a
--                                             label for a teacher of the assignment, no row for anyone
--                                             else. STABLE, for the statement that reads the rows
--   resolve_submission_ref(document, ref)     the id behind the value. VOLATILE: it first waits for a
--                                             change of anonymous grading that is under way
--
-- resolve_submission_ref refuses nothing. While hidden, a value that is not a current label of that
-- document (a permanent id included) becomes a new random id, so the write answers exactly as for a
-- submission that has changed. A label of an earlier submission gives that submission, for the same
-- answer and for the repeat of a request. Both return what they were given until
-- work_refs_use_labels() says true.
SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION collaboration.document_submissions(p_document_id text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id
    FROM app.current_actor() a
    JOIN evidence.submission_request r ON r.document_id = p_document_id AND r.institution_id = a.institution_id
    JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = a.institution_id
$$;
REVOKE ALL ON FUNCTION collaboration.document_submissions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.document_submissions(text) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.shown_submission_refs(p_assignment_id uuid, p_submission_ids uuid[])
RETURNS TABLE (submission_id uuid, shown_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_secret bytea;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id) THEN
    RETURN;
  END IF;
  IF NOT (collaboration.work_refs_use_labels()
          AND collaboration.anonymous_grading_on(p_assignment_id, v_actor.institution_id)) THEN
    RETURN QUERY SELECT DISTINCT u.id, u.id FROM pg_catalog.unnest(p_submission_ids) AS u(id) WHERE u.id IS NOT NULL;
    RETURN;
  END IF;
  IF NOT collaboration.anonymous_grading_hides(p_assignment_id) THEN
    RETURN;
  END IF;
  SELECT k.secret INTO v_secret FROM collaboration.anonymous_grading_key k
   WHERE k.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                        WHERE e.assignment_id = p_assignment_id AND e.kind = 'enabled');
  IF v_secret IS NULL THEN
    RAISE EXCEPTION 'anonymous grading key missing' USING ERRCODE = 'ZD500';
  END IF;
  RETURN QUERY SELECT DISTINCT u.id,
      collaboration.anonymous_grading_label_of(v_secret, 'submission'::bytea, p_assignment_id, u.id)
    FROM pg_catalog.unnest(p_submission_ids) AS u(id) WHERE u.id IS NOT NULL;
END
$$;

CREATE FUNCTION collaboration.resolve_submission_ref(p_document_id text, p_ref uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_secret bytea;
  v_found uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_ref IS NULL OR NOT collaboration.work_refs_use_labels() THEN
    RETURN p_ref;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id OR v_scope.assignment_id IS NULL
     OR v_scope.principal_id = v_actor.user_id THEN
    RETURN p_ref;
  END IF;
  PERFORM collaboration.hold_anonymous_grading(v_scope.assignment_id);
  SELECT k.secret INTO v_secret FROM collaboration.anonymous_grading_key k
   WHERE k.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                        WHERE e.assignment_id = v_scope.assignment_id AND e.kind = 'enabled');
  SELECT s.id INTO v_found FROM collaboration.document_submissions(p_document_id) AS s(id)
   WHERE collaboration.anonymous_grading_label_of(v_secret, 'submission'::bytea, v_scope.assignment_id, s.id) = p_ref;
  IF collaboration.anonymous_grading_on(v_scope.assignment_id, v_actor.institution_id) THEN
    IF v_secret IS NULL THEN
      RAISE EXCEPTION 'anonymous grading key missing' USING ERRCODE = 'ZD500';
    END IF;
    RETURN coalesce(v_found, pg_catalog.gen_random_uuid());
  END IF;
  RETURN coalesce(v_found, p_ref);
END
$$;

REVOKE ALL ON FUNCTION collaboration.shown_submission_refs(uuid, uuid[]),
  collaboration.resolve_submission_ref(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.shown_submission_refs(uuid, uuid[]),
  collaboration.resolve_submission_ref(text, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.resolve_submission_ref(text, uuid);
DROP FUNCTION collaboration.shown_submission_refs(uuid, uuid[]);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION collaboration.document_submissions(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;
