-- migrate:up
-- NF-KOL-TJEDNI-SRV kol-tjedni-plan-srv (Ductus#2064; Daniel 7 Dec 2026, through Design Studio):
-- the weekly plan of a course. Week by week the teacher uploads the presentations and the
-- literature of the week and links the assignments of the course for the week's seminar; the
-- students of the course read the plan and download its files.
--
--   institution.course_week                 one week of a course's plan: its number (1 to 60), an
--                                           optional title, first day and note
--   institution.course_week_material        a presentation or literature of a week: a stored file
--                                           (PDF, PPTX, DOCX) or an https link; removed, never
--                                           deleted (removed_at), so the record of what students
--                                           could read stays
--   institution.course_week_assignment      an assignment of the same course linked to a week
--
--   institution.course_weekly_plan(course)  the plan, for the course's student or teacher
--   institution.set_course_week(...)        the teacher writes a week: title, first day, note and
--                                           the linked assignments, all at once (idempotent)
--   institution.add_course_week_material    the teacher adds a file or a link to a week (the week
--                                           is made when it is not there yet)
--   institution.remove_course_week_material the teacher removes a material of the course
--   institution.read_course_week_material   one stored file's record, for the course's student or
--                                           teacher (the path that reads the bytes)
--
-- Who may comes from the relation, never the role alone (C-23). Reading: an open student member
-- of the course, its open holder or a member of its teaching team (institution.course_page_relation,
-- 20261221720000), within the reader's institution; anyone else is ZD404, so another's course and
-- one that does not exist read the same. Writing: the open holder or an open teacher of the course
-- itself with a confirmed teacher role (institution.course_rules_role, 20261221750000): another
-- course, an unknown and a null course are ZD404, anyone else of the institution ZD403.
--
-- The bytes of a file are never in the database: the server stores them before the row is written
-- and the row names them (storage_ref, sha256, byte_size), as work attachments do (20261120233000).
-- Bounds: 30 materials a week, 300 MiB of files a course, a file at most 10 MiB, 20 linked
-- assignments a week. Errors carry no input: ZD401 no session, ZD403 no relation for writing, ZD404
-- no course, week or material, ZD422 invalid input or a bound reached.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.course_week (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  week_number smallint NOT NULL CHECK (week_number BETWEEN 1 AND 60),
  title text CHECK (institution.is_plain_label(title)),
  starts_on date CHECK (starts_on BETWEEN DATE '2000-01-01' AND DATE '2999-12-31'),
  note text CHECK (institution.is_course_rule_text(note)),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (institution_id, course_id, week_number),
  UNIQUE (id, institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id)
);
ALTER TABLE institution.course_week ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_week FORCE ROW LEVEL SECURITY;
CREATE POLICY course_week_owner ON institution.course_week
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE institution.course_week_material (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  week_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('presentation', 'literature')),
  title text NOT NULL CHECK (institution.is_plain_label(title)),
  -- A stored file: its name as uploaded, type, size, SHA-256 of the exact bytes and where the
  -- storage adapter keeps them. A link: only link_url. Never both.
  file_name text CHECK (institution.is_plain_label(file_name)),
  media_type text CHECK (media_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  byte_size integer CHECK (byte_size BETWEEN 1 AND 10485760),
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_ref text CHECK (char_length(storage_ref) <= 1024 AND storage_ref ~ '^[!-~]+$'),
  link_url text CHECK (institution.is_course_link(link_url)),
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  removed_by uuid,
  removed_at timestamptz,
  CHECK ((file_name IS NULL) = (media_type IS NULL) AND (media_type IS NULL) = (byte_size IS NULL)
         AND (byte_size IS NULL) = (sha256 IS NULL) AND (sha256 IS NULL) = (storage_ref IS NULL)),
  CHECK ((storage_ref IS NULL) <> (link_url IS NULL)),
  CHECK ((removed_by IS NULL) = (removed_at IS NULL)),
  FOREIGN KEY (week_id, institution_id, course_id)
    REFERENCES institution.course_week (id, institution_id, course_id),
  FOREIGN KEY (added_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (removed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX course_week_material_week_idx ON institution.course_week_material (week_id);
CREATE INDEX course_week_material_course_idx ON institution.course_week_material (course_id);
ALTER TABLE institution.course_week_material ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_week_material FORCE ROW LEVEL SECURITY;
CREATE POLICY course_week_material_owner ON institution.course_week_material
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE institution.course_week_assignment (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  week_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  PRIMARY KEY (week_id, assignment_id),
  FOREIGN KEY (week_id, institution_id, course_id)
    REFERENCES institution.course_week (id, institution_id, course_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX course_week_assignment_assignment_idx ON institution.course_week_assignment (assignment_id);
ALTER TABLE institution.course_week_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_week_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY course_week_assignment_owner ON institution.course_week_assignment
  TO ductus_identity USING (true) WITH CHECK (true);

-- The plan of a course as JSON: the weeks in order, each with its materials (oldest first, then by
-- id; removed ones left out) and its linked assignments (by due time of the current version, then
-- by id). The institution is the course's, never a parameter. The shape is the contract's (server/contracts/routes/course-weekly-plan.ts).
CREATE FUNCTION institution.course_weekly_plan_of(p_course_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'weekNumber', w.week_number,
      'title', w.title,
      'startsOn', to_char(w.starts_on, 'YYYY-MM-DD'),
      'note', w.note,
      'materials', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'materialId', m.id,
            'kind', m.kind,
            'title', m.title,
            'fileName', m.file_name,
            'mediaType', m.media_type,
            'byteSize', m.byte_size,
            'url', m.link_url,
            'addedAt', to_char(m.added_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          ORDER BY m.added_at, m.id)
          FROM institution.course_week_material m
         WHERE m.institution_id = w.institution_id AND m.week_id = w.id AND m.removed_at IS NULL),
        '[]'::jsonb),
      'assignments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
            'assignmentId', a.id,
            'title', v.title,
            'dueAt', to_char(v.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          ORDER BY v.due_at, a.id)
          FROM institution.course_week_assignment l
          JOIN institution.assignment a
            ON a.id = l.assignment_id AND a.institution_id = l.institution_id
          JOIN institution.assignment_version v
            ON v.assignment_id = a.id AND v.version_no = a.current_version
         WHERE l.institution_id = w.institution_id AND l.week_id = w.id),
        '[]'::jsonb))
    ORDER BY w.week_number), '[]'::jsonb)
  FROM institution.course_week w
  JOIN institution.course c ON c.id = w.course_id AND c.institution_id = w.institution_id
  WHERE w.course_id = p_course_id
$$;
REVOKE ALL ON FUNCTION institution.course_weekly_plan_of(uuid) FROM PUBLIC;

-- The plan of a course for its student or teacher, with the caller's relation ('student' or
-- 'teacher'); anyone else, another institution's, an unknown and a null course are ZD404.
CREATE FUNCTION institution.course_weekly_plan(p_course_id uuid)
RETURNS TABLE (relation text, weeks jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_relation text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_relation := institution.course_page_relation(v_user, p_course_id);
  IF v_relation IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT v_relation, institution.course_weekly_plan_of(p_course_id);
END
$$;
REVOKE ALL ON FUNCTION institution.course_weekly_plan(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.course_weekly_plan(uuid) TO ductus_app;

-- The teacher writes one week: title, first day, note and the linked assignments replace what the
-- week had, all at once; the same week again changes nothing (changed false). Every linked
-- assignment must be an assignment of the same course, each once, at most 20 (else ZD422).
CREATE FUNCTION institution.set_course_week(p_course_id uuid, p_week_number integer, p_title text,
                                            p_starts_on date, p_note text, p_assignment_ids uuid[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_week institution.course_week;
  v_old uuid[];
  v_new uuid[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM institution.course_rules_role(v_user, p_course_id);
  IF NOT coalesce(p_week_number BETWEEN 1 AND 60, false)
     OR NOT coalesce(p_title IS NULL OR institution.is_plain_label(p_title), false)
     OR NOT coalesce(p_note IS NULL OR institution.is_course_rule_text(p_note), false)
     OR NOT coalesce(p_title IS NULL OR institution.utf16_length(p_title) <= 200, false)
     OR NOT coalesce(p_note IS NULL OR institution.utf16_length(p_note) <= 2000, false)
     OR NOT coalesce(p_starts_on IS NULL
                     OR p_starts_on BETWEEN DATE '2000-01-01' AND DATE '2999-12-31', false)
     OR p_assignment_ids IS NULL
     OR coalesce(array_length(p_assignment_ids, 1), 0) > 20
     OR array_position(p_assignment_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(p_assignment_ids) x)
          <> coalesce(array_length(p_assignment_ids, 1), 0)
     OR EXISTS (SELECT 1 FROM unnest(p_assignment_ids) x
                 WHERE NOT EXISTS (SELECT 1 FROM institution.assignment a
                                    WHERE a.id = x AND a.institution_id = v_institution
                                      AND a.course_id = p_course_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('course_week:' || p_course_id, 0));
  SELECT * INTO v_week FROM institution.course_week w
   WHERE w.institution_id = v_institution AND w.course_id = p_course_id
     AND w.week_number = p_week_number;
  SELECT coalesce(array_agg(x ORDER BY x), '{}') INTO v_new FROM unnest(p_assignment_ids) x;
  IF v_week.id IS NOT NULL THEN
    SELECT coalesce(array_agg(l.assignment_id ORDER BY l.assignment_id), '{}') INTO v_old
      FROM institution.course_week_assignment l WHERE l.week_id = v_week.id;
    IF v_week.title IS NOT DISTINCT FROM p_title AND v_week.starts_on IS NOT DISTINCT FROM p_starts_on
       AND v_week.note IS NOT DISTINCT FROM p_note AND v_old = v_new THEN
      RETURN false;
    END IF;
    UPDATE institution.course_week w
       SET title = p_title, starts_on = p_starts_on, note = p_note, updated_at = statement_timestamp()
     WHERE w.id = v_week.id;
    DELETE FROM institution.course_week_assignment l WHERE l.week_id = v_week.id;
  ELSE
    INSERT INTO institution.course_week AS w (institution_id, course_id, week_number, title, starts_on, note)
    VALUES (v_institution, p_course_id, p_week_number, p_title, p_starts_on, p_note)
    RETURNING w.* INTO v_week;
  END IF;
  INSERT INTO institution.course_week_assignment (institution_id, course_id, week_id, assignment_id)
  SELECT v_institution, p_course_id, v_week.id, x FROM unnest(v_new) x;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION institution.set_course_week(uuid, integer, text, date, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_course_week(uuid, integer, text, date, text, uuid[]) TO ductus_app;

-- The teacher adds a material to a week: a file the server has already stored (file name, type,
-- size, SHA-256, storage_ref) or an https link, never both. The week is made (without a title)
-- when it is not there yet. Returns the new material's id.
CREATE FUNCTION institution.add_course_week_material(p_course_id uuid, p_week_number integer,
                                                     p_kind text, p_title text, p_file_name text,
                                                     p_media_type text, p_byte_size integer,
                                                     p_sha256 text, p_storage_ref text, p_link_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_week uuid;
  v_id uuid;
  v_file boolean := p_storage_ref IS NOT NULL;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM institution.course_rules_role(v_user, p_course_id);
  IF NOT coalesce(p_week_number BETWEEN 1 AND 60, false)
     OR NOT coalesce(p_kind IN ('presentation', 'literature'), false)
     OR NOT coalesce(institution.is_plain_label(p_title) AND institution.utf16_length(p_title) <= 200, false)
     OR (v_file AND NOT coalesce(
           institution.is_plain_label(p_file_name) AND institution.utf16_length(p_file_name) <= 200
           AND p_media_type IN (
             'application/pdf',
             'application/vnd.openxmlformats-officedocument.presentationml.presentation',
             'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
           AND p_byte_size BETWEEN 1 AND 10485760
           AND p_sha256 ~ '^[0-9a-f]{64}$'
           AND char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$'
           AND p_link_url IS NULL, false))
     OR (NOT v_file AND NOT coalesce(
           institution.is_course_link(p_link_url) AND p_file_name IS NULL AND p_media_type IS NULL
           AND p_byte_size IS NULL AND p_sha256 IS NULL, false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per course at a time, so the bounds below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('course_week:' || p_course_id, 0));
  SELECT w.id INTO v_week FROM institution.course_week w
   WHERE w.institution_id = v_institution AND w.course_id = p_course_id
     AND w.week_number = p_week_number;
  IF v_week IS NULL THEN
    INSERT INTO institution.course_week AS w (institution_id, course_id, week_number)
    VALUES (v_institution, p_course_id, p_week_number)
    RETURNING w.id INTO v_week;
  END IF;
  IF (SELECT count(*) >= 30 FROM institution.course_week_material m
       WHERE m.week_id = v_week AND m.removed_at IS NULL)
     OR (v_file AND (SELECT coalesce(sum(m.byte_size), 0) + p_byte_size > 314572800
                       FROM institution.course_week_material m
                      WHERE m.institution_id = v_institution AND m.course_id = p_course_id
                        AND m.removed_at IS NULL)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.course_week_material AS m
    (institution_id, course_id, week_id, kind, title, file_name, media_type, byte_size, sha256,
     storage_ref, link_url, added_by)
  VALUES (v_institution, p_course_id, v_week, p_kind, p_title,
          CASE WHEN v_file THEN p_file_name END, CASE WHEN v_file THEN p_media_type END,
          CASE WHEN v_file THEN p_byte_size END, CASE WHEN v_file THEN p_sha256 END,
          p_storage_ref, CASE WHEN NOT v_file THEN p_link_url END, v_user)
  RETURNING m.id INTO v_id;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION institution.add_course_week_material(uuid, integer, text, text, text, text, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_course_week_material(uuid, integer, text, text, text, text, integer, text, text, text) TO ductus_app;

-- The teacher removes a material of the course: it leaves the plan, its row stays (removed_at). A
-- material of another course, one already removed and an unknown one are ZD404.
CREATE FUNCTION institution.remove_course_week_material(p_course_id uuid, p_material_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  PERFORM institution.course_rules_role(v_user, p_course_id);
  UPDATE institution.course_week_material m
     SET removed_by = v_user, removed_at = statement_timestamp()
   WHERE m.id = p_material_id AND m.institution_id = v_institution AND m.course_id = p_course_id
     AND m.removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.remove_course_week_material(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.remove_course_week_material(uuid, uuid) TO ductus_app;

-- One stored file of the course's plan, for the path that reads its bytes: the course's student or
-- teacher (as the plan). A link, a removed material, another course's, an unknown one and anyone
-- without a relation are ZD404.
CREATE FUNCTION institution.read_course_week_material(p_course_id uuid, p_material_id uuid)
RETURNS TABLE (id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.course_page_relation(v_user, p_course_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT m.id, m.file_name, m.media_type, m.byte_size, m.sha256, m.storage_ref
      FROM institution.course_week_material m
     WHERE m.id = p_material_id AND m.institution_id = v_institution AND m.course_id = p_course_id
       AND m.removed_at IS NULL AND m.storage_ref IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.read_course_week_material(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.read_course_week_material(uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.read_course_week_material(uuid, uuid);
DROP FUNCTION institution.remove_course_week_material(uuid, uuid);
DROP FUNCTION institution.add_course_week_material(uuid, integer, text, text, text, text, integer, text, text, text);
DROP FUNCTION institution.set_course_week(uuid, integer, text, date, text, uuid[]);
DROP FUNCTION institution.course_weekly_plan(uuid);
DROP FUNCTION institution.course_weekly_plan_of(uuid);
DROP TABLE institution.course_week_assignment;
DROP TABLE institution.course_week_material;
DROP TABLE institution.course_week;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
