-- migrate:up
-- PRISTUP-SAMODODJELA-SRV (Daniel 17. 12. 2026., t. 3), the second path: an
-- administrator who is also a confirmed teacher may open a course as a teacher
-- (institution.teacher_open_course), as every teacher may; that course then
-- waits for an administrator to keep or merge it. The administrator who opened
-- it no longer resolves it: institution.admin_resolve_teacher_course refuses
-- them with ZD403, so the course of the institution is confirmed by another
-- administrator.
--
-- Redeclared from its only definition (20261221280000). The only change is the
-- check after the course is found; the refusal comes before the idempotent
-- replay, so the opener gets ZD403 for every call. Input, return, the other
-- answers and the privileges stay (CREATE OR REPLACE keeps the grants).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.admin_resolve_teacher_course(
  p_course_id uuid, p_resolution text, p_target_course_id uuid
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_year text;
  v_done record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF p_resolution IS NULL OR p_resolution NOT IN ('kept', 'merged')
     OR (p_resolution = 'kept') <> (p_target_course_id IS NULL)
     OR p_target_course_id IS NOT DISTINCT FROM p_course_id THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Both courses locked in one order, so two merges cannot wait on each other.
  PERFORM 1 FROM institution.course c
   WHERE c.id IN (p_course_id, p_target_course_id) AND c.institution_id = actor.institution_id
   ORDER BY c.id FOR UPDATE;
  SELECT c.academic_year INTO v_year FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id
     AND EXISTS (SELECT 1 FROM audit.teacher_course_event e WHERE e.course_id = c.id AND e.kind = 'opened');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- Two persons: the administrator who opened the course as a teacher does not
  -- confirm or merge it; another administrator does.
  IF EXISTS (SELECT 1 FROM audit.teacher_course_event e
              WHERE e.course_id = p_course_id AND e.kind = 'opened' AND e.actor_id = actor.user_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  SELECT e.kind, e.target_course_id INTO v_done FROM audit.teacher_course_event e
   WHERE e.course_id = p_course_id AND e.kind <> 'opened';
  IF FOUND THEN
    IF v_done.kind = p_resolution AND v_done.target_course_id IS NOT DISTINCT FROM p_target_course_id THEN
      RETURN p_resolution;
    END IF;
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF p_resolution = 'merged' THEN
    -- The target: the same institution and year, never merged away itself.
    IF NOT EXISTS (SELECT 1 FROM institution.course t
                    WHERE t.id = p_target_course_id AND t.institution_id = actor.institution_id
                      AND t.academic_year = v_year
                      AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                                       WHERE e.course_id = t.id AND e.kind = 'merged')) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.assignment a WHERE a.course_id = p_course_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    SELECT p_target_course_id, actor.institution_id, m.user_id, m.role
      FROM institution.course_member m
     WHERE m.course_id = p_course_id AND m.member_to IS NULL
       AND NOT EXISTS (SELECT 1 FROM institution.course_member t
                        WHERE t.course_id = p_target_course_id AND t.user_id = m.user_id AND t.member_to IS NULL);
    UPDATE institution.course_member m SET member_to = greatest(now(), m.member_from)
     WHERE m.course_id = p_course_id AND m.member_to IS NULL;
    UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
     WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
    WITH ended AS (
      UPDATE institution.course_enrollment_code e SET active = false
       WHERE e.course_id = p_course_id AND e.active
      RETURNING e.id
    )
    INSERT INTO audit.enrollment_code_event (institution_id, course_id, code_id, kind, actor_id, occurred_at)
    SELECT actor.institution_id, p_course_id, ended.id, 'revoked', actor.user_id, now() FROM ended;
  END IF;

  INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, p_resolution, p_target_course_id, actor.user_id, now());
  RETURN p_resolution;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- The definition of 20261221280000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.admin_resolve_teacher_course(
  p_course_id uuid, p_resolution text, p_target_course_id uuid
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_year text;
  v_done record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF p_resolution IS NULL OR p_resolution NOT IN ('kept', 'merged')
     OR (p_resolution = 'kept') <> (p_target_course_id IS NULL)
     OR p_target_course_id IS NOT DISTINCT FROM p_course_id THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Both courses locked in one order, so two merges cannot wait on each other.
  PERFORM 1 FROM institution.course c
   WHERE c.id IN (p_course_id, p_target_course_id) AND c.institution_id = actor.institution_id
   ORDER BY c.id FOR UPDATE;
  SELECT c.academic_year INTO v_year FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id
     AND EXISTS (SELECT 1 FROM audit.teacher_course_event e WHERE e.course_id = c.id AND e.kind = 'opened');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;

  SELECT e.kind, e.target_course_id INTO v_done FROM audit.teacher_course_event e
   WHERE e.course_id = p_course_id AND e.kind <> 'opened';
  IF FOUND THEN
    IF v_done.kind = p_resolution AND v_done.target_course_id IS NOT DISTINCT FROM p_target_course_id THEN
      RETURN p_resolution;
    END IF;
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF p_resolution = 'merged' THEN
    -- The target: the same institution and year, never merged away itself.
    IF NOT EXISTS (SELECT 1 FROM institution.course t
                    WHERE t.id = p_target_course_id AND t.institution_id = actor.institution_id
                      AND t.academic_year = v_year
                      AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                                       WHERE e.course_id = t.id AND e.kind = 'merged')) THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.assignment a WHERE a.course_id = p_course_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    SELECT p_target_course_id, actor.institution_id, m.user_id, m.role
      FROM institution.course_member m
     WHERE m.course_id = p_course_id AND m.member_to IS NULL
       AND NOT EXISTS (SELECT 1 FROM institution.course_member t
                        WHERE t.course_id = p_target_course_id AND t.user_id = m.user_id AND t.member_to IS NULL);
    UPDATE institution.course_member m SET member_to = greatest(now(), m.member_from)
     WHERE m.course_id = p_course_id AND m.member_to IS NULL;
    UPDATE institution.course_holder h SET valid_to = greatest(now(), h.valid_from)
     WHERE h.course_id = p_course_id AND h.valid_to IS NULL;
    WITH ended AS (
      UPDATE institution.course_enrollment_code e SET active = false
       WHERE e.course_id = p_course_id AND e.active
      RETURNING e.id
    )
    INSERT INTO audit.enrollment_code_event (institution_id, course_id, code_id, kind, actor_id, occurred_at)
    SELECT actor.institution_id, p_course_id, ended.id, 'revoked', actor.user_id, now() FROM ended;
  END IF;

  INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
  VALUES (actor.institution_id, p_course_id, p_resolution, p_target_course_id, actor.user_id, now());
  RETURN p_resolution;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
