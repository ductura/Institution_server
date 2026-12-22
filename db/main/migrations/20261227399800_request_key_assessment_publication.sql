-- migrate:up
-- The published levels and justification of a graded work (20261222020000) are appended, and the
-- latest one is what the student reads. A request that arrives late, after the teacher has published
-- a correction, therefore puts the old assessment back in front of the student as the newest one.
-- Two guards, each enough on its own:
--   publish_assessment_expecting compares the publication the teacher was shown (NULL for none) with
--   the one this call would replace, under the lock of the assignment, and refuses with ZD409 when
--   they differ. It holds without a key and after a key has been forgotten. A request whose content
--   already is the latest publication writes nothing, so it is answered and not refused.
--   publish_assessment_with_key adds the shared request key (20261227380000): a repeat answers the
--   publication it wrote the first time and writes nothing.
-- The submission shown is compared as in publish_assessment_for_submission. Each comparison is made
-- only when its flag is set: a caller that was not told the value sends neither. The functions
-- without these arguments stay as they are.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.publish_assessment_expecting(
  p_document_id text,
  p_compare_submission boolean, p_expected_submission_id uuid,
  p_compare_publication boolean, p_expected_publication_id uuid,
  p_rubric_version integer, p_selected_levels jsonb, p_feedback text
) RETURNS TABLE (id uuid, rubric_version integer, selected_levels jsonb, feedback text,
                 replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row record;
BEGIN
  -- The teacher of the work, with the assignment and the relation held, as publish_assessment_one.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  -- An expected value without its flag is a mistake of the caller, not a request to ignore it.
  IF p_compare_submission IS NULL OR p_compare_publication IS NULL
     OR (NOT p_compare_submission AND p_expected_submission_id IS NOT NULL)
     OR (NOT p_compare_publication AND p_expected_publication_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_compare_submission THEN
    PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  END IF;
  SELECT * INTO v_row FROM collaboration.publish_assessment_one(
    p_document_id, p_rubric_version, p_selected_levels, p_feedback);
  -- The row just written names the one it replaces; the refusal takes it back.
  IF p_compare_publication AND v_row.created
     AND v_row.replaces_id IS DISTINCT FROM p_expected_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_row.id, v_row.rubric_version, v_row.selected_levels, v_row.feedback,
                      v_row.replaces_id, v_row.published_at, v_row.created;
END
$$;

CREATE FUNCTION collaboration.publish_assessment_with_key(
  p_document_id text, p_request_key uuid,
  p_compare_submission boolean, p_expected_submission_id uuid,
  p_compare_publication boolean, p_expected_publication_id uuid,
  p_rubric_version integer, p_selected_levels jsonb, p_feedback text
) RETURNS TABLE (id uuid, rubric_version integer, selected_levels jsonb, feedback text,
                 replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.assessment-publication.post';
  v_teacher record;
  v_key record;
  v_row record;
BEGIN
  -- The relation is held until the end, so one that ends meanwhile cannot learn from the key.
  SELECT * INTO v_teacher FROM collaboration.work_grade_teacher(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id,
      'compareSubmission', p_compare_submission, 'submission', p_expected_submission_id,
      'comparePublication', p_compare_publication, 'publication', p_expected_publication_id,
      'version', p_rubric_version, 'levels', p_selected_levels, 'feedback', p_feedback));
  IF v_key.replayed THEN
    RETURN QUERY SELECT p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id, p.published_at, false
      FROM collaboration.assessment_publication p
     WHERE p.id = v_key.outcome_id AND p.document_id = p_document_id
       AND p.institution_id = v_teacher.institution_id;
    RETURN;
  END IF;
  SELECT * INTO v_row FROM collaboration.publish_assessment_expecting(
    p_document_id, p_compare_submission, p_expected_submission_id,
    p_compare_publication, p_expected_publication_id,
    p_rubric_version, p_selected_levels, p_feedback);
  PERFORM institution.record_request_key(c_action, p_request_key, v_row.id);
  RETURN QUERY SELECT v_row.id, v_row.rubric_version, v_row.selected_levels, v_row.feedback,
                      v_row.replaces_id, v_row.published_at, v_row.created;
END
$$;

REVOKE ALL ON FUNCTION collaboration.publish_assessment_expecting(text, boolean, uuid, boolean, uuid, integer, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.publish_assessment_with_key(text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.publish_assessment_expecting(text, boolean, uuid, boolean, uuid, integer, jsonb, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.publish_assessment_with_key(text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION collaboration.publish_assessment_with_key(text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text);
DROP FUNCTION collaboration.publish_assessment_expecting(text, boolean, uuid, boolean, uuid, integer, jsonb, text);
