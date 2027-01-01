-- migrate:up
-- OC-8, OC-133: an explanation for each criterion of a published assessment (20261222020000) and a
-- criterion that does not apply to the work.
--
--   assessment_publication.criterion_explanations   NULL, or [{criterionId, explanation, notApplicable}] in the
--                                 order of the rubric. Written with the publication and never changed after it.
--   publish_assessment_explained  the publication with explanations, the comparisons of
--                                 publish_assessment_expecting and, when given, the key of
--                                 publish_assessment_with_key (20261227399800). p_all_assessed refuses (ZD422) a
--                                 criterion with neither a level nor "not applicable".
--
-- A publication may now hold explanations alone: a descriptive assessment without a level. The older
-- functions stay as they are for a server that does not know explanations: they publish none, and the same
-- content over a publication with explanations is a correction. No points, sum or grade comes from any of it.
-- The teacher's private notes (work_rubric_level) are never read. Relation, locks and errors are those of
-- publish_assessment_one; its body moved to publish_assessment_explained_one.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.assessment_publication ADD COLUMN criterion_explanations jsonb;
-- Replaced below by a wider one that every existing row already satisfies.
-- squawk-ignore ban-drop-constraint
ALTER TABLE collaboration.assessment_publication DROP CONSTRAINT assessment_publication_check2;
ALTER TABLE collaboration.assessment_publication
  ADD CONSTRAINT assessment_publication_content_check CHECK (
    jsonb_array_length(selected_levels) > 0 OR feedback IS NOT NULL OR criterion_explanations IS NOT NULL
  ) NOT VALID,
  ADD CONSTRAINT assessment_publication_explanations_check CHECK (
    criterion_explanations IS NULL
    OR (jsonb_typeof(criterion_explanations) = 'array'
        AND jsonb_array_length(criterion_explanations) BETWEEN 1 AND 12)
  ) NOT VALID;

CREATE FUNCTION collaboration.publish_assessment_explained_one(
  p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text,
  p_explanations jsonb, p_all_assessed boolean
)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
              published_at timestamptz, created boolean, criterion_explanations jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_scope record;
  v_course_id uuid;
  v_version integer;
  v_levels jsonb;
  v_explanations jsonb;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- A practice assignment stays on its own publication (20261221320000).
  SELECT a.course_id INTO v_course_id FROM institution.assignment a
   WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
     AND NOT a.is_practice
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- The same relation and lock order as the practice publication.
  IF NOT institution.lock_assignment_teacher(v_scope.assignment_id)
     OR NOT institution.actor_course_work(v_scope.assignment_id, v_scope.principal_id) THEN
    IF v_course_id IS NULL OR institution.lock_teacher_role(v_actor.user_id) IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    PERFORM 1
      FROM institution.seminar_group_teacher t
      JOIN institution.seminar_group_member m
        ON m.group_id = t.group_id AND m.course_id = t.course_id
       AND m.institution_id = t.institution_id
     WHERE t.institution_id = v_scope.institution_id AND t.course_id = v_course_id
       AND t.user_id = v_actor.user_id AND t.valid_to IS NULL
       AND m.user_id = v_scope.principal_id AND m.valid_to IS NULL
     FOR SHARE OF t, m;
    IF NOT FOUND OR NOT institution.lock_assignment_student(v_scope.assignment_id, v_scope.principal_id)
       OR NOT institution.actor_group_work(v_scope.assignment_id, v_scope.principal_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF p_rubric_version IS NULL OR p_rubric_version < 0
     OR jsonb_typeof(p_selected_levels) IS DISTINCT FROM 'array'
     OR p_all_assessed IS NULL
     OR (p_explanations IS NOT NULL AND jsonb_typeof(p_explanations) IS DISTINCT FROM 'array')
     OR (p_feedback IS NOT NULL AND collaboration.is_comment_body(p_feedback) IS NOT TRUE) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF jsonb_array_length(p_selected_levels) > 12
     OR (jsonb_array_length(p_selected_levels) = 0 AND p_feedback IS NULL
         AND coalesce(jsonb_array_length(p_explanations), 0) = 0)
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_selected_levels) AS e(level_entry)
        WHERE jsonb_typeof(e.level_entry) IS DISTINCT FROM 'object'
          OR jsonb_typeof(e.level_entry -> 'criterionId') IS DISTINCT FROM 'string'
          OR (e.level_entry -> 'level' IN ('0'::jsonb, '1'::jsonb, '2'::jsonb)) IS NOT TRUE
          OR e.level_entry IS DISTINCT FROM jsonb_build_object(
            'criterionId', e.level_entry -> 'criterionId', 'level', e.level_entry -> 'level'
          )
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_selected_levels) AS e(level_entry)
        GROUP BY e.level_entry ->> 'criterionId' HAVING count(*) > 1
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Every explanation has a text, so a criterion is never "not applicable" without a reason, and one
  -- that is not applicable has no level.
  IF jsonb_array_length(p_explanations) > 12
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_explanations) AS x(entry)
        WHERE jsonb_typeof(x.entry) IS DISTINCT FROM 'object'
          OR jsonb_typeof(x.entry -> 'criterionId') IS DISTINCT FROM 'string'
          OR jsonb_typeof(x.entry -> 'explanation') IS DISTINCT FROM 'string'
          OR jsonb_typeof(x.entry -> 'notApplicable') IS DISTINCT FROM 'boolean'
          OR collaboration.is_comment_body(x.entry ->> 'explanation') IS NOT TRUE
          OR x.entry IS DISTINCT FROM jsonb_build_object(
            'criterionId', x.entry -> 'criterionId', 'explanation', x.entry -> 'explanation',
            'notApplicable', x.entry -> 'notApplicable')
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_explanations) AS x(entry)
        GROUP BY x.entry ->> 'criterionId' HAVING count(*) > 1
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_explanations) AS x(entry)
         JOIN jsonb_array_elements(p_selected_levels) AS e(level_entry)
           ON e.level_entry ->> 'criterionId' = x.entry ->> 'criterionId'
        WHERE x.entry -> 'notApplicable' = 'true'::jsonb
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Only a submitted (and not withdrawn) work is assessed.
  IF NOT app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'not submitted' USING ERRCODE = 'ZD409';
  END IF;

  SELECT coalesce(max(v.version), 0) INTO v_version
    FROM institution.assignment_rubric_version v
   WHERE v.assignment_id = v_scope.assignment_id AND v.institution_id = v_scope.institution_id;
  IF v_version <> p_rubric_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  SELECT coalesce(jsonb_agg(e.level_entry ORDER BY c.ord), '[]'::jsonb) INTO v_levels
    FROM collaboration.rubric_criterion_ids(v_scope.assignment_id) c
    JOIN jsonb_array_elements(p_selected_levels) AS e(level_entry)
      ON e.level_entry ->> 'criterionId' = c.criterion_id
   WHERE c.rubric_version = v_version;
  IF jsonb_array_length(v_levels) <> jsonb_array_length(p_selected_levels) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- NULL when there is none, so a publication without explanations stays as it was before them.
  SELECT jsonb_agg(x.entry ORDER BY c.ord) INTO v_explanations
    FROM collaboration.rubric_criterion_ids(v_scope.assignment_id) c
    JOIN jsonb_array_elements(p_explanations) AS x(entry) ON x.entry ->> 'criterionId' = c.criterion_id
   WHERE c.rubric_version = v_version;
  IF coalesce(jsonb_array_length(v_explanations), 0) <> coalesce(jsonb_array_length(p_explanations), 0) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A criterion left without a level is never taken as the lowest one: it is refused until the teacher
  -- says it is meant.
  IF p_all_assessed AND EXISTS (
    SELECT 1 FROM collaboration.rubric_criterion_ids(v_scope.assignment_id) c
     WHERE c.rubric_version = v_version
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_levels) AS e(level_entry)
                        WHERE e.level_entry ->> 'criterionId' = c.criterion_id)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_explanations) AS x(entry)
                        WHERE x.entry ->> 'criterionId' = c.criterion_id
                          AND x.entry -> 'notApplicable' = 'true'::jsonb)
  ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The latest publication of the work is the one no other publication replaces.
  SELECT p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id, p.published_at,
         p.criterion_explanations
    INTO v_latest
    FROM collaboration.assessment_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.assessment_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id);
  IF FOUND AND v_latest.rubric_version = v_version AND v_latest.selected_levels = v_levels
     AND v_latest.feedback IS NOT DISTINCT FROM p_feedback
     AND v_latest.criterion_explanations IS NOT DISTINCT FROM v_explanations THEN
    RETURN QUERY SELECT v_latest.id, v_latest.rubric_version, v_latest.selected_levels,
                        v_latest.feedback, v_latest.replaces_id, v_latest.published_at, false,
                        v_latest.criterion_explanations;
    RETURN;
  END IF;

  INSERT INTO collaboration.assessment_publication AS pub (
    institution_id, document_id, assignment_id, owner_id, author_id,
    rubric_version, selected_levels, feedback, replaces_id, criterion_explanations
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.principal_id,
    v_actor.user_id, v_version, v_levels, p_feedback, v_latest.id, v_explanations
  )
  RETURNING pub.id INTO v_id;

  RETURN QUERY
    SELECT pub.id, pub.rubric_version, pub.selected_levels, pub.feedback, pub.replaces_id,
           pub.published_at, true, pub.criterion_explanations
      FROM collaboration.assessment_publication pub
     WHERE pub.id = v_id;
END
$$;
REVOKE ALL ON FUNCTION collaboration.publish_assessment_explained_one(text, integer, jsonb, text, jsonb, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION collaboration.publish_assessment_one(
  p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text
)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
              published_at timestamptz, created boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT x.id, x.rubric_version, x.selected_levels, x.feedback, x.replaces_id, x.published_at, x.created
    FROM collaboration.publish_assessment_explained_one(
      p_document_id, p_rubric_version, p_selected_levels, p_feedback, NULL, false) x
$$;

CREATE FUNCTION collaboration.publish_assessment_explained(
  p_document_id text, p_request_key uuid, p_compare_submission boolean, p_expected_submission_id uuid,
  p_compare_publication boolean, p_expected_publication_id uuid, p_rubric_version integer,
  p_selected_levels jsonb, p_feedback text, p_explanations jsonb, p_all_assessed boolean
)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid,
              published_at timestamptz, created boolean, criterion_explanations jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  -- One action with publish_assessment_with_key: a key used there is not free here.
  c_action CONSTANT text := 'teacher.assessment-publication.post';
  v_teacher record;
  v_key record;
  v_row record;
BEGIN
  -- The relation is held until the end, so one that ends meanwhile cannot learn from the key.
  SELECT * INTO v_teacher FROM collaboration.work_grade_teacher(p_document_id);
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
      pg_catalog.jsonb_build_object('document', p_document_id,
        'compareSubmission', p_compare_submission, 'submission', p_expected_submission_id,
        'comparePublication', p_compare_publication, 'publication', p_expected_publication_id,
        'version', p_rubric_version, 'levels', p_selected_levels, 'feedback', p_feedback)
      || CASE WHEN p_explanations IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('explanations', p_explanations) END);
    IF v_key.replayed THEN
      RETURN QUERY SELECT p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id, p.published_at,
                          false, p.criterion_explanations
        FROM collaboration.assessment_publication p
       WHERE p.id = v_key.outcome_id AND p.document_id = p_document_id
         AND p.institution_id = v_teacher.institution_id;
      RETURN;
    END IF;
  END IF;
  -- An expected value without its flag is a mistake of the caller, not a request to ignore it.
  IF p_compare_submission IS NULL OR p_compare_publication IS NULL
     OR (NOT p_compare_submission AND p_expected_submission_id IS NOT NULL)
     OR (NOT p_compare_publication AND p_expected_publication_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_compare_submission THEN
    PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  END IF;
  SELECT * INTO v_row FROM collaboration.publish_assessment_explained_one(
    p_document_id, p_rubric_version, p_selected_levels, p_feedback, p_explanations, p_all_assessed);
  -- The row just written names the one it replaces; the refusal takes it back.
  IF p_compare_publication AND v_row.created
     AND v_row.replaces_id IS DISTINCT FROM p_expected_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_request_key IS NOT NULL THEN
    PERFORM institution.record_request_key(c_action, p_request_key, v_row.id);
  END IF;
  RETURN QUERY SELECT v_row.id, v_row.rubric_version, v_row.selected_levels, v_row.feedback, v_row.replaces_id,
                      v_row.published_at, v_row.created, v_row.criterion_explanations;
END
$$;
REVOKE ALL ON FUNCTION collaboration.publish_assessment_explained(
  text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.publish_assessment_explained(
  text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text, jsonb, boolean) TO ductus_app;

-- One more column at the end, read by name; the row type of a function cannot be changed in place.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.read_assessment_publication(text);
CREATE FUNCTION collaboration.read_assessment_publication(p_document_id text)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid, published_at timestamptz, criteria jsonb,
              criterion_explanations jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
  v_scope record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.assignment a
     WHERE a.id = v_scope.assignment_id AND a.institution_id = v_owner.institution_id
       AND NOT a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT pub.id, pub.rubric_version, pub.selected_levels, pub.feedback, pub.replaces_id,
           pub.published_at, v.criteria, pub.criterion_explanations
      FROM collaboration.assessment_publication pub
      LEFT JOIN institution.assignment_rubric_version v
        ON v.assignment_id = pub.assignment_id AND v.institution_id = pub.institution_id
       AND v.version = pub.rubric_version
     WHERE pub.document_id = p_document_id AND pub.institution_id = v_owner.institution_id
       AND pub.assignment_id = v_scope.assignment_id AND pub.owner_id = v_owner.owner_id
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.assessment_publication n
          WHERE n.replaces_id = pub.id AND n.institution_id = pub.institution_id);
END
$$;
REVOKE ALL ON FUNCTION collaboration.read_assessment_publication(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_assessment_publication(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.publish_assessment_explained(text, uuid, boolean, uuid, boolean, uuid, integer, jsonb, text, jsonb, boolean);
DROP FUNCTION collaboration.read_assessment_publication(text);
CREATE FUNCTION collaboration.read_assessment_publication(p_document_id text)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid, published_at timestamptz, criteria jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
  v_scope record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.assignment a
     WHERE a.id = v_scope.assignment_id AND a.institution_id = v_owner.institution_id
       AND NOT a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT pub.id, pub.rubric_version, pub.selected_levels, pub.feedback, pub.replaces_id,
           pub.published_at, v.criteria
      FROM collaboration.assessment_publication pub
      LEFT JOIN institution.assignment_rubric_version v
        ON v.assignment_id = pub.assignment_id AND v.institution_id = pub.institution_id
       AND v.version = pub.rubric_version
     WHERE pub.document_id = p_document_id AND pub.institution_id = v_owner.institution_id
       AND pub.assignment_id = v_scope.assignment_id AND pub.owner_id = v_owner.owner_id
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.assessment_publication n
          WHERE n.replaces_id = pub.id AND n.institution_id = pub.institution_id);
END
$$;
REVOKE ALL ON FUNCTION collaboration.read_assessment_publication(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_assessment_publication(text) TO ductus_app;

CREATE OR REPLACE FUNCTION collaboration.publish_assessment_one(p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text)
RETURNS TABLE(id uuid, rubric_version integer, selected_levels jsonb, feedback text, replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_scope record;
  v_course_id uuid;
  v_version integer;
  v_levels jsonb;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- A practice assignment stays on its own publication (20261221320000).
  SELECT a.course_id INTO v_course_id FROM institution.assignment a
   WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
     AND NOT a.is_practice
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- The same relation and lock order as the practice publication.
  IF NOT institution.lock_assignment_teacher(v_scope.assignment_id)
     OR NOT institution.actor_course_work(v_scope.assignment_id, v_scope.principal_id) THEN
    IF v_course_id IS NULL OR institution.lock_teacher_role(v_actor.user_id) IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    PERFORM 1
      FROM institution.seminar_group_teacher t
      JOIN institution.seminar_group_member m
        ON m.group_id = t.group_id AND m.course_id = t.course_id
       AND m.institution_id = t.institution_id
     WHERE t.institution_id = v_scope.institution_id AND t.course_id = v_course_id
       AND t.user_id = v_actor.user_id AND t.valid_to IS NULL
       AND m.user_id = v_scope.principal_id AND m.valid_to IS NULL
     FOR SHARE OF t, m;
    IF NOT FOUND OR NOT institution.lock_assignment_student(v_scope.assignment_id, v_scope.principal_id)
       OR NOT institution.actor_group_work(v_scope.assignment_id, v_scope.principal_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF p_rubric_version IS NULL OR p_rubric_version < 0
     OR jsonb_typeof(p_selected_levels) IS DISTINCT FROM 'array'
     OR (p_feedback IS NOT NULL AND collaboration.is_comment_body(p_feedback) IS NOT TRUE) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF jsonb_array_length(p_selected_levels) > 12
     OR (jsonb_array_length(p_selected_levels) = 0 AND p_feedback IS NULL)
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_selected_levels) AS e(level_entry)
        WHERE jsonb_typeof(e.level_entry) IS DISTINCT FROM 'object'
          OR jsonb_typeof(e.level_entry -> 'criterionId') IS DISTINCT FROM 'string'
          OR (e.level_entry -> 'level' IN ('0'::jsonb, '1'::jsonb, '2'::jsonb)) IS NOT TRUE
          OR e.level_entry IS DISTINCT FROM jsonb_build_object(
            'criterionId', e.level_entry -> 'criterionId', 'level', e.level_entry -> 'level'
          )
     )
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_selected_levels) AS e(level_entry)
        GROUP BY e.level_entry ->> 'criterionId' HAVING count(*) > 1
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Only a submitted (and not withdrawn) work is assessed.
  IF NOT app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'not submitted' USING ERRCODE = 'ZD409';
  END IF;

  SELECT coalesce(max(v.version), 0) INTO v_version
    FROM institution.assignment_rubric_version v
   WHERE v.assignment_id = v_scope.assignment_id AND v.institution_id = v_scope.institution_id;
  IF v_version <> p_rubric_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  SELECT coalesce(jsonb_agg(e.level_entry ORDER BY c.ord), '[]'::jsonb) INTO v_levels
    FROM collaboration.rubric_criterion_ids(v_scope.assignment_id) c
    JOIN jsonb_array_elements(p_selected_levels) AS e(level_entry)
      ON e.level_entry ->> 'criterionId' = c.criterion_id
   WHERE c.rubric_version = v_version;
  IF jsonb_array_length(v_levels) <> jsonb_array_length(p_selected_levels) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The latest publication of the work is the one no other publication replaces.
  SELECT p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id, p.published_at
    INTO v_latest
    FROM collaboration.assessment_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.assessment_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id);
  IF FOUND AND v_latest.rubric_version = v_version AND v_latest.selected_levels = v_levels
     AND v_latest.feedback IS NOT DISTINCT FROM p_feedback THEN
    RETURN QUERY SELECT v_latest.id, v_latest.rubric_version, v_latest.selected_levels,
                        v_latest.feedback, v_latest.replaces_id, v_latest.published_at, false;
    RETURN;
  END IF;

  INSERT INTO collaboration.assessment_publication AS pub (
    institution_id, document_id, assignment_id, owner_id, author_id,
    rubric_version, selected_levels, feedback, replaces_id
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.principal_id,
    v_actor.user_id, v_version, v_levels, p_feedback, v_latest.id
  )
  RETURNING pub.id INTO v_id;

  RETURN QUERY
    SELECT pub.id, pub.rubric_version, pub.selected_levels, pub.feedback, pub.replaces_id,
           pub.published_at, true
      FROM collaboration.assessment_publication pub
     WHERE pub.id = v_id;
END
$$;

DROP FUNCTION collaboration.publish_assessment_explained_one(text, integer, jsonb, text, jsonb, boolean);
ALTER TABLE collaboration.assessment_publication
  DROP CONSTRAINT assessment_publication_content_check,
  ADD CONSTRAINT assessment_publication_check2
    CHECK (jsonb_array_length(selected_levels) > 0 OR feedback IS NOT NULL),
  DROP COLUMN criterion_explanations;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
