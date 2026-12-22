-- migrate:up
-- ARH-D4 (plan ARHITEKTURA-ULOGA; decision of the owner, 21. 12. 2026.): an
-- administrator hands a course over to any teacher of the institution, not only
-- to one already on the course team, and the new holder at once reaches the
-- works already started on it. This is the explicit transfer that
-- 20261113090000 left open (M2.7-P04c).
--
--   course_member.handover_id     the handover that made this membership the
--       holder's. Written only by hand_over_course; the foreign key binds it to
--       a handover of the same course to the same person. The access comes from
--       that relation (Constitution C-23) and ends with the membership.
--   actor_course_work, work_teachers   a membership with a handover is not
--       narrowed by member_from. Every other later member of the team is, as
--       before. The five places of 20261113090000 and the later ones all read
--       the boundary through actor_course_work; work_teachers has its own copy.
--       A teacher's own earlier work as a student is closed to them there too.
--   actor_group_work   the team's shared document is closed through a group too.
--   work_language, set_work_language   get the boundary, as 20261113090000
--       announced for P04c.
--   assign_group_teacher, assign_group_student   check the caller again after the
--       course's group lock.
--   hand_over_course   takes the holder the caller was shown and refuses
--       another one (ZD409); names any teacher in force of the institution;
--       tells the previous and the new holder as well as the open students,
--       with the existing kind course_handover. O8 stays: the previous holder's
--       membership, group teaching and assistant place end in the same
--       transaction. The two
--       argument form is dropped: no route called it.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Only for the foreign key below; id alone is already unique.
ALTER TABLE audit.course_handover
  -- squawk-ignore constraint-missing-not-valid, disallowed-unique-constraint
  ADD CONSTRAINT course_handover_binding_key UNIQUE (id, course_id, institution_id, to_holder_id);

ALTER TABLE institution.course_member ADD COLUMN handover_id uuid;
ALTER TABLE institution.course_member
  ADD CONSTRAINT course_member_handover_check CHECK (handover_id IS NULL OR role = 'teacher') NOT VALID,
  ADD CONSTRAINT course_member_handover_fkey FOREIGN KEY (handover_id, course_id, institution_id, user_id)
    REFERENCES audit.course_handover (id, course_id, institution_id, to_holder_id) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.course_member VALIDATE CONSTRAINT course_member_handover_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.course_member VALIDATE CONSTRAINT course_member_handover_fkey;

-- As 20261113090000, but a membership that names its handover is not narrowed by
-- its start, and no teacher of the course is ever the teacher of their own work:
-- one they wrote as a student of the course before, alone or in the team whose
-- shared document it is, whether they are in that team now or were once. A handover may name such a person; their own work then
-- stays without them.
CREATE OR REPLACE FUNCTION institution.actor_course_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN institution.assignment s ON s.id = p_assignment_id AND s.institution_id = a.institution_id
      JOIN institution.course_member m ON m.course_id = s.course_id AND m.institution_id = s.institution_id
       AND m.user_id = a.user_id AND m.role = 'teacher' AND m.member_to IS NULL
     WHERE p_student_id = a.user_id
        OR EXISTS (SELECT 1 FROM institution.work_team_member_event e
                    WHERE e.assignment_id = s.id AND e.student_id = a.user_id
                      AND e.team_id = app.team_document_team(s.id, p_student_id))
        OR (m.handover_id IS NULL
            AND coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id) < m.member_from, false))
  )
$$;

-- As 20261104100000, with the same rule for the shared document of a team on the
-- way through a seminar group.
CREATE OR REPLACE FUNCTION institution.actor_group_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN institution.assignment s ON s.id = p_assignment_id AND s.institution_id = a.institution_id
      JOIN institution.seminar_group_teacher t ON t.user_id = a.user_id AND t.institution_id = a.institution_id
       AND t.course_id = s.course_id AND t.valid_to IS NULL
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.user_id = p_student_id AND g.valid_to IS NULL
     WHERE institution.actor_group_student(s.course_id, p_student_id)
       AND NOT coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id)
                          < greatest(g.valid_from, t.valid_from), false)
       AND NOT EXISTS (SELECT 1 FROM institution.work_team_member_event e
                        WHERE e.assignment_id = s.id AND e.student_id = a.user_id
                          AND e.team_id = app.team_document_team(s.id, p_student_id))
  )
$$;

-- As 20261223600000, with the same exception, and nobody is told as a teacher of
-- the shared document of a team they are or were in.
CREATE OR REPLACE FUNCTION institution.work_teachers(p_assignment_id uuid, p_student_id uuid, p_except uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT t.user_id
  FROM institution.assignment s
  CROSS JOIN LATERAL (
    SELECT m.user_id FROM institution.course_member m
     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
       AND m.role = 'teacher' AND m.member_to IS NULL
       AND (m.handover_id IS NOT NULL
            OR NOT coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id) < m.member_from, false))
    UNION ALL
    SELECT ms.mentor_id FROM institution.mentorship ms
     WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id AND ms.ended_at IS NULL
    UNION ALL
    SELECT x.substitute_id FROM institution.mentor_substitution x
     WHERE x.mentorship_id = s.mentorship_id AND x.institution_id = s.institution_id
       AND institution.live_substitute(x.mentorship_id, x.substitute_id)
  ) t
  WHERE s.id = p_assignment_id
    AND t.user_id IS DISTINCT FROM p_except
    AND t.user_id <> p_student_id
    AND NOT EXISTS (SELECT 1 FROM institution.work_team_member_event e
                     WHERE e.assignment_id = s.id AND e.student_id = t.user_id
                       AND e.team_id = app.team_document_team(s.id, p_student_id))
    AND institution.work_relation(t.user_id, s.id) = 'teacher'
$$;

-- As 20261108120000, with the boundary of the work on the teacher branch.
CREATE OR REPLACE FUNCTION institution.work_language(p_assignment_id uuid, p_student_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_role text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  v_role := institution.actor_assignment_role(p_assignment_id);
  IF v_user IS NULL OR p_student_id IS NULL
     OR NOT coalesce((v_role = 'student' AND p_student_id = v_user)
                     OR (v_role = 'teacher'
                         AND institution.work_relation(p_student_id, p_assignment_id) = 'student'
                         AND (institution.actor_course_work(p_assignment_id, p_student_id)
                              OR institution.actor_group_work(p_assignment_id, p_student_id))), false) THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT coalesce(o.work_language, v.work_language)
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
      LEFT JOIN institution.work_language_override o
        ON o.assignment_id = a.id AND o.student_id = p_student_id AND o.institution_id = a.institution_id
     WHERE a.id = p_assignment_id AND a.institution_id = v_institution);
END
$$;

-- As 20261108120000, with the same boundary.
CREATE OR REPLACE FUNCTION institution.set_work_language(p_assignment_id uuid, p_student_id uuid, p_work_language text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher'
     OR institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student'
     OR NOT (institution.actor_course_work(p_assignment_id, p_student_id)
             OR institution.actor_group_work(p_assignment_id, p_student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_language IS NOT NULL AND NOT institution.is_work_language(p_work_language) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A submission request waits here, or this call waits for it, then sees it.
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  -- Again on the rows as they are now, as in set_assignment_work_language,
  -- the teacher first, then the student: two statements fix the lock order.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.lock_assignment_student(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF app.work_submission_requested(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_work_language IS NULL THEN
    DELETE FROM institution.work_language_override o
     WHERE o.assignment_id = p_assignment_id AND o.student_id = p_student_id;
  ELSE
    INSERT INTO institution.work_language_override (institution_id, assignment_id, student_id, work_language, set_by)
    VALUES (actor.institution_id, p_assignment_id, p_student_id, p_work_language, actor.user_id)
    ON CONFLICT (assignment_id, student_id) DO UPDATE
      SET work_language = EXCLUDED.work_language, set_by = EXCLUDED.set_by, set_at = statement_timestamp();
  END IF;
  RETURN institution.work_language(p_assignment_id, p_student_id);
END
$$;

-- As 20261119170000, asking who the caller is once more after the course's group
-- lock (as lock_teaching_team does): the answer is that of the committed state.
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

-- As 20261104100000, with the same second check.
CREATE OR REPLACE FUNCTION institution.assign_group_student(p_group_id uuid, p_student_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_last timestamptz;
  v_from timestamptz;
BEGIN
  SELECT g.course_id INTO v_course FROM institution.seminar_group g WHERE g.id = p_group_id;
  SELECT * INTO actor FROM institution.require_course_teacher(v_course);
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || v_course, 0));
  -- Again as it is now: a handover holds this lock until it commits.
  SELECT * INTO actor FROM institution.require_course_teacher(v_course);
  PERFORM 1 FROM institution.seminar_group g WHERE g.id = p_group_id FOR NO KEY UPDATE;
  PERFORM 1 FROM institution.course_member m
   WHERE m.course_id = v_course AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_last := collaboration.works_started_last(
              actor.institution_id,
              ARRAY(SELECT s.id FROM institution.assignment s
                     WHERE s.course_id = v_course AND s.institution_id = actor.institution_id),
              ARRAY[p_student_id]);
  v_from := CASE WHEN v_last > now() THEN v_last + interval '1 microsecond' ELSE now() END;
  INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_group_id, v_course, actor.institution_id, p_student_id, actor.user_id, v_from)
  ON CONFLICT (course_id, user_id) WHERE valid_to IS NULL DO NOTHING;
  IF NOT FOUND AND NOT EXISTS (
       SELECT 1 FROM institution.seminar_group_member s
       WHERE s.group_id = p_group_id AND s.user_id = p_student_id AND s.valid_to IS NULL
     ) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- As 20261226370000, with the changes named at the top.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.hand_over_course(uuid, uuid);
CREATE FUNCTION institution.hand_over_course(
  p_course_id uuid, p_holder_id uuid, p_expected_holder_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from uuid;
  v_ended timestamptz;
  v_member uuid;
  v_member_role text;
  v_handover uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, taken before the
  -- course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND OR p_holder_id IS NOT DISTINCT FROM actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Two handovers, or a handover and a first naming, of the same course wait
  -- for each other here; course_holder_open_idx is the last barrier.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The caller names the holder it was shown (NULL: none). Another one now means
  -- the page is stale: refused before the new holder is looked at, so a second
  -- handover never follows from an old screen.
  SELECT h.user_id INTO v_from FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
  IF v_from IS DISTINCT FROM p_expected_holder_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The new holder is any teacher in force of the actor's institution, on the
  -- course team or not. The role row stays FOR SHARE until the end, taken after
  -- the course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  -- revoke_teacher_role locks only that row, so the order cannot deadlock. A
  -- person of another institution, an unknown one, one without a role in force
  -- and an open student of the course get the same answer.
  IF institution.lock_teacher_role(p_holder_id) IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT m.id, m.role INTO v_member, v_member_role FROM institution.course_member m
   WHERE m.course_id = p_course_id AND m.user_id = p_holder_id AND m.member_to IS NULL
   FOR NO KEY UPDATE;
  IF v_member_role = 'student' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_from = p_holder_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL
  RETURNING h.valid_to INTO v_ended;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_course_id, actor.institution_id, p_holder_id, actor.user_id, greatest(now(), v_ended));
  INSERT INTO audit.course_handover (institution_id, course_id, from_holder_id, to_holder_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, v_from, p_holder_id, actor.user_id, now())
  RETURNING id INTO v_handover;
  -- The one place that writes handover_id: the new holder's open membership,
  -- theirs already or opened here, names this handover and so reaches the works
  -- of the course started before it. An enrolment as a student that committed
  -- after the read above is the open membership then, and refuses the handover.
  IF v_member IS NOT NULL THEN
    UPDATE institution.course_member m SET handover_id = v_handover WHERE m.id = v_member;
  ELSE
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from, handover_id)
    VALUES (p_course_id, actor.institution_id, p_holder_id, 'teacher', greatest(now(), v_ended), v_handover)
    ON CONFLICT (course_id, user_id) WHERE member_to IS NULL DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  END IF;
  -- O8 (ARHITEKTURA-ULOGA): the previous holder leaves the course in the same
  -- transaction. Their open teacher membership, their open group teaching and
  -- their place as an assistant end; audit.course_handover above keeps who, to
  -- whom and when. Mentorships and work grants are not written, but a grant the
  -- previous holder gave on a work of the course ends with the membership it was
  -- given from (institution.grant_can). The group lock is the
  -- one the group routines take, after the course row, as they do.
  IF v_from IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || p_course_id, 0));
    UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
     WHERE t.course_id = p_course_id AND t.user_id = v_from AND t.valid_to IS NULL;
    UPDATE institution.course_assistant x SET revoked_at = now()
     WHERE x.course_id = p_course_id AND x.user_id = v_from AND x.revoked_at IS NULL;
    UPDATE institution.course_member m SET member_to = greatest(now(), m.member_from)
     WHERE m.course_id = p_course_id AND m.user_id = v_from AND m.role = 'teacher' AND m.member_to IS NULL;
  END IF;
  -- The open students, the new holder and the previous one: the course only, no name.
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT actor.institution_id, r.user_id, 'course_handover', 'course_handover:' || v_handover::text, p_course_id
  FROM (
    SELECT m.user_id FROM institution.course_member m
     WHERE m.course_id = p_course_id AND m.role = 'student' AND m.member_to IS NULL
    UNION
    SELECT t.user_id FROM unnest(ARRAY[p_holder_id, v_from]) AS t (user_id) WHERE t.user_id IS NOT NULL
  ) r
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_handover;
END
$$;
REVOKE ALL ON FUNCTION institution.hand_over_course(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.hand_over_course(uuid, uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The bodies of
-- 20261226370000, 20261108120000, 20261223600000, 20261113090000,
-- 20261119170000 and 20261104100000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.hand_over_course(uuid, uuid, uuid);
CREATE FUNCTION institution.hand_over_course(p_course_id uuid, p_holder_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_from uuid;
  v_ended timestamptz;
  v_handover uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, taken before the
  -- course: a revocation waits for this transaction, and one that committed
  -- first, even while this call waited for the row, leaves no row to find.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND OR p_holder_id IS NOT DISTINCT FROM actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Two handovers, or a handover and a first naming, of the same course wait
  -- for each other here; course_holder_open_idx is the last barrier.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The new holder's teacher role row FOR SHARE until the end, taken after
  -- the course (the course is already known to be in the actor's institution):
  -- a revocation waits for this transaction, and one that committed first,
  -- even while this call waited for the row, leaves no row to find.
  -- revoke_teacher_role locks only that row, so the order cannot deadlock.
  IF institution.lock_teacher_role(p_holder_id) IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.course_member m
       WHERE m.course_id = p_course_id AND m.user_id = p_holder_id AND m.role = 'teacher' AND m.member_to IS NULL
     ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT h.user_id INTO v_from FROM institution.course_holder h
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
  IF v_from = p_holder_id THEN
    RETURN NULL;
  END IF;
  UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
   WHERE h.course_id = p_course_id AND h.valid_to IS NULL
  RETURNING h.valid_to INTO v_ended;
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_course_id, actor.institution_id, p_holder_id, actor.user_id, greatest(now(), v_ended));
  -- O8 (ARHITEKTURA-ULOGA): the previous holder leaves the course in the same
  -- transaction. Their open teacher membership and their open group teaching
  -- end; audit.course_handover below keeps who, to whom and when. Other
  -- relations (mentorship, work grants) are not touched. The group lock is the
  -- one the group routines take, after the course row, as they do.
  IF v_from IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || p_course_id, 0));
    UPDATE institution.seminar_group_teacher t SET valid_to = greatest(now(), t.valid_from)
     WHERE t.course_id = p_course_id AND t.user_id = v_from AND t.valid_to IS NULL;
    UPDATE institution.course_member m SET member_to = greatest(now(), m.member_from)
     WHERE m.course_id = p_course_id AND m.user_id = v_from AND m.role = 'teacher' AND m.member_to IS NULL;
  END IF;
  INSERT INTO audit.course_handover (institution_id, course_id, from_holder_id, to_holder_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, v_from, p_holder_id, actor.user_id, now())
  RETURNING id INTO v_handover;
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT m.institution_id, m.user_id, 'course_handover', 'course_handover:' || v_handover::text, p_course_id
  FROM institution.course_member m
  WHERE m.course_id = p_course_id AND m.role = 'student' AND m.member_to IS NULL
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN v_handover;
END
$$;

CREATE OR REPLACE FUNCTION institution.set_work_language(p_assignment_id uuid, p_student_id uuid, p_work_language text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher'
     OR institution.work_relation(p_student_id, p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_work_language IS NOT NULL AND NOT institution.is_work_language(p_work_language) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A submission request waits here, or this call waits for it, then sees it.
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  -- Again on the rows as they are now, as in set_assignment_work_language,
  -- the teacher first, then the student: two statements fix the lock order.
  IF NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.lock_assignment_student(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF app.work_submission_requested(p_assignment_id, p_student_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_work_language IS NULL THEN
    DELETE FROM institution.work_language_override o
     WHERE o.assignment_id = p_assignment_id AND o.student_id = p_student_id;
  ELSE
    INSERT INTO institution.work_language_override (institution_id, assignment_id, student_id, work_language, set_by)
    VALUES (actor.institution_id, p_assignment_id, p_student_id, p_work_language, actor.user_id)
    ON CONFLICT (assignment_id, student_id) DO UPDATE
      SET work_language = EXCLUDED.work_language, set_by = EXCLUDED.set_by, set_at = statement_timestamp();
  END IF;
  RETURN institution.work_language(p_assignment_id, p_student_id);
END
$$;

CREATE OR REPLACE FUNCTION institution.work_language(p_assignment_id uuid, p_student_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_role text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  v_role := institution.actor_assignment_role(p_assignment_id);
  IF v_user IS NULL OR p_student_id IS NULL
     OR NOT coalesce((v_role = 'student' AND p_student_id = v_user)
                     OR (v_role = 'teacher'
                         AND institution.work_relation(p_student_id, p_assignment_id) = 'student'), false) THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT coalesce(o.work_language, v.work_language)
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
      LEFT JOIN institution.work_language_override o
        ON o.assignment_id = a.id AND o.student_id = p_student_id AND o.institution_id = a.institution_id
     WHERE a.id = p_assignment_id AND a.institution_id = v_institution);
END
$$;

CREATE OR REPLACE FUNCTION institution.work_teachers(p_assignment_id uuid, p_student_id uuid, p_except uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT t.user_id
  FROM institution.assignment s
  CROSS JOIN LATERAL (
    SELECT m.user_id FROM institution.course_member m
     WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
       AND m.role = 'teacher' AND m.member_to IS NULL
       AND NOT coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id) < m.member_from, false)
    UNION ALL
    SELECT ms.mentor_id FROM institution.mentorship ms
     WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id AND ms.ended_at IS NULL
    UNION ALL
    SELECT x.substitute_id FROM institution.mentor_substitution x
     WHERE x.mentorship_id = s.mentorship_id AND x.institution_id = s.institution_id
       AND institution.live_substitute(x.mentorship_id, x.substitute_id)
  ) t
  WHERE s.id = p_assignment_id
    AND t.user_id IS DISTINCT FROM p_except
    AND t.user_id <> p_student_id
    AND institution.work_relation(t.user_id, s.id) = 'teacher'
$$;

CREATE OR REPLACE FUNCTION institution.actor_course_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN institution.assignment s ON s.id = p_assignment_id AND s.institution_id = a.institution_id
      JOIN institution.course_member m ON m.course_id = s.course_id AND m.institution_id = s.institution_id
       AND m.user_id = a.user_id AND m.role = 'teacher' AND m.member_to IS NULL
     WHERE coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id) < m.member_from, false)
  )
$$;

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
  PERFORM 1 FROM institution.seminar_group g WHERE g.id = p_group_id FOR NO KEY UPDATE;
  PERFORM 1
     FROM (SELECT m.id
             FROM institution.course_member m
             JOIN institution.seminar_group_member s ON s.course_id = m.course_id AND s.user_id = m.user_id
            WHERE s.group_id = p_group_id AND s.valid_to IS NULL
              AND m.course_id = v_course AND m.role = 'student' AND m.member_to IS NULL
            ORDER BY m.id
              FOR UPDATE OF m) l;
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

CREATE OR REPLACE FUNCTION institution.assign_group_student(p_group_id uuid, p_student_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_last timestamptz;
  v_from timestamptz;
BEGIN
  SELECT g.course_id INTO v_course FROM institution.seminar_group g WHERE g.id = p_group_id;
  SELECT * INTO actor FROM institution.require_course_teacher(v_course);
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.seminar_group:' || v_course, 0));
  PERFORM 1 FROM institution.seminar_group g WHERE g.id = p_group_id FOR NO KEY UPDATE;
  PERFORM 1 FROM institution.course_member m
   WHERE m.course_id = v_course AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_last := collaboration.works_started_last(
              actor.institution_id,
              ARRAY(SELECT s.id FROM institution.assignment s
                     WHERE s.course_id = v_course AND s.institution_id = actor.institution_id),
              ARRAY[p_student_id]);
  v_from := CASE WHEN v_last > now() THEN v_last + interval '1 microsecond' ELSE now() END;
  INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
  VALUES (p_group_id, v_course, actor.institution_id, p_student_id, actor.user_id, v_from)
  ON CONFLICT (course_id, user_id) WHERE valid_to IS NULL DO NOTHING;
  IF NOT FOUND AND NOT EXISTS (
       SELECT 1 FROM institution.seminar_group_member s
       WHERE s.group_id = p_group_id AND s.user_id = p_student_id AND s.valid_to IS NULL
     ) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION institution.actor_group_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN institution.assignment s ON s.id = p_assignment_id AND s.institution_id = a.institution_id
      JOIN institution.seminar_group_teacher t ON t.user_id = a.user_id AND t.institution_id = a.institution_id
       AND t.course_id = s.course_id AND t.valid_to IS NULL
      JOIN institution.seminar_group_member g ON g.group_id = t.group_id AND g.institution_id = t.institution_id
       AND g.user_id = p_student_id AND g.valid_to IS NULL
     WHERE institution.actor_group_student(s.course_id, p_student_id)
       AND NOT coalesce(collaboration.work_started_at(s.institution_id, s.id, p_student_id)
                          < greatest(g.valid_from, t.valid_from), false)
  )
$$;

ALTER TABLE institution.course_member DROP CONSTRAINT course_member_handover_fkey;
ALTER TABLE institution.course_member DROP CONSTRAINT course_member_handover_check;
ALTER TABLE institution.course_member DROP COLUMN handover_id;
ALTER TABLE audit.course_handover DROP CONSTRAINT course_handover_binding_key;
REVOKE ALL ON FUNCTION institution.hand_over_course(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.hand_over_course(uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit FROM ductus_identity;
