-- migrate:up
-- ANON-OCJENJIVANJE-SRV (Daniel 18 Dec 2026, "Može da"): anonymous grading per assignment. While
-- it is on, the teachers of the assignment read its works without the student's name; the course
-- teacher reveals the names once every submitted work has a published grade, and the reveal is
-- recorded with who and when. No AI share, no detector, no ranking: only who sees a name.
--
--   collaboration.anonymous_grading_event   append-only trail of one assignment: enabled,
--                                           disabled, revealed; who and when. The latest event
--                                           is the state; no row reads as off.
--   collaboration.anonymous_grading_state   the state for a teacher of the assignment: off,
--                                           hidden or revealed, the time and the teacher of the
--                                           latest change, and how many submitted works still
--                                           have no published grade.
--   collaboration.set_anonymous_grading     the course teacher turns it on or off, only while no
--                                           work of the assignment is submitted (afterwards a
--                                           name would already have been seen, and turning it
--                                           off would reveal). The same value again records
--                                           nothing; after a reveal it is final.
--   collaboration.reveal_anonymous_grading  the course teacher reveals the names; only while
--                                           hidden and only when every submitted work has a
--                                           published grade (collaboration.work_grade). A
--                                           second reveal is a retry that records nothing.
--   collaboration.anonymous_grading_hides   whether the caller's reads of the assignment leave
--                                           the names out: true only while hidden and only for
--                                           a teacher of the assignment's course or of one of
--                                           its seminar groups; false for anyone else (their
--                                           reads have no rows of it anyway). The server's
--                                           teacher reads call it (overview, roster, fast
--                                           path, works for download, status export, the
--                                           header of one work).
--   collaboration.anonymous_grading_refuse_teams  trigger: no teams while graded anonymously;
--                                           set_anonymous_grading refuses a team assignment.
--   collaboration.anonymous_grading_refuse_peer_review  trigger: no round of peer review while
--                                           graded anonymously; set_anonymous_grading refuses
--                                           an assignment with a round.
--
-- Who may comes from relations only (C-23): the course teacher of a course assignment sets and
-- reveals; a teacher of one of its seminar groups reads the state. A mentorship assignment, a
-- practice assignment, another course's teacher, a student, an administrator, another
-- institution and an unknown assignment are refused the same way (ZD403); ZD401 without a
-- session, ZD422 for a null input, ZD409 for a change the state does not allow.
-- Retention: the trail belongs to the assignment (data class 16 like the grade, Ductus
-- docs/privacy/06-klase-podataka.md) and no assignment or account is ever deleted; D-30 decides
-- its period.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.anonymous_grading_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('enabled', 'disabled', 'revealed')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX anonymous_grading_event_assignment_idx
  ON collaboration.anonymous_grading_event (assignment_id, institution_id, id);
CREATE INDEX anonymous_grading_event_actor_idx
  ON collaboration.anonymous_grading_event (actor_id, institution_id);
-- A reveal happens once per assignment.
CREATE UNIQUE INDEX anonymous_grading_event_one_reveal
  ON collaboration.anonymous_grading_event (assignment_id, institution_id) WHERE kind = 'revealed';
COMMENT ON TABLE collaboration.anonymous_grading_event IS
  'Anonymous grading of an assignment (ANON-OCJENJIVANJE-SRV), append-only: enabled, disabled, revealed; who and when. Data class 16; retention waits for D-30.';
CREATE TRIGGER anonymous_grading_event_append_only
  BEFORE UPDATE OR DELETE ON collaboration.anonymous_grading_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER anonymous_grading_event_no_truncate
  BEFORE TRUNCATE ON collaboration.anonymous_grading_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE collaboration.anonymous_grading_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.anonymous_grading_event FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the table.
CREATE POLICY anonymous_grading_event_owner ON collaboration.anonymous_grading_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.anonymous_grading_event FROM PUBLIC, ductus_app, ductus_auth;

-- The latest event of an assignment, null without one. Not callable by any runtime role.
CREATE FUNCTION collaboration.anonymous_grading_latest(p_assignment_id uuid, p_institution_id uuid)
RETURNS collaboration.anonymous_grading_event
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT e.* FROM collaboration.anonymous_grading_event e
   WHERE e.assignment_id = p_assignment_id AND e.institution_id = p_institution_id
   ORDER BY e.id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_latest(uuid, uuid) FROM PUBLIC;

-- The caller's relation to a graded course assignment: 'course' for its course teacher, 'group'
-- for the open teacher of one of its course's seminar groups, null for anyone else and for an
-- unknown, practice or mentorship assignment. ZD401 without a session. Not callable by any
-- runtime role.
CREATE FUNCTION collaboration.anonymous_grading_relation(p_assignment_id uuid)
RETURNS TABLE (institution_id uuid, course_id uuid, actor_id uuid, relation text)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_course uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT a.course_id INTO v_course FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id
     AND a.course_id IS NOT NULL AND NOT a.is_practice;
  IF v_course IS NULL THEN
    RETURN QUERY SELECT v_actor.institution_id, NULL::uuid, v_actor.user_id, NULL::text;
    RETURN;
  END IF;
  IF institution.actor_course_role(v_course) = 'teacher' THEN
    RETURN QUERY SELECT v_actor.institution_id, v_course, v_actor.user_id, 'course'::text;
    RETURN;
  END IF;
  IF institution.actor_has_role('teacher') AND EXISTS (
       SELECT 1 FROM institution.seminar_group_teacher t
        WHERE t.institution_id = v_actor.institution_id AND t.course_id = v_course
          AND t.user_id = v_actor.user_id AND t.valid_to IS NULL) THEN
    RETURN QUERY SELECT v_actor.institution_id, v_course, v_actor.user_id, 'group'::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT v_actor.institution_id, v_course, v_actor.user_id, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_relation(uuid) FROM PUBLIC;

-- The submitted works of the assignment, as its course teacher reads them, that have no
-- published grade. Not callable by any runtime role.
CREATE FUNCTION collaboration.anonymous_grading_ungraded(p_assignment_id uuid, p_institution_id uuid)
RETURNS integer
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT count(*)::integer
    FROM app.assignment_submissions(p_assignment_id) s
    LEFT JOIN app.assignment_works(p_assignment_id) w ON w.student_id = s.student_id
   WHERE s.submitted
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_grade g
        WHERE g.document_id = w.document_id AND g.institution_id = p_institution_id
          AND g.assignment_id = p_assignment_id AND g.published)
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_ungraded(uuid, uuid) FROM PUBLIC;

-- The state for a teacher of the assignment (course or seminar group).
CREATE FUNCTION collaboration.anonymous_grading_state(p_assignment_id uuid)
RETURNS TABLE (state text, changed_at timestamptz, changed_by uuid, changed_by_name text,
               ungraded integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF p_assignment_id IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_latest := collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id);
  RETURN QUERY
    SELECT CASE v_latest.kind WHEN 'enabled' THEN 'hidden' WHEN 'revealed' THEN 'revealed' ELSE 'off' END,
           v_latest.occurred_at,
           v_latest.actor_id,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n
             WHERE n.user_id = v_latest.actor_id AND n.institution_id = v_rel.institution_id),
           collaboration.anonymous_grading_ungraded(p_assignment_id, v_rel.institution_id);
END
$$;

-- The course teacher turns anonymous grading on or off before any work is submitted. Answers
-- whether an event was recorded.
CREATE FUNCTION collaboration.set_anonymous_grading(p_assignment_id uuid, p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF p_assignment_id IS NULL OR p_enabled IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS DISTINCT FROM 'course' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'anonymous_grading:' || p_assignment_id::text, 0));
  v_latest := collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id);
  IF v_latest.kind = 'revealed' THEN
    RAISE EXCEPTION 'revealed' USING ERRCODE = 'ZD409';
  END IF;
  IF coalesce(v_latest.kind = 'enabled', false) = p_enabled THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM app.assignment_submissions(p_assignment_id) s WHERE s.submitted) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD409';
  END IF;
  -- A team assignment is never graded anonymously: the teacher's list of its teams
  -- (teacher.work-teams.get) names every member and the names may not be null there.
  IF p_enabled AND (institution.work_team_setting_of(p_assignment_id)).o_enabled THEN
    RAISE EXCEPTION 'teams' USING ERRCODE = 'ZD409';
  END IF;
  -- Nor one with a round of peer review: the teacher's overview of the round
  -- (peer-review.teacher-overview.get) names every author and the names may not be null there.
  IF p_enabled AND EXISTS (SELECT 1 FROM institution.peer_review_round r
                            WHERE r.assignment_id = p_assignment_id
                              AND r.institution_id = v_rel.institution_id) THEN
    RAISE EXCEPTION 'peer review' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
  VALUES (v_rel.institution_id, p_assignment_id,
          CASE WHEN p_enabled THEN 'enabled' ELSE 'disabled' END, v_rel.actor_id);
  RETURN true;
END
$$;

-- The course teacher reveals the names once every submitted work has a published grade.
-- Answers whether the reveal was recorded now (false: it already was).
CREATE FUNCTION collaboration.reveal_anonymous_grading(p_assignment_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF p_assignment_id IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS DISTINCT FROM 'course' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'anonymous_grading:' || p_assignment_id::text, 0));
  v_latest := collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id);
  IF v_latest.kind = 'revealed' THEN
    RETURN false;
  END IF;
  IF v_latest.kind IS DISTINCT FROM 'enabled' THEN
    RAISE EXCEPTION 'not hidden' USING ERRCODE = 'ZD409';
  END IF;
  IF collaboration.anonymous_grading_ungraded(p_assignment_id, v_rel.institution_id) > 0 THEN
    RAISE EXCEPTION 'ungraded' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
  VALUES (v_rel.institution_id, p_assignment_id, 'revealed', v_rel.actor_id);
  RETURN true;
END
$$;

-- Whether the caller's reads of the assignment leave the names out. Never raises for a
-- session: false for anyone who is not a teacher of the assignment and for an unknown id.
CREATE FUNCTION collaboration.anonymous_grading_hides(p_assignment_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
BEGIN
  IF p_assignment_id IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS NULL THEN
    RETURN false;
  END IF;
  RETURN coalesce(
    (collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id)).kind = 'enabled',
    false);
END
$$;

-- The other half of the rule above: teams cannot be turned on for an assignment while it is
-- graded anonymously (institution.assignment-team-setting.put answers 409 conflict, ZD409).
-- Both sides take the same advisory lock, so two concurrent changes cannot both pass. Not
-- callable by any runtime role; it only runs as the trigger.
CREATE FUNCTION collaboration.anonymous_grading_refuse_teams() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.enabled THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'anonymous_grading:' || NEW.assignment_id::text, 0));
    IF coalesce((collaboration.anonymous_grading_latest(NEW.assignment_id, NEW.institution_id)).kind
                = 'enabled', false) THEN
      RAISE EXCEPTION 'anonymous grading' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_refuse_teams() FROM PUBLIC;
CREATE TRIGGER assignment_team_setting_not_anonymous
  BEFORE INSERT ON institution.assignment_team_setting
  FOR EACH ROW EXECUTE FUNCTION collaboration.anonymous_grading_refuse_teams();

-- The same for a round of peer review: no round is set on an assignment while it is graded
-- anonymously. peer-review.round.put declares no 409 for it and a new code there would break
-- its contract, so the refusal reaches the client as 503 unavailable (nothing is recorded); the
-- web reads the state from teacher.anonymous-grading.get and offers no round while hidden.
CREATE FUNCTION collaboration.anonymous_grading_refuse_peer_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'anonymous_grading:' || NEW.assignment_id::text, 0));
  IF coalesce((collaboration.anonymous_grading_latest(NEW.assignment_id, NEW.institution_id)).kind
              = 'enabled', false) THEN
    RAISE EXCEPTION 'anonymous grading' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_refuse_peer_review() FROM PUBLIC;
CREATE TRIGGER peer_review_round_not_anonymous
  BEFORE INSERT ON institution.peer_review_round
  FOR EACH ROW EXECUTE FUNCTION collaboration.anonymous_grading_refuse_peer_review();

REVOKE ALL ON FUNCTION collaboration.anonymous_grading_state(uuid),
  collaboration.set_anonymous_grading(uuid, boolean), collaboration.reveal_anonymous_grading(uuid),
  collaboration.anonymous_grading_hides(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.anonymous_grading_state(uuid),
  collaboration.set_anonymous_grading(uuid, boolean), collaboration.reveal_anonymous_grading(uuid),
  collaboration.anonymous_grading_hides(uuid) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP TRIGGER peer_review_round_not_anonymous ON institution.peer_review_round;
DROP FUNCTION collaboration.anonymous_grading_refuse_peer_review();
DROP TRIGGER assignment_team_setting_not_anonymous ON institution.assignment_team_setting;
DROP FUNCTION collaboration.anonymous_grading_refuse_teams();
DROP FUNCTION collaboration.anonymous_grading_hides(uuid);
DROP FUNCTION collaboration.reveal_anonymous_grading(uuid);
DROP FUNCTION collaboration.set_anonymous_grading(uuid, boolean);
DROP FUNCTION collaboration.anonymous_grading_state(uuid);
DROP FUNCTION collaboration.anonymous_grading_ungraded(uuid, uuid);
DROP FUNCTION collaboration.anonymous_grading_relation(uuid);
DROP FUNCTION collaboration.anonymous_grading_latest(uuid, uuid);
DROP TABLE collaboration.anonymous_grading_event;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
