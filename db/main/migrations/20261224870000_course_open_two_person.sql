-- migrate:up
-- PRISTUP-SAMODODJELA-SRV (Daniel 17. 12. 2026., t. 3), private finding 130:
-- institution.teacher_open_course makes its caller the teacher and the open
-- holder of the new course at once, with an enrolment code, before any
-- administrator resolves it; the later resolution (20261224850000) is
-- optional and grants nothing. A confirmed teacher who is also an
-- administrator in force at the institution is now refused there with ZD403,
-- as in institution.create_course (20261224860000). Such a person teaches a
-- course only when another administrator names them its holder through
-- institution.admin_create_course (20261224830000), or hands it over to them.
-- An administrator who opened a course before becoming one is still refused
-- its resolution (20261224850000).
--
-- Redeclared from its only definition (20261221280000). The only change is
-- the role check; input, return, the other answers and the privileges stay
-- (CREATE OR REPLACE keeps the grants).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.teacher_open_course(p_name text, p_academic_year text, p_ai_policy text)
RETURNS TABLE (
  outcome text, course_id uuid, course_name text, academic_year text, is_member boolean,
  enrollment_code text, code_valid_until timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_key text;
  v_course uuid;
  v_until timestamptz;
  v_existing record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.lock_teacher_role(actor.user_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- PRISTUP-SAMODODJELA-SRV: an administrator in force at the institution does
  -- not open a course here, where the opener becomes its teacher and holder at
  -- once; another administrator names them holder (admin_create_course).
  IF institution.actor_has_role('admin') THEN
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
  v_key := institution.course_label_key(p_name);
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.teacher_open_course:' || actor.institution_id || ':' || p_academic_year || ':' || v_key, 0));

  -- An existing course of the same name key and year: an institution's course
  -- (no 'opened' row, or one an administrator kept) before a pending one. A
  -- course merged away stands for the course it was merged into (followed to
  -- the end of the chain), so the teacher who opened it is offered that course
  -- and never collides with course's UNIQUE (institution, creator, year, name).
  -- UNION visits each course ID once, even if a damaged trail contains a cycle.
  WITH RECURSIVE chain (at) AS (
    SELECT c.id FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.academic_year = p_academic_year
       AND institution.course_label_key(c.name) = v_key
    UNION
    SELECT e.target_course_id FROM chain ch
      JOIN audit.teacher_course_event e
        ON e.course_id = ch.at AND e.institution_id = actor.institution_id AND e.kind = 'merged'
  )
  SELECT terminal.* INTO v_existing
    FROM (SELECT 1 FROM chain LIMIT 1) matched
    LEFT JOIN LATERAL (
      SELECT c.id, c.name, c.academic_year,
             EXISTS (SELECT 1 FROM institution.course_member m
                      WHERE m.course_id = c.id AND m.institution_id = actor.institution_id
                        AND m.user_id = actor.user_id AND m.member_to IS NULL) AS is_member
        FROM institution.course c
       WHERE c.id IN (SELECT ch.at FROM chain ch)
         AND c.institution_id = actor.institution_id AND c.academic_year = p_academic_year
         AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                          WHERE e.course_id = c.id AND e.institution_id = actor.institution_id AND e.kind = 'merged')
       ORDER BY EXISTS (SELECT 1 FROM audit.teacher_course_event e
                         WHERE e.course_id = c.id AND e.kind = 'opened'
                           AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event k
                                            WHERE k.course_id = c.id AND k.kind = 'kept')),
                c.created_at, c.id
       LIMIT 1
    ) terminal ON true;
  IF FOUND THEN
    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'course unavailable' USING ERRCODE = 'ZD503';
    END IF;
    RETURN QUERY SELECT 'existing'::text, v_existing.id, v_existing.name, v_existing.academic_year,
                        v_existing.is_member, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  RETURNING id INTO v_course;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, actor.user_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, actor.user_id, actor.user_id);
  INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, actor_id, occurred_at)
  VALUES (actor.institution_id, v_course, 'opened', actor.user_id, now());
  v_until := now() + interval '30 days';
  RETURN QUERY SELECT 'created'::text, v_course, p_name, p_academic_year, true,
                      institution.create_enrollment_code(v_course, v_until), v_until;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- The body of 20261221280000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.teacher_open_course(p_name text, p_academic_year text, p_ai_policy text)
RETURNS TABLE (
  outcome text, course_id uuid, course_name text, academic_year text, is_member boolean,
  enrollment_code text, code_valid_until timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_key text;
  v_course uuid;
  v_until timestamptz;
  v_existing record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.lock_teacher_role(actor.user_id) IS NULL THEN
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
  v_key := institution.course_label_key(p_name);
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.teacher_open_course:' || actor.institution_id || ':' || p_academic_year || ':' || v_key, 0));

  -- An existing course of the same name key and year: an institution's course
  -- (no 'opened' row, or one an administrator kept) before a pending one. A
  -- course merged away stands for the course it was merged into (followed to
  -- the end of the chain), so the teacher who opened it is offered that course
  -- and never collides with course's UNIQUE (institution, creator, year, name).
  -- UNION visits each course ID once, even if a damaged trail contains a cycle.
  WITH RECURSIVE chain (at) AS (
    SELECT c.id FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.academic_year = p_academic_year
       AND institution.course_label_key(c.name) = v_key
    UNION
    SELECT e.target_course_id FROM chain ch
      JOIN audit.teacher_course_event e
        ON e.course_id = ch.at AND e.institution_id = actor.institution_id AND e.kind = 'merged'
  )
  SELECT terminal.* INTO v_existing
    FROM (SELECT 1 FROM chain LIMIT 1) matched
    LEFT JOIN LATERAL (
      SELECT c.id, c.name, c.academic_year,
             EXISTS (SELECT 1 FROM institution.course_member m
                      WHERE m.course_id = c.id AND m.institution_id = actor.institution_id
                        AND m.user_id = actor.user_id AND m.member_to IS NULL) AS is_member
        FROM institution.course c
       WHERE c.id IN (SELECT ch.at FROM chain ch)
         AND c.institution_id = actor.institution_id AND c.academic_year = p_academic_year
         AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                          WHERE e.course_id = c.id AND e.institution_id = actor.institution_id AND e.kind = 'merged')
       ORDER BY EXISTS (SELECT 1 FROM audit.teacher_course_event e
                         WHERE e.course_id = c.id AND e.kind = 'opened'
                           AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event k
                                            WHERE k.course_id = c.id AND k.kind = 'kept')),
                c.created_at, c.id
       LIMIT 1
    ) terminal ON true;
  IF FOUND THEN
    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'course unavailable' USING ERRCODE = 'ZD503';
    END IF;
    RETURN QUERY SELECT 'existing'::text, v_existing.id, v_existing.name, v_existing.academic_year,
                        v_existing.is_member, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, actor.user_id)
  RETURNING id INTO v_course;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, actor.user_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, actor.user_id, actor.user_id);
  INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, actor_id, occurred_at)
  VALUES (actor.institution_id, v_course, 'opened', actor.user_id, now());
  v_until := now() + interval '30 days';
  RETURN QUERY SELECT 'created'::text, v_course, p_name, p_academic_year, true,
                      institution.create_enrollment_code(v_course, v_until), v_until;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
