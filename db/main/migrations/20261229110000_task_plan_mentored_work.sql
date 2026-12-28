-- migrate:up
-- PLAN-MENTORSTVO: the plan of steps (20261225100000) also for a mentored work.
-- Its assignment has no course, so the check of a course membership answered
-- "no row" for every bachelor and master thesis. Who may is now the caller's
-- relation to the work, institution.work_relation: an open student of the
-- assignment's course, or the student of its mentorship while it lasts. The
-- rest of both functions, the table, its row policy and the privileges are
-- unchanged. The mentor still reads nothing: the relation must be 'student'.
--
-- The write asks once more after its last wait, for both kinds of assignment
-- (as 20261227310000): a relation that ended while it waited writes nothing.
--
-- institution.student_task_plan_basis is what the automatic plan is worked out
-- from. It was read from institution.student_writing_pace, which asks for a
-- course too; the pace itself stays as it is.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.student_task_plan(p_assignment_id uuid)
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
    LEFT JOIN institution.student_task_plan p
      ON p.assignment_id = s.id AND p.student_id = v_user AND p.institution_id = v_institution
   WHERE s.id = p_assignment_id AND s.institution_id = v_institution
     AND institution.work_relation(v_user, s.id) = 'student';
END
$$;

CREATE OR REPLACE FUNCTION institution.set_student_task_plan(p_assignment_id uuid, p_expected_version bigint, p_steps jsonb)
RETURNS TABLE (status text, steps jsonb, state_version bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_kept record;
  v_found boolean;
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
     WHERE s.id = p_assignment_id AND s.institution_id = v_institution
       AND institution.work_relation(v_user, s.id) = 'student'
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
  v_found := FOUND;
  -- After the last wait: the caller's membership or mentorship, held until the
  -- plan is written. One that ended meanwhile is the answer of a later call.
  IF NOT institution.lock_assignment_student(p_assignment_id, v_user) THEN
    RETURN;
  END IF;
  IF NOT v_found THEN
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

-- The word range, the caller's deadline (an extension when there is one) and
-- today in Zagreb of an assignment the caller is the student of; no row
-- otherwise. ZD401 without a live session.
CREATE FUNCTION institution.student_task_plan_basis(p_assignment_id uuid)
RETURNS TABLE (word_min integer, word_max integer, due_at timestamptz, today date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT v.word_min, v.word_max, institution.effective_due_at(s.id, v_user),
         (pg_catalog.now() AT TIME ZONE 'Europe/Zagreb')::date
    FROM institution.assignment s
    JOIN institution.assignment_version v
      ON v.assignment_id = s.id AND v.version_no = s.current_version
   WHERE s.id = p_assignment_id AND s.institution_id = v_institution
     AND institution.work_relation(v_user, s.id) = 'student';
END
$$;
REVOKE ALL ON FUNCTION institution.student_task_plan_basis(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_task_plan_basis(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_task_plan_basis(uuid);

CREATE OR REPLACE FUNCTION institution.student_task_plan(p_assignment_id uuid)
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

CREATE OR REPLACE FUNCTION institution.set_student_task_plan(p_assignment_id uuid, p_expected_version bigint, p_steps jsonb)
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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
