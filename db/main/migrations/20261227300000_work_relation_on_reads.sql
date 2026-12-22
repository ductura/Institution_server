-- migrate:up
-- ARH-S8b (plan ARHITEKTURA-ULOGA, Constitution C-23): reading what belongs to a
-- work asks for the same relation as the work itself. The rule stays in one place,
-- institution.actor_course_work and actor_group_work (20261226490000), and the
-- surfaces below now read it there:
--   user_course_work, user_group_student, user_group_work   the same bodies for a
--       named person; the actor_ functions ask them for the caller.
--   team_document_record, team_document_changes, action_log_scope('course'),
--   work_grant_read, work_language_override_read, grant_can, grant_work_access,
--   conversation_context_member and the five functions of peer review.
--   list_message_slot_notifications, list_work_event_notifications   ask
--       institution.actor_student_work (20261227205000), measured on the holder
--       of a shared document.
--   the rows of a student (sources with their proofs and requests, attachments,
--       drawings, research attachments, the profile of the work, submission notes,
--       disputes)   each row asks for the works it can belong to by its own time
--       (student_row_works, actor_reads_student_row). work_source_access is the
--       entry; the lists leave out a row, a single row is refused.
--   assign_group_teacher, replace_course_assistants   a place in a group is given with its effect or refused.
-- No contract changes: a work without the relation is absent or "not found".
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;

-- As collaboration.action_log_documents (20261222030000) for the given
-- assignments, with the start of the work and the team of a shared document.
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION collaboration.action_log_works(p_institution_id uuid, p_assignment_ids uuid[])
RETURNS TABLE (id text, assignment_id uuid, principal_id uuid, started_at timestamptz, team_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id, p.assignment_id, p.principal_id, p.created_at, t.team_id
    FROM evidence.document d
    JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id
     AND p.principal_id = d.principal_id
    LEFT JOIN evidence.team_document t ON t.assignment_id = p.assignment_id AND t.holder_id = p.principal_id
   WHERE d.institution_id = p_institution_id AND p.assignment_id = ANY (p_assignment_ids)
     AND d.id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;
REVOKE ALL ON FUNCTION collaboration.action_log_works(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.action_log_works(uuid, uuid[]) TO ductus_identity;

-- The shared documents of an assignment: whose work each one is and since when.
CREATE FUNCTION collaboration.team_document_works(p_institution_id uuid, p_assignment_id uuid)
RETURNS TABLE (team_id uuid, holder_id uuid, shared_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.team_id, t.holder_id, t.created_at FROM evidence.team_document t
   WHERE t.institution_id = p_institution_id AND t.assignment_id = p_assignment_id
$$;
REVOKE ALL ON FUNCTION collaboration.team_document_works(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.team_document_works(uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- As 20261226490000 (actor_course_work), for p_user in place of the caller. A
-- boundary, not a relation: true for who is no open teacher of the course, so
-- the caller of this function asks for the relation as well. The institution is
-- the assignment's; a membership is always of the person's own.
CREATE FUNCTION institution.user_course_work(p_user uuid, p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM institution.assignment s
      JOIN institution.course_member m ON m.course_id = s.course_id AND m.institution_id = s.institution_id
       AND m.user_id = p_user AND m.role = 'teacher' AND m.member_to IS NULL
     WHERE s.id = p_assignment_id
       AND (p_student_id = p_user
            OR EXISTS (SELECT 1 FROM institution.work_team_member_event e
                        WHERE e.assignment_id = s.id AND e.student_id = p_user
                          AND e.team_id = app.team_document_team(s.id, p_student_id))
            OR (m.handover_id IS NULL
                AND coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id) < m.member_from, false)))
  )
$$;
REVOKE ALL ON FUNCTION institution.user_course_work(uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.actor_course_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT institution.user_course_work((SELECT a.user_id FROM app.current_actor() a), p_assignment_id, p_student_id)
$$;
REVOKE ALL ON FUNCTION institution.actor_course_work(uuid, uuid) FROM PUBLIC;

-- A teacher of the course needs no place among its assistants, so one that
-- ended does not bind them.
CREATE FUNCTION institution.open_course_teacher(p_user uuid, p_course_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.user_id = p_user
                    AND m.role = 'teacher' AND m.member_to IS NULL)
$$;
REVOKE ALL ON FUNCTION institution.open_course_teacher(uuid, uuid) FROM PUBLIC;

-- As 20261224320000 (actor_group_student), for p_user.
CREATE FUNCTION institution.user_group_student(p_user uuid, p_course_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM institution.seminar_group_teacher t
      JOIN institution.institution_role r ON r.user_id = t.user_id AND r.institution_id = t.institution_id
       AND r.role = 'teacher' AND institution.role_in_force(r)
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.user_id = p_student_id AND g.valid_to IS NULL
      JOIN institution.course_member m ON m.course_id = t.course_id AND m.institution_id = t.institution_id
       AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL
     WHERE t.user_id = p_user AND t.course_id = p_course_id AND t.valid_to IS NULL
       AND p_student_id IS DISTINCT FROM p_user
       AND NOT EXISTS (
         SELECT 1 FROM institution.course_assistant x
          WHERE x.course_id = t.course_id AND x.institution_id = t.institution_id
            AND x.user_id = p_user AND x.revoked_at IS NOT NULL
            AND NOT institution.open_course_teacher(p_user, t.course_id)
       )
  )
$$;
REVOKE ALL ON FUNCTION institution.user_group_student(uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.actor_group_student(p_course_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT institution.user_group_student((SELECT a.user_id FROM app.current_actor() a), p_course_id, p_student_id)
$$;
REVOKE ALL ON FUNCTION institution.actor_group_student(uuid, uuid) FROM PUBLIC;

-- As 20261226490000 (actor_group_work), for p_user.
CREATE FUNCTION institution.user_group_work(p_user uuid, p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM institution.assignment s
      JOIN institution.seminar_group_teacher t ON t.user_id = p_user AND t.institution_id = s.institution_id
       AND t.course_id = s.course_id AND t.valid_to IS NULL
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.user_id = p_student_id AND g.valid_to IS NULL
     WHERE s.id = p_assignment_id
       AND institution.user_group_student(p_user, s.course_id, p_student_id)
       AND NOT coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id)
                          < greatest(g.valid_from, t.valid_from), false)
       AND NOT EXISTS (SELECT 1 FROM institution.work_team_member_event e
                        WHERE e.assignment_id = s.id AND e.student_id = p_user
                          AND e.team_id = app.team_document_team(s.id, p_student_id))
  )
$$;
REVOKE ALL ON FUNCTION institution.user_group_work(uuid, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.actor_group_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT institution.user_group_work((SELECT a.user_id FROM app.current_actor() a), p_assignment_id, p_student_id)
$$;
REVOKE ALL ON FUNCTION institution.actor_group_work(uuid, uuid) FROM PUBLIC;

-- As 20261223380000, but a teacher needs the relation to the team's work, and was
-- never a member of the team.
CREATE OR REPLACE FUNCTION app.team_document_record(p_assignment_id uuid, p_team_id uuid)
RETURNS TABLE (document_id text, revision bigint, author_id uuid, given_name text, family_name text,
               accepted_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_part text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_part := institution.work_relation(v_user, p_assignment_id);
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_institution AND a.course_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team t
                     WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_institution)
     OR coalesce(v_part, '') NOT IN ('student', 'teacher')
     OR (v_part = 'student' AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id AND m.student_id = v_user))
     OR (v_part = 'teacher' AND (
           NOT institution.actor_team_work(p_assignment_id, p_team_id)
           OR EXISTS (SELECT 1 FROM institution.work_team_member_event e
                       WHERE e.assignment_id = p_assignment_id AND e.team_id = p_team_id
                         AND e.student_id = v_user)
           -- The holder of the document too, also when they are no longer a member.
           OR EXISTS (SELECT 1 FROM institution.work_team_member_event h
                       WHERE h.assignment_id = p_assignment_id AND h.team_id = p_team_id
                         AND app.team_document_team(p_assignment_id, h.student_id) = p_team_id
                         AND NOT (institution.actor_course_work(p_assignment_id, h.student_id)
                                  OR institution.actor_group_work(p_assignment_id, h.student_id))))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT s.document_id, s.revision, s.author_id, n.given_name, n.family_name, s.accepted_minute
      FROM app.team_document_segment_authors(p_assignment_id, p_team_id) s
      LEFT JOIN identity.person_name n ON n.user_id = s.author_id AND n.institution_id = v_institution
     ORDER BY s.revision NULLS FIRST;
END
$$;
REVOKE ALL ON FUNCTION app.team_document_record(uuid, uuid) FROM PUBLIC;

-- As 20261223260000, with the same condition.
CREATE OR REPLACE FUNCTION app.team_document_changes(p_assignment_id uuid, p_team_id uuid)
RETURNS TABLE (document_id uuid, change_no integer, author_id uuid, given_name text, family_name text,
               changed_at timestamptz, content_hash bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_part text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_part := institution.work_relation(v_user, p_assignment_id);
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_institution AND a.course_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team t
                     WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_institution)
     OR coalesce(v_part, '') NOT IN ('student', 'teacher')
     OR (v_part = 'student' AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id AND m.student_id = v_user))
     OR (v_part = 'teacher' AND (
           NOT institution.actor_team_work(p_assignment_id, p_team_id)
           OR EXISTS (SELECT 1 FROM institution.work_team_member_event e
                       WHERE e.assignment_id = p_assignment_id AND e.team_id = p_team_id
                         AND e.student_id = v_user)
           -- The holder of the document too, also when they are no longer a member.
           OR EXISTS (SELECT 1 FROM institution.work_team_member_event h
                       WHERE h.assignment_id = p_assignment_id AND h.team_id = p_team_id
                         AND app.team_document_team(p_assignment_id, h.student_id) = p_team_id
                         AND NOT (institution.actor_course_work(p_assignment_id, h.student_id)
                                  OR institution.actor_group_work(p_assignment_id, h.student_id))))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT c.document_id, (row_number() OVER (ORDER BY c.seq))::integer, c.author_id, n.given_name, n.family_name,
           c.at, c.content_hash
      FROM institution.work_team_document_change c
      LEFT JOIN identity.person_name n ON n.user_id = c.author_id AND n.institution_id = v_institution
     WHERE c.team_id = p_team_id AND c.assignment_id = p_assignment_id
     ORDER BY c.seq;
END
$$;
REVOKE ALL ON FUNCTION app.team_document_changes(uuid, uuid) FROM PUBLIC;

-- The documents of the course whose work p_user, a teacher of it, reaches: the
-- same answer as user_course_work OR user_group_work for each, in one pass over
-- the course (435-work-relation-on-reads.sql compares the two).
CREATE FUNCTION institution.user_course_documents(p_user uuid, p_course_id uuid) RETURNS SETOF text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH course AS MATERIALIZED (
    SELECT c.institution_id,
           ARRAY(SELECT s.id FROM institution.assignment s
                  WHERE s.course_id = c.id AND s.institution_id = c.institution_id) AS assignments,
           -- A work begun before this is not theirs as a teacher of the course.
           (SELECT max(m.member_from) FROM institution.course_member m
             WHERE m.course_id = c.id AND m.institution_id = c.institution_id AND m.user_id = p_user
               AND m.role = 'teacher' AND m.member_to IS NULL AND m.handover_id IS NULL) AS begins,
           institution.open_course_teacher(p_user, c.id) AS teaches
      FROM institution.course c WHERE c.id = p_course_id
  ), own_team AS MATERIALIZED (
    SELECT DISTINCT e.assignment_id, e.team_id
      FROM institution.work_team_member_event e, course c
     WHERE e.student_id = p_user AND e.assignment_id = ANY (c.assignments)
  ), group_student AS MATERIALIZED (
    SELECT g.user_id, min(greatest(g.valid_from, t.valid_from)) AS begins
      FROM institution.seminar_group_teacher t
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.valid_to IS NULL
     WHERE t.user_id = p_user AND t.course_id = p_course_id AND t.valid_to IS NULL
       AND institution.user_group_student(p_user, p_course_id, g.user_id)
     GROUP BY g.user_id
  )
  SELECT w.id
    FROM course c
    CROSS JOIN LATERAL collaboration.action_log_works(c.institution_id, c.assignments) w
    LEFT JOIN group_student g ON g.user_id = w.principal_id
    LEFT JOIN own_team o ON o.assignment_id = w.assignment_id AND o.team_id = w.team_id
   WHERE w.principal_id <> p_user AND o.team_id IS NULL
     AND (c.teaches AND NOT coalesce(w.started_at < c.begins, false)
          OR g.user_id IS NOT NULL AND NOT coalesce(w.started_at < g.begins, false))
   ORDER BY w.id
$$;
REVOKE ALL ON FUNCTION institution.user_course_documents(uuid, uuid) FROM PUBLIC;

-- As 20261222030000, but of the course's documents only those whose work the
-- caller reaches.
CREATE OR REPLACE FUNCTION app.action_log_scope(p_view text, p_course_id uuid)
RETURNS TABLE (viewer_id uuid, viewer_role text, institution_id uuid, accounts uuid[], subjects text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_view IS NULL OR p_view NOT IN ('institution', 'operator', 'course', 'own') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_view = 'institution' AND NOT institution.actor_has_role('admin')
     OR p_view = 'operator' AND NOT EXISTS (
       SELECT 1 FROM identity.platform_operator o
        WHERE o.user_id = v_user AND o.institution_id = v_institution
          AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_view IN ('institution', 'operator') THEN
    RETURN QUERY SELECT v_user,
      CASE p_view WHEN 'institution' THEN 'institution_admin' ELSE 'operator' END,
      v_institution,
      ARRAY(SELECT u.id FROM identity.user_account u WHERE u.institution_id = v_institution ORDER BY u.id),
      ARRAY[v_institution::text];
    RETURN;
  END IF;
  IF p_view = 'course' THEN
    IF p_course_id IS NULL OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher'
       OR NOT EXISTS (SELECT 1 FROM institution.course c
                       WHERE c.id = p_course_id AND c.institution_id = v_institution) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN QUERY SELECT v_user, 'teacher'::text, v_institution, ARRAY[]::uuid[],
      ARRAY[p_course_id::text]
      || ARRAY(SELECT s.id::text FROM institution.assignment s
                WHERE s.course_id = p_course_id AND s.institution_id = v_institution ORDER BY s.id)
      || ARRAY(SELECT x FROM institution.user_course_documents(v_user, p_course_id) x);
    RETURN;
  END IF;
  RETURN QUERY SELECT v_user, 'own'::text, v_institution, ARRAY[v_user],
    ARRAY(SELECT s.id::text FROM identity.session s
           WHERE s.user_id = v_user AND s.institution_id = v_institution ORDER BY s.id)
    || ARRAY(SELECT x FROM collaboration.action_log_documents(v_institution, v_user, NULL) x);
END
$$;
REVOKE ALL ON FUNCTION app.action_log_scope(text, uuid) FROM PUBLIC;

-- The works of the caller's assignments with a grant or a language override that
-- the caller reads, as 'assignment:student'. One array per statement for the two
-- policies below (20261108140000: no function of a row).
CREATE FUNCTION institution.actor_open_work_keys() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(x.assignment_id || ':' || x.student_id), '{}')
  FROM (
    SELECT g.assignment_id, g.student_id FROM institution.work_grant g
    UNION
    SELECT o.assignment_id, o.student_id FROM institution.work_language_override o
  ) x
  WHERE x.assignment_id = ANY ((SELECT institution.actor_assignment_ids('{teacher}'))::uuid[])
    AND (institution.actor_course_work(x.assignment_id, x.student_id)
         OR institution.actor_group_work(x.assignment_id, x.student_id))
$$;
REVOKE ALL ON FUNCTION institution.actor_open_work_keys() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.actor_open_work_keys() TO ductus_app;

ALTER POLICY work_grant_read ON institution.work_grant
  USING (institution_id = (SELECT app.current_institution_id())
         AND (grantee_id = (SELECT app.current_user_id())
              OR student_id = (SELECT app.current_user_id())
              OR (assignment_id = ANY ((SELECT institution.actor_assignment_ids('{teacher}'))::uuid[])
                  AND (assignment_id || ':' || student_id) = ANY ((SELECT institution.actor_open_work_keys())::text[]))));
ALTER POLICY work_language_override_read ON institution.work_language_override
  USING (institution_id = (SELECT app.current_institution_id())
         AND (student_id = (SELECT app.current_user_id())
              OR (assignment_id = ANY ((SELECT institution.actor_assignment_ids('{teacher}'))::uuid[])
                  AND (assignment_id || ':' || student_id) = ANY ((SELECT institution.actor_open_work_keys())::text[]))));

-- As 20261224320000, but the one who granted must reach the work now.
CREATE OR REPLACE FUNCTION institution.grant_can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read_text', 'comment') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR p_document_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.institution_id, s.assignment_id, s.principal_id INTO v_scope
  FROM collaboration.document_scope(p_document_id) s;
  IF v_scope.institution_id IS DISTINCT FROM v_institution THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM institution.work_grant g
    JOIN institution.assignment a ON a.id = g.assignment_id AND a.institution_id = g.institution_id
    JOIN institution.institution_role ge ON ge.id = g.grantee_role_id
     AND ge.user_id = g.grantee_id AND ge.institution_id = g.institution_id AND ge.role = 'teacher'
     AND institution.role_in_force(ge)
    JOIN institution.institution_role gr ON gr.id = g.granter_role_id
     AND gr.user_id = g.granted_by AND gr.institution_id = g.institution_id AND gr.role = 'teacher'
     AND institution.role_in_force(gr)
    WHERE g.institution_id = v_institution
      AND g.grantee_id = v_user
      AND g.assignment_id = v_scope.assignment_id
      AND g.student_id = v_scope.principal_id
      AND g.revoked_at IS NULL
      AND statement_timestamp() >= g.valid_from
      AND statement_timestamp() < g.valid_to
      AND p_action = ANY (g.actions)
      AND (institution.user_course_work(g.granted_by, g.assignment_id, g.student_id)
           OR institution.user_group_work(g.granted_by, g.assignment_id, g.student_id))
      AND CASE
            WHEN a.mentorship_id IS NOT NULL AND g.kind = 'committee'
              THEN app.document_submitted(p_document_id)
            ELSE true
          END
      AND CASE
            WHEN a.course_id IS NOT NULL THEN EXISTS (
              SELECT 1 FROM institution.course_member m
              WHERE m.id = g.granter_member_id AND m.course_id = a.course_id
                AND m.institution_id = a.institution_id AND m.user_id = g.granted_by
                AND m.role = 'teacher' AND m.member_to IS NULL)
            ELSE EXISTS (
              SELECT 1 FROM institution.mentorship ms
              WHERE ms.id = a.mentorship_id AND ms.institution_id = a.institution_id
                AND ms.mentor_id = g.granted_by AND ms.ended_at IS NULL)
          END
  );
END
$$;
REVOKE ALL ON FUNCTION institution.grant_can(text, text) FROM PUBLIC;

-- As 20261224320000, but only who reaches the work grants it, and
-- the caller's relation is locked as in every other write of a teacher.
CREATE OR REPLACE FUNCTION institution.grant_work_access(
  p_assignment_id uuid,
  p_student_id uuid,
  p_grantee_id uuid,
  p_kind text,
  p_actions text[],
  p_valid_from timestamptz,
  p_valid_to timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from timestamptz;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();

  -- The relation is held until the grant is written.
  IF NOT institution.lock_assignment_teacher(p_assignment_id)
     OR NOT (institution.actor_course_work(p_assignment_id, p_student_id)
             OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;

  IF p_valid_from IS NOT NULL AND NOT isfinite(p_valid_from) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A start in the past is the start of the call: a grant never reaches back.
  v_from := greatest(coalesce(p_valid_from, statement_timestamp()), statement_timestamp());

  IF p_kind IS NULL OR p_kind NOT IN ('co_mentor', 'committee')
     OR NOT institution.is_grant_action_set(p_actions)
     OR p_valid_to IS NULL OR NOT isfinite(p_valid_to)
     OR p_valid_to <= v_from
     OR p_valid_to - v_from > interval '366 days'
     OR institution.work_relation(p_student_id, p_assignment_id)
          IS DISTINCT FROM 'student'
     OR p_grantee_id IS NULL
     OR p_grantee_id = p_student_id
     OR p_grantee_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM institution.institution_role r
       WHERE r.user_id = p_grantee_id AND r.institution_id = actor.institution_id
         AND r.role = 'teacher' AND institution.role_in_force(r))
  THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.work_grant
    (institution_id, assignment_id, student_id, grantee_id, kind, actions, valid_from, valid_to, granted_by)
  VALUES
    (actor.institution_id, p_assignment_id, p_student_id, p_grantee_id, p_kind, p_actions, v_from, p_valid_to, actor.user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION institution.grant_work_access(uuid, uuid, uuid, text, text[], timestamptz, timestamptz) FROM PUBLIC;

-- As 20261226210000, but a teacher's relation is to that work, not only to its
-- assignment.
CREATE OR REPLACE FUNCTION institution.conversation_context_member(p_user uuid, p_course_id uuid,
                                                        p_assignment_id uuid, p_principal uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_course_id IS NOT NULL THEN
      EXISTS (SELECT 1 FROM institution.course c JOIN identity.user_account u
                ON u.id = p_user AND u.institution_id = c.institution_id
               WHERE c.id = p_course_id)
      AND (EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = p_course_id AND m.user_id = p_user
                      AND m.role = 'student' AND m.member_to IS NULL)
           OR coalesce(institution.is_course_team_member(p_user, p_course_id), false))
    WHEN p_assignment_id IS NOT NULL AND p_principal IS NOT NULL THEN
      EXISTS (SELECT 1 FROM institution.assignment a JOIN identity.user_account u
                ON u.id = p_user AND u.institution_id = a.institution_id
               WHERE a.id = p_assignment_id)
      AND (p_user = p_principal
           OR (institution.work_relation(p_user, p_assignment_id) IS NOT DISTINCT FROM 'teacher'
               AND (institution.user_course_work(p_user, p_assignment_id, p_principal)
                    OR institution.user_group_work(p_user, p_assignment_id, p_principal))))
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION institution.conversation_context_member(uuid, uuid, uuid, uuid) FROM PUBLIC;

-- Peer review: the relation to the author's work beside the exception of the
-- caller's own work (20261226495000), which stays. The live bodies change in that
-- one place, as 20261223380000 does it.
DO $do$
DECLARE
  v_name text;
  v_def text;
  v_old CONSTANT text := 'NOT institution.actor_own_work(p_assignment_id, a.author_id)';
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'app.peer_review_calibration_overview(uuid)',
    'app.peer_review_overview(uuid)',
    'app.withdraw_peer_review(uuid,uuid,text)',
    'app.peer_review_detail(uuid,uuid)',
    'app.moderate_peer_review(uuid,uuid,text,text)'
  ] LOOP
    v_def := pg_catalog.pg_get_functiondef(v_name::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old, '')))
       / pg_catalog.length(v_old) <> 1 THEN
      RAISE EXCEPTION 'ARH-S8b: % does not contain the expected text once', v_name;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_old, v_old || '
       AND (institution.actor_course_work(p_assignment_id, a.author_id)
            OR institution.actor_group_work(p_assignment_id, a.author_id))');
  END LOOP;
END
$do$;

-- The two writes among them ask for the relation after the wait for the round, and
-- hold it until the decision is written; the works are read after that.
DO $do$
DECLARE
  v_name text;
  v_def text;
  v_part text;
  v_context CONSTANT text := '  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, ''teacher'');' || E'\n';
  v_lock CONSTANT text := '  PERFORM institution.peer_review_lock(p_assignment_id);' || E'\n';
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'app.withdraw_peer_review(uuid,uuid,text)',
    'app.moderate_peer_review(uuid,uuid,text,text)'
  ] LOOP
    v_def := pg_catalog.pg_get_functiondef(v_name::regprocedure);
    FOREACH v_part IN ARRAY ARRAY[v_context, v_lock] LOOP
      IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_part, '')))
         / pg_catalog.length(v_part) <> 1 THEN
        RAISE EXCEPTION 'ARH-S8b: % does not contain the expected text once', v_name;
      END IF;
    END LOOP;
    EXECUTE pg_catalog.replace(pg_catalog.replace(v_def, v_lock, ''), v_context, v_context || v_lock ||
'  -- After the wait: the caller''s relation as it is now, held until the write.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION ''not found'' USING ERRCODE = ''ZD404'';
  END IF;
');
  END LOOP;
END
$do$;

-- A place in a group is given with its effect or not at all.
CREATE OR REPLACE FUNCTION institution.assign_group_teacher(p_group_id uuid, p_teacher_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_students uuid[];
  v_last timestamptz;
  v_from timestamptz;
BEGIN
  SELECT g.course_id INTO v_course FROM institution.seminar_group g WHERE g.id = p_group_id;
  SELECT * INTO actor FROM institution.require_group_manager(v_course, false);
  IF NOT institution.is_confirmed_teacher(p_teacher_id, v_course) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || v_course, 0));
  -- Again as it is now: a handover holds this lock until it commits.
  SELECT * INTO actor FROM institution.require_group_manager(v_course, false);
  PERFORM 1 FROM institution.seminar_group g WHERE g.id = p_group_id FOR NO KEY UPDATE;
  PERFORM 1
     FROM (SELECT m.id
             FROM institution.course_member m
             JOIN institution.seminar_group_member s ON s.course_id = m.course_id AND s.user_id = m.user_id
            WHERE s.group_id = p_group_id AND s.valid_to IS NULL
              AND m.course_id = v_course AND m.role = 'student' AND m.member_to IS NULL
            ORDER BY m.id
              FOR UPDATE OF m) l;
  -- A place in a group opens nothing to an assistant whose place in the team
  -- ended. The holder, who alone names the assistants, takes them back with it,
  -- as institution.replace_course_assistants does; anyone else is refused. The
  -- lock above also covers the holder and the assistants.
  IF EXISTS (SELECT 1 FROM institution.course_assistant x
              WHERE x.course_id = v_course AND x.user_id = p_teacher_id AND x.revoked_at IS NOT NULL)
     AND NOT institution.open_course_teacher(p_teacher_id, v_course) THEN
    IF NOT EXISTS (SELECT 1 FROM institution.course_holder h
                    WHERE h.course_id = v_course AND h.user_id = actor.user_id AND h.valid_to IS NULL) THEN
      RAISE EXCEPTION 'the assistant place has ended' USING ERRCODE = 'ZD422',
        HINT = 'Only the holder of the course can restore it.';
    END IF;
    UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
     WHERE t.course_id = v_course AND t.user_id = p_teacher_id AND t.valid_to IS NULL;
    UPDATE institution.course_assistant x SET revoked_at = NULL
     WHERE x.course_id = v_course AND x.user_id = p_teacher_id;
  END IF;
  -- The boundary covers every open place of the group, also of a student
  -- removed from the course after this transaction began: a work started
  -- before that removal stays theirs when they return (Codex, #1372).
  v_students := ARRAY(SELECT s.user_id FROM institution.seminar_group_member s
                       WHERE s.group_id = p_group_id AND s.valid_to IS NULL);
  v_last := collaboration.works_started_last(
              actor.institution_id,
              ARRAY(SELECT a.id FROM institution.assignment a
                     WHERE a.course_id = v_course AND a.institution_id = actor.institution_id),
              v_students);
  v_from := CASE WHEN v_last > now() THEN v_last + interval '1 microsecond' ELSE now() END;
  INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_group_id, v_course, actor.institution_id, p_teacher_id, actor.user_id, v_from)
  ON CONFLICT (group_id, user_id) WHERE valid_to IS NULL DO NOTHING;
  -- The course's group lock above makes this the answer for the committed state.
  RETURN FOUND;
END
$$;

-- As 20261224320000, but a teacher of the course keeps their groups.
CREATE OR REPLACE FUNCTION institution.replace_course_assistants(p_course_id uuid, p_assistant_ids uuid[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.lock_teaching_team(p_course_id);
  PERFORM institution.check_teaching_member_ids(p_assistant_ids);
  FOR v_id IN SELECT u.id FROM unnest(p_assistant_ids) u(id) ORDER BY u.id LOOP
    IF institution.lock_teacher_role(v_id) IS NULL OR EXISTS (
      SELECT 1 FROM institution.course_member m WHERE m.course_id = p_course_id
        AND m.institution_id = actor.institution_id AND m.user_id = v_id
        AND m.role = 'teacher' AND m.member_to IS NULL
    ) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  END LOOP;

  UPDATE institution.course_assistant x SET revoked_at = now()
   WHERE x.course_id = p_course_id AND x.revoked_at IS NULL AND NOT (x.user_id = ANY (p_assistant_ids));
  -- Also discard old-path places written while an assistant was revoked
  -- before reactivation. The holder must explicitly grant a new place.
  UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
    FROM institution.course_assistant x
   WHERE x.course_id = p_course_id AND x.revoked_at IS NOT NULL
     AND t.course_id = x.course_id AND t.institution_id = x.institution_id AND t.user_id = x.user_id
     AND t.valid_to IS NULL
     AND NOT institution.open_course_teacher(x.user_id, p_course_id);
  INSERT INTO institution.course_assistant AS x (course_id, institution_id, user_id)
  SELECT p_course_id, actor.institution_id, u.id FROM unnest(p_assistant_ids) u(id)
  ON CONFLICT (course_id, user_id) DO UPDATE SET revoked_at = NULL WHERE x.revoked_at IS NOT NULL;
END
$$;

-- A row of a student names the assignment and the student, not the work it was
-- added to, so its work follows from its own time, from p_from (added) to p_to
-- (last changed); an unknown end is open. The works are:
--   the shared document of each team the student was in during that time;
--   the student's own, unless one shared document covers all of that time;
--   and, for a row outside a shared document, the document of a team the student
--   joined later without having started an own work before.
-- A team counts with its document, and only for a student who was in it at or
-- after the sharing.
CREATE FUNCTION institution.student_row_works(p_assignment_id uuid, p_student_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  WITH stay AS MATERIALIZED (
    SELECT d.holder_id, d.shared_at, j.at AS joined_at, l.at AS left_at
      FROM app.current_actor() a
      JOIN institution.work_team_member_event j
        ON j.assignment_id = p_assignment_id AND j.student_id = p_student_id AND j.institution_id = a.institution_id
       AND j.action = 'join'
      JOIN collaboration.team_document_works(a.institution_id, p_assignment_id) d ON d.team_id = j.team_id
      LEFT JOIN LATERAL (
        SELECT e.at FROM institution.work_team_member_event e
         WHERE e.assignment_id = j.assignment_id AND e.student_id = j.student_id AND e.institution_id = j.institution_id
           AND e.team_id = j.team_id AND e.action = 'leave' AND e.seq > j.seq
         ORDER BY e.seq LIMIT 1) l ON true
     WHERE l.at IS NULL OR l.at >= d.shared_at
  ), span AS (
    SELECT b.*, EXISTS (SELECT 1 FROM stay s
                         WHERE s.joined_at < b.since AND s.shared_at < b.since
                           AND (s.left_at IS NULL OR s.left_at > b.until)) AS covered
      FROM (SELECT coalesce(p_from, '-infinity') AS since, coalesce(p_to, 'infinity') AS until) b
  )
  SELECT p_student_id FROM span WHERE NOT covered
  UNION
  SELECT s.holder_id FROM stay s CROSS JOIN span b
   WHERE (s.joined_at <= b.until AND (s.left_at IS NULL OR s.left_at >= b.since))
      OR (NOT b.covered AND s.joined_at > b.since
          AND coalesce((SELECT collaboration.work_started_at(a.institution_id, p_assignment_id, p_student_id)
                          FROM app.current_actor() a) > s.joined_at, true));
END
$$;
REVOKE ALL ON FUNCTION institution.student_row_works(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;

-- The works a row of the student can belong to at all, as far as the caller
-- reads them. A list asks for them once and passes them to every row.
CREATE FUNCTION institution.actor_student_works(p_assignment_id uuid, p_student_id uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(array_agg(w.id), '{}')
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT p_student_id AS id
      UNION
      SELECT d.holder_id FROM collaboration.team_document_works(a.institution_id, p_assignment_id) d
       WHERE EXISTS (SELECT 1 FROM institution.work_team_member_event e
                      WHERE e.assignment_id = p_assignment_id AND e.student_id = p_student_id
                        AND e.institution_id = a.institution_id AND e.team_id = d.team_id)) w
   WHERE audit.reader_role(a.institution_id, p_assignment_id, w.id) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION institution.actor_student_works(uuid, uuid) FROM PUBLIC;

-- The caller reads a row of a student with every work it can belong to.
CREATE FUNCTION institution.actor_reads_student_row(p_assignment_id uuid, p_student_id uuid, p_from timestamptz, p_to timestamptz, p_works uuid[])
RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  RETURN (SELECT coalesce(bool_and(w.id = ANY (p_works)), false)
            FROM institution.student_row_works(p_assignment_id, p_student_id, p_from, p_to) w(id));
END
$$;
REVOKE ALL ON FUNCTION institution.actor_reads_student_row(uuid, uuid, timestamptz, timestamptz, uuid[]) FROM PUBLIC;

CREATE FUNCTION institution.actor_reads_student_row(p_assignment_id uuid, p_student_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT institution.actor_reads_student_row(p_assignment_id, p_student_id, p_from, p_to,
                                             institution.actor_student_works(p_assignment_id, p_student_id))
$$;
REVOKE ALL ON FUNCTION institution.actor_reads_student_row(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;

-- The same for a source, which its proofs and requests ask for as well.
CREATE FUNCTION institution.actor_reads_student_source(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.work_source w
     WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = p_source_id
       AND institution.actor_reads_student_row(p_assignment_id, p_student_id, w.created_at, w.updated_at))
$$;
REVOKE ALL ON FUNCTION institution.actor_reads_student_source(uuid, uuid, uuid) FROM PUBLIC;

-- The entry to the rows of a student, before the rows themselves are asked: the
-- caller reads the work the student is in now, the student's own started work,
-- or the shared document of a team the student was ever in. It opens no row.
CREATE FUNCTION institution.actor_reads_student(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT EXISTS (
             SELECT 1 FROM institution.assignment s
              WHERE s.id = p_assignment_id AND s.institution_id = a.institution_id
                AND (EXISTS (SELECT 1 FROM institution.course_member m
                              WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                                AND m.user_id = p_student_id AND m.role = 'student')
                     OR EXISTS (SELECT 1 FROM institution.mentorship t
                                 WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                                   AND t.student_id = p_student_id)))
       AND (institution.actor_reads_student_row(p_assignment_id, p_student_id, statement_timestamp(), statement_timestamp())
            OR (collaboration.work_started_at(a.institution_id, p_assignment_id, p_student_id) IS NOT NULL
                AND audit.reader_role(a.institution_id, p_assignment_id, p_student_id) IS NOT NULL)
            OR EXISTS (
              SELECT 1 FROM collaboration.team_document_works(a.institution_id, p_assignment_id) d
               WHERE EXISTS (SELECT 1 FROM institution.work_team_member_event e
                              WHERE e.assignment_id = p_assignment_id AND e.student_id = p_student_id
                                AND e.institution_id = a.institution_id AND e.team_id = d.team_id)
                 AND audit.reader_role(a.institution_id, p_assignment_id, d.holder_id) IS NOT NULL))
      FROM app.current_actor() a), false)
$$;
REVOKE ALL ON FUNCTION institution.actor_reads_student(uuid, uuid) FROM PUBLIC;

-- As 20261120180000, but the entry of a reader is actor_reads_student.
CREATE OR REPLACE FUNCTION institution.work_source_access(p_assignment_id uuid, p_student_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_assignment_id IS NULL OR p_student_id IS NULL OR a.user_id IS NULL THEN NULL
    WHEN p_student_id = a.user_id THEN
      CASE WHEN collaboration.actor_role(a.institution_id, p_assignment_id, a.user_id) = 'student' THEN 'student' END
    WHEN institution.actor_reads_student(p_assignment_id, p_student_id) THEN 'reader'
  END
  FROM app.current_actor() a
$$;
REVOKE ALL ON FUNCTION institution.work_source_access(uuid, uuid) FROM PUBLIC;

-- The profile of a work keeps when it was made. A profile from before this
-- column has no known start and is read with every work it can belong to.
ALTER TABLE institution.work_profile ADD COLUMN created_at timestamptz;
ALTER TABLE institution.work_profile ALTER COLUMN created_at SET DEFAULT statement_timestamp();

-- The live bodies, each with the condition on the row added. A row of the caller
-- is read as before; the profile, a new row and a changed one are asked for too.
DO $do$
DECLARE
  v_step record;
  v_def text;
BEGIN
  FOR v_step IN SELECT * FROM (VALUES
    ('institution.work_sources(uuid,uuid)',
     $old$WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
$old$,
     $new$WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.updated_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student))))
$new$),
    ('institution.work_attachments(uuid,uuid)',
     $old$WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
$old$,
     $new$WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student))))
$new$),
    ('institution.work_drawings(uuid,uuid)',
     $old$SELECT * FROM institution.work_drawing_rows(p_assignment_id, v_student);$old$,
     $new$SELECT * FROM institution.work_drawing_rows(p_assignment_id, v_student) r
   WHERE v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, r.drawing_created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$new$),
    ('institution.research_attachments(uuid,uuid)',
     $old$SELECT * FROM institution.research_attachment_rows(p_assignment_id, v_student);$old$,
     $new$SELECT * FROM institution.research_attachment_rows(p_assignment_id, v_student) r
   WHERE v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, r.created_at, r.recorded_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$new$),
    ('institution.research_attachment_package(uuid,uuid)',
     $old$       AND v.included;$old$,
     $new$       AND v.included
       AND (v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, a.created_at, v.recorded_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student))));$new$),
    ('institution.source_proofs(uuid,uuid,uuid)',
     $old$AND w.student_id = v_student AND w.id = p_source_id) THEN$old$,
     $new$AND w.student_id = v_student AND w.id = p_source_id)
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_source(p_assignment_id, v_student, p_source_id)) THEN$new$),
    ('institution.source_proofs(uuid,uuid,uuid)',
     $old$AND s.removed_at IS NULL
$old$,
     $new$AND s.removed_at IS NULL
       AND (v_needed = 'student' OR institution.actor_reads_student_row(p_assignment_id, v_student, s.created_at, s.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student))))
$new$),
    ('institution.read_source_proof_image(uuid,uuid,uuid,uuid)',
     $old$AND s.removed_at IS NULL;$old$,
     $new$AND s.removed_at IS NULL
       AND (v_needed = 'student' OR (institution.actor_reads_student_row(p_assignment_id, v_student, s.created_at, s.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)))
            AND institution.actor_reads_student_source(p_assignment_id, v_student, p_source_id)));$new$),
    ('institution.read_work_attachment(uuid)',
     $old$IS DISTINCT FROM v_needed THEN$old$,
     $new$IS DISTINCT FROM v_needed
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, v_row.created_at, v_row.created_at)) THEN$new$),
    ('institution.read_work_drawing_version(uuid)',
     $old$WHERE r.version_id = p_version_id;$old$,
     $new$WHERE r.version_id = p_version_id
     AND (v_needed = 'student' OR institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.drawing_created_at, r.created_at));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;$new$),
    ('institution.read_research_attachment(uuid)',
     $old$v_row.student_id, v_row.id) r;$old$,
     $new$v_row.student_id, v_row.id) r
   WHERE v_needed = 'student' OR institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, r.created_at, r.recorded_at);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;$new$),
    ('institution.work_profile_of(uuid,uuid)',
     $old$IF v_access IS NULL OR v_access NOT IN ('student', 'reader') THEN$old$,
     $new$IF v_access IS NULL OR v_access NOT IN ('student', 'reader')
     OR (v_access = 'reader' AND EXISTS (
       SELECT 1 FROM institution.work_profile f
        WHERE f.assignment_id = p_assignment_id AND f.student_id = p_student_id
          AND NOT institution.actor_reads_student_row(p_assignment_id, p_student_id, f.created_at, f.updated_at))) THEN$new$),
    ('institution.save_teacher_work_source(uuid,uuid,jsonb,text,text,text,boolean)',
     $old$PERFORM pg_advisory_xact_lock(hashtextextended('work_source:' || p_assignment_id || ':' || p_student_id, 0));
$old$,
     $new$PERFORM pg_advisory_xact_lock(hashtextextended('work_source:' || p_assignment_id || ':' || p_student_id, 0));
  IF NOT institution.actor_reads_student_row(p_assignment_id, p_student_id, coalesce(
       (SELECT w.created_at FROM institution.work_source w
         WHERE w.assignment_id = p_assignment_id AND w.student_id = p_student_id AND w.id = v_id),
       statement_timestamp()), statement_timestamp()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
$new$),
    ('institution.delete_teacher_work_source(uuid,uuid,uuid)',
     $old$     FOR UPDATE;
$old$,
     $new$     FOR UPDATE;
  IF FOUND AND NOT institution.actor_reads_student_source(p_assignment_id, p_student_id, p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
$new$),
    ('app.teacher_source_guidance(text)',
     $old$AND p.removed_at IS NULL))$old$,
     $new$AND p.removed_at IS NULL
                              AND institution.actor_reads_student_row(v_work.assignment_id, v_work.student_id, p.created_at, p.created_at,
             (SELECT institution.actor_student_works(v_work.assignment_id, v_work.student_id)))))$new$),
    ('app.teacher_source_guidance(text)',
     $old$WHERE w.assignment_id = v_work.assignment_id AND w.student_id = v_work.student_id)$old$,
     $new$WHERE w.assignment_id = v_work.assignment_id AND w.student_id = v_work.student_id
         AND institution.actor_reads_student_row(v_work.assignment_id, v_work.student_id, w.created_at, w.updated_at,
             (SELECT institution.actor_student_works(v_work.assignment_id, v_work.student_id))))$new$),
    ('app.teacher_source_guidance(text)',
     $old$WHERE r.assignment_id = v_work.assignment_id AND r.student_id = v_work.student_id)$old$,
     $new$WHERE r.assignment_id = v_work.assignment_id AND r.student_id = v_work.student_id
         AND institution.actor_reads_student_row(v_work.assignment_id, v_work.student_id, r.created_at, r.created_at,
             (SELECT institution.actor_student_works(v_work.assignment_id, v_work.student_id)))
         AND institution.actor_reads_student_source(v_work.assignment_id, v_work.student_id, r.source_id))$new$),
    ('app.teacher_proof_request_put(text,uuid,text,timestamptz)',
     $old$AND w.student_id = v_work.student_id AND w.id = p_source_id) THEN$old$,
     $new$AND w.student_id = v_work.student_id AND w.id = p_source_id)
     OR NOT institution.actor_reads_student_source(v_work.assignment_id, v_work.student_id, p_source_id) THEN$new$),
    ('app.teacher_proof_request_put(text,uuid,text,timestamptz)',
     $old$PERFORM pg_advisory_xact_lock(hashtextextended('source_proof_request:' || v_work.assignment_id || ':' || v_work.student_id, 0));
$old$,
     $new$PERFORM pg_advisory_xact_lock(hashtextextended('source_proof_request:' || v_work.assignment_id || ':' || v_work.student_id, 0));
  IF EXISTS (SELECT 1 FROM institution.source_proof_request r
              WHERE r.assignment_id = v_work.assignment_id AND r.student_id = v_work.student_id
                AND r.source_id = p_source_id AND r.closed_at IS NULL
                AND NOT institution.actor_reads_student_row(v_work.assignment_id, v_work.student_id, r.created_at, statement_timestamp())) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
$new$),
    ('app.teacher_proof_request_close(text,uuid)',
     $old$AND r.source_id = p_source_id AND r.closed_at IS NULL;$old$,
     $new$AND r.source_id = p_source_id AND r.closed_at IS NULL
     AND institution.actor_reads_student_row(v_work.assignment_id, v_work.student_id, r.created_at, r.created_at,
             (SELECT institution.actor_student_works(v_work.assignment_id, v_work.student_id)))
     AND institution.actor_reads_student_source(v_work.assignment_id, v_work.student_id, r.source_id);$new$),
    ('app.submission_notes(uuid,uuid)',
     $old$ELSIF audit.reader_role(v_institution, p_assignment_id, v_student) IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM institution.assignment s
        WHERE s.id = p_assignment_id AND s.institution_id = v_institution
          AND (EXISTS (SELECT 1 FROM institution.course_member m
                        WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                          AND m.user_id = v_student AND m.role = 'student')
               OR EXISTS (SELECT 1 FROM institution.mentorship t
                           WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                             AND t.student_id = v_student))) THEN$old$,
     $new$ELSIF NOT institution.actor_reads_student(p_assignment_id, v_student) THEN$new$),
    ('app.submission_notes(uuid,uuid)',
     $old$SELECT * FROM app.submission_notes_of(p_assignment_id, v_student);$old$,
     $new$SELECT * FROM app.submission_notes_of(p_assignment_id, v_student) r
   WHERE v_student = v_user OR institution.actor_reads_student_row(p_assignment_id, v_student, r.created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$new$),
    ('app.event_disputes(uuid,uuid)',
     $old$ELSIF audit.reader_role(v_institution, p_assignment_id, v_student) IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM institution.assignment s
        WHERE s.id = p_assignment_id AND s.institution_id = v_institution
          AND (EXISTS (SELECT 1 FROM institution.course_member m
                        WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                          AND m.user_id = v_student AND m.role = 'student')
               OR EXISTS (SELECT 1 FROM institution.mentorship t
                           WHERE t.id = s.mentorship_id AND t.institution_id = s.institution_id
                             AND t.student_id = v_student))) THEN$old$,
     $new$ELSIF NOT institution.actor_reads_student(p_assignment_id, v_student) THEN$new$),
    ('app.event_disputes(uuid,uuid)',
     $old$SELECT * FROM app.event_disputes_of(p_assignment_id, v_student);$old$,
     $new$SELECT * FROM app.event_disputes_of(p_assignment_id, v_student) r
   WHERE v_student = v_user OR institution.actor_reads_student_row(p_assignment_id, v_student, r.created_at, r.created_at,
             (SELECT institution.actor_student_works(p_assignment_id, v_student)));$new$)
  ) AS step(name, old, new) LOOP
    v_def := pg_catalog.pg_get_functiondef(v_step.name::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_step.old, '')))
       / pg_catalog.length(v_step.old) <> 1 THEN
      RAISE EXCEPTION 'ARH-S8b: % does not contain the expected text once', v_step.name;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_step.old, v_step.new);
  END LOOP;
END
$do$;

-- The lists of notifications name a work only to those who reach it.
-- As 20261220450000.
CREATE OR REPLACE FUNCTION institution.list_message_slot_notifications(p_before uuid)
RETURNS TABLE(id uuid, kind text, target_id uuid, document_id text, slot_id uuid, created_at timestamp with time zone, read_at timestamp with time zone)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind IN ('message_posted', 'slot_requested', 'slot_proposed');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, r.document_id, r.slot_id, n.created_at, n.read_at
  FROM institution.notification n
  CROSS JOIN LATERAL (
    SELECT m.document_id, NULL::uuid AS slot_id
      FROM collaboration.work_message m
     WHERE n.kind = 'message_posted'
       AND m.id = substring(n.event_key FROM length('message_posted:') + 1)::uuid
       AND m.institution_id = n.institution_id AND m.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, m.assignment_id)
           = CASE WHEN n.recipient_id = m.owner_id THEN 'student' ELSE 'teacher' END
       AND (n.recipient_id = m.owner_id OR institution.actor_student_work(m.assignment_id, m.owner_id))
    UNION ALL
    SELECT s.document_id, s.id
      FROM institution.consultation_slot s
     WHERE n.kind IN ('slot_requested', 'slot_proposed')
       AND s.id = substring(n.event_key FROM length(n.kind) + 2)::uuid
       AND s.institution_id = n.institution_id AND s.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, s.assignment_id)
           = CASE n.kind WHEN 'slot_proposed' THEN 'student' ELSE 'teacher' END
       AND (n.kind = 'slot_requested') = (n.recipient_id <> s.student_id)
       AND (n.kind = 'slot_proposed' OR institution.actor_student_work(s.assignment_id, s.student_id))
  ) r
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('message_posted', 'slot_requested', 'slot_proposed')
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;

-- As 20261221840000.
CREATE OR REPLACE FUNCTION institution.list_work_event_notifications(p_before uuid)
RETURNS TABLE(id uuid, kind text, target_id uuid, student_id uuid, created_at timestamp with time zone, read_at timestamp with time zone)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, r.student_id, n.created_at, n.read_at
  FROM institution.notification n
  -- Each of the three kinds keys its record as kind, colon, one UUID (notification_check).
  CROSS JOIN LATERAL (
    SELECT CASE WHEN n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested')
                THEN substring(n.event_key FROM length(n.kind) + 2)::uuid END AS id
  ) key
  CROSS JOIN LATERAL (
    SELECT s.student_id
      FROM app.submission_work_of(CASE WHEN n.kind = 'submission_received' THEN key.id END) s
     WHERE n.kind = 'submission_received'
       AND s.scope_id = n.institution_id AND s.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, n.target_id) = 'teacher'
       AND institution.actor_student_work(n.target_id, s.student_id)
    UNION ALL
    SELECT v.owner_id
      FROM collaboration.revision_send v
     WHERE n.kind = 'revision_sent'
       AND v.id = key.id
       AND v.institution_id = n.institution_id AND v.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, n.target_id) = 'teacher'
       AND institution.actor_student_work(n.target_id, v.owner_id)
    UNION ALL
    SELECT q.student_id
      FROM institution.mentorship_request q
     WHERE n.kind = 'mentorship_requested'
       AND q.id = n.target_id AND q.institution_id = n.institution_id
       AND q.teacher_id = n.recipient_id AND q.withdrawn_at IS NULL
       AND institution.actor_has_role('teacher')
  ) r
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested')
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261226210000, one of whose functions this one replaces.
DO $$
BEGIN
  RAISE EXCEPTION 'ARH-S8b (20261227300000) does not go down; recreate the local database';
END
$$;
