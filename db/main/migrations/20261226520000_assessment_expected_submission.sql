-- migrate:up
-- ARH-C1: a grade or a rubric mark counts only for the submission the teacher saw. Two entry
-- points beside the existing ones take the id of that submission (assignment_submission_ids,
-- 20261226290000). Under the locks they compare it with the live submission of the work and
-- refuse another one with ZD409, before anything is written. The existing entry points stay as
-- they are for clients that send no id.
--
-- Order of locks: the assignment, then the document, as in app.request_submission,
-- app.record_submission and app.withdraw_submission. A new submission, a withdrawal and a return
-- each take the document FOR UPDATE, so FOR SHARE here holds all three off until commit.
-- Access comes first (C-23): whoever is not the teacher of the work gets ZD403 whatever id they
-- send, and never learns whether the work has a submission.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- The submission of the latest attempt; NULL while that attempt is not recorded, and when it was
-- withdrawn or returned. An earlier submission never stands in for it. No access check of its
-- own, so only the entry points below may call it.
CREATE FUNCTION collaboration.document_live_submission(p_document_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT r.id
        FROM evidence.submission_request r
       WHERE r.document_id = p_document_id AND r.institution_id = a.institution_id
       ORDER BY r.attempt DESC LIMIT 1
    ) q
    JOIN evidence.submission s
      ON s.submission_request_id = q.id AND s.institution_id = a.institution_id
   WHERE NOT evidence.submission_withdrawn(s.id)
$$;
REVOKE ALL ON FUNCTION collaboration.document_live_submission(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.document_live_submission(text) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- Holds the document and compares. The comparison is a statement of its own after the lock, so it
-- reads what a submission that was committed while this one waited has left.
CREATE FUNCTION collaboration.require_live_submission(p_document_id text, p_expected uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF collaboration.document_live_submission(p_document_id) IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- As put_work_grade; p_keep_points true keeps the points of the latest entry.
CREATE FUNCTION collaboration.put_work_grade_for_submission(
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

-- As save_work_rubric_mark, which checks the relation again after the locks.
CREATE FUNCTION collaboration.save_work_rubric_mark_for_submission(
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

REVOKE ALL ON FUNCTION
  collaboration.require_live_submission(text, uuid),
  collaboration.put_work_grade_for_submission(text, uuid, text, text, boolean, boolean, numeric, numeric),
  collaboration.save_work_rubric_mark_for_submission(text, uuid, text, smallint, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.put_work_grade_for_submission(text, uuid, text, text, boolean, boolean, numeric, numeric),
  collaboration.save_work_rubric_mark_for_submission(text, uuid, text, smallint, text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
RESET ROLE;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'Forward only. Recreate the local database.'; END $$;
