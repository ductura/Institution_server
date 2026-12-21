-- migrate:up
-- ARH-S8a: an action asks for the relation that reading the work asks for.
--
--   app.lti_score_begin        the score of a student: actor_course_work or
--       actor_group_work of that work, as reading it
--   app.teacher_team_member    a change of a team: actor_team_work of the team,
--       and of the added student's work the same as above
--   institution.addin_is_student   an open membership or an open mentorship; the
--       code, the token and the student's calls all ask it
--
-- A work outside the relation is not found (ZD404), as an unknown one. Same
-- signatures, owners and grants.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261226260000.
CREATE OR REPLACE FUNCTION app.lti_score_begin(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_targets jsonb := '[]'::jsonb;
  v_target record;
  v_event uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND OR NOT (institution.actor_course_work(p_assignment_id, p_student_id)
                       OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  FOR v_target IN
    SELECT r.issuer, r.client_id, r.lineitem_url, k.platform_user_id
      FROM institution.lti_resource_link r
      JOIN institution.lti_account_link k ON k.institution_id = r.institution_id AND k.issuer = r.issuer
     WHERE r.institution_id = v_actor.institution_id AND r.assignment_id = p_assignment_id
       AND r.lineitem_url IS NOT NULL AND k.user_id = p_student_id
     ORDER BY r.linked_at, r.id LIMIT 20
  LOOP
    INSERT INTO audit.lti_score_event (institution_id, assignment_id, student_id, actor_id, issuer, client_id)
    VALUES (v_actor.institution_id, p_assignment_id, p_student_id, v_actor.user_id, v_target.issuer,
            v_target.client_id)
    RETURNING id INTO v_event;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object(
      'eventId', v_event, 'issuer', v_target.issuer, 'clientId', v_target.client_id,
      'lineitemUrl', v_target.lineitem_url, 'platformUserId', v_target.platform_user_id));
  END LOOP;
  RETURN v_targets;
END
$$;

-- As 20261219330000.
CREATE OR REPLACE FUNCTION app.teacher_team_member(p_assignment_id uuid, p_team_id uuid, p_student_id uuid, p_action text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_current uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.work_team t
        WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_ctx.o_institution_id)
     OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('add', 'remove') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.work_team_lock(p_assignment_id);
  -- Under the lock, so the members asked about are those the change applies to.
  IF NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR (p_action = 'add' AND NOT (institution.actor_course_work(p_assignment_id, p_student_id)
                                   OR institution.actor_group_work(p_assignment_id, p_student_id))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT s.o_enabled, s.o_max_size INTO v_ctx.o_enabled, v_ctx.o_max_size
    FROM institution.work_team_setting_of(p_assignment_id) s;
  SELECT m.team_id INTO v_current
    FROM institution.work_team_members_now(p_assignment_id) m
   WHERE m.student_id = p_student_id;
  IF p_action = 'remove' THEN
    -- Only a current member of this team: anyone else, enrolled or not, reads 404.
    IF v_current IS DISTINCT FROM p_team_id THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    -- Teams off: neither an addition nor a removal (work-team-v1.md).
    IF NOT v_ctx.o_enabled OR institution.work_team_part_submitted(p_assignment_id, p_student_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.work_team_member_event
      (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
    VALUES (v_ctx.o_institution_id, p_assignment_id, p_team_id, p_student_id, 'leave', v_ctx.o_user_id, 'teacher');
    RETURN;
  END IF;
  IF institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT v_ctx.o_enabled OR v_current IS NOT NULL
     OR (SELECT count(*) FROM institution.work_team_members_now(p_assignment_id) m
          WHERE m.team_id = p_team_id) >= v_ctx.o_max_size THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_team_member_event
    (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_team_id, p_student_id, 'join', v_ctx.o_user_id, 'teacher');
END
$$;

-- As 20261221790000.
CREATE OR REPLACE FUNCTION institution.addin_is_student(p_assignment_id uuid, p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.assignment s
     WHERE s.id = p_assignment_id
       AND (EXISTS (SELECT 1 FROM institution.course_member m
                     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                       AND m.user_id = p_student_id AND m.role = 'student'
                       AND m.member_to IS NULL)
            OR EXISTS (SELECT 1 FROM institution.mentorship t
                        WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                          AND t.student_id = p_student_id AND t.ended_at IS NULL)))
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The bodies named above.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.lti_score_begin(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_targets jsonb := '[]'::jsonb;
  v_target record;
  v_event uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  FOR v_target IN
    SELECT r.issuer, r.client_id, r.lineitem_url, k.platform_user_id
      FROM institution.lti_resource_link r
      JOIN institution.lti_account_link k ON k.institution_id = r.institution_id AND k.issuer = r.issuer
     WHERE r.institution_id = v_actor.institution_id AND r.assignment_id = p_assignment_id
       AND r.lineitem_url IS NOT NULL AND k.user_id = p_student_id
     ORDER BY r.linked_at, r.id LIMIT 20
  LOOP
    INSERT INTO audit.lti_score_event (institution_id, assignment_id, student_id, actor_id, issuer, client_id)
    VALUES (v_actor.institution_id, p_assignment_id, p_student_id, v_actor.user_id, v_target.issuer,
            v_target.client_id)
    RETURNING id INTO v_event;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object(
      'eventId', v_event, 'issuer', v_target.issuer, 'clientId', v_target.client_id,
      'lineitemUrl', v_target.lineitem_url, 'platformUserId', v_target.platform_user_id));
  END LOOP;
  RETURN v_targets;
END
$$;

CREATE OR REPLACE FUNCTION app.teacher_team_member(p_assignment_id uuid, p_team_id uuid, p_student_id uuid, p_action text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_current uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.work_team t
        WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_ctx.o_institution_id)
     OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('add', 'remove') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.work_team_lock(p_assignment_id);
  SELECT s.o_enabled, s.o_max_size INTO v_ctx.o_enabled, v_ctx.o_max_size
    FROM institution.work_team_setting_of(p_assignment_id) s;
  SELECT m.team_id INTO v_current
    FROM institution.work_team_members_now(p_assignment_id) m
   WHERE m.student_id = p_student_id;
  IF p_action = 'remove' THEN
    -- Only a current member of this team: anyone else, enrolled or not, reads 404.
    IF v_current IS DISTINCT FROM p_team_id THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    -- Teams off: neither an addition nor a removal (work-team-v1.md).
    IF NOT v_ctx.o_enabled OR institution.work_team_part_submitted(p_assignment_id, p_student_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.work_team_member_event
      (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
    VALUES (v_ctx.o_institution_id, p_assignment_id, p_team_id, p_student_id, 'leave', v_ctx.o_user_id, 'teacher');
    RETURN;
  END IF;
  IF institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT v_ctx.o_enabled OR v_current IS NOT NULL
     OR (SELECT count(*) FROM institution.work_team_members_now(p_assignment_id) m
          WHERE m.team_id = p_team_id) >= v_ctx.o_max_size THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.work_team_member_event
    (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_team_id, p_student_id, 'join', v_ctx.o_user_id, 'teacher');
END
$$;

CREATE OR REPLACE FUNCTION institution.addin_is_student(p_assignment_id uuid, p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.assignment s
     WHERE s.id = p_assignment_id
       AND (EXISTS (SELECT 1 FROM institution.course_member m
                     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                       AND m.user_id = p_student_id AND m.role = 'student')
            OR EXISTS (SELECT 1 FROM institution.mentorship t
                        WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                          AND t.student_id = p_student_id)))
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
