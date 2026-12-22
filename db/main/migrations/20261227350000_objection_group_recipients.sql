-- migrate:up
-- ARH-D4: of the teachers of the student's seminar group, an objection to an
-- assessment is told to those who reach the work, by the conditions of
-- institution.actor_group_work and institution.actor_group_student, asked here
-- of each teacher instead of the actor. The teachers of the course come from
-- institution.work_teachers as before. Same signature, owner and grant.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261224320000, with those conditions on the teachers of the group.
CREATE OR REPLACE FUNCTION collaboration.post_assessment_objection(
  p_document_id text, p_publication_id uuid, p_body text, p_criterion_id text, p_node_id uuid
) RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text,
                 state text, answer text, corrected_publication_id uuid, created_at timestamptz,
                 answered_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  IF p_publication_id IS NULL OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_criterion_id IS NOT NULL AND p_criterion_id !~ '^[a-z0-9][a-z0-9_-]{0,31}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One objection of a work at a time, so "none open" and the bound hold when it is written.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('collaboration.assessment_objection:' || v_scope.institution_id || ':' || p_document_id, 0));

  SELECT * INTO v_latest
    FROM collaboration.latest_assessment_publication(p_document_id, v_scope.institution_id) l
   WHERE l.owner_id = v_scope.owner_id AND l.assignment_id = v_scope.assignment_id;
  -- Nothing published yet: there is nothing of the student's to object to.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_latest.id IS DISTINCT FROM p_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF statement_timestamp() > collaboration.assessment_objection_until(v_scope.institution_id,
                                                                      v_latest.published_at) THEN
    RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
  END IF;
  IF p_criterion_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_latest.selected_levels) AS e(level_entry)
        WHERE e.level_entry ->> 'criterionId' = p_criterion_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (
       SELECT 1 FROM collaboration.assessment_objection o
        WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id
          AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer a
                           WHERE a.objection_id = o.id AND a.institution_id = o.institution_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM collaboration.assessment_objection o
       WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id) >= 20 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO collaboration.assessment_objection AS o
    (institution_id, document_id, assignment_id, owner_id, publication_id, criterion_id, node_id, body)
  VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
          v_latest.id, p_criterion_id, p_node_id, p_body)
  RETURNING o.id INTO v_id;

  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_scope.institution_id, t.user_id, 'assessment_objection', 'assessment_objection:' || v_id, v_id
      FROM (SELECT w.user_id FROM institution.work_teachers(v_scope.assignment_id, v_scope.owner_id,
                                                            v_scope.owner_id) w
            UNION
            -- The open teachers of the student's open seminar group in the course of the work,
            -- with a teacher role in force, who reach this work through the group
            -- (institution.actor_group_work): they publish and answer too.
            SELECT gt.user_id
              FROM institution.assignment a
              JOIN institution.seminar_group_member gm
                ON gm.course_id = a.course_id AND gm.institution_id = a.institution_id
               AND gm.user_id = v_scope.owner_id AND gm.valid_to IS NULL
              JOIN institution.seminar_group_teacher gt
                ON gt.group_id = gm.group_id AND gt.course_id = gm.course_id
               AND gt.institution_id = gm.institution_id AND gt.valid_to IS NULL
              JOIN institution.institution_role r
                ON r.user_id = gt.user_id AND r.institution_id = gt.institution_id
               AND r.role = 'teacher' AND institution.role_in_force(r)
             WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
               AND EXISTS (SELECT 1 FROM institution.course_member m
                            WHERE m.course_id = a.course_id AND m.institution_id = a.institution_id
                              AND m.user_id = v_scope.owner_id AND m.role = 'student' AND m.member_to IS NULL)
               AND NOT coalesce(collaboration.work_started_at(a.institution_id, a.id, v_scope.owner_id)
                                  < greatest(gm.valid_from, gt.valid_from), false)
               AND NOT EXISTS (SELECT 1 FROM institution.course_assistant x
                                WHERE x.course_id = gt.course_id AND x.institution_id = gt.institution_id
                                  AND x.user_id = gt.user_id AND x.revoked_at IS NOT NULL)
               AND NOT EXISTS (SELECT 1 FROM institution.work_team_member_event e
                                WHERE e.assignment_id = a.id AND e.student_id = gt.user_id
                                  AND e.team_id = app.team_document_team(a.id, v_scope.owner_id))) t
     WHERE t.user_id <> v_scope.owner_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the objection stands without the teachers' notice.
    RAISE WARNING 'assessment_objection notification not written';
  END;

  RETURN QUERY SELECT * FROM collaboration.own_assessment_objection_rows(
    p_document_id, v_scope.institution_id, v_scope.owner_id, v_id);
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The body of 20261224320000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.post_assessment_objection(
  p_document_id text, p_publication_id uuid, p_body text, p_criterion_id text, p_node_id uuid
) RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text,
                 state text, answer text, corrected_publication_id uuid, created_at timestamptz,
                 answered_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  IF p_publication_id IS NULL OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_criterion_id IS NOT NULL AND p_criterion_id !~ '^[a-z0-9][a-z0-9_-]{0,31}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One objection of a work at a time, so "none open" and the bound hold when it is written.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('collaboration.assessment_objection:' || v_scope.institution_id || ':' || p_document_id, 0));

  SELECT * INTO v_latest
    FROM collaboration.latest_assessment_publication(p_document_id, v_scope.institution_id) l
   WHERE l.owner_id = v_scope.owner_id AND l.assignment_id = v_scope.assignment_id;
  -- Nothing published yet: there is nothing of the student's to object to.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_latest.id IS DISTINCT FROM p_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF statement_timestamp() > collaboration.assessment_objection_until(v_scope.institution_id,
                                                                      v_latest.published_at) THEN
    RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
  END IF;
  IF p_criterion_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_latest.selected_levels) AS e(level_entry)
        WHERE e.level_entry ->> 'criterionId' = p_criterion_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (
       SELECT 1 FROM collaboration.assessment_objection o
        WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id
          AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer a
                           WHERE a.objection_id = o.id AND a.institution_id = o.institution_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM collaboration.assessment_objection o
       WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id) >= 20 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO collaboration.assessment_objection AS o
    (institution_id, document_id, assignment_id, owner_id, publication_id, criterion_id, node_id, body)
  VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
          v_latest.id, p_criterion_id, p_node_id, p_body)
  RETURNING o.id INTO v_id;

  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_scope.institution_id, t.user_id, 'assessment_objection', 'assessment_objection:' || v_id, v_id
      FROM (SELECT w.user_id FROM institution.work_teachers(v_scope.assignment_id, v_scope.owner_id,
                                                            v_scope.owner_id) w
            UNION
            -- The open teachers of the student's open seminar group in the course of the work,
            -- with a confirmed, unrevoked teacher role: they publish and answer too.
            SELECT gt.user_id
              FROM institution.assignment a
              JOIN institution.seminar_group_member gm
                ON gm.course_id = a.course_id AND gm.institution_id = a.institution_id
               AND gm.user_id = v_scope.owner_id AND gm.valid_to IS NULL
              JOIN institution.seminar_group_teacher gt
                ON gt.group_id = gm.group_id AND gt.course_id = gm.course_id
               AND gt.institution_id = gm.institution_id AND gt.valid_to IS NULL
              JOIN institution.institution_role r
                ON r.user_id = gt.user_id AND r.institution_id = gt.institution_id
               AND r.role = 'teacher' AND institution.role_in_force(r)
             WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id) t
     WHERE t.user_id <> v_scope.owner_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the objection stands without the teachers' notice.
    RAISE WARNING 'assessment_objection notification not written';
  END;

  RETURN QUERY SELECT * FROM collaboration.own_assessment_objection_rows(
    p_document_id, v_scope.institution_id, v_scope.owner_id, v_id);
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
