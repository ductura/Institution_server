-- migrate:up
-- AI-RAZINE-KOLEGIJ-SRV, step 3 of docs/contracts/ai-levels-v1.md (Daniel
-- 20. 12. 2026., D1 and D2): a course chooses one of its institution's AI
-- levels when it is created, on all three paths.
--
-- D1: the choice is optional. institution.create_course,
-- institution.teacher_open_course and institution.admin_create_course take
-- p_ai_level_key text DEFAULT NULL, last, so every call with the old
-- arguments works as before. Without it a course keeps only its ai_policy and
-- reads as the template level of the same key (P2), as every existing course
-- does; no row is migrated.
--
-- With it, the key names a level usable now in the caller's institution: an
-- active (not retired) institution.ai_level row, or, while the institution
-- has no stored level, a key of institution.ai_level_template(). Otherwise,
-- or when the policy sent is not the level's, ZD422. The level sets the
-- course's ai_policy; the purposes and the flags still narrow nothing (P4,
-- D-175). The same course sent again with another level is ZD409, as with
-- another policy; a course without a level and one with the template key
-- of its policy are the same level. teacher_open_course's existing outcome
-- is unchanged.
--
-- D2: a new assignment of a course with a level takes the level's
-- declaration_required as its default (trigger assignment_level_declaration).
-- No path that creates an assignment sets the switch, so false there is the
-- column default; true is kept. A template level requires no declaration,
-- so nothing changes for a course without a level or with a template one.
--
--   institution.course.ai_level_key     the level's key, or NULL. Keys are
--                                       unique per institution and never
--                                       used again, so the key names the
--                                       level before the template is stored.
--   institution.course_ai_level()       the level a course row names, retired or
--                                       not: the stored row, else the template.
--   institution.usable_ai_level_policy() the policy of a level a new course
--                                       may name, under the administrators'
--                                       lock (shared), else NULL.
--   trigger course_ai_level             a course with a level has its policy.
--
-- Adding a parameter changes the signature, so each function is dropped and
-- created again with the body of its latest definition (create_course
-- 20261224860000, teacher_open_course 20261224870000, admin_create_course
-- 20261224840000) and the level, and the same privileges: EXECUTE for
-- ductus_app only.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.course ADD COLUMN ai_level_key text CHECK (ai_level_key ~ '^[a-z][a-z0-9_-]{0,39}$');

-- The level a course row names, retired or not: the stored row, else the
-- template row of that key (a key of a stored institution is always stored);
-- no row for a course without a level. It takes the row, never an
-- institution from a caller (033 U1).
CREATE FUNCTION institution.course_ai_level(
  p_course institution.course, OUT ai_policy text, OUT declaration_required boolean
)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT x.ai_policy, x.declaration_required
    FROM (SELECT l.ai_policy, l.declaration_required, 1 AS n FROM institution.ai_level l
           WHERE l.institution_id = p_course.institution_id AND l.key = p_course.ai_level_key
          UNION ALL
          SELECT t.ai_policy, t.declaration_required, 2 FROM institution.ai_level_template() t
           WHERE t.key = p_course.ai_level_key) x
   ORDER BY x.n
   LIMIT 1
$$;

-- The policy of the level a new course of the caller's institution names: an
-- active level of the institution or, while it has none stored, a key of the
-- template; NULL when the key names no level usable now. It shares the lock
-- of ai_level_admin_write, so no level is retired and the template is not
-- stored while a course is being created with it.
CREATE FUNCTION institution.usable_ai_level_policy(p_key text) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_institution uuid := (SELECT a.institution_id FROM institution.require_actor() a);
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('ai_level:' || v_institution::text, 0));
  IF EXISTS (SELECT 1 FROM institution.ai_level l WHERE l.institution_id = v_institution) THEN
    RETURN (SELECT l.ai_policy FROM institution.ai_level l
             WHERE l.institution_id = v_institution AND l.key = p_key AND l.retired_at IS NULL);
  END IF;
  RETURN (SELECT t.ai_policy FROM institution.ai_level_template() t WHERE t.key = p_key);
END
$$;

-- A course with a level has the level's policy, whoever writes the row. The
-- level is read only for a row that names one (nested IF: a role refused by
-- RLS is not refused by the helper's privilege first).
CREATE FUNCTION institution.course_ai_level_consistent() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.ai_level_key IS NOT NULL THEN
    IF (SELECT l.ai_policy FROM institution.course_ai_level(NEW) l) IS DISTINCT FROM NEW.ai_policy THEN
      RAISE EXCEPTION 'a course has the policy of its AI level' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER course_ai_level BEFORE INSERT OR UPDATE OF institution_id, ai_policy, ai_level_key
  ON institution.course FOR EACH ROW EXECUTE FUNCTION institution.course_ai_level_consistent();

-- D2: a new assignment of a course with a level requires a declaration when
-- the level does. Only false, the column default, is replaced.
CREATE FUNCTION institution.assignment_level_declaration() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.course_id IS NOT NULL AND NOT NEW.declaration_required THEN
    NEW.declaration_required := coalesce(
      (SELECT l.declaration_required
         FROM institution.course c CROSS JOIN LATERAL institution.course_ai_level(c) l
        WHERE c.id = NEW.course_id),
      false);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER assignment_level_declaration BEFORE INSERT ON institution.assignment
  FOR EACH ROW EXECUTE FUNCTION institution.assignment_level_declaration();

-- The only caller is this server, which ships with the new signatures; each
-- function is recreated below with p_ai_level_key DEFAULT NULL and the same grants.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.create_course(text, text, text);
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.teacher_open_course(text, text, text);
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.admin_create_course(text, text, text, uuid);

CREATE FUNCTION institution.create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_ai_level_key text;
  v_level_policy text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- PRISTUP-SAMODODJELA-SRV: an administrator in force at the institution does
  -- not create a course here, where its creator becomes its teacher with no
  -- one else involved; they open it through institution.teacher_open_course,
  -- and another administrator keeps or merges it.
  IF NOT institution.actor_has_role('teacher') OR institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- AI-RAZINE-KOLEGIJ-SRV: a level, when named, is one usable now in the
  -- caller's institution, and the policy sent with it is the level's.
  IF p_ai_level_key IS NOT NULL THEN
    v_level_policy := institution.usable_ai_level_policy(p_ai_level_key);
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END
       AND (p_ai_level_key IS NULL OR v_level_policy = p_ai_policy),
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, ai_level_key, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, p_ai_level_key, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy, c.ai_level_key INTO v_course, v_ai_policy, v_ai_level_key
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    IF v_ai_policy <> p_ai_policy
       OR coalesce(v_ai_level_key, v_ai_policy) <> coalesce(p_ai_level_key, p_ai_policy) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, actor.user_id, 'teacher');
  RETURN v_course;
END
$$;

CREATE FUNCTION institution.teacher_open_course(
  p_name text, p_academic_year text, p_ai_policy text, p_ai_level_key text DEFAULT NULL
)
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
  v_level_policy text;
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
  -- AI-RAZINE-KOLEGIJ-SRV: a level, when named, is one usable now in the
  -- caller's institution, and the policy sent with it is the level's.
  IF p_ai_level_key IS NOT NULL THEN
    v_level_policy := institution.usable_ai_level_policy(p_ai_level_key);
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END
       AND (p_ai_level_key IS NULL OR v_level_policy = p_ai_policy),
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

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, ai_level_key, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, p_ai_level_key, actor.user_id)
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

CREATE FUNCTION institution.admin_create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid, p_ai_level_key text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_holder uuid;
  v_ai_level_key text;
  v_level_policy text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, as hand_over_course
  -- (20261111233000): a revocation waits for this transaction, and one that
  -- committed first, even while this call waited for the row, leaves no row.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- AI-RAZINE-KOLEGIJ-SRV: a level, when named, is one usable now in the
  -- caller's institution, and the policy sent with it is the level's.
  IF p_ai_level_key IS NOT NULL THEN
    v_level_policy := institution.usable_ai_level_policy(p_ai_level_key);
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END
       AND (p_ai_level_key IS NULL OR v_level_policy = p_ai_policy),
       false)
     -- Two-person rule: the holder is someone other than the creating
     -- administrator, who may also hold the teacher role.
     OR p_holder_id IS NOT DISTINCT FROM actor.user_id
     -- A confirmed, unrevoked teacher of the caller's institution, held FOR
     -- SHARE so the role cannot be revoked until this commits.
     OR institution.lock_teacher_role(p_holder_id) IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, ai_level_key, created_by)
  VALUES (actor.institution_id, p_name, p_academic_year, p_ai_policy, p_ai_level_key, actor.user_id)
  ON CONFLICT (institution_id, created_by, academic_year, name) DO NOTHING
  RETURNING id INTO v_course;
  IF v_course IS NULL THEN
    SELECT c.id, c.ai_policy, c.ai_level_key INTO v_course, v_ai_policy, v_ai_level_key
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.created_by = actor.user_id
       AND c.academic_year = p_academic_year AND c.name = p_name;
    SELECT h.user_id INTO v_holder FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.valid_to IS NULL;
    IF v_ai_policy <> p_ai_policy OR coalesce(v_ai_level_key, v_ai_policy) <> coalesce(p_ai_level_key, p_ai_policy)
       OR v_holder IS DISTINCT FROM p_holder_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, p_holder_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, p_holder_id, actor.user_id);
  RETURN v_course;
END
$$;

REVOKE ALL ON FUNCTION institution.course_ai_level(institution.course), institution.usable_ai_level_policy(text),
  institution.course_ai_level_consistent(), institution.assignment_level_declaration(),
  institution.create_course(text, text, text, text), institution.teacher_open_course(text, text, text, text),
  institution.admin_create_course(text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.create_course(text, text, text, text),
  institution.teacher_open_course(text, text, text, text),
  institution.admin_create_course(text, text, text, uuid, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The three functions as 20261224840000, 20261224860000 and 20261224870000
-- left them.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.create_course(text, text, text, text);
DROP FUNCTION institution.teacher_open_course(text, text, text, text);
DROP FUNCTION institution.admin_create_course(text, text, text, uuid, text);

CREATE FUNCTION institution.create_course(p_name text, p_academic_year text, p_ai_policy text) RETURNS uuid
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

CREATE FUNCTION institution.teacher_open_course(p_name text, p_academic_year text, p_ai_policy text)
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

CREATE FUNCTION institution.admin_create_course(
  p_name text, p_academic_year text, p_ai_policy text, p_holder_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_course uuid;
  v_ai_policy text;
  v_holder uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The administrator role row FOR SHARE until the end, as hand_over_course
  -- (20261111233000): a revocation waits for this transaction, and one that
  -- committed first, even while this call waited for the row, leaves no row.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
     AND institution.role_in_force(r)
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked here, before the table constraints, whose errors quote the row.
  IF NOT coalesce(
       institution.is_plain_label(p_name)
       AND p_ai_policy IN ('prohibited', 'partially_allowed', 'encouraged')
       AND CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                ELSE false END,
       false)
     -- Two-person rule: the holder is someone other than the creating
     -- administrator, who may also hold the teacher role.
     OR p_holder_id IS NOT DISTINCT FROM actor.user_id
     -- A confirmed, unrevoked teacher of the caller's institution, held FOR
     -- SHARE so the role cannot be revoked until this commits.
     OR institution.lock_teacher_role(p_holder_id) IS NULL THEN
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
    SELECT h.user_id INTO v_holder FROM institution.course_holder h
     WHERE h.course_id = v_course AND h.valid_to IS NULL;
    IF v_ai_policy <> p_ai_policy OR v_holder IS DISTINCT FROM p_holder_id THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    RETURN v_course;
  END IF;
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (v_course, actor.institution_id, p_holder_id, 'teacher');
  INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
  VALUES (v_course, actor.institution_id, p_holder_id, actor.user_id);
  RETURN v_course;
END
$$;

REVOKE ALL ON FUNCTION institution.create_course(text, text, text), institution.teacher_open_course(text, text, text),
  institution.admin_create_course(text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.create_course(text, text, text), institution.teacher_open_course(text, text, text),
  institution.admin_create_course(text, text, text, uuid) TO ductus_app;

DROP TRIGGER assignment_level_declaration ON institution.assignment;
DROP FUNCTION institution.assignment_level_declaration();
DROP TRIGGER course_ai_level ON institution.course;
DROP FUNCTION institution.course_ai_level_consistent();
DROP FUNCTION institution.usable_ai_level_policy(text);
DROP FUNCTION institution.course_ai_level(institution.course);
ALTER TABLE institution.course DROP COLUMN ai_level_key;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
