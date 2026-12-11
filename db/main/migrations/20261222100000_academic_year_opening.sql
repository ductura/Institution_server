-- migrate:up
-- NF-A-NOVA-GODINA-SRV (Ductus#2064; orchestrator 6 Dec 2026): opening an
-- academic year. In two steps, both only for a confirmed, unrevoked
-- administrator of the session's institution (the role row FOR SHARE until the
-- end, institution.lock_admin_role, ZD403 otherwise):
--
-- institution.admin_prepare_year_opening(academic year): the draft of the year
-- (YYYY/YYYY+1 from 2000, else ZD422) in the session's institution. Every course of the
-- year before, one merged away excepted (audit.teacher_course_event), becomes
-- one row of the draft with its name, AI policy, open holder and the names of
-- its seminar groups, ordered by name key (institution.course_label_key),
-- creation time and id, and an action:
--   exists     the new year already has a course of that name key (one merged
--              away excepted); courseId is the oldest such course;
--   same_name  an earlier row of the draft has the same name key;
--   no_holder  the course has no open holder, or its holder is no longer a
--              confirmed, unrevoked teacher of the institution;
--   create     confirming creates it.
-- Nothing about students, works, assignments, submissions, enrolment codes,
-- group members or group teachers is read into the draft or copied. The
-- draft also holds the institution's settings and templates as they stand: the
-- latest version of the faculty rules of each kind of work, of the milestone
-- template and of the work template of each kind of work. The answer carries
-- them next to the settings the year before was opened with (null if it was
-- not opened this way): that and the actions are the overview of differences.
-- Preparing again while the draft is not confirmed recomputes it; if nothing
-- differs, nothing is written and the same draft (same revision) is answered,
-- otherwise the rows are replaced and the revision is one higher. A confirmed
-- year is answered as it is, unchanged. More than 1000 courses in the year
-- before is ZD422. Preparations of one institution and year take turns on an
-- advisory lock.
--
-- institution.admin_confirm_year_opening(opening, revision): the opening of
-- the session's institution (another institution's, an unknown one: ZD404 as
-- nonexistent) at exactly that revision (else ZD409, so a draft replaced since
-- the administrator looked at it is never confirmed). For every row whose
-- action is create, in order: the course is created in the new year with the
-- row's name and AI policy (created by the administrator), the holder becomes
-- its first teacher and open holder (assigned by the administrator) and its
-- seminar groups are created with the row's names, empty. Each name key takes
-- the advisory lock institution.teacher_open_course takes, and if meanwhile
-- the new year got a course of that key, or the holder lost the teacher role,
-- it is ZD409 and nothing is written: prepare again. Then the opening is
-- confirmed (who, when) and never changes again. Confirming the same revision
-- again answers the confirmed opening and writes nothing.
--
-- Both answer the opening as one jsonb object (institution.year_opening_json),
-- the shape of the routes institution.admin-year-openings.post and
-- institution.admin-year-opening-confirmation.post.
--
-- The two tables are reached only through these functions: forced RLS with
-- the owner's policy only and no privilege for any other role.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.year_opening (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  academic_year text NOT NULL CHECK (
    academic_year ~ '^[0-9]{4}/[0-9]{4}$'
    AND right(academic_year, 4)::integer = left(academic_year, 4)::integer + 1),
  source_year text NOT NULL,
  state text NOT NULL CHECK (state IN ('draft', 'confirmed')),
  revision integer NOT NULL CHECK (revision >= 1),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL,
  confirmed_by uuid,
  confirmed_at timestamptz,
  UNIQUE (institution_id, academic_year),
  UNIQUE (id, institution_id),
  FOREIGN KEY (prepared_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (confirmed_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (source_year = (left(academic_year, 4)::integer - 1)::text || '/' || left(academic_year, 4)),
  CHECK ((state = 'confirmed') = (confirmed_by IS NOT NULL)),
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);
CREATE INDEX year_opening_prepared_by_idx ON institution.year_opening (prepared_by);
CREATE INDEX year_opening_confirmed_by_idx ON institution.year_opening (confirmed_by) WHERE confirmed_by IS NOT NULL;

CREATE TABLE institution.year_opening_course (
  opening_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  source_course_id uuid NOT NULL,
  name text NOT NULL,
  ai_policy text NOT NULL,
  holder_id uuid,
  groups text[] NOT NULL,
  action text NOT NULL CHECK (action IN ('create', 'exists', 'same_name', 'no_holder')),
  course_id uuid,
  PRIMARY KEY (opening_id, source_course_id),
  UNIQUE (opening_id, position),
  FOREIGN KEY (opening_id, institution_id) REFERENCES institution.year_opening (id, institution_id),
  FOREIGN KEY (source_course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (holder_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (action <> 'exists' OR course_id IS NOT NULL),
  CHECK (action IN ('exists', 'create') OR course_id IS NULL)
);
CREATE INDEX year_opening_course_source_idx ON institution.year_opening_course (source_course_id);
CREATE INDEX year_opening_course_course_idx ON institution.year_opening_course (course_id) WHERE course_id IS NOT NULL;
CREATE INDEX year_opening_course_holder_idx ON institution.year_opening_course (holder_id) WHERE holder_id IS NOT NULL;

-- A confirmed opening and its rows never change; neither is ever deleted
-- once confirmed, and an opening is never deleted.
CREATE FUNCTION institution.reject_year_opening_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.state = 'draft' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'year opening is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER year_opening_immutable BEFORE UPDATE OR DELETE ON institution.year_opening
  FOR EACH ROW EXECUTE FUNCTION institution.reject_year_opening_change();
CREATE TRIGGER year_opening_no_truncate BEFORE TRUNCATE ON institution.year_opening
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_year_opening_change();

CREATE FUNCTION institution.reject_year_opening_course_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    IF EXISTS (SELECT 1 FROM institution.year_opening o WHERE o.id = OLD.opening_id AND o.state = 'draft') THEN
      IF TG_OP = 'UPDATE' THEN
        RETURN NEW;
      END IF;
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'confirmed year opening is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER year_opening_course_immutable BEFORE UPDATE OR DELETE ON institution.year_opening_course
  FOR EACH ROW EXECUTE FUNCTION institution.reject_year_opening_course_change();
CREATE TRIGGER year_opening_course_no_truncate BEFORE TRUNCATE ON institution.year_opening_course
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_year_opening_course_change();

ALTER TABLE institution.year_opening ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.year_opening FORCE ROW LEVEL SECURITY;
CREATE POLICY year_opening_owner ON institution.year_opening
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.year_opening_course ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.year_opening_course FORCE ROW LEVEL SECURITY;
CREATE POLICY year_opening_course_owner ON institution.year_opening_course
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.year_opening, institution.year_opening_course FROM PUBLIC, ductus_app;

-- An instant as the server writes it (Date.prototype.toISOString); null stays null.
CREATE FUNCTION institution.year_opening_instant(p_at timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT pg_catalog.to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

-- The institution's settings and templates as they stand: the latest version of each.
CREATE FUNCTION institution.year_opening_settings(p_institution_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'facultyRules', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('workType', v.work_type, 'version', v.version)
                                  ORDER BY v.work_type)
        FROM (SELECT f.work_type, max(f.version_no) AS version FROM institution.faculty_rule_version f
               WHERE f.institution_id = p_institution_id GROUP BY f.work_type) v), '[]'::jsonb),
    'milestoneTemplate', (SELECT max(m.version) FROM institution.milestone_template_version m
                           WHERE m.institution_id = p_institution_id),
    'workTemplates', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('workType', v.work_type, 'version', v.version)
                                  ORDER BY v.work_type)
        FROM (SELECT w.work_type, max(w.version) AS version FROM institution.work_template_version w
               WHERE w.institution_id = p_institution_id GROUP BY w.work_type) v), '[]'::jsonb))
$$;

-- The rows of an opening as the routes answer them, in order.
CREATE FUNCTION institution.year_opening_rows(p_opening_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'sourceCourseId', c.source_course_id, 'name', c.name, 'aiPolicy', c.ai_policy,
           'holderId', c.holder_id, 'groups', pg_catalog.to_jsonb(c.groups), 'action', c.action,
           'courseId', c.course_id) ORDER BY c.position), '[]'::jsonb)
    FROM institution.year_opening_course c WHERE c.opening_id = p_opening_id
$$;

CREATE FUNCTION institution.year_opening_json(p_opening_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'openingId', o.id, 'academicYear', o.academic_year, 'sourceYear', o.source_year,
    'state', o.state, 'revision', o.revision,
    'preparedAt', institution.year_opening_instant(o.prepared_at),
    'confirmedAt', institution.year_opening_instant(o.confirmed_at),
    'courses', institution.year_opening_rows(o.id),
    'settings', o.settings,
    'previousSettings', (SELECT p.settings FROM institution.year_opening p
                          WHERE p.institution_id = o.institution_id AND p.academic_year = o.source_year
                            AND p.state = 'confirmed'))
    FROM institution.year_opening o WHERE o.id = p_opening_id
$$;

-- The oldest course of the institution, year and name key that was not merged away.
CREATE FUNCTION institution.year_opening_existing(p_institution_id uuid, p_year text, p_key text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT t.id FROM institution.course t
   WHERE t.institution_id = p_institution_id AND t.academic_year = p_year
     AND institution.course_label_key(t.name) = p_key
     AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                      WHERE e.course_id = t.id AND e.institution_id = p_institution_id AND e.kind = 'merged')
   ORDER BY t.created_at, t.id
   LIMIT 1
$$;

CREATE FUNCTION institution.admin_prepare_year_opening(p_academic_year text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_source text;
  v_open record;
  v_courses jsonb;
  v_count bigint;
  v_settings jsonb;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF NOT coalesce(
       CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
            THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                 AND left(p_academic_year, 4)::integer >= 2000
            ELSE false END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_source := (left(p_academic_year, 4)::integer - 1)::text || '/' || left(p_academic_year, 4);
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.year_opening:' || actor.institution_id || ':' || p_academic_year, 0));

  SELECT o.id, o.state, o.revision, o.settings INTO v_open
    FROM institution.year_opening o
   WHERE o.institution_id = actor.institution_id AND o.academic_year = p_academic_year
     FOR UPDATE;
  IF FOUND AND v_open.state = 'confirmed' THEN
    RETURN institution.year_opening_json(v_open.id);
  END IF;

  WITH src AS (
    SELECT c.id, c.name, c.ai_policy, c.created_at,
           institution.course_label_key(c.name) AS k,
           h.user_id AS holder_id,
           (h.user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM institution.institution_role r
               WHERE r.institution_id = actor.institution_id AND r.user_id = h.user_id AND r.role = 'teacher'
                 AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)) AS holder_ok,
           coalesce((SELECT jsonb_agg(g.name ORDER BY g.name) FROM institution.seminar_group g
                      WHERE g.course_id = c.id AND g.institution_id = actor.institution_id), '[]'::jsonb) AS groups
      FROM institution.course c
      LEFT JOIN institution.course_holder h
        ON h.course_id = c.id AND h.institution_id = actor.institution_id AND h.valid_to IS NULL
     WHERE c.institution_id = actor.institution_id AND c.academic_year = v_source
       AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                        WHERE e.course_id = c.id AND e.institution_id = actor.institution_id AND e.kind = 'merged')
  ), ranked AS (
    SELECT s.*, row_number() OVER (PARTITION BY s.k ORDER BY s.created_at, s.id) AS rn,
           institution.year_opening_existing(actor.institution_id, p_academic_year, s.k) AS existing_id
      FROM src s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'sourceCourseId', r.id, 'name', r.name, 'aiPolicy', r.ai_policy, 'holderId', r.holder_id,
           'groups', r.groups,
           'action', CASE WHEN r.existing_id IS NOT NULL THEN 'exists'
                          WHEN r.rn > 1 THEN 'same_name'
                          WHEN NOT r.holder_ok THEN 'no_holder'
                          ELSE 'create' END,
           'courseId', r.existing_id) ORDER BY r.k, r.created_at, r.id), '[]'::jsonb),
         count(*)
    INTO v_courses, v_count
    FROM ranked r;
  IF v_count > 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_settings := institution.year_opening_settings(actor.institution_id);

  IF v_open.id IS NULL THEN
    INSERT INTO institution.year_opening
      (institution_id, academic_year, source_year, state, revision, settings, prepared_by, prepared_at)
    VALUES (actor.institution_id, p_academic_year, v_source, 'draft', 1, v_settings, actor.user_id, now())
    RETURNING id INTO v_id;
  ELSIF v_open.settings = v_settings AND institution.year_opening_rows(v_open.id) = v_courses THEN
    RETURN institution.year_opening_json(v_open.id);
  ELSE
    v_id := v_open.id;
    DELETE FROM institution.year_opening_course c WHERE c.opening_id = v_id;
    UPDATE institution.year_opening o
       SET revision = o.revision + 1, settings = v_settings, prepared_by = actor.user_id, prepared_at = now()
     WHERE o.id = v_id;
  END IF;
  INSERT INTO institution.year_opening_course
    (opening_id, institution_id, position, source_course_id, name, ai_policy, holder_id, groups, action, course_id)
  SELECT v_id, actor.institution_id, e.pos, (e.x ->> 'sourceCourseId')::uuid, e.x ->> 'name', e.x ->> 'aiPolicy',
         (e.x ->> 'holderId')::uuid, ARRAY(SELECT jsonb_array_elements_text(e.x -> 'groups')),
         e.x ->> 'action', (e.x ->> 'courseId')::uuid
    FROM jsonb_array_elements(v_courses) WITH ORDINALITY AS e (x, pos);
  RETURN institution.year_opening_json(v_id);
END
$$;

CREATE FUNCTION institution.admin_confirm_year_opening(p_opening_id uuid, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_year text;
  v_open record;
  r record;
  v_key text;
  v_course uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  SELECT o.academic_year INTO v_year FROM institution.year_opening o
   WHERE o.id = p_opening_id AND o.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The lock of admin_prepare_year_opening first, then the row, as it does.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.year_opening:' || actor.institution_id || ':' || v_year, 0));
  SELECT o.state, o.revision INTO v_open FROM institution.year_opening o WHERE o.id = p_opening_id FOR UPDATE;
  IF p_revision IS NULL OR v_open.revision <> p_revision THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_open.state = 'confirmed' THEN
    RETURN institution.year_opening_json(p_opening_id);
  END IF;

  FOR r IN
    SELECT c.source_course_id, c.name, c.ai_policy, c.holder_id, c.groups
      FROM institution.year_opening_course c
     WHERE c.opening_id = p_opening_id AND c.action = 'create'
     ORDER BY c.position
  LOOP
    v_key := institution.course_label_key(r.name);
    -- The lock teacher_open_course takes for this name key and year.
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'institution.teacher_open_course:' || actor.institution_id || ':' || v_year || ':' || v_key, 0));
    IF institution.year_opening_existing(actor.institution_id, v_year, v_key) IS NOT NULL
       OR r.holder_id IS NULL OR institution.lock_teacher_role(r.holder_id) IS NULL THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
    VALUES (actor.institution_id, r.name, v_year, r.ai_policy, actor.user_id)
    RETURNING id INTO v_course;
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    VALUES (v_course, actor.institution_id, r.holder_id, 'teacher');
    INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
    VALUES (v_course, actor.institution_id, r.holder_id, actor.user_id);
    INSERT INTO institution.seminar_group (course_id, institution_id, name, created_by)
    SELECT v_course, actor.institution_id, g.name, actor.user_id FROM unnest(r.groups) AS g (name);
    UPDATE institution.year_opening_course c SET course_id = v_course
     WHERE c.opening_id = p_opening_id AND c.source_course_id = r.source_course_id;
  END LOOP;

  UPDATE institution.year_opening o SET state = 'confirmed', confirmed_by = actor.user_id, confirmed_at = now()
   WHERE o.id = p_opening_id;
  RETURN institution.year_opening_json(p_opening_id);
END
$$;

REVOKE ALL ON FUNCTION institution.reject_year_opening_change(), institution.reject_year_opening_course_change(),
  institution.year_opening_instant(timestamptz), institution.year_opening_settings(uuid),
  institution.year_opening_rows(uuid), institution.year_opening_json(uuid),
  institution.year_opening_existing(uuid, text, text), institution.admin_prepare_year_opening(text),
  institution.admin_confirm_year_opening(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_prepare_year_opening(text),
  institution.admin_confirm_year_opening(uuid, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.admin_confirm_year_opening(uuid, integer);
DROP FUNCTION institution.admin_prepare_year_opening(text);
DROP FUNCTION institution.year_opening_existing(uuid, text, text);
DROP FUNCTION institution.year_opening_json(uuid);
DROP FUNCTION institution.year_opening_rows(uuid);
DROP FUNCTION institution.year_opening_settings(uuid);
DROP FUNCTION institution.year_opening_instant(timestamptz);
DROP TABLE institution.year_opening_course;
DROP TABLE institution.year_opening;
DROP FUNCTION institution.reject_year_opening_course_change();
DROP FUNCTION institution.reject_year_opening_change();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
