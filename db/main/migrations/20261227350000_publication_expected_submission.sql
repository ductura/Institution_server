-- migrate:up
-- ARH-C1, second part: what a teacher publishes or decides counts only for the submission they
-- were shown. As 20261226520000 for the grade and the mark: entry points beside the existing
-- ones take the id of that submission, compare it with the live one under the lock of the
-- document and refuse another one with ZD409 before anything stays written. The existing entry
-- points are untouched and do the writing; clients that send no id keep using them.
--
--   collaboration.hold_shown_submission                       the check alone, see below
--   collaboration.publish_assessment_for_submission
--   collaboration.publish_assessment_drafts_for_submissions   all works or none
--   collaboration.publish_work_conclusion_for_submission
--   collaboration.publish_work_conclusion_package_for_submission
--   app.approve_work_milestone_for_revision                   by the version the milestone was sent with
--   app.request_work_milestone_revision_for_revision
--
-- hold_shown_submission checks and holds until the end of the transaction. The server calls it
-- before the existing entry point, in the same transaction, for the writes that have no entry
-- point of their own: the exercise rubric, comments, passages, examples, the working criterion,
-- the defence and the draft of the closing review.
--
-- NULL for the id says that the teacher was shown no submission: any submission is ZD409, one
-- asked for and not recorded yet as well. The mark and the grade take it too; a grade needs a
-- submission anyway, so with NULL it is always ZD409 and never lands on one that just arrived.
--
-- The relation comes first (C-23): whoever may not publish gets the refusal of the existing
-- entry point whatever id they send. Order of locks: the assignment, the caller's rows, the
-- document (several in the order sent, one call at a time for an assignment), then the draft.
SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- Is a submission of the work asked for, recorded or not, and neither withdrawn nor returned? No
-- access check of its own, so only collaboration.require_live_submission may call it.
CREATE FUNCTION collaboration.document_submission_asked(p_document_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
     WHERE r.document_id = p_document_id AND evidence.request_live(r.id, r.institution_id))
$$;
REVOKE ALL ON FUNCTION collaboration.document_submission_asked(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.document_submission_asked(text) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- As 20261226520000, and NULL.
CREATE OR REPLACE FUNCTION collaboration.require_live_submission(p_document_id text, p_expected uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.lock_document_for_write(p_document_id);
  -- NULL: the teacher was shown no submission, so one that is asked for and not recorded yet
  -- counts as well.
  IF collaboration.document_live_submission(p_document_id) IS DISTINCT FROM p_expected
     OR (p_expected IS NULL AND collaboration.document_submission_asked(p_document_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- As 20261226520000, NULL among the ids it compares.
CREATE OR REPLACE FUNCTION collaboration.save_work_rubric_mark_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_criterion_id text, p_level smallint, p_note text
) RETURNS TABLE (rubric_version integer, criterion_id text, level smallint, note text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.assignment a
    WHERE a.id = scope.assignment_id AND a.institution_id = scope.institution_id
    FOR SHARE OF a;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  -- A relation that ended while this waited must not learn from the comparison.
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  RETURN QUERY SELECT m.rubric_version, m.criterion_id, m.level, m.note
    FROM collaboration.save_work_rubric_mark(p_document_id, p_criterion_id, p_level, p_note) m;
END
$$;

-- As publish_assessment.
CREATE FUNCTION collaboration.publish_assessment_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_rubric_version integer, p_selected_levels jsonb,
  p_feedback text
) RETURNS TABLE (
  id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
  published_at timestamptz, created boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The teacher of the work, with the assignment and the relation held, as publish_assessment_one.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  RETURN QUERY SELECT * FROM collaboration.publish_assessment_one(
    p_document_id, p_rubric_version, p_selected_levels, p_feedback);
END
$$;

-- As publish_assessment_drafts; one id for each work, in the order of the works.
CREATE FUNCTION collaboration.publish_assessment_drafts_for_submissions(
  p_assignment_id uuid, p_rubric_version integer, p_items jsonb, p_expected_submission_ids uuid[]
) RETURNS TABLE (
  document_id text, id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
  published_at timestamptz, created boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_document text;
  v_scope record;
  v_documents text[];
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 50
     OR coalesce(cardinality(p_expected_submission_ids), 0) <> jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT array_agg(e.item ->> 'documentId' ORDER BY e.ord) INTO v_documents
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord);
  -- Every work first by the relation, then every work by its submission.
  FOREACH v_document IN ARRAY v_documents LOOP
    SELECT * INTO v_scope FROM collaboration.document_scope(v_document);
    IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
       OR v_scope.assignment_id IS DISTINCT FROM p_assignment_id THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    PERFORM collaboration.work_grade_teacher(v_document);
  END LOOP;
  FOR i IN 1 .. cardinality(v_documents) LOOP
    PERFORM collaboration.require_live_submission(
      v_documents[i], p_expected_submission_ids[array_lower(p_expected_submission_ids, 1) + i - 1]);
  END LOOP;
  RETURN QUERY SELECT * FROM collaboration.publish_assessment_drafts(p_assignment_id, p_rubric_version, p_items);
END
$$;

-- The teacher of the work, with the assignment and then the document held, and the submission
-- they were shown.
CREATE FUNCTION collaboration.hold_shown_submission(p_document_id text, p_expected uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  -- publish_exercise_rubric locks a practice assignment for update later in the transaction;
  -- two teachers who both held it shared would wait for each other.
  PERFORM 1 FROM institution.assignment a
    WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id AND a.is_practice
    FOR UPDATE OF a;
  IF NOT FOUND THEN
    PERFORM 1 FROM institution.assignment a
      WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
      FOR SHARE OF a;
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  -- A relation that ended while this waited must not learn from the comparison.
  PERFORM collaboration.work_conclusion_teacher_scope(p_document_id);
  PERFORM collaboration.require_live_submission(p_document_id, p_expected);
END
$$;

-- As in 20261226520000, but NULL is a comparison and no longer invalid input.
CREATE OR REPLACE FUNCTION collaboration.put_work_grade_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_grade text, p_reason text, p_publish boolean,
  p_keep_points boolean, p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The teacher of the work, with the assignment and the relation held.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  IF p_keep_points IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  RETURN collaboration.write_work_grade(
    p_document_id, p_grade, p_reason, p_publish, p_keep_points, p_points, p_max_points);
END
$$;
-- As publish_work_conclusion.
CREATE FUNCTION collaboration.publish_work_conclusion_for_submission(
  p_document_id text, p_expected_submission_id uuid
) RETURNS TABLE (
  draft_body text, draft_updated_at timestamptz, published_body text, published_at timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.hold_shown_submission(p_document_id, p_expected_submission_id);
  RETURN QUERY SELECT * FROM collaboration.publish_work_conclusion(p_document_id);
END
$$;

-- As publish_work_conclusion_package.
CREATE FUNCTION collaboration.publish_work_conclusion_package_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_rev bigint
) RETURNS TABLE (
  draft_body text, draft_rev bigint, draft_updated_at timestamptz, package_id uuid,
  package_version integer, package_body text, package_published_at timestamptz, package_sha256 text,
  made_id uuid, made_version integer, made_body text, made_published_at timestamptz,
  made_sha256 text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.hold_shown_submission(p_document_id, p_expected_submission_id);
  RETURN QUERY SELECT * FROM collaboration.publish_work_conclusion_package(p_document_id, p_rev);
END
$$;

-- As approve_work_milestone.
CREATE FUNCTION app.approve_work_milestone_for_revision(
  p_document_id text, p_milestone_id uuid, p_expected_revision bigint, p_message text
) RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT * FROM app.approve_work_milestone(p_document_id, p_milestone_id, p_message);
  -- The call above holds the milestone and leaves the version it was sent with, so this reads
  -- the one just decided on; another one than the teacher was shown undoes the whole call.
  IF p_expected_revision IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.work_milestone_progress p
         JOIN app.current_actor() a ON a.institution_id = p.institution_id
        WHERE p.milestone_id = p_milestone_id AND p.document_id = p_document_id
          AND p.submitted_revision = p_expected_revision) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- As request_work_milestone_revision.
CREATE FUNCTION app.request_work_milestone_revision_for_revision(
  p_document_id text, p_milestone_id uuid, p_expected_revision bigint, p_comment text,
  p_revision_due_at timestamptz
) RETURNS TABLE (
  id uuid, title text, description text, due_at timestamptz, state text, ever_submitted boolean,
  submitted_revision bigint, submitted_at timestamptz, revision_comment text, revision_due_at timestamptz,
  revision_requested_at timestamptz, approved_at timestamptz, approval_message text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT * FROM app.request_work_milestone_revision(
    p_document_id, p_milestone_id, p_comment, p_revision_due_at);
  -- The call above holds the milestone and leaves the version it was sent with, so this reads
  -- the one just decided on; another one than the teacher was shown undoes the whole call.
  IF p_expected_revision IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.work_milestone_progress p
         JOIN app.current_actor() a ON a.institution_id = p.institution_id
        WHERE p.milestone_id = p_milestone_id AND p.document_id = p_document_id
          AND p.submitted_revision = p_expected_revision) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.hold_shown_submission(text, uuid),
  collaboration.publish_assessment_for_submission(text, uuid, integer, jsonb, text),
  collaboration.publish_assessment_drafts_for_submissions(uuid, integer, jsonb, uuid[]),
  collaboration.publish_work_conclusion_for_submission(text, uuid),
  collaboration.publish_work_conclusion_package_for_submission(text, uuid, bigint),
  app.approve_work_milestone_for_revision(text, uuid, bigint, text),
  app.request_work_milestone_revision_for_revision(text, uuid, bigint, text, timestamptz)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.hold_shown_submission(text, uuid),
  collaboration.publish_assessment_for_submission(text, uuid, integer, jsonb, text),
  collaboration.publish_assessment_drafts_for_submissions(uuid, integer, jsonb, uuid[]),
  collaboration.publish_work_conclusion_for_submission(text, uuid),
  collaboration.publish_work_conclusion_package_for_submission(text, uuid, bigint),
  app.approve_work_milestone_for_revision(text, uuid, bigint, text),
  app.request_work_milestone_revision_for_revision(text, uuid, bigint, text, timestamptz)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward. The bodies of 20261226520000.
SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.publish_assessment_for_submission(text, uuid, integer, jsonb, text);
DROP FUNCTION collaboration.publish_assessment_drafts_for_submissions(uuid, integer, jsonb, uuid[]);
DROP FUNCTION collaboration.publish_work_conclusion_for_submission(text, uuid);
DROP FUNCTION collaboration.publish_work_conclusion_package_for_submission(text, uuid, bigint);
DROP FUNCTION app.approve_work_milestone_for_revision(text, uuid, bigint, text);
DROP FUNCTION app.request_work_milestone_revision_for_revision(text, uuid, bigint, text, timestamptz);
DROP FUNCTION collaboration.hold_shown_submission(text, uuid);
CREATE OR REPLACE FUNCTION collaboration.require_live_submission(p_document_id text, p_expected uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF collaboration.document_live_submission(p_document_id) IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.put_work_grade_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_grade text, p_reason text, p_publish boolean,
  p_keep_points boolean, p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The teacher of the work, with the assignment and the relation held.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  IF p_expected_submission_id IS NULL OR p_keep_points IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  RETURN collaboration.write_work_grade(
    p_document_id, p_grade, p_reason, p_publish, p_keep_points, p_points, p_max_points);
END
$$;

CREATE OR REPLACE FUNCTION collaboration.save_work_rubric_mark_for_submission(
  p_document_id text, p_expected_submission_id uuid, p_criterion_id text, p_level smallint, p_note text
) RETURNS TABLE (rubric_version integer, criterion_id text, level smallint, note text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_expected_submission_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM institution.assignment a
    WHERE a.id = scope.assignment_id AND a.institution_id = scope.institution_id
    FOR SHARE OF a;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  -- A relation that ended while this waited must not learn from the comparison.
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  RETURN QUERY SELECT m.rubric_version, m.criterion_id, m.level, m.note
    FROM collaboration.save_work_rubric_mark(p_document_id, p_criterion_id, p_level, p_note) m;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION collaboration.document_submission_asked(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;
