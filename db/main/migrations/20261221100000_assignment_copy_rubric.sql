-- migrate:up
-- FUN-RUBRIKA-KOPIJA-BAZA: a copy of an assignment (20261202190400, 20261219260000) carries the
-- source's rubric (20261219240000). The new assignment gets, in the same transaction as the copy,
-- version 1 of its own rubric with the criteria and levels of the latest version of the source's
-- rubric. Like the rest of the content, the rubric is what the teacher wrote, not anything about
-- a student. Without a rubric on the source, the copy has none either.
--
-- Not carried: the teacher's marks of a level on a work (collaboration.work_rubric_level,
-- 20261219270000) and every other row about a student, as before. The source's rubric is not
-- changed.
--
-- The rubric is not part of the replay check of the request key. A replay with the same key
-- answers the copy already made, with the rubric as it was carried the first time: no ZD409 when
-- the source's rubric changed later, and no second rubric.
--
-- Who may copy is unchanged (C-23): a teacher of the source and of the target course. The copier
-- may already read the source's rubric (assignment_rubric_role 'teacher'), so the copy shows
-- them nothing new. The rubric version is written by the copier, as the copy's first version is.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.copy_assignment(
  p_assignment_id uuid, p_course_id uuid, p_request_id uuid, p_opens_at timestamptz, p_due_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  src record;
  existing record;
  v_opens_at timestamptz;
  v_due_at timestamptz;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The source's current version, only of a course assignment of the
  -- caller's institution that the caller teaches.
  SELECT v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy, v.ai_purposes,
         v.evidence_profile, v.import_allowed, v.word_min, v.word_max, v.purpose_catalog_version,
         v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO src
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id AND a.course_id IS NOT NULL
     AND institution.actor_course_role(a.course_id) = 'teacher';
  IF NOT FOUND OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  v_opens_at := coalesce(p_opens_at, src.opens_at);
  v_due_at := coalesce(p_due_at, src.due_at);
  -- Checked here, before the table constraint, whose error quotes the row.
  IF p_request_id IS NULL
     OR NOT institution.is_assignment_content(src.title, src.instructions, src.work_type, v_opens_at, v_due_at,
                                              src.ai_policy, src.ai_purposes, src.evidence_profile,
                                              src.import_allowed, src.purpose_catalog_version)
     OR NOT institution.is_word_range(src.word_min, src.word_max)
     OR (src.ai_summary_only AND (src.ai_policy = 'prohibited' OR coalesce(cardinality(src.ai_purposes), 0) > 0))
     OR institution.ai_policy_rank(src.ai_policy)
        > (SELECT institution.ai_policy_rank(c.ai_policy) FROM institution.course c
            WHERE c.id = p_course_id AND c.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.assignment (course_id, institution_id, created_by, request_id, is_practice,
                                      external_tools_allowed, ai_summary_only)
  VALUES (p_course_id, actor.institution_id, actor.user_id, p_request_id, src.is_practice,
          src.external_tools_allowed, src.ai_summary_only)
  ON CONFLICT (created_by, request_id) WHERE request_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_assignment;

  IF v_assignment IS NOT NULL THEN
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, work_language, created_by
    )
    VALUES (v_assignment, 1, src.title, src.instructions, src.work_type, v_opens_at, v_due_at, src.ai_policy,
            src.ai_purposes, src.evidence_profile, src.import_allowed, src.word_min, src.word_max,
            src.purpose_catalog_version, src.work_language, actor.user_id);
    -- The latest version of the source's rubric, as version 1 of the copy's own; none without one.
    INSERT INTO institution.assignment_rubric_version (institution_id, assignment_id, version, criteria, created_by)
    SELECT actor.institution_id, v_assignment, 1, r.criteria, actor.user_id
      FROM institution.assignment_rubric_version r
     WHERE r.assignment_id = p_assignment_id AND r.institution_id = actor.institution_id
     ORDER BY r.version DESC
     LIMIT 1;
    RETURN v_assignment;
  END IF;

  -- A key belongs to one creator. A replay answers the earlier copy only when
  -- its course and its first version are what this call would write. The
  -- rubric is not compared: it was carried once, when the copy was made.
  SELECT a.id, a.course_id, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
         v.ai_purposes, v.evidence_profile, v.import_allowed, v.word_min, v.word_max,
         v.purpose_catalog_version, v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO existing
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = 1
   WHERE a.created_by = actor.user_id AND a.request_id = p_request_id;
  IF existing.id IS NULL
     OR existing.course_id IS DISTINCT FROM p_course_id
     OR existing.title IS DISTINCT FROM src.title
     OR existing.instructions IS DISTINCT FROM src.instructions
     OR existing.work_type IS DISTINCT FROM src.work_type
     OR existing.opens_at IS DISTINCT FROM v_opens_at
     OR existing.due_at IS DISTINCT FROM v_due_at
     OR existing.ai_policy IS DISTINCT FROM src.ai_policy
     OR existing.ai_purposes IS DISTINCT FROM src.ai_purposes
     OR existing.evidence_profile IS DISTINCT FROM src.evidence_profile
     OR existing.import_allowed IS DISTINCT FROM src.import_allowed
     OR existing.word_min IS DISTINCT FROM src.word_min
     OR existing.word_max IS DISTINCT FROM src.word_max
     OR existing.purpose_catalog_version IS DISTINCT FROM src.purpose_catalog_version
     OR existing.work_language IS DISTINCT FROM src.work_language
     OR existing.is_practice IS DISTINCT FROM src.is_practice
     OR existing.external_tools_allowed IS DISTINCT FROM src.external_tools_allowed
     OR existing.ai_summary_only IS DISTINCT FROM src.ai_summary_only THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN existing.id;
END
$$;

REVOKE ALL ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The body of 20261219260000_assignment_copy_setup_rules.sql.
CREATE OR REPLACE FUNCTION institution.copy_assignment(
  p_assignment_id uuid, p_course_id uuid, p_request_id uuid, p_opens_at timestamptz, p_due_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  src record;
  existing record;
  v_opens_at timestamptz;
  v_due_at timestamptz;
  v_assignment uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The source's current version, only of a course assignment of the
  -- caller's institution that the caller teaches.
  SELECT v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy, v.ai_purposes,
         v.evidence_profile, v.import_allowed, v.word_min, v.word_max, v.purpose_catalog_version,
         v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO src
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version AND v.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND a.institution_id = actor.institution_id AND a.course_id IS NOT NULL
     AND institution.actor_course_role(a.course_id) = 'teacher';
  IF NOT FOUND OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  v_opens_at := coalesce(p_opens_at, src.opens_at);
  v_due_at := coalesce(p_due_at, src.due_at);
  -- Checked here, before the table constraint, whose error quotes the row.
  IF p_request_id IS NULL
     OR NOT institution.is_assignment_content(src.title, src.instructions, src.work_type, v_opens_at, v_due_at,
                                              src.ai_policy, src.ai_purposes, src.evidence_profile,
                                              src.import_allowed, src.purpose_catalog_version)
     OR NOT institution.is_word_range(src.word_min, src.word_max)
     OR (src.ai_summary_only AND (src.ai_policy = 'prohibited' OR coalesce(cardinality(src.ai_purposes), 0) > 0))
     OR institution.ai_policy_rank(src.ai_policy)
        > (SELECT institution.ai_policy_rank(c.ai_policy) FROM institution.course c
            WHERE c.id = p_course_id AND c.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.assignment (course_id, institution_id, created_by, request_id, is_practice,
                                      external_tools_allowed, ai_summary_only)
  VALUES (p_course_id, actor.institution_id, actor.user_id, p_request_id, src.is_practice,
          src.external_tools_allowed, src.ai_summary_only)
  ON CONFLICT (created_by, request_id) WHERE request_id IS NOT NULL DO NOTHING
  RETURNING id INTO v_assignment;

  IF v_assignment IS NOT NULL THEN
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, word_min, word_max, purpose_catalog_version, work_language, created_by
    )
    VALUES (v_assignment, 1, src.title, src.instructions, src.work_type, v_opens_at, v_due_at, src.ai_policy,
            src.ai_purposes, src.evidence_profile, src.import_allowed, src.word_min, src.word_max,
            src.purpose_catalog_version, src.work_language, actor.user_id);
    RETURN v_assignment;
  END IF;

  -- A key belongs to one creator. A replay answers the earlier copy only when
  -- its course and its first version are what this call would write.
  SELECT a.id, a.course_id, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
         v.ai_purposes, v.evidence_profile, v.import_allowed, v.word_min, v.word_max,
         v.purpose_catalog_version, v.work_language, a.is_practice, a.external_tools_allowed, a.ai_summary_only
    INTO existing
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = 1
   WHERE a.created_by = actor.user_id AND a.request_id = p_request_id;
  IF existing.id IS NULL
     OR existing.course_id IS DISTINCT FROM p_course_id
     OR existing.title IS DISTINCT FROM src.title
     OR existing.instructions IS DISTINCT FROM src.instructions
     OR existing.work_type IS DISTINCT FROM src.work_type
     OR existing.opens_at IS DISTINCT FROM v_opens_at
     OR existing.due_at IS DISTINCT FROM v_due_at
     OR existing.ai_policy IS DISTINCT FROM src.ai_policy
     OR existing.ai_purposes IS DISTINCT FROM src.ai_purposes
     OR existing.evidence_profile IS DISTINCT FROM src.evidence_profile
     OR existing.import_allowed IS DISTINCT FROM src.import_allowed
     OR existing.word_min IS DISTINCT FROM src.word_min
     OR existing.word_max IS DISTINCT FROM src.word_max
     OR existing.purpose_catalog_version IS DISTINCT FROM src.purpose_catalog_version
     OR existing.work_language IS DISTINCT FROM src.work_language
     OR existing.is_practice IS DISTINCT FROM src.is_practice
     OR existing.external_tools_allowed IS DISTINCT FROM src.external_tools_allowed
     OR existing.ai_summary_only IS DISTINCT FROM src.ai_summary_only THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN existing.id;
END
$$;

REVOKE ALL ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.copy_assignment(uuid, uuid, uuid, timestamptz, timestamptz) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
