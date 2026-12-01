-- migrate:up
-- An explicit publication is separate from the teacher's private rubric marks.
-- The publication can describe a rubric level but never a grade or points.
-- The retention integration must include these rows in purge_orphan_work_data
-- along with the other collaboration data of the deleted work.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.exercise_rubric_publication (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  rubric_version integer NOT NULL CHECK (rubric_version >= 0),
  selected_levels jsonb NOT NULL CHECK (
    jsonb_typeof(selected_levels) = 'array' AND jsonb_array_length(selected_levels) <= 12
  ),
  feedback text CHECK (feedback IS NULL OR collaboration.is_comment_body(feedback)),
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (document_id, institution_id, rubric_version),
  CHECK (author_id <> owner_id),
  CHECK (jsonb_array_length(selected_levels) > 0 OR feedback IS NOT NULL),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE collaboration.exercise_rubric_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.exercise_rubric_publication FORCE ROW LEVEL SECURITY;
CREATE POLICY exercise_rubric_publication_owner ON collaboration.exercise_rubric_publication
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE FUNCTION collaboration.publish_exercise_rubric(
  p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text
) RETURNS TABLE (rubric_version integer, selected_levels jsonb, feedback text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_scope record;
  v_version integer;
  v_levels jsonb;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- Match the assignment lock order used when publishing a new rubric version.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
     AND a.is_practice
   FOR UPDATE;
  IF NOT FOUND OR NOT institution.lock_assignment_teacher(v_scope.assignment_id)
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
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

  INSERT INTO collaboration.exercise_rubric_publication AS pub (
    institution_id, document_id, assignment_id, owner_id, author_id,
    rubric_version, selected_levels, feedback
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.principal_id,
    v_actor.user_id, v_version, v_levels, p_feedback
  )
  ON CONFLICT (document_id, institution_id, rubric_version) DO UPDATE
     SET author_id = EXCLUDED.author_id, selected_levels = EXCLUDED.selected_levels,
         feedback = EXCLUDED.feedback, published_at = EXCLUDED.published_at
   WHERE pub.selected_levels IS DISTINCT FROM EXCLUDED.selected_levels
      OR pub.feedback IS DISTINCT FROM EXCLUDED.feedback;

  RETURN QUERY
    SELECT pub.rubric_version, pub.selected_levels, pub.feedback, pub.published_at
      FROM collaboration.exercise_rubric_publication pub
     WHERE pub.document_id = p_document_id AND pub.institution_id = v_scope.institution_id
       AND pub.assignment_id = v_scope.assignment_id AND pub.owner_id = v_scope.principal_id
       AND pub.rubric_version = v_version;
END
$$;

-- Only the student owner sees the latest explicit publication for this work.
-- A newer rubric definition does not change the meaning of an earlier publication.
CREATE FUNCTION collaboration.read_exercise_rubric(p_document_id text)
RETURNS TABLE (rubric_version integer, selected_levels jsonb, feedback text, published_at timestamptz,
               criteria jsonb)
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
       AND a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT pub.rubric_version, pub.selected_levels, pub.feedback, pub.published_at, v.criteria
      FROM collaboration.exercise_rubric_publication pub
      LEFT JOIN institution.assignment_rubric_version v
        ON v.assignment_id = pub.assignment_id AND v.institution_id = pub.institution_id
       AND v.version = pub.rubric_version
     WHERE pub.document_id = p_document_id AND pub.institution_id = v_owner.institution_id
       AND pub.assignment_id = v_scope.assignment_id AND pub.owner_id = v_owner.owner_id
     ORDER BY pub.rubric_version DESC LIMIT 1;
END
$$;

REVOKE ALL ON FUNCTION collaboration.publish_exercise_rubric(text, integer, jsonb, text),
  collaboration.read_exercise_rubric(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.publish_exercise_rubric(text, integer, jsonb, text),
  collaboration.read_exercise_rubric(text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_exercise_rubric(text);
DROP FUNCTION collaboration.publish_exercise_rubric(text, integer, jsonb, text);
DROP TABLE collaboration.exercise_rubric_publication;
RESET ROLE;
