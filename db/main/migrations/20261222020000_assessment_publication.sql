-- migrate:up
-- NF-N-OBRAZ-SRV (Ductus#2064): the published rubric levels and justification of a graded
-- (not practice) work, after its submission. Extends the practice publication
-- (20261221320000) to an ordinary assignment, without any grade, points or sum (that waits for
-- PG-10). A publication is appended and never changed: a correction is a new row that names the
-- one it replaces, and only the latest one of a work is shown to its student. Before the first
-- publication the student reads nothing. The teacher's private marks and notes (D-130) are never
-- copied: only the selected level of each criterion is. The justification is the teacher's own
-- text; nothing here writes it. Publishing touches neither the submission nor the evidence.
-- Access only from the relation to the work (C-23): the teacher of the work through the course
-- or its seminar group, or the student owner for the read; another teacher, a co-mentor or
-- committee member by work grant, an administrator and a student of another course are refused.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.assessment_publication (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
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
  -- The earlier publication of the same work this one corrects; null for the first one.
  replaces_id uuid,
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (id),
  UNIQUE (id, institution_id),
  -- A publication is corrected at most once, so the corrections of a work form one chain.
  UNIQUE (replaces_id),
  CHECK (author_id <> owner_id),
  CHECK (replaces_id IS DISTINCT FROM id),
  CHECK (jsonb_array_length(selected_levels) > 0 OR feedback IS NOT NULL),
  FOREIGN KEY (replaces_id, institution_id)
    REFERENCES collaboration.assessment_publication (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX assessment_publication_work
  ON collaboration.assessment_publication (document_id, institution_id, published_at DESC);

ALTER TABLE collaboration.assessment_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.assessment_publication FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the table.
CREATE POLICY assessment_publication_owner ON collaboration.assessment_publication
  TO ductus_identity USING (true) WITH CHECK (true);

-- Append-only: a stored publication is never changed. Only the orphan sweep removes rows.
CREATE FUNCTION collaboration.assessment_publication_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assessment publication is append-only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assessment_publication_append_only
  BEFORE UPDATE ON collaboration.assessment_publication
  FOR EACH ROW EXECUTE FUNCTION collaboration.assessment_publication_append_only();

-- The shared body of both publish functions: one work, by the calling teacher. Not callable by
-- any runtime role. Answers the latest publication of the work and whether it was added now:
-- the same content as the latest one is a retry and adds nothing; different content adds a
-- correction that names the latest one.
CREATE FUNCTION collaboration.publish_assessment_one(
  p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text
) RETURNS TABLE (id uuid, rubric_version integer, selected_levels jsonb, feedback text,
                 replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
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

-- One work: the teacher's explicit levels and justification.
CREATE FUNCTION collaboration.publish_assessment(
  p_document_id text, p_rubric_version integer, p_selected_levels jsonb, p_feedback text
) RETURNS TABLE (id uuid, rubric_version integer, selected_levels jsonb, feedback text,
                 replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM collaboration.publish_assessment_one(
    p_document_id, p_rubric_version, p_selected_levels, p_feedback)
$$;

-- Several works of one assignment at once, all or none: for each work the prepared draft is the
-- calling teacher's own marked levels on that rubric version (collaboration.work_rubric_level,
-- without its private notes) and the justification sent for it. A retry with the same drafts adds
-- nothing. One work the teacher may not publish refuses the whole call.
CREATE FUNCTION collaboration.publish_assessment_drafts(
  p_assignment_id uuid, p_rubric_version integer, p_items jsonb
) RETURNS TABLE (document_id text, id uuid, rubric_version integer, selected_levels jsonb,
                 feedback text, replaces_id uuid, published_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_item record;
  v_scope record;
  v_levels jsonb;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 50
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) AS e(item)
        WHERE jsonb_typeof(e.item) IS DISTINCT FROM 'object'
           OR jsonb_typeof(e.item -> 'documentId') IS DISTINCT FROM 'string'
           OR jsonb_typeof(e.item -> 'feedback') NOT IN ('string', 'null')
           OR e.item IS DISTINCT FROM jsonb_build_object(
             'documentId', e.item -> 'documentId', 'feedback', e.item -> 'feedback'))
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) AS e(item)
        GROUP BY e.item ->> 'documentId' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  FOR v_item IN
    SELECT e.item ->> 'documentId' AS doc, e.item ->> 'feedback' AS feedback, e.ord
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)
     ORDER BY e.ord
  LOOP
    SELECT * INTO v_scope FROM collaboration.document_scope(v_item.doc);
    IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
       OR v_scope.assignment_id IS DISTINCT FROM p_assignment_id THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('criterionId', r.criterion_id, 'level', r.level)
                              ORDER BY r.criterion_id), '[]'::jsonb)
      INTO v_levels
      FROM collaboration.work_rubric_level r
     WHERE r.document_id = v_item.doc AND r.institution_id = v_actor.institution_id
       AND r.author_id = v_actor.user_id AND r.rubric_version = p_rubric_version
       AND r.level IS NOT NULL;
    RETURN QUERY
      SELECT v_item.doc, p.id, p.rubric_version, p.selected_levels, p.feedback, p.replaces_id,
             p.published_at, p.created
        FROM collaboration.publish_assessment_one(
          v_item.doc, p_rubric_version, v_levels, v_item.feedback) p;
  END LOOP;
END
$$;

-- Only the student owner reads the latest publication of an own graded work, with the immutable
-- criteria of the rubric version it was made on (null for the default version 0). No row before
-- the first publication. Never the author, the private marks or notes.
CREATE FUNCTION collaboration.read_assessment_publication(p_document_id text)
RETURNS TABLE (id uuid, rubric_version integer, selected_levels jsonb, feedback text,
               replaces_id uuid, published_at timestamptz, criteria jsonb)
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

REVOKE ALL ON FUNCTION collaboration.assessment_publication_append_only(),
  collaboration.publish_assessment_one(text, integer, jsonb, text),
  collaboration.publish_assessment(text, integer, jsonb, text),
  collaboration.publish_assessment_drafts(uuid, integer, jsonb),
  collaboration.read_assessment_publication(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.publish_assessment(text, integer, jsonb, text),
  collaboration.publish_assessment_drafts(uuid, integer, jsonb),
  collaboration.read_assessment_publication(text) TO ductus_app;

-- Extend the shared sweep (as 20261221320000) with the publications of a work that is gone.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id);
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id);
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

DROP FUNCTION collaboration.read_assessment_publication(text);
DROP FUNCTION collaboration.publish_assessment_drafts(uuid, integer, jsonb);
DROP FUNCTION collaboration.publish_assessment(text, integer, jsonb, text);
DROP FUNCTION collaboration.publish_assessment_one(text, integer, jsonb, text);
DROP TABLE collaboration.assessment_publication;
DROP FUNCTION collaboration.assessment_publication_append_only();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
