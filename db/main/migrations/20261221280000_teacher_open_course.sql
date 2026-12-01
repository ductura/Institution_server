-- migrate:up
-- NAS-KOLEGIJ-SRV (Ductus#2063; owner decision of 30 Nov 2026): a teacher MAY
-- open a course in their own institution, as a fallback only. The main path
-- stays as it is: the course comes from ISVU or the institution's
-- administrator opens it (institution.admin_create_course, 20261119150000).
-- The fallback is for a course ISVU did not assign or the administrator forgot.
--
-- audit.teacher_course_event: one append-only row per step, written only from
-- inside the three functions below, in the same transaction as the change.
--   opened  the teacher opened the course (actor = the teacher);
--   kept    an administrator took the course over as the institution's own;
--   merged  an administrator merged it into another course of the institution
--           and the same academic year (target_course_id).
-- A course is opened at most once and resolved at most once. A course without
-- an 'opened' row is not a teacher's course, and these functions refuse it.
--
-- institution.teacher_open_course(name, academic year, AI policy): only a
-- confirmed, unrevoked teacher of the session's institution (the role row FOR
-- SHARE until the end, as admin_create_course); the course is always in that
-- institution, no parameter names one. Before anything is written, a course of
-- the same institution and academic year whose name reads the same (case and
-- runs of white space ignored, institution.course_label_key) is looked for,
-- one that was merged away excepted. If there is one, nothing is written and
-- the answer is 'existing' with that course's id, name and year and whether
-- the teacher is already its member, so the client can offer it instead of a
-- second course; a course merged away stands for the course it was merged
-- into. Otherwise the course is created, the teacher becomes its
-- first teacher and its open holder (assigned by themselves), the 'opened' row
-- is written and an enrolment code valid for 30 days is issued through
-- institution.create_enrollment_code (so the code is stored only hashed, as
-- every code). The answer is 'created' with the code, returned only here.
-- Concurrent openings of the same name and year take turns on an advisory
-- lock, so two teachers cannot both open it; an administrator's course
-- created in the same instant is not serialised with it and is what 'merged'
-- is for.
--
-- institution.admin_teacher_courses(): for a confirmed administrator of the
-- session's institution, every course a teacher opened there with its state
-- (pending, kept, merged) and, while it is pending, the oldest course of the
-- same institution, year and name key that no teacher opened, as the course
-- to merge it into. Teachers are named by id only.
--
-- institution.admin_resolve_teacher_course(course, resolution, target):
-- for a confirmed administrator (role row FOR SHARE). 'kept' takes no target.
-- 'merged' needs a target: another course of the institution and the same
-- academic year that was not merged away itself; the opened course must have
-- no assignment yet (ZD409), since assignments and works are not moved, and
-- a trigger on institution.assignment refuses one on a merged course (ZD409),
-- serialised with the merge on the course row; a trigger on
-- institution.course_member refuses a new membership of it the same way (ZD403). Every
-- open member of the opened course becomes an open member of the target in
-- the same role unless already one there, the opened course's memberships and
-- holder are closed, and its active enrolment code is revoked (written to
-- audit.enrollment_code_event as 'revoked' by the administrator). The same
-- resolution again answers the same; another one is ZD409. A course of
-- another institution, or one no teacher opened, is ZD404 as nonexistent.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA audit TO ductus_identity;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE audit.teacher_course_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opened', 'kept', 'merged')),
  target_course_id uuid,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  CHECK ((kind = 'merged') = (target_course_id IS NOT NULL)),
  CHECK (target_course_id <> course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (target_course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE UNIQUE INDEX teacher_course_event_opened_idx
  ON audit.teacher_course_event (course_id) WHERE kind = 'opened';
CREATE UNIQUE INDEX teacher_course_event_resolved_idx
  ON audit.teacher_course_event (course_id) WHERE kind <> 'opened';
CREATE INDEX teacher_course_event_institution_idx
  ON audit.teacher_course_event (institution_id, occurred_at);
CREATE INDEX teacher_course_event_target_idx
  ON audit.teacher_course_event (target_course_id) WHERE target_course_id IS NOT NULL;

CREATE TRIGGER teacher_course_event_append_only BEFORE UPDATE OR DELETE ON audit.teacher_course_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER teacher_course_event_no_truncate BEFORE TRUNCATE ON audit.teacher_course_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

-- As enrollment_code_event: forced RLS with only the owner's policy and no
-- privilege for any other role (the client never writes the audit trail).
ALTER TABLE audit.teacher_course_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.teacher_course_event FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_course_event_owner ON audit.teacher_course_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- How two course names compare for a duplicate: case and runs of white space
-- ignored. Private helper of the functions below.
CREATE FUNCTION institution.course_label_key(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(p_name), '\s+', ' ', 'g')) $$;

-- A confirmed, unrevoked administrator of the session's institution, the row
-- FOR SHARE until the end (as admin_create_course); ZD403 otherwise.
CREATE FUNCTION institution.lock_admin_role() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM app.current_actor() a
    JOIN institution.institution_role r ON r.institution_id = a.institution_id AND r.user_id = a.user_id
   WHERE r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
   FOR SHARE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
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

CREATE FUNCTION institution.admin_teacher_courses()
RETURNS TABLE (
  course_id uuid, course_name text, academic_year text, ai_policy text, opened_by uuid,
  opened_at timestamptz, state text, resolved_at timestamptz, merged_into uuid, similar_course_id uuid
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
                    AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT c.id, c.name, c.academic_year, c.ai_policy, o.actor_id, o.occurred_at,
         coalesce(r.kind, 'pending'), r.occurred_at, r.target_course_id,
         CASE WHEN r.kind IS NULL THEN (
           SELECT s.id FROM institution.course s
            WHERE s.institution_id = c.institution_id AND s.academic_year = c.academic_year
              AND s.id <> c.id AND institution.course_label_key(s.name) = institution.course_label_key(c.name)
              AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e WHERE e.course_id = s.id)
            ORDER BY s.created_at, s.id LIMIT 1)
         END
    FROM audit.teacher_course_event o
    JOIN institution.course c ON c.id = o.course_id AND c.institution_id = o.institution_id
    LEFT JOIN audit.teacher_course_event r ON r.course_id = o.course_id AND r.kind <> 'opened'
   WHERE o.institution_id = actor.institution_id AND o.kind = 'opened'
   ORDER BY o.occurred_at DESC, c.id;
END
$$;

CREATE FUNCTION institution.admin_resolve_teacher_course(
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

-- Joining a closed course is refused; so is issuing a new code for it.
CREATE OR REPLACE FUNCTION institution.create_enrollment_code(p_course_id uuid, p_valid_until timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_code text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(p_valid_until > now() AND p_valid_until <= now() + interval '1 year', false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Two teachers at once: the second waits here, then replaces the first code.
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = actor.institution_id FOR UPDATE;
  -- Authorize again in a new statement after a concurrent merge released the course lock.
  IF NOT FOUND OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher'
     OR EXISTS (SELECT 1 FROM audit.teacher_course_event e
                 WHERE e.course_id = p_course_id AND e.institution_id = actor.institution_id AND e.kind = 'merged') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  WITH ended AS (
    UPDATE institution.course_enrollment_code e SET active = false
     WHERE e.course_id = p_course_id AND e.active
    RETURNING e.id
  )
  INSERT INTO audit.enrollment_code_event (institution_id, course_id, code_id, kind, actor_id, occurred_at)
  SELECT actor.institution_id, p_course_id, ended.id, 'replaced', actor.user_id, now() FROM ended;
  v_code := upper(encode(
    substring(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())) FROM 1 FOR 8), 'hex'
  ));
  INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, created_by)
  VALUES (p_course_id, sha256(convert_to(v_code, 'UTF8')), p_valid_until, actor.user_id);
  RETURN concat_ws('-', substr(v_code, 1, 4), substr(v_code, 5, 4), substr(v_code, 9, 4), substr(v_code, 13, 4));
END
$$;

-- No assignment on a course merged away. Every insert first takes the course
-- row FOR KEY SHARE, which waits for a merge holding it FOR UPDATE; the check
-- after it reads the merge once that committed (a new statement, a new
-- snapshot), so an assignment created while a merge runs is refused instead of
-- landing on the closed course. The other order is the merge's own check: it
-- waits for this lock, then sees the assignment and refuses (ZD409).
CREATE FUNCTION institution.refuse_merged_course_assignment() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM institution.course c WHERE c.id = NEW.course_id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM audit.teacher_course_event e
              WHERE e.course_id = NEW.course_id AND e.kind = 'merged') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER assignment_not_on_merged_course BEFORE INSERT ON institution.assignment
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_merged_course_assignment();

-- No new membership of a course merged away (orchestrator review on #1186):
-- enroll_with_code reads the code without a lock, so its insert could wait for
-- a merge on the course row and land after it, leaving a student alone in the
-- closed course. The same protocol as the assignment trigger above: the course
-- row FOR KEY SHARE first, then the merge is read. ZD403, which enrolment
-- answers as a refusal; the merge itself only inserts into its target.
CREATE FUNCTION institution.refuse_merged_course_member() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM institution.course c WHERE c.id = NEW.course_id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM audit.teacher_course_event e
              WHERE e.course_id = NEW.course_id AND e.kind = 'merged') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER course_member_not_on_merged_course BEFORE INSERT ON institution.course_member
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_merged_course_member();

REVOKE ALL ON FUNCTION institution.course_label_key(text), institution.lock_admin_role(),
  institution.refuse_merged_course_assignment(), institution.refuse_merged_course_member(),
  institution.teacher_open_course(text, text, text), institution.admin_teacher_courses(),
  institution.admin_resolve_teacher_course(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.teacher_open_course(text, text, text), institution.admin_teacher_courses(),
  institution.admin_resolve_teacher_course(uuid, text, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA audit FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA audit TO ductus_identity;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP TRIGGER course_member_not_on_merged_course ON institution.course_member;
DROP FUNCTION institution.refuse_merged_course_member();
DROP TRIGGER assignment_not_on_merged_course ON institution.assignment;
DROP FUNCTION institution.refuse_merged_course_assignment();
DROP FUNCTION institution.admin_resolve_teacher_course(uuid, text, uuid);
DROP FUNCTION institution.admin_teacher_courses();
DROP FUNCTION institution.teacher_open_course(text, text, text);
DROP FUNCTION institution.lock_admin_role();
DROP FUNCTION institution.course_label_key(text);
CREATE OR REPLACE FUNCTION institution.create_enrollment_code(p_course_id uuid, p_valid_until timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_code text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(p_valid_until > now() AND p_valid_until <= now() + interval '1 year', false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Two teachers at once: the second waits here, then replaces the first code.
  PERFORM 1 FROM institution.course c WHERE c.id = p_course_id FOR UPDATE;
  WITH ended AS (
    UPDATE institution.course_enrollment_code e SET active = false
     WHERE e.course_id = p_course_id AND e.active
    RETURNING e.id
  )
  INSERT INTO audit.enrollment_code_event (institution_id, course_id, code_id, kind, actor_id, occurred_at)
  SELECT actor.institution_id, p_course_id, ended.id, 'replaced', actor.user_id, now() FROM ended;
  v_code := upper(encode(
    substring(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())) FROM 1 FOR 8), 'hex'
  ));
  INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, created_by)
  VALUES (p_course_id, sha256(convert_to(v_code, 'UTF8')), p_valid_until, actor.user_id);
  RETURN concat_ws('-', substr(v_code, 1, 4), substr(v_code, 5, 4), substr(v_code, 9, 4), substr(v_code, 13, 4));
END
$$;
DROP TABLE audit.teacher_course_event;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA audit FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
