-- migrate:up
-- ARH-S8a: an action asks for the relation that reading the work asks for.
--
--   institution.actor_student_work   does the teacher reach the work a student
--       has on the assignment, their own or their team's shared document
--   institution.actor_team_work      the shared document of the team counts too,
--       whether or not its holder is still a member
--   app.lti_score_begin              the score of a student, by that work
--   app.teacher_team_member          a change of a team, by the works of the team
--       and of an added student, asked after the wait on the team's lock
--   app.isvu_grade_export_preview    the grades of one assignment, by the works
--   institution.addin_link_open      the relation in which a link was made is
--       still open; the code, the token and the current link ask it. A new link
--       needs an open relation; disconnecting one's own link does not.
--
-- A work outside the relation is not found (ZD404), as an unknown one. Same
-- signatures, owners and grants of what was there.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Does the actor, a teacher of the assignment, reach the work this student has on
-- it: the student's own, or the document the student's team shares, which its
-- holder's row carries? Called only from definer functions of ductus_identity.
CREATE FUNCTION institution.actor_student_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT institution.actor_course_work(p_assignment_id, w.owner_id)
      OR institution.actor_group_work(p_assignment_id, w.owner_id)
    FROM (SELECT coalesce(app.team_submission_principal(p_assignment_id, p_student_id), p_student_id)) AS w (owner_id)
$$;
REVOKE ALL ON FUNCTION institution.actor_student_work(uuid, uuid) FROM PUBLIC;

-- As 20261224060000.
CREATE OR REPLACE FUNCTION institution.actor_team_work(p_assignment_id uuid, p_team_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1 FROM institution.work_team t
             JOIN app.current_actor() c ON c.institution_id = t.institution_id
            WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id)
     AND NOT EXISTS (
           SELECT 1
             FROM (SELECT DISTINCT e.student_id FROM institution.work_team_member_event e
                    WHERE e.assignment_id = p_assignment_id AND e.team_id = p_team_id) m
            WHERE (app.team_document_team(p_assignment_id, m.student_id) = p_team_id
                   OR EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) c
                               WHERE c.student_id = m.student_id AND c.team_id = p_team_id))
              AND NOT (institution.actor_course_work(p_assignment_id, m.student_id)
                       OR institution.actor_group_work(p_assignment_id, m.student_id)))
$$;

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
  -- The caller's own rows, held until the attempt is written, then the work.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND OR NOT institution.actor_student_work(p_assignment_id, p_student_id) THEN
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
  -- After the wait: the caller's role and membership as they are now, held until
  -- the change is written, and then the works of the team and of the student.
  IF NOT institution.lock_assignment_teacher(p_assignment_id)
     OR NOT institution.actor_team_work(p_assignment_id, p_team_id)
     OR (p_action = 'add' AND NOT institution.actor_student_work(p_assignment_id, p_student_id)) THEN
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

-- As 20261223120000.
CREATE OR REPLACE FUNCTION app.isvu_grade_export_preview(p_course_id uuid, p_assignment_id uuid, p_student_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_practice boolean;
  v_export uuid;
  v_expires timestamptz;
  v_students jsonb;
BEGIN
  PERFORM institution.require_actor();
  IF p_course_id IS NULL OR p_student_ids IS NULL
     OR pg_catalog.cardinality(p_student_ids) NOT BETWEEN 1 AND institution.isvu_grade_export_max_rows()
     OR pg_catalog.array_position(p_student_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT s) FROM pg_catalog.unnest(p_student_ids) s) <> pg_catalog.cardinality(p_student_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_actor FROM institution.isvu_grade_export_teacher(p_course_id);
  IF p_assignment_id IS NOT NULL THEN
    SELECT a.is_practice INTO v_practice FROM institution.assignment a
     WHERE a.id = p_assignment_id AND a.course_id = p_course_id
       AND a.institution_id = v_actor.institution_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    IF v_practice THEN
      RETURN jsonb_build_object('outcome', 'practice_assignment');
    END IF;
    -- The grades of an assignment: every named student of the course by their work.
    IF EXISTS (SELECT 1 FROM institution.course_member m
                WHERE m.course_id = p_course_id AND m.institution_id = v_actor.institution_id
                  AND m.user_id = ANY (p_student_ids) AND m.role = 'student' AND m.member_to IS NULL
                  AND NOT institution.actor_student_work(p_assignment_id, m.user_id)) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('student_id', u.id,
                                               'identifier', lower(u.hr_edu_person_unique_id))
                            ORDER BY u.id), '[]'::jsonb)
    INTO v_students
    FROM identity.user_account u
   WHERE u.id = ANY (p_student_ids) AND u.institution_id = v_actor.institution_id
     AND u.hr_edu_person_unique_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.institution_id = v_actor.institution_id
                    AND m.user_id = u.id AND m.role = 'student' AND m.member_to IS NULL);

  v_expires := now() + institution.isvu_grade_export_valid_for();
  INSERT INTO institution.isvu_grade_export (institution_id, course_id, assignment_id, created_by, expires_at, row_count)
  VALUES (v_actor.institution_id, p_course_id, p_assignment_id, v_actor.user_id, v_expires,
          pg_catalog.cardinality(p_student_ids))
  RETURNING id INTO v_export;

  RETURN jsonb_build_object(
    'outcome', 'previewed',
    'export_id', v_export,
    'expires_at', to_char(v_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'students', v_students
  );
END
$$;

-- Is the relation the link was made in still open? A membership or a mentorship
-- that began after the link was made is another one, so an old token does not
-- come back with a student who returns.
CREATE FUNCTION institution.addin_link_open(l institution.addin_link) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.assignment s
     WHERE s.id = l.assignment_id AND s.institution_id = l.institution_id
       AND (EXISTS (SELECT 1 FROM institution.course_member m
                     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                       AND m.user_id = l.student_id AND m.role = 'student'
                       AND m.member_to IS NULL AND m.member_from <= l.created_at)
            OR EXISTS (SELECT 1 FROM institution.mentorship t
                        WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                          AND t.student_id = l.student_id
                          AND t.ended_at IS NULL AND t.started_at <= l.created_at)))
$$;
REVOKE ALL ON FUNCTION institution.addin_link_open(institution.addin_link) FROM PUBLIC;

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

-- As 20261221790000.
CREATE OR REPLACE FUNCTION app.addin_link_create(p_assignment_id uuid, p_code_hash text)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_live institution.addin_link;
  v_new institution.addin_link;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_live FROM institution.addin_link l
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_live.id IS NOT NULL THEN
    -- A link of an ended relation is not in the way of a new one.
    IF v_live.paired_at IS NOT NULL AND institution.addin_link_open(v_live) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp() WHERE l.id = v_live.id;
  END IF;
  INSERT INTO institution.addin_link (institution_id, assignment_id, student_id, code_hash, code_expires_at)
  VALUES (v_actor.institution_id, p_assignment_id, v_actor.user_id, p_code_hash,
          pg_catalog.statement_timestamp() + interval '10 minutes')
  RETURNING * INTO v_new;
  RETURN QUERY SELECT v_new.id, institution.addin_link_state(v_new), v_new.source, v_new.code_expires_at,
                      v_new.created_at, v_new.paired_at, v_new.revoked_at;
END
$$;

-- As 20261221790000.
CREATE OR REPLACE FUNCTION app.addin_link_current(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  RETURN QUERY
    SELECT l.id, institution.addin_link_state(l), l.source, l.code_expires_at, l.created_at, l.paired_at,
           l.revoked_at
      FROM institution.addin_link l
     WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
       AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
       AND institution.addin_link_open(l);
END
$$;

-- As 20261221790000.
CREATE OR REPLACE FUNCTION app.addin_link_revoke(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_link institution.addin_link;
BEGIN
  -- The student's own link, also after the relation ended.
  SELECT * INTO v_actor FROM institution.require_actor();
  UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp()
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
  RETURNING * INTO v_link;
  IF v_link.id IS NULL THEN
    PERFORM institution.addin_work_actor(p_assignment_id);
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT v_link.id, institution.addin_link_state(v_link), v_link.source, v_link.code_expires_at,
                      v_link.created_at, v_link.paired_at, v_link.revoked_at;
END
$$;

-- As 20261221790000.
CREATE OR REPLACE FUNCTION app.addin_pair(p_code_hash text, p_token_hash text, p_source text)
RETURNS TABLE (link_id uuid, source text, assignment_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_source IS NULL OR p_source NOT IN ('addin_word', 'addin_libreoffice') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.code_hash = p_code_hash AND l.paired_at IS NULL AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_link.id IS NULL OR v_link.code_expires_at <= pg_catalog.statement_timestamp()
     OR NOT institution.addin_link_open(v_link) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  UPDATE institution.addin_link l
     SET token_hash = p_token_hash, source = p_source, paired_at = pg_catalog.statement_timestamp()
   WHERE l.id = v_link.id;
  RETURN QUERY SELECT v_link.id, p_source, v_link.assignment_id;
END
$$;

-- As 20261221790000.
CREATE OR REPLACE FUNCTION app.addin_record_add(p_token_hash text, p_kind text, p_trigger text, p_body text,
                                     p_characters integer)
RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
  v_record institution.addin_record;
  v_characters integer;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock orders a record against a revocation of the same link.
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.paired_at IS NOT NULL
     FOR UPDATE;
  IF v_link.id IS NULL
     OR NOT institution.addin_link_open(v_link) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_kind = 'snapshot' THEN
    IF p_trigger IS NULL OR p_trigger NOT IN ('interval', 'save') OR p_body IS NULL OR p_characters IS NOT NULL
       OR char_length(p_body) > 1000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.addin_record r
                WHERE r.link_id = v_link.id AND r.institution_id = v_link.institution_id
                  AND r.kind = 'snapshot'
                  AND r.received_at > pg_catalog.statement_timestamp() - interval '10 seconds') THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    v_characters := char_length(p_body);
  ELSIF p_kind = 'paste' THEN
    IF p_trigger IS NOT NULL OR p_body IS NOT NULL OR p_characters IS NULL
       OR p_characters NOT BETWEEN 1 AND 10000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := p_characters;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.addin_record (institution_id, link_id, kind, trigger, body, characters)
  VALUES (v_link.institution_id, v_link.id, p_kind, p_trigger, p_body, v_characters)
  RETURNING * INTO v_record;
  RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The bodies named above.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.actor_team_work(p_assignment_id uuid, p_team_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1 FROM institution.work_team t
             JOIN app.current_actor() c ON c.institution_id = t.institution_id
            WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id)
     AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id
              AND NOT (institution.actor_course_work(p_assignment_id, m.student_id)
                       OR institution.actor_group_work(p_assignment_id, m.student_id)))
$$;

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

CREATE OR REPLACE FUNCTION app.isvu_grade_export_preview(p_course_id uuid, p_assignment_id uuid, p_student_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_practice boolean;
  v_export uuid;
  v_expires timestamptz;
  v_students jsonb;
BEGIN
  PERFORM institution.require_actor();
  IF p_course_id IS NULL OR p_student_ids IS NULL
     OR pg_catalog.cardinality(p_student_ids) NOT BETWEEN 1 AND institution.isvu_grade_export_max_rows()
     OR pg_catalog.array_position(p_student_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT s) FROM pg_catalog.unnest(p_student_ids) s) <> pg_catalog.cardinality(p_student_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_actor FROM institution.isvu_grade_export_teacher(p_course_id);
  IF p_assignment_id IS NOT NULL THEN
    SELECT a.is_practice INTO v_practice FROM institution.assignment a
     WHERE a.id = p_assignment_id AND a.course_id = p_course_id
       AND a.institution_id = v_actor.institution_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    IF v_practice THEN
      RETURN jsonb_build_object('outcome', 'practice_assignment');
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('student_id', u.id,
                                               'identifier', lower(u.hr_edu_person_unique_id))
                            ORDER BY u.id), '[]'::jsonb)
    INTO v_students
    FROM identity.user_account u
   WHERE u.id = ANY (p_student_ids) AND u.institution_id = v_actor.institution_id
     AND u.hr_edu_person_unique_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.institution_id = v_actor.institution_id
                    AND m.user_id = u.id AND m.role = 'student' AND m.member_to IS NULL);

  v_expires := now() + institution.isvu_grade_export_valid_for();
  INSERT INTO institution.isvu_grade_export (institution_id, course_id, assignment_id, created_by, expires_at, row_count)
  VALUES (v_actor.institution_id, p_course_id, p_assignment_id, v_actor.user_id, v_expires,
          pg_catalog.cardinality(p_student_ids))
  RETURNING id INTO v_export;

  RETURN jsonb_build_object(
    'outcome', 'previewed',
    'export_id', v_export,
    'expires_at', to_char(v_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'students', v_students
  );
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

CREATE OR REPLACE FUNCTION app.addin_link_create(p_assignment_id uuid, p_code_hash text)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_live institution.addin_link;
  v_new institution.addin_link;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_live FROM institution.addin_link l
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_live.id IS NOT NULL THEN
    IF v_live.paired_at IS NOT NULL THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp() WHERE l.id = v_live.id;
  END IF;
  INSERT INTO institution.addin_link (institution_id, assignment_id, student_id, code_hash, code_expires_at)
  VALUES (v_actor.institution_id, p_assignment_id, v_actor.user_id, p_code_hash,
          pg_catalog.statement_timestamp() + interval '10 minutes')
  RETURNING * INTO v_new;
  RETURN QUERY SELECT v_new.id, institution.addin_link_state(v_new), v_new.source, v_new.code_expires_at,
                      v_new.created_at, v_new.paired_at, v_new.revoked_at;
END
$$;

CREATE OR REPLACE FUNCTION app.addin_link_current(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  RETURN QUERY
    SELECT l.id, institution.addin_link_state(l), l.source, l.code_expires_at, l.created_at, l.paired_at,
           l.revoked_at
      FROM institution.addin_link l
     WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
       AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL;
END
$$;

CREATE OR REPLACE FUNCTION app.addin_link_revoke(p_assignment_id uuid)
RETURNS TABLE (link_id uuid, state text, source text, code_expires_at timestamptz, created_at timestamptz,
               paired_at timestamptz, revoked_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_link institution.addin_link;
BEGIN
  SELECT * INTO v_actor FROM institution.addin_work_actor(p_assignment_id);
  UPDATE institution.addin_link l SET revoked_at = pg_catalog.statement_timestamp()
   WHERE l.institution_id = v_actor.institution_id AND l.assignment_id = p_assignment_id
     AND l.student_id = v_actor.user_id AND l.revoked_at IS NULL
  RETURNING * INTO v_link;
  IF v_link.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT v_link.id, institution.addin_link_state(v_link), v_link.source, v_link.code_expires_at,
                      v_link.created_at, v_link.paired_at, v_link.revoked_at;
END
$$;

CREATE OR REPLACE FUNCTION app.addin_pair(p_code_hash text, p_token_hash text, p_source text)
RETURNS TABLE (link_id uuid, source text, assignment_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_source IS NULL OR p_source NOT IN ('addin_word', 'addin_libreoffice') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.code_hash = p_code_hash AND l.paired_at IS NULL AND l.revoked_at IS NULL
     FOR UPDATE;
  IF v_link.id IS NULL OR v_link.code_expires_at <= pg_catalog.statement_timestamp()
     OR NOT institution.addin_is_student(v_link.assignment_id, v_link.student_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  UPDATE institution.addin_link l
     SET token_hash = p_token_hash, source = p_source, paired_at = pg_catalog.statement_timestamp()
   WHERE l.id = v_link.id;
  RETURN QUERY SELECT v_link.id, p_source, v_link.assignment_id;
END
$$;

CREATE OR REPLACE FUNCTION app.addin_record_add(p_token_hash text, p_kind text, p_trigger text, p_body text,
                                     p_characters integer)
RETURNS TABLE (record_id uuid, source text, received_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_link institution.addin_link;
  v_record institution.addin_record;
  v_characters integer;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock orders a record against a revocation of the same link.
  SELECT * INTO v_link FROM institution.addin_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.paired_at IS NOT NULL
     FOR UPDATE;
  IF v_link.id IS NULL
     OR NOT institution.addin_is_student(v_link.assignment_id, v_link.student_id) THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_kind = 'snapshot' THEN
    IF p_trigger IS NULL OR p_trigger NOT IN ('interval', 'save') OR p_body IS NULL OR p_characters IS NOT NULL
       OR char_length(p_body) > 1000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.addin_record r
                WHERE r.link_id = v_link.id AND r.institution_id = v_link.institution_id
                  AND r.kind = 'snapshot'
                  AND r.received_at > pg_catalog.statement_timestamp() - interval '10 seconds') THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    v_characters := char_length(p_body);
  ELSIF p_kind = 'paste' THEN
    IF p_trigger IS NOT NULL OR p_body IS NOT NULL OR p_characters IS NULL
       OR p_characters NOT BETWEEN 1 AND 10000000 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_characters := p_characters;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.addin_record (institution_id, link_id, kind, trigger, body, characters)
  VALUES (v_link.institution_id, v_link.id, p_kind, p_trigger, p_body, v_characters)
  RETURNING * INTO v_record;
  RETURN QUERY SELECT v_record.id, v_link.source, v_record.received_at;
END
$$;

DROP FUNCTION institution.addin_link_open(institution.addin_link);
DROP FUNCTION institution.actor_student_work(uuid, uuid);

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
