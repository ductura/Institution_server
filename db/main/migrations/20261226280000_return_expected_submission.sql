-- migrate:up
-- Both signatures use the same return operation from 20261213100600.
-- Only the legacy three-argument entry point may omit the submission seen by the teacher.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.return_work_for_revision(p_document_id text, p_comment text, p_revision_due_at timestamptz,
                                           p_expected_submission_id uuid)
RETURNS TABLE(outcome text, return_id uuid, assignment_id uuid, student_id uuid, attempt integer,
              comment text, revision_due_at timestamptz, returned_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_request evidence.submission_request%ROWTYPE;
  v_latest uuid;
  v_ctx record;
  v_submission evidence.submission%ROWTYPE;
  v_id uuid := gen_random_uuid();
  v_at timestamptz := pg_catalog.statement_timestamp();
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  IF p_document_id IS NULL OR p_document_id = '' OR p_comment IS NULL
     OR pg_catalog.char_length(p_comment) NOT BETWEEN 1 AND 2000 OR p_comment !~ '[^[:space:]]'
     OR (p_revision_due_at IS NOT NULL AND (p_revision_due_at < '0001-01-01T00:00:00Z'
                                            OR p_revision_due_at >= '10000-01-01T00:00:00Z')) THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  -- The work: the latest attempt of the document in the caller's institution.
  SELECT q.* INTO v_request
    FROM evidence.submission_request q
   WHERE q.document_id = p_document_id AND q.institution_id = v_actor.institution_id
   ORDER BY q.attempt DESC
   LIMIT 1;
  IF NOT FOUND THEN
    -- A work that was never submitted may exist, but there is nothing to return.
    -- Whether the caller has a part in it is not told: not_found.
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  SELECT * INTO v_ctx FROM app.work_return_context(v_request.assignment_id, v_request.principal_id);
  IF NOT FOUND OR v_ctx.relation IS NULL OR NOT coalesce(v_ctx.student_is_student, false) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  IF v_ctx.relation <> 'teacher' THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  -- record_submission's order: the packages of the document, then the document. A
  -- submission, a commit, a withdrawal and another return of this document wait for
  -- this one, or this one for them.
  PERFORM 1 FROM evidence.package k
    WHERE k.document_id = v_request.document_id AND k.institution_id = v_request.institution_id
    ORDER BY k.id FOR UPDATE;
  PERFORM 1 FROM evidence.document d
    WHERE d.id = v_request.document_id AND d.institution_id = v_request.institution_id FOR UPDATE;
  -- A request made while this one waited is newer than the one locked.
  SELECT q.id INTO v_latest
    FROM evidence.submission_request q
   WHERE q.document_id = p_document_id AND q.institution_id = v_actor.institution_id
   ORDER BY q.attempt DESC
   LIMIT 1;
  IF v_latest IS DISTINCT FROM v_request.id THEN
    IF p_expected_submission_id IS NOT NULL THEN RAISE SQLSTATE 'ZD409'; END IF;
    RETURN QUERY SELECT 'not_submitted'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  SELECT x.* INTO v_submission
    FROM evidence.submission x
   WHERE x.submission_request_id = v_request.id AND x.institution_id = v_request.institution_id;
  IF NOT FOUND OR evidence.submission_withdrawn(v_submission.id) THEN
    IF p_expected_submission_id IS NOT NULL THEN RAISE SQLSTATE 'ZD409'; END IF;
    RETURN QUERY SELECT 'not_submitted'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  -- Check after both locks and before any write. A new attempt may reuse the same revision.
  IF p_expected_submission_id IS NOT NULL AND p_expected_submission_id <> v_submission.id THEN
    RAISE SQLSTATE 'ZD409';
  END IF;
  INSERT INTO evidence.submission_return
    (id, submission_id, institution_id, principal_id, assignment_id, document_id, returned_by,
     comment, revision_due_at, returned_at)
  VALUES (v_id, v_submission.id, v_submission.institution_id, v_submission.principal_id,
          v_submission.assignment_id, v_request.document_id, v_actor.user_id,
          p_comment, p_revision_due_at, v_at);
  -- The packages the submission closed accept again (keep_submitted_package_closed
  -- now sees no live submission of the document), so the student edits and submits
  -- the next attempt.
  UPDATE evidence.package k SET accepts_evidence = true
   WHERE k.document_id = v_request.document_id AND k.institution_id = v_request.institution_id
     AND NOT k.accepts_evidence;
  RETURN QUERY SELECT 'returned'::text, v_id, v_submission.assignment_id, v_submission.principal_id,
    v_request.attempt, p_comment, p_revision_due_at, v_at;
END
$$;

REVOKE ALL ON FUNCTION evidence.return_work_for_revision(text, text, timestamptz, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.return_work_for_revision(p_document_id text, p_comment text, p_revision_due_at timestamptz)
RETURNS TABLE(outcome text, return_id uuid, assignment_id uuid, student_id uuid, attempt integer,
              comment text, revision_due_at timestamptz, returned_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT * FROM evidence.return_work_for_revision($1, $2, $3, NULL::uuid)
$$;

CREATE FUNCTION app.return_work_for_revision(p_document_id text, p_comment text, p_revision_due_at timestamptz,
                                             p_expected_submission_id uuid)
RETURNS TABLE(outcome text, return_id uuid, assignment_id uuid, student_id uuid, attempt integer,
              comment text, revision_due_at timestamptz, returned_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_expected_submission_id IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::integer,
      NULL::text, NULL::timestamptz, NULL::timestamptz; RETURN;
  END IF;
  RETURN QUERY SELECT * FROM evidence.return_work_for_revision($1, $2, $3, $4);
END
$$;
REVOKE ALL ON FUNCTION app.return_work_for_revision(text, text, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.return_work_for_revision(text, text, timestamptz, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, evidence FROM ductus_evidence;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'Forward only. Recreate the local database.'; END $$;
