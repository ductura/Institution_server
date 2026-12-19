-- migrate:up
-- PRISTUP-SAMODODJELA-SRV (Daniel 17. 12. 2026., t. 3), the third path: the
-- first course call of a teacher (institution.create_course, route
-- institution.courses.post) makes its caller the course's teacher at once,
-- with no administrator involved. A confirmed teacher who is also an
-- administrator in force at the institution is refused there with ZD403, the
-- answer a caller who is not a teacher already gets; such a person opens a
-- course through institution.teacher_open_course, and another administrator
-- resolves it (20261224830100). Together with admin_create_course
-- (20261224830000) and hand_over_course (which already refuses the
-- administrator as the new holder), no path makes an administrator the
-- teacher or holder of a course without a second administrator.
--
-- Redeclared from its only definition (20261010180000). The only change is
-- the role check; input, return, the other answers and the privileges stay
-- (CREATE OR REPLACE keeps the grants).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.create_course(p_name text, p_academic_year text, p_ai_policy text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- PRISTUP-SAMODODJELA-SRV: an administrator in force at the institution does
  -- not create a course here, where its creator becomes its teacher with no
  -- one else involved; they open it through institution.teacher_open_course,
  -- and another administrator keeps or merges it.
  IF NOT institution.actor_has_role('teacher') OR institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy INTO v_course, v_ai_policy
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    IF v_ai_policy <> p_ai_policy THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, actor.user_id, 'teacher');
  RETURN v_course;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- The body of 20261010180000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.create_course(p_name text, p_academic_year text, p_ai_policy text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy INTO v_course, v_ai_policy
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    IF v_ai_policy <> p_ai_policy THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, actor.user_id, 'teacher');
  RETURN v_course;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
