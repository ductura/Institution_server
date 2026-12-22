-- migrate:up
-- The shared request key (20261227380000) on the publication of several assessments at once. Sending
-- the same drafts again writes nothing only while they are still the latest: a request repeated after
-- somebody corrected a work would publish the older assessment again, as a correction of the newer
-- one, and the student would read it. With a key the repeat writes nothing. As in the first
-- migration, collaboration.publish_assessment_drafts_with_key wraps the functions without the key,
-- which stay as they are:
--   the caller's relation to every work, on a repeat too, with the assignment and the relation held;
--   the key; a repeat answers the latest publication of each work, created false. The caller's marks
--   are published too but do not arrive in the request, so they are part of the content: a mark
--   changed since the first request is another content, ZD409;
--   the action itself, by the submissions shown when they are given, all works or none.
-- NULL for p_expected_submission_ids compares nothing; an array has one entry for each work.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.publish_assessment_drafts_with_key(
  p_assignment_id uuid, p_request_key uuid, p_rubric_version integer, p_items jsonb,
  p_expected_submission_ids uuid[]
) RETURNS TABLE (
  document_id text, id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
  published_at timestamptz, created boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'teacher.assessment-publications.post';
  v_actor record;
  v_document text;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_request_key IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  FOR v_document IN
    SELECT e.item ->> 'documentId' FROM pg_catalog.jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)
     ORDER BY e.ord
  LOOP
    SELECT * INTO v_scope FROM collaboration.document_scope(v_document);
    IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
       OR v_scope.assignment_id IS DISTINCT FROM p_assignment_id THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    PERFORM collaboration.work_grade_teacher(v_document);
  END LOOP;
  IF (SELECT t.replayed FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
        'assignment', p_assignment_id, 'rubricVersion', p_rubric_version, 'works', p_items,
        'submissions', pg_catalog.to_jsonb(p_expected_submission_ids),
        -- The marks collaboration.publish_assessment_drafts reads, work by work.
        'levels', (
          SELECT pg_catalog.jsonb_agg((
            SELECT pg_catalog.jsonb_object_agg(r.criterion_id, r.level)
              FROM collaboration.work_rubric_level r
             WHERE r.document_id = e.item ->> 'documentId' AND r.institution_id = v_actor.institution_id
               AND r.author_id = v_actor.user_id AND r.rubric_version = p_rubric_version
               AND r.level IS NOT NULL) ORDER BY e.ord)
            FROM pg_catalog.jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)))) t) THEN
    -- What the student reads now, also when somebody corrected it since the first request.
    RETURN QUERY
      SELECT p.document_id, p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id,
             p.published_at, false
        FROM pg_catalog.jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)
        JOIN collaboration.assessment_publication p
          ON p.document_id = e.item ->> 'documentId' AND p.institution_id = v_actor.institution_id
       WHERE NOT EXISTS (
         SELECT 1 FROM collaboration.assessment_publication n
          WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id)
       ORDER BY e.ord;
    RETURN;
  END IF;
  IF p_expected_submission_ids IS NULL THEN
    RETURN QUERY SELECT * FROM collaboration.publish_assessment_drafts(
      p_assignment_id, p_rubric_version, p_items);
  ELSE
    RETURN QUERY SELECT * FROM collaboration.publish_assessment_drafts_for_submissions(
      p_assignment_id, p_rubric_version, p_items, p_expected_submission_ids);
  END IF;
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.publish_assessment_drafts_with_key(uuid, uuid, integer, jsonb, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.publish_assessment_drafts_with_key(uuid, uuid, integer, jsonb, uuid[]) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.publish_assessment_drafts_with_key(uuid, uuid, integer, jsonb, uuid[]);
RESET ROLE;
