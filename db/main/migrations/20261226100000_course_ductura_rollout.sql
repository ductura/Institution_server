-- migrate:up
-- SRV-PIL-UVODJENJE-PO-KOLEGIJIMA (Ductus#2074; owner, 18. 12.: "Može da, sve
-- napravi", from SafeAssign): the move to submission through Ductura goes
-- course by course. A confirmed, unrevoked administrator of the institution
-- sets for each course from which day submission goes through Ductura, and
-- optionally until which day and for which exam term of the faculty. The list
-- shows every course with its state: none (no date set: the course works as
-- before), planned (the day is ahead), active, finished (the end has passed).
--
-- Nothing here forces anything. Before the day a course works as it did; the
-- state is only what an administrator planned and what members may read. A
-- row is never changed and never deleted. A new date withdraws the standing
-- row and adds another; clearing withdraws it. The table is its own trail.
-- Only the definer functions below write it; ductus_app has no privilege on it.
--
-- Errors carry no input: ZD401 no session, ZD403 not an administrator,
-- ZD404 no such course or exam term (unknown, another institution's, withdrawn)
-- or no standing date to clear, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.course_ductura_rollout (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  course_id uuid NOT NULL,
  starts_on date NOT NULL CHECK (starts_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  ends_on date CHECK (ends_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'),
  exam_term_id uuid,
  set_by uuid NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_by uuid,
  withdrawn_at timestamptz,
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (exam_term_id, institution_id) REFERENCES institution.faculty_exam_term (id, institution_id),
  FOREIGN KEY (set_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (withdrawn_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK ((withdrawn_by IS NULL) = (withdrawn_at IS NULL))
);
-- One standing date per course.
CREATE UNIQUE INDEX course_ductura_rollout_standing_idx
  ON institution.course_ductura_rollout (course_id) WHERE withdrawn_at IS NULL;
CREATE INDEX course_ductura_rollout_institution_idx ON institution.course_ductura_rollout (institution_id);
CREATE INDEX course_ductura_rollout_term_idx ON institution.course_ductura_rollout (exam_term_id, institution_id)
  WHERE exam_term_id IS NOT NULL;
CREATE INDEX course_ductura_rollout_set_by_idx ON institution.course_ductura_rollout (set_by, institution_id);
CREATE INDEX course_ductura_rollout_withdrawn_by_idx ON institution.course_ductura_rollout (withdrawn_by, institution_id)
  WHERE withdrawn_by IS NOT NULL;

-- Only the withdrawal changes a row, once, and nothing else of it.
CREATE FUNCTION institution.guard_course_rollout_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id AND NEW.course_id = OLD.course_id
     AND NEW.starts_on = OLD.starts_on AND NEW.ends_on IS NOT DISTINCT FROM OLD.ends_on
     AND NEW.exam_term_id IS NOT DISTINCT FROM OLD.exam_term_id
     AND NEW.set_by = OLD.set_by AND NEW.set_at = OLD.set_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'course rollout is immutable' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER course_ductura_rollout_immutable BEFORE UPDATE OR DELETE ON institution.course_ductura_rollout
  FOR EACH ROW EXECUTE FUNCTION institution.guard_course_rollout_change();
CREATE TRIGGER course_ductura_rollout_no_truncate BEFORE TRUNCATE ON institution.course_ductura_rollout
  FOR EACH STATEMENT EXECUTE FUNCTION institution.guard_course_rollout_change();

ALTER TABLE institution.course_ductura_rollout ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_ductura_rollout FORCE ROW LEVEL SECURITY;
CREATE POLICY course_ductura_rollout_owner ON institution.course_ductura_rollout TO ductus_identity
  USING (true) WITH CHECK (true);

-- The state on a day: none, planned, active or finished.
CREATE FUNCTION institution.course_rollout_state(p_starts_on date, p_ends_on date, p_today date)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_starts_on IS NULL THEN 'none'
    WHEN p_starts_on > p_today THEN 'planned'
    WHEN p_ends_on IS NOT NULL AND p_ends_on < p_today THEN 'finished'
    ELSE 'active'
  END
$$;

-- The administrator's list: every course of the own institution with its
-- standing date and state (the day in Zagreb), by name, academic year, id.
CREATE FUNCTION institution.course_rollouts()
RETURNS TABLE (course_id uuid, course_name text, academic_year text, starts_on date, ends_on date,
               exam_term_id uuid, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT c.id, c.name, c.academic_year, r.starts_on, r.ends_on, r.exam_term_id,
           institution.course_rollout_state(r.starts_on, r.ends_on,
             (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date)
      FROM institution.course c
      LEFT JOIN institution.course_ductura_rollout r
        ON r.course_id = c.id AND r.institution_id = c.institution_id AND r.withdrawn_at IS NULL
     WHERE c.institution_id = actor.institution_id
     ORDER BY c.name, c.academic_year, c.id
     LIMIT 1000;
END
$$;

-- Sets the date of a course. The same date again writes nothing (a retry); a
-- different one withdraws the standing row and adds another. The course and the
-- exam term must be of the own institution, the term standing.
CREATE FUNCTION institution.set_course_rollout(p_course_id uuid, p_starts_on date, p_ends_on date, p_exam_term_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_existing institution.course_ductura_rollout;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  IF p_course_id IS NULL OR p_starts_on IS NULL
     OR p_starts_on NOT BETWEEN DATE '2000-01-01' AND DATE '2099-12-31'
     OR (p_ends_on IS NOT NULL AND (p_ends_on < p_starts_on OR p_ends_on > DATE '2099-12-31')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'course_ductura_rollout:' || actor.institution_id::text, 0));
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_exam_term_id IS NOT NULL THEN
    PERFORM 1 FROM institution.faculty_exam_term t
     WHERE t.id = p_exam_term_id AND t.institution_id = actor.institution_id AND t.withdrawn_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM institution.course_ductura_rollout r
   WHERE r.course_id = p_course_id AND r.withdrawn_at IS NULL;
  IF FOUND THEN
    IF v_existing.starts_on = p_starts_on AND v_existing.ends_on IS NOT DISTINCT FROM p_ends_on
       AND v_existing.exam_term_id IS NOT DISTINCT FROM p_exam_term_id THEN
      RETURN;
    END IF;
    UPDATE institution.course_ductura_rollout r
       SET withdrawn_by = actor.user_id, withdrawn_at = pg_catalog.now()
     WHERE r.id = v_existing.id;
  END IF;
  INSERT INTO institution.course_ductura_rollout
    (institution_id, course_id, starts_on, ends_on, exam_term_id, set_by)
  VALUES (actor.institution_id, p_course_id, p_starts_on, p_ends_on, p_exam_term_id, actor.user_id);
END
$$;

-- Clears the standing date of a course; the course works as before. A course
-- without a standing date, an unknown and another institution's course are the
-- same ZD404.
CREATE FUNCTION institution.clear_course_rollout(p_course_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_exam_term_admin();
  UPDATE institution.course_ductura_rollout r
     SET withdrawn_by = actor.user_id, withdrawn_at = pg_catalog.now()
   WHERE r.course_id = p_course_id AND r.institution_id = actor.institution_id AND r.withdrawn_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- A member's read (C-23: the relation, not the role): the state of a course the
-- caller is in with an open membership, teacher or student. No row for anyone
-- else and for a course without a standing date.
CREATE FUNCTION institution.member_course_rollout(p_course_id uuid)
RETURNS TABLE (starts_on date, ends_on date, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.starts_on, r.ends_on,
         institution.course_rollout_state(r.starts_on, r.ends_on,
           (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date)
    FROM app.current_actor() a
    JOIN institution.course_member m
      ON m.user_id = a.user_id AND m.institution_id = a.institution_id
     AND m.course_id = p_course_id AND m.member_to IS NULL
    JOIN institution.course_ductura_rollout r
      ON r.course_id = m.course_id AND r.institution_id = m.institution_id AND r.withdrawn_at IS NULL
$$;

REVOKE ALL ON FUNCTION institution.guard_course_rollout_change(),
  institution.course_rollout_state(date, date, date), institution.course_rollouts(),
  institution.set_course_rollout(uuid, date, date, uuid), institution.clear_course_rollout(uuid),
  institution.member_course_rollout(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.course_rollouts(), institution.set_course_rollout(uuid, date, date, uuid),
  institution.clear_course_rollout(uuid), institution.member_course_rollout(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.member_course_rollout(uuid);
DROP FUNCTION institution.clear_course_rollout(uuid);
DROP FUNCTION institution.set_course_rollout(uuid, date, date, uuid);
DROP FUNCTION institution.course_rollouts();
DROP FUNCTION institution.course_rollout_state(date, date, date);
DROP TABLE institution.course_ductura_rollout;
DROP FUNCTION institution.guard_course_rollout_change();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
