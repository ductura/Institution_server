-- migrate:up
-- SRV-STU-PLAN (stu-plan-srv): the student's own plan of steps for one
-- assignment, kept on the server instead of in the browser's localStorage
-- (TasksDesk and WeekDesk read and write it through the API). A step is
-- {id, text, done, day?}: its text, whether it is done and, optionally, the
-- Europe/Zagreb calendar day the student plans to work on it. The plan never
-- moves the assignment's deadline, is no submission, no evidence and no grade.
--
--   institution.student_task_plan      one row per (student, assignment); forced
--                                      RLS, the policy is the owner of the
--                                      session, for reads and writes
--   institution.is_task_plan_steps     the list: up to 20 steps, each of 1 to 120
--                                      characters of plain text, with a unique id
--   institution.student_task_plan(a)   the owner reads the plan and its version
--                                      (no row kept: no steps, version 0)
--   institution.set_student_task_plan  the owner replaces the plan, only at the
--                                      version it last read (compare and swap)
--
-- Who may: the caller is an open student member of the assignment's course in
-- the caller's institution (the predicate of institution.student_assignments()).
-- A teacher, a student of another course, another institution, an unknown
-- assignment: no row, so the route answers one 404. The caller comes from the
-- session only, never from a parameter; ZD401 without a live session, ZD422 for
-- steps outside the shape. Errors carry no input.
--
-- The version is a counter of accepted writes: 0 for a plan never written, then
-- 1, 2, ... A write is accepted only at the version the device last read, so a
-- second device or a write that arrives late cannot replace a newer plan
-- unseen. The step list may be emptied; the row then stays so the counter
-- never goes back.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A calendar day written YYYY-MM-DD that exists (2026-02-30 is not one).
CREATE FUNCTION institution.is_task_plan_day(p_day text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_day IS NULL OR p_day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN false;
  END IF;
  RETURN pg_catalog.to_char(p_day::date, 'YYYY-MM-DD') = p_day;
EXCEPTION WHEN others THEN
  RETURN false;
END
$$;

-- Up to 20 objects with id, text, done and, optionally, day. Safe to call with
-- any jsonb: every check is its own step and the answer is never an error.
CREATE FUNCTION institution.is_task_plan_steps(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  e jsonb;
  k text;
  v_ids text[] := ARRAY[]::text[];
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_value) > 20 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
    IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN
      RETURN false;
    END IF;
    FOR k IN SELECT jsonb_object_keys(e) LOOP
      IF k NOT IN ('id', 'text', 'done', 'day') THEN
        RETURN false;
      END IF;
    END LOOP;
    IF jsonb_typeof(e->'id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(e->'text') IS DISTINCT FROM 'string'
       OR jsonb_typeof(e->'done') IS DISTINCT FROM 'boolean' THEN
      RETURN false;
    END IF;
    IF e ? 'day' AND (jsonb_typeof(e->'day') IS DISTINCT FROM 'string'
                      OR NOT institution.is_task_plan_day(e->>'day')) THEN
      RETURN false;
    END IF;
    IF (e->>'id') !~ '^[A-Za-z0-9_-]{1,32}$' OR (e->>'id') = ANY (v_ids) THEN
      RETURN false;
    END IF;
    v_ids := v_ids || (e->>'id');
    IF char_length(e->>'text') NOT BETWEEN 1 AND 120
       OR (e->>'text') ~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
       OR (e->>'text') !~ '[^\u0009-\u000D \u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]' THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

CREATE TABLE institution.student_task_plan (
  student_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  steps jsonb NOT NULL CHECK (institution.is_task_plan_steps(steps)),
  state_version bigint NOT NULL CHECK (state_version >= 1),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (student_id, assignment_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);

ALTER TABLE institution.student_task_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.student_task_plan FORCE ROW LEVEL SECURITY;
-- Only the rows of the session's account, for every command of the owner role.
CREATE POLICY student_task_plan_session_owner ON institution.student_task_plan TO ductus_identity
  USING (student_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (student_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON institution.student_task_plan FROM PUBLIC, ductus_app;

-- The caller's plan of an assignment they are an open student of: one row
-- (steps [] and version 0 when never written), none otherwise.
CREATE FUNCTION institution.student_task_plan(p_assignment_id uuid)
RETURNS TABLE (steps jsonb, state_version bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_assignment_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT coalesce(p.steps, '[]'::jsonb), coalesce(p.state_version, 0::bigint)
    FROM institution.assignment s
    JOIN institution.course_member m
      ON m.course_id = s.course_id AND m.institution_id = s.institution_id
    LEFT JOIN institution.student_task_plan p
      ON p.assignment_id = s.id AND p.student_id = v_user AND p.institution_id = v_institution
   WHERE s.id = p_assignment_id AND s.institution_id = v_institution
     AND m.user_id = v_user AND m.role = 'student' AND m.member_to IS NULL
   LIMIT 1;
END
$$;

-- Replaces the caller's plan, only when p_expected_version is the version kept
-- (0 when none). One row: status 'ok' with the plan as kept and its new
-- version, 'conflict' with the plan and version kept now, nothing for an
-- assignment the caller is no open student of. ZD401 without a live session,
-- ZD422 for steps outside the shape or a negative version.
--
-- Ordered against a logout of the same session as identity.set_my_pins: the
-- session row first, FOR SHARE, then the actor in a new statement.
CREATE FUNCTION institution.set_student_task_plan(p_assignment_id uuid, p_expected_version bigint, p_steps jsonb)
RETURNS TABLE (status text, steps jsonb, state_version bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_kept record;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_expected_version IS NULL OR p_expected_version < 0
     OR institution.is_task_plan_steps(p_steps) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_assignment_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM institution.assignment s
      JOIN institution.course_member m
        ON m.course_id = s.course_id AND m.institution_id = s.institution_id
     WHERE s.id = p_assignment_id AND s.institution_id = v_institution
       AND m.user_id = v_user AND m.role = 'student' AND m.member_to IS NULL
  ) THEN
    RETURN;
  END IF;
  -- Two writes of one student on one assignment queue on the row, or on the
  -- advisory lock when there is no row yet; the second then reads the first.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text || p_assignment_id::text, 0));
  SELECT p.steps AS kept_steps, p.state_version AS kept_version INTO v_kept
    FROM institution.student_task_plan p
   WHERE p.student_id = v_user AND p.assignment_id = p_assignment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    IF p_expected_version <> 0 THEN
      RETURN QUERY SELECT 'conflict'::text, '[]'::jsonb, 0::bigint;
      RETURN;
    END IF;
    INSERT INTO institution.student_task_plan (student_id, assignment_id, institution_id, steps, state_version)
    VALUES (v_user, p_assignment_id, v_institution, p_steps, 1);
    RETURN QUERY SELECT 'ok'::text, p_steps, 1::bigint;
    RETURN;
  END IF;
  IF v_kept.kept_version <> p_expected_version THEN
    RETURN QUERY SELECT 'conflict'::text, v_kept.kept_steps, v_kept.kept_version;
    RETURN;
  END IF;
  UPDATE institution.student_task_plan p
     SET steps = p_steps, state_version = p.state_version + 1, updated_at = pg_catalog.statement_timestamp()
   WHERE p.student_id = v_user AND p.assignment_id = p_assignment_id;
  RETURN QUERY SELECT 'ok'::text, p_steps, v_kept.kept_version + 1;
END
$$;

REVOKE ALL ON FUNCTION
  institution.is_task_plan_day(text),
  institution.is_task_plan_steps(jsonb),
  institution.student_task_plan(uuid),
  institution.set_student_task_plan(uuid, bigint, jsonb)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_task_plan(uuid),
  institution.set_student_task_plan(uuid, bigint, jsonb) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.set_student_task_plan(uuid, bigint, jsonb);
DROP FUNCTION institution.student_task_plan(uuid);
DROP TABLE institution.student_task_plan;
DROP FUNCTION institution.is_task_plan_steps(jsonb);
DROP FUNCTION institution.is_task_plan_day(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
