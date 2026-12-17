-- migrate:up
-- NF-A-MENTOR-ZAMJENA-SRV nf-a-mentor-zamjena-srv (Ductus#2071; orchestrator 6 Dec 2026 after
-- Daniel's „napravi apsolutno sve”): a mentor's temporary substitute (sick leave, absence). The
-- mentor of an open mentorship proposes another confirmed teacher of the institution for a period;
-- an administrator of the institution confirms or declines; while the period runs the substitute
-- holds the mentor's rights on that work, and when it ends the rights end by themselves (every
-- check reads the statement time, no job and no change of a row). The mentor keeps the own rights.
--
--   institution.mentor_substitution            one row per proposal: the mentorship, the mentor who
--                                              proposed, the substitute, the period [starts_at,
--                                              ends_at), the administrator's decision, an early end
--   institution.live_substitute                whether a person is, now, the confirmed substitute of
--                                              a mentorship (internal)
--   institution.actor_substitute_mentorship_ids  the session's live substitutions (mentorship_read)
--   app.propose_mentor_substitute              the mentor proposes
--   app.decide_mentor_substitution             the administrator confirms or declines; the student
--                                              is told on a confirmation (kind mentor_substitute)
--   app.end_mentor_substitution                the mentor or an administrator ends it early
--   app.mentor_substitutions                   the caller's list: as mentor, substitute, student or
--                                              administrator
--   institution.list_mentor_substitute_notifications  the student's notices of the new kind
--
-- The mentor's rights on the work are decided in a few places only, and each takes the live
-- substitute beside the mentor: institution.can (read, comment, the teacher's actions on the work),
-- institution.actor_mentorship_role (so actor_assignment_role and every policy built on it),
-- institution.actor_assignment_ids, institution.work_relation, institution.lock_assignment_teacher,
-- institution.work_teachers and the policy mentorship_read. Each is replaced below with its body
-- unchanged but for that one condition.
--
-- What the substitute never gets (§5 rule 5, D-130): the mentor's private records. Every one of
-- them is keyed by its author and read only by that author: institution.mentor_note (its policy asks
-- mentor_note.mentor_id to be the reader; below, a live substitute also reads the own notes),
-- collaboration.teacher_note, the comment templates, the working style. Author stays the key of
-- each, so the substitute reads none of the mentor's notes and the mentor still reads them. Nor does the substitute act as the
-- mentor where the mentorship itself is the subject: a request, an opening, a transfer, a grant of
-- access to a third person (grant_can keeps the mentor as the only granter) and the mentor's own
-- lists stay the mentor's.
--
-- The student sees who and from when: a notice on the confirmation (identifiers and the
-- substitute's name only, D1; a failed notice never fails the decision, C-42), the list of the
-- caller's substitutions, and every opening of the work by the substitute in the access log, which
-- names the reader as for any teacher (§5 rule 17).
--
-- Who may (the role from the session, never an argument): the mentor of the open mentorship with
-- the confirmed teacher role proposes; another person's mentorship reads as not there (ZD404). The
-- substitute is a teacher confirmed in the same institution and not revoked (ZD404 otherwise); the
-- mentor themself and the student are ZD422. Only a confirmed, unrevoked administrator decides
-- (ZD403); never about a proposal in which they are the mentor or the substitute (ZD422). The
-- period is finite, starts before it ends, ends in the future, is at most 366 days long and starts
-- within 366 days (ZD422). Another open proposal or confirmed substitution of the same mentorship
-- overlapping the period is ZD409, as is a decision on a proposal that is no longer pending.
--
-- The administrator and the operator read no content of a work (§3): the administrator's rows name
-- the mentorship, its kind, the two teachers and the period, never the student, a text, a grade or a
-- measure of the writing (§5 rules 1-4). No reason for the absence is asked or kept: an absence for
-- health is a special category of personal data.
--
-- Contract: mentor_substitute is not added to notifications.list.get nor to the muted kinds of the
-- contract (a wider response enum breaks clients), as mentor_changed: clients read it from
-- mentorship.substitute-notices.list.get and mark it with notifications.read.post.
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD404 not there, ZD409 conflict,
-- ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.mentor_substitution (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  mentorship_id uuid NOT NULL,
  mentor_id uuid NOT NULL,
  substitute_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decision text CHECK (decision IN ('confirmed', 'declined')),
  decided_at timestamptz,
  decided_by uuid,
  ended_at timestamptz,
  ended_by uuid,
  UNIQUE (id, institution_id),
  CONSTRAINT mentor_substitution_finite CHECK (isfinite(starts_at) AND isfinite(ends_at)),
  CONSTRAINT mentor_substitution_period
    CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '366 days'),
  CONSTRAINT mentor_substitution_people CHECK (substitute_id <> mentor_id),
  CONSTRAINT mentor_substitution_decided
    CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decision IS NULL) = (decided_by IS NULL)),
  CONSTRAINT mentor_substitution_decider CHECK (decided_by <> substitute_id AND decided_by <> mentor_id),
  -- ended_by is null only when the mentorship itself closed it (another mentor or its end) with no
  -- person in the session; see institution.close_mentor_substitutions.
  CONSTRAINT mentor_substitution_ended CHECK (ended_by IS NULL OR ended_at IS NOT NULL),
  FOREIGN KEY (mentorship_id, institution_id) REFERENCES institution.mentorship (id, institution_id),
  FOREIGN KEY (mentor_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (substitute_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (decided_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (ended_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX mentor_substitution_mentorship_idx ON institution.mentor_substitution (mentorship_id, institution_id);
CREATE INDEX mentor_substitution_institution_idx ON institution.mentor_substitution (institution_id, proposed_at);
CREATE INDEX mentor_substitution_mentor_idx ON institution.mentor_substitution (mentor_id, institution_id);
CREATE INDEX mentor_substitution_substitute_idx ON institution.mentor_substitution (substitute_id, institution_id);
CREATE INDEX mentor_substitution_decided_by_idx
  ON institution.mentor_substitution (decided_by, institution_id) WHERE decided_by IS NOT NULL;
CREATE INDEX mentor_substitution_ended_by_idx
  ON institution.mentor_substitution (ended_by, institution_id) WHERE ended_by IS NOT NULL;

ALTER TABLE institution.mentor_substitution ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.mentor_substitution FORCE ROW LEVEL SECURITY;
CREATE POLICY mentor_substitution_owner ON institution.mentor_substitution TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.mentor_substitution FROM PUBLIC, ductus_app;

-- A proposal changes only by its one decision and its one early end, for the owner too; it is never
-- deleted. Everything else of the row is fixed from its insert.
CREATE FUNCTION institution.refuse_mentor_substitution_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE'
     OR (NEW.id, NEW.institution_id, NEW.mentorship_id, NEW.mentor_id, NEW.substitute_id, NEW.starts_at,
         NEW.ends_at, NEW.proposed_at)
        IS DISTINCT FROM
        (OLD.id, OLD.institution_id, OLD.mentorship_id, OLD.mentor_id, OLD.substitute_id, OLD.starts_at,
         OLD.ends_at, OLD.proposed_at)
     OR (OLD.decision IS NOT NULL
         AND (NEW.decision, NEW.decided_at, NEW.decided_by) IS DISTINCT FROM (OLD.decision, OLD.decided_at, OLD.decided_by))
     OR (OLD.ended_at IS NOT NULL
         AND (NEW.ended_at, NEW.ended_by) IS DISTINCT FROM (OLD.ended_at, OLD.ended_by)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.refuse_mentor_substitution_change() FROM PUBLIC;
CREATE TRIGGER mentor_substitution_fixed BEFORE UPDATE OR DELETE ON institution.mentor_substitution
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_mentor_substitution_change();
CREATE TRIGGER mentor_substitution_no_truncate BEFORE TRUNCATE ON institution.mentor_substitution
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_thesis_record_change();

-- A change of the mentorship's mentor (a transfer) or its end closes every open substitution of it
-- for good: ended now, by the person of the session if there is one. So a mentorship moved away and
-- back never brings an old substitute back (Codex on #1623). Rows the trigger cannot see do not
-- exist: every change of a mentorship row runs it.
CREATE FUNCTION institution.close_mentor_substitutions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE institution.mentor_substitution s
     SET ended_at = statement_timestamp(),
         ended_by = (SELECT a.user_id FROM app.current_actor() a WHERE a.institution_id = NEW.institution_id)
   WHERE s.mentorship_id = NEW.id AND s.institution_id = NEW.institution_id
     AND s.ended_at IS NULL AND s.decision IS DISTINCT FROM 'declined';
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION institution.close_mentor_substitutions() FROM PUBLIC;
CREATE TRIGGER mentorship_closes_substitutions AFTER UPDATE OF mentor_id, ended_at ON institution.mentorship
  FOR EACH ROW
  WHEN (OLD.mentor_id IS DISTINCT FROM NEW.mentor_id OR (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL))
  EXECUTE FUNCTION institution.close_mentor_substitutions();

-- Whether p_user_id is, at the statement time, the confirmed and not ended substitute of the open
-- mentorship p_mentorship_id whose mentor is still the one who proposed. A transfer of the
-- mentorship (another mentor) or its end closes the substitution with it. The teacher role is each
-- caller's own check, as for the mentor. Internal.
CREATE FUNCTION institution.live_substitute(p_mentorship_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM institution.mentor_substitution s
      JOIN institution.mentorship m ON m.id = s.mentorship_id AND m.institution_id = s.institution_id
     WHERE s.mentorship_id = p_mentorship_id AND s.substitute_id = p_user_id
       AND s.decision = 'confirmed' AND s.ended_at IS NULL
       AND s.starts_at <= statement_timestamp() AND statement_timestamp() < s.ends_at
       AND m.ended_at IS NULL AND m.mentor_id = s.mentor_id)
$$;
REVOKE ALL ON FUNCTION institution.live_substitute(uuid, uuid) FROM PUBLIC;

-- The mentorships of the session's institution the session's user is now the live substitute of.
-- For policies, as an init plan: (SELECT institution.actor_substitute_mentorship_ids()).
CREATE FUNCTION institution.actor_substitute_mentorship_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(s.mentorship_id), '{}')
    FROM app.current_actor() a
    JOIN institution.mentor_substitution s ON s.institution_id = a.institution_id AND s.substitute_id = a.user_id
   WHERE institution.live_substitute(s.mentorship_id, a.user_id)
$$;
REVOKE ALL ON FUNCTION institution.actor_substitute_mentorship_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.actor_substitute_mentorship_ids() TO ductus_app;

-- The state of a proposal at the statement time. Internal.
CREATE FUNCTION institution.mentor_substitution_status(
  p_decision text, p_ended_at timestamptz, p_starts_at timestamptz, p_ends_at timestamptz, p_still_mentor boolean
) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_decision = 'declined' THEN 'declined'
           WHEN p_ended_at IS NOT NULL OR NOT p_still_mentor THEN 'ended'
           WHEN statement_timestamp() >= p_ends_at THEN 'expired'
           WHEN p_decision IS NULL THEN 'pending'
           WHEN statement_timestamp() < p_starts_at THEN 'scheduled'
           ELSE 'active'
         END
$$;
REVOKE ALL ON FUNCTION institution.mentor_substitution_status(text, timestamptz, timestamptz, timestamptz, boolean)
  FROM PUBLIC;

-- ----------------------------------------------------------------------------------------------
-- The places that decide a mentor's rights on a work, each with the live substitute beside the
-- mentor. Bodies as their last migration but for that condition.

-- As 20261028100000.
CREATE OR REPLACE FUNCTION institution.actor_mentorship_role(p_mentorship_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
           WHEN (m.mentor_id = a.user_id OR institution.live_substitute(m.id, a.user_id))
                AND institution.actor_has_role('teacher') THEN 'teacher'
           WHEN m.student_id = a.user_id THEN 'student'
         END
  FROM app.current_actor() a
  JOIN institution.mentorship m ON m.institution_id = a.institution_id
  WHERE m.id = p_mentorship_id AND m.ended_at IS NULL
$$;

-- As 20261108140000.
CREATE OR REPLACE FUNCTION institution.actor_assignment_ids(p_roles text[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(x.id), '{}')
  FROM (
    SELECT a.id
    FROM institution.assignment a
    WHERE a.course_id = ANY ((SELECT institution.actor_course_ids(p_roles))::uuid[])
    UNION ALL
    SELECT a.id
    FROM app.current_actor() c
    JOIN institution.mentorship m ON m.institution_id = c.institution_id AND m.ended_at IS NULL
    JOIN institution.assignment a ON a.mentorship_id = m.id
    WHERE CASE WHEN (m.mentor_id = c.user_id OR institution.live_substitute(m.id, c.user_id))
                    AND (SELECT institution.actor_has_role('teacher')) THEN 'teacher'
               WHEN m.student_id = c.user_id THEN 'student' END = ANY (p_roles)
  ) x
$$;

-- As 20261103010000.
CREATE OR REPLACE FUNCTION institution.work_relation(p_user_id uuid, p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN r.relation = 'teacher' AND NOT EXISTS (
             SELECT 1 FROM institution.institution_role ir
             WHERE ir.user_id = p_user_id AND ir.institution_id = r.institution_id
               AND ir.role = 'teacher' AND ir.confirmed_at IS NOT NULL AND ir.revoked_at IS NULL)
             THEN NULL
           ELSE r.relation
         END
  FROM (
    SELECT a.institution_id,
           CASE
             WHEN a.course_id IS NOT NULL THEN (
               SELECT m.role FROM institution.course_member m
               WHERE m.course_id = a.course_id AND m.institution_id = a.institution_id
                 AND m.user_id = p_user_id AND m.member_to IS NULL)
             ELSE (
               SELECT CASE WHEN ms.mentor_id = p_user_id OR institution.live_substitute(ms.id, p_user_id) THEN 'teacher'
                           WHEN ms.student_id = p_user_id THEN 'student' END
               FROM institution.mentorship ms
               WHERE ms.id = a.mentorship_id AND ms.institution_id = a.institution_id
                 AND ms.ended_at IS NULL)
           END AS relation
    FROM institution.assignment a
    WHERE a.id = p_assignment_id
  ) r
$$;

-- As 20261108120000. The substitute's substitution row is held FOR SHARE with the mentorship, so an
-- early end waits for the action in progress.
CREATE OR REPLACE FUNCTION institution.lock_assignment_teacher(p_assignment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment institution.assignment%ROWTYPE;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR institution.lock_teacher_role(v_actor.user_id) IS NULL THEN
    RETURN false;
  END IF;
  SELECT a.* INTO v_assignment FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_assignment.course_id IS NOT NULL THEN
    PERFORM 1 FROM institution.course_member m
     WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
       AND m.user_id = v_actor.user_id AND m.role = 'teacher' AND m.member_to IS NULL
     FOR SHARE;
  ELSE
    PERFORM 1 FROM institution.mentorship s
     WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
       AND s.mentor_id = v_actor.user_id AND s.ended_at IS NULL
     FOR SHARE;
    IF NOT FOUND THEN
      PERFORM 1 FROM institution.mentor_substitution x
        JOIN institution.mentorship s ON s.id = x.mentorship_id AND s.institution_id = x.institution_id
       WHERE x.mentorship_id = v_assignment.mentorship_id AND x.institution_id = v_actor.institution_id
         AND x.substitute_id = v_actor.user_id AND x.decision = 'confirmed' AND x.ended_at IS NULL
         AND x.starts_at <= statement_timestamp() AND statement_timestamp() < x.ends_at
         AND s.ended_at IS NULL AND s.mentor_id = x.mentor_id
       FOR SHARE;
    END IF;
  END IF;
  RETURN FOUND;
END
$$;

-- As 20261219240000: the live substitute reads the rubric of the work as its mentor does, so the
-- rubric the substitute may publish through lock_assignment_teacher is also the one it can read.
CREATE OR REPLACE FUNCTION institution.assignment_rubric_role(p_assignment_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment institution.assignment%ROWTYPE;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT a.* INTO v_assignment FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_assignment.course_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM institution.course_member m
                WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
                  AND m.user_id = v_actor.user_id AND m.role = 'teacher' AND m.member_to IS NULL)
       AND EXISTS (SELECT 1 FROM institution.institution_role r
                    WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
                      AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
      RETURN 'teacher';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.course_member m
                WHERE m.course_id = v_assignment.course_id AND m.institution_id = v_actor.institution_id
                  AND m.user_id = v_actor.user_id AND m.role = 'student' AND m.member_to IS NULL) THEN
      RETURN 'student';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM institution.mentorship s
                WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
                  AND (s.mentor_id = v_actor.user_id OR institution.live_substitute(s.id, v_actor.user_id))
                  AND s.ended_at IS NULL)
       AND EXISTS (SELECT 1 FROM institution.institution_role r
                    WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
                      AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
      RETURN 'teacher';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.mentorship s
                WHERE s.id = v_assignment.mentorship_id AND s.institution_id = v_actor.institution_id
                  AND s.student_id = v_actor.user_id AND s.ended_at IS NULL) THEN
      RETURN 'student';
    END IF;
  END IF;
  RETURN NULL;
END
$$;

-- As 20261220450000: the live substitute is told as a teacher of the work.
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

-- As 20261201100300: a note is read only by its author while that author is the mentor of the
-- open mentorship, or now its live substitute. So a substitute reads the own notes written while
-- substituting (institution.create_mentor_note lets the substitute write, through
-- actor_mentorship_role) and never the mentor's (author is not the reader); the mentor never reads
-- the substitute's (Codex on #1623).
ALTER POLICY mentor_note_read ON institution.mentor_note
  USING (institution_id = (SELECT app.current_institution_id())
         AND mentor_id = (SELECT app.current_user_id())
         AND (SELECT institution.actor_has_role('teacher'))
         AND EXISTS (
           SELECT 1
           FROM institution.mentorship m
           WHERE m.id = mentor_note.mentorship_id
             AND m.institution_id = mentor_note.institution_id
             AND (m.mentor_id = (SELECT app.current_user_id())
                  OR m.id = ANY ((SELECT institution.actor_substitute_mentorship_ids())::uuid[]))
             AND m.ended_at IS NULL));

-- As 20261028100000 (the mentor reads the open mentorships it mentors): the live substitute reads
-- the mentorship too, through an init plan.
ALTER POLICY mentorship_read ON institution.mentorship
  USING (
    institution_id = (SELECT app.current_institution_id())
    AND (student_id = (SELECT app.current_user_id())
         OR ((mentor_id = (SELECT app.current_user_id())
              OR id = ANY ((SELECT institution.actor_substitute_mentorship_ids())::uuid[]))
             AND ended_at IS NULL
             AND (SELECT institution.actor_has_role('teacher'))))
  );

-- As 20261223000000's institution.can (last 20261223380000).
CREATE OR REPLACE FUNCTION institution.can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
  v_confirmed boolean;
  v_relation text;
  v_teacher boolean;
  v_owner boolean;
  v_team uuid;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read', 'comment', 'open_fast_path', 'write', 'propose') THEN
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

  v_confirmed := EXISTS (
    SELECT 1 FROM institution.institution_role r
    WHERE r.user_id = v_user AND r.institution_id = v_institution AND r.role = 'teacher'
      AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
  );

  -- The actor's relation to the assignment of the work: through the course,
  -- or through the mentorship. An assignment has exactly one of the two.
  -- A teacher of the course only for a work not started before her
  -- membership (actor_course_work). Otherwise through a seminar group of it
  -- whose teacher the actor is and whose member the owner is, also when the
  -- actor is a student of the course; never for the actor's own work (as
  -- actor_role). NF-A-MENTOR-ZAMJENA-SRV: the live substitute of the
  -- mentorship is its teacher as the mentor is.
  SELECT CASE
           WHEN a.course_id IS NOT NULL THEN (
             SELECT CASE
                      WHEN m.role = 'teacher'
                           AND institution.actor_course_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN institution.actor_group_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN m.role = 'teacher' THEN NULL
                      ELSE m.role
                    END
             FROM (SELECT) one
             LEFT JOIN institution.course_member m
               ON m.course_id = a.course_id AND m.institution_id = v_institution
              AND m.user_id = v_user AND m.member_to IS NULL)
           ELSE (
             SELECT CASE WHEN ms.mentor_id = v_user OR institution.live_substitute(ms.id, v_user) THEN 'teacher'
                         WHEN ms.student_id = v_user THEN 'student' END
             FROM institution.mentorship ms
             WHERE ms.id = a.mentorship_id AND ms.institution_id = v_institution AND ms.ended_at IS NULL)
         END
  INTO v_relation
  FROM institution.assignment a
  WHERE a.id = v_scope.assignment_id AND a.institution_id = v_institution;

  v_teacher := v_relation IS NOT DISTINCT FROM 'teacher' AND v_confirmed;
  -- NF-S-TIM-DOK-SRV-2: as actor_role, the work of the holder of a team's
  -- shared document belongs to its current members.
  v_team := app.team_document_team(v_scope.assignment_id, v_scope.principal_id);
  v_owner := v_relation IS NOT DISTINCT FROM 'student'
    AND CASE WHEN v_team IS NULL THEN v_scope.principal_id = v_user
             ELSE coalesce(app.shared_document_team_of(v_scope.assignment_id, v_user) = v_team, false) END;

  RETURN CASE p_action
           WHEN 'read' THEN v_teacher OR v_owner
           WHEN 'write' THEN v_owner
           ELSE v_teacher
         END;
END
$$;

-- ----------------------------------------------------------------------------------------------
-- The new kind of notification at the end (as 20261223370000, which added retention_warning).
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message', 'retention_warning', 'mentor_substitute')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement', 'mentor_changed', 'assessment_objection',
               'conversation_message', 'retention_warning', 'mentor_substitute']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- Its list gives the state (mentorship.substitute-notices.list.get).
CREATE OR REPLACE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user
     AND n.kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                    'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                    'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                    'submission_received', 'revision_sent', 'mentorship_requested',
                    'course_announcement', 'mentor_changed', 'assessment_objection',
                    'conversation_message', 'retention_warning', 'mentor_substitute')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- ----------------------------------------------------------------------------------------------
-- The entry points.

-- The mentor proposes p_substitute_id for [p_starts_at, p_ends_at).
CREATE FUNCTION app.propose_mentor_substitute(
  p_mentorship_id uuid, p_substitute_id uuid, p_starts_at timestamptz, p_ends_at timestamptz
) RETURNS TABLE (substitution_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_mentorship institution.mentorship%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_mentorship_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- Another person's mentorship, an ended one and one without the confirmed role read as not there.
  IF institution.lock_teacher_role(v_actor.user_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT m.* INTO v_mentorship FROM institution.mentorship m
   WHERE m.id = p_mentorship_id AND m.institution_id = v_actor.institution_id
     AND m.mentor_id = v_actor.user_id AND m.ended_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_substitute_id IS NULL OR p_starts_at IS NULL OR p_ends_at IS NULL
     OR NOT isfinite(p_starts_at) OR NOT isfinite(p_ends_at)
     OR p_ends_at <= p_starts_at OR p_ends_at - p_starts_at > interval '366 days'
     OR p_ends_at <= statement_timestamp() OR p_starts_at > statement_timestamp() + interval '366 days'
     OR p_substitute_id = v_actor.user_id OR p_substitute_id = v_mentorship.student_id THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Share-locks the substitute's role against a concurrent revocation.
  IF institution.lock_teacher_role(p_substitute_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.mentor_substitution s
              WHERE s.mentorship_id = v_mentorship.id AND s.institution_id = v_actor.institution_id
                AND institution.mentor_substitution_status(s.decision, s.ended_at, s.starts_at, s.ends_at,
                                                           s.mentor_id = v_mentorship.mentor_id)
                    IN ('pending', 'scheduled', 'active')
                AND s.starts_at < p_ends_at AND p_starts_at < s.ends_at) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at)
  VALUES (v_actor.institution_id, v_mentorship.id, v_actor.user_id, p_substitute_id, p_starts_at, p_ends_at)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, 'pending'::text;
END
$$;
REVOKE ALL ON FUNCTION app.propose_mentor_substitute(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_mentor_substitute(uuid, uuid, timestamptz, timestamptz) TO ductus_app;

-- The administrator confirms (p_confirm true) or declines a pending proposal.
CREATE FUNCTION app.decide_mentor_substitution(p_substitution_id uuid, p_confirm boolean)
RETURNS TABLE (substitution_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_row institution.mentor_substitution%ROWTYPE;
  v_mentorship institution.mentorship%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM institution.require_transfer_admin();
  IF p_substitution_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_confirm IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT s.* INTO v_row FROM institution.mentor_substitution s
   WHERE s.id = p_substitution_id AND s.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The mentorship first, then the proposal: the order of propose_mentor_substitute.
  SELECT m.* INTO v_mentorship FROM institution.mentorship m
   WHERE m.id = v_row.mentorship_id AND m.institution_id = v_row.institution_id FOR UPDATE;
  SELECT s.* INTO v_row FROM institution.mentor_substitution s WHERE s.id = v_row.id FOR UPDATE;
  IF v_actor.user_id IN (v_row.mentor_id, v_row.substitute_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.mentor_substitution_status(v_row.decision, v_row.ended_at, v_row.starts_at, v_row.ends_at,
       v_mentorship.ended_at IS NULL AND v_mentorship.mentor_id = v_row.mentor_id) <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF NOT p_confirm THEN
    UPDATE institution.mentor_substitution s
       SET decision = 'declined', decided_at = statement_timestamp(), decided_by = v_actor.user_id
     WHERE s.id = v_row.id;
    RETURN QUERY SELECT v_row.id, 'declined'::text;
    RETURN;
  END IF;

  -- The substitute must still be a confirmed teacher; share-locked against a revocation.
  IF institution.lock_teacher_role(v_row.substitute_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.mentor_substitution s
              WHERE s.mentorship_id = v_row.mentorship_id AND s.institution_id = v_row.institution_id
                AND s.id <> v_row.id AND s.decision = 'confirmed'
                AND institution.mentor_substitution_status(s.decision, s.ended_at, s.starts_at, s.ends_at,
                                                           s.mentor_id = v_mentorship.mentor_id)
                    IN ('scheduled', 'active')
                AND s.starts_at < v_row.ends_at AND v_row.starts_at < s.ends_at) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.mentor_substitution s
     SET decision = 'confirmed', decided_at = statement_timestamp(), decided_by = v_actor.user_id
   WHERE s.id = v_row.id;

  -- The student is told; a failed notice never fails the decision.
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    VALUES (v_row.institution_id, v_mentorship.student_id, 'mentor_substitute',
            'mentor_substitute:' || v_row.id::text, v_mentorship.id)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'mentor_substitute notification not written';
  END;

  RETURN QUERY SELECT v_row.id,
    institution.mentor_substitution_status('confirmed', NULL, v_row.starts_at, v_row.ends_at, true);
END
$$;
REVOKE ALL ON FUNCTION app.decide_mentor_substitution(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_mentor_substitution(uuid, boolean) TO ductus_app;

-- The mentor who proposed (still the mentor, with the confirmed role) or an administrator ends a
-- pending, scheduled or active substitution now. From this statement on the substitute's rights are
-- gone.
CREATE FUNCTION app.end_mentor_substitution(p_substitution_id uuid)
RETURNS TABLE (substitution_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_row institution.mentor_substitution%ROWTYPE;
  v_mentorship institution.mentorship%ROWTYPE;
  v_admin boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_substitution_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  v_admin := institution.actor_has_role('admin');
  SELECT s.* INTO v_row FROM institution.mentor_substitution s
   WHERE s.id = p_substitution_id AND s.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT m.* INTO v_mentorship FROM institution.mentorship m
   WHERE m.id = v_row.mentorship_id AND m.institution_id = v_row.institution_id FOR UPDATE;
  SELECT s.* INTO v_row FROM institution.mentor_substitution s WHERE s.id = v_row.id FOR UPDATE;
  -- Anyone else, the substitute and the student included, finds nothing to end.
  IF NOT v_admin AND NOT (v_row.mentor_id = v_actor.user_id AND v_mentorship.mentor_id = v_actor.user_id
                          AND v_mentorship.ended_at IS NULL AND institution.actor_has_role('teacher')) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF institution.mentor_substitution_status(v_row.decision, v_row.ended_at, v_row.starts_at, v_row.ends_at,
       v_mentorship.ended_at IS NULL AND v_mentorship.mentor_id = v_row.mentor_id)
     NOT IN ('pending', 'scheduled', 'active') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.mentor_substitution s
     SET ended_at = statement_timestamp(), ended_by = v_actor.user_id
   WHERE s.id = v_row.id;
  RETURN QUERY SELECT v_row.id, 'ended'::text;
END
$$;
REVOKE ALL ON FUNCTION app.end_mentor_substitution(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.end_mentor_substitution(uuid) TO ductus_app;

-- The caller's substitutions, newest proposal first, at most 200, one row each with the caller's
-- part in it (the first that holds of mentor, substitute, student, administrator):
--   mentor       every proposal the caller made, with the student
--   substitute   every confirmed one naming the caller, with the student (the work to open)
--   student      every confirmed one of the caller's own mentorships
--   admin        every one of the institution, without the student (§3)
-- Without a session ZD401; anyone else gets no rows.
CREATE FUNCTION app.mentor_substitutions()
RETURNS TABLE (id uuid, part text, mentorship_id uuid, assignment_id uuid, student_id uuid, work_type text,
               mentor_id uuid, mentor_given_name text, mentor_family_name text,
               substitute_id uuid, substitute_given_name text, substitute_family_name text,
               starts_at timestamptz, ends_at timestamptz, status text,
               proposed_at timestamptz, decided_at timestamptz, ended_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_admin boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  v_admin := institution.actor_has_role('admin');
  RETURN QUERY
  SELECT x.id, x.part, x.mentorship_id,
         CASE WHEN x.part = 'admin' THEN NULL ELSE a.id END,
         CASE WHEN x.part = 'admin' THEN NULL ELSE x.student_id END,
         x.work_type, x.mentor_id, mn.given_name, mn.family_name,
         x.substitute_id, sn.given_name, sn.family_name,
         x.starts_at, x.ends_at, x.status, x.proposed_at, x.decided_at, x.ended_at
    FROM (
      SELECT s.*, m.student_id, m.work_type,
             institution.mentor_substitution_status(s.decision, s.ended_at, s.starts_at, s.ends_at,
                                                    m.ended_at IS NULL AND m.mentor_id = s.mentor_id) AS status,
             CASE
               WHEN s.mentor_id = v_actor.user_id THEN 'mentor'
               WHEN s.substitute_id = v_actor.user_id AND s.decision = 'confirmed' THEN 'substitute'
               WHEN m.student_id = v_actor.user_id AND s.decision = 'confirmed' THEN 'student'
               WHEN v_admin THEN 'admin'
             END AS part
        FROM institution.mentor_substitution s
        JOIN institution.mentorship m ON m.id = s.mentorship_id AND m.institution_id = s.institution_id
       WHERE s.institution_id = v_actor.institution_id
    ) x
    LEFT JOIN institution.assignment a ON a.mentorship_id = x.mentorship_id AND a.institution_id = x.institution_id
    LEFT JOIN identity.person_name mn ON mn.user_id = x.mentor_id AND mn.institution_id = x.institution_id
    LEFT JOIN identity.person_name sn ON sn.user_id = x.substitute_id AND sn.institution_id = x.institution_id
   WHERE x.part IS NOT NULL
   ORDER BY x.proposed_at DESC, x.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION app.mentor_substitutions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mentor_substitutions() TO ductus_app;

-- The caller's own notices that a substitute was confirmed for their mentorship, newest first, at
-- most 51: the mentorship, its kind, the substitute's name (null when the institution holds none),
-- the period and its state now. Never the mentor's notes or anything of the work. A cursor that is
-- not the caller's own, or not of this kind, is ZD403.
CREATE FUNCTION institution.list_mentor_substitute_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, work_type text, given_name text, family_name text,
               starts_at timestamptz, ends_at timestamptz, status text,
               created_at timestamptz, read_at timestamptz)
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
      AND n.kind = 'mentor_substitute';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, m.work_type, p.given_name, p.family_name, s.starts_at, s.ends_at,
         institution.mentor_substitution_status(s.decision, s.ended_at, s.starts_at, s.ends_at,
                                                m.ended_at IS NULL AND m.mentor_id = s.mentor_id),
         n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.mentorship m
    ON m.id = n.target_id AND m.institution_id = n.institution_id AND m.student_id = n.recipient_id
  JOIN institution.mentor_substitution s
    ON n.event_key = 'mentor_substitute:' || s.id::text AND s.institution_id = n.institution_id
   AND s.mentorship_id = m.id
  LEFT JOIN identity.person_name p ON p.institution_id = s.institution_id AND p.user_id = s.substitute_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'mentor_substitute'
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_mentor_substitute_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_mentor_substitute_notifications(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223170000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-A-MENTOR-ZAMJENA-SRV (20261223600000) does not go down; recreate the local database';
END
$$;
