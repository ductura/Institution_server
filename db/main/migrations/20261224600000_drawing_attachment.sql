-- migrate:up
-- PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a student's work, kept as
-- versioned attachments. A drawing is one named attachment of the work (an
-- architecture plan, a section, a detail); each change of it is a new
-- version with its own file, a short summary of what changed, who recorded it
-- and when. A version may carry a second file, an exported display image
-- (SVG, PDF or PNG) the browser can show; the drawing file itself (DWG, DXF,
-- SVG, PDF or PNG) is stored exactly as uploaded, never edited or converted.
-- The server checks the type of both files by their content before the row
-- is written; the row only names the stored bytes (storage_ref) with the
-- SHA-256 of the exact bytes.
--
-- Both tables are append-only: a version is never changed or removed, a
-- change adds the next one. While the work has a live submission request or
-- submission nothing is added (ZD423, the same lock as the research
-- attachments, 20261222230000).
--
-- Only through the RPCs: no role but the owner holds a privilege on the
-- tables, and their only policy is the owner's. Who may write is the student
-- of the work; who may read is the student or a reader of the work (teacher
-- of the course or seminar group, mentor), from institution.work_source_access
-- (20261120180000), never from a role alone (C-23).
--
--   institution.drawing_attachment          the drawings; forced RLS,
--                                           append-only by trigger
--   institution.drawing_attachment_version  their versions; forced RLS,
--                                           append-only by trigger
--   institution.add_drawing_attachment      the student records a new drawing
--                                           of the own work with version 1
--   institution.add_drawing_version         the student records the next
--                                           version of an own drawing
--   institution.drawing_attachments         every version of every drawing of
--                                           one work, for its student or a
--                                           reader
--   institution.read_drawing_version        one version by drawing and number,
--                                           for the student or a reader
--
-- The institution and the student come from the session, never from a
-- parameter. Errors carry no input: ZD401 no session, ZD403 no relation (one
-- answer for every refusal, also for an assignment, student or drawing that
-- does not exist), ZD409 a version that is not the newest, ZD422 invalid
-- input or a bound reached (50 drawings or 500 MiB per work, 100 versions per
-- drawing), ZD423 the work has a live submission.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The closed lists of formats: any of five for the drawing, one of the three
-- a browser shows for the display image.
CREATE FUNCTION institution.drawing_format_ok(p_format text, p_display boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(CASE WHEN p_display THEN p_format IN ('svg', 'pdf', 'png')
                       ELSE p_format IN ('dwg', 'dxf', 'svg', 'pdf', 'png') END, false)
$$;

-- One stored file: 1 byte up to the bound, a SHA-256 and a printable storage
-- reference of at most 1024 characters.
CREATE FUNCTION institution.drawing_file_ok(p_byte_size integer, p_max integer, p_sha256 text,
                                            p_storage_ref text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(p_byte_size BETWEEN 1 AND p_max
                  AND p_sha256 ~ '^[0-9a-f]{64}$'
                  AND char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$', false)
$$;

CREATE TABLE institution.drawing_attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  title text NOT NULL CHECK (institution.research_attachment_text_ok(title, 200, true)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX drawing_attachment_work_idx ON institution.drawing_attachment (assignment_id, student_id);
CREATE INDEX drawing_attachment_student_idx ON institution.drawing_attachment (student_id);

-- The drawing file at most 10 MiB, the display image at most 5 MiB; the
-- display columns are all set or all null.
CREATE TABLE institution.drawing_attachment_version (
  drawing_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  institution_id uuid NOT NULL,
  file_name text NOT NULL CHECK (institution.research_attachment_file_name_ok(file_name)),
  format text NOT NULL CHECK (institution.drawing_format_ok(format, false)),
  byte_size integer NOT NULL,
  sha256 text NOT NULL,
  storage_ref text NOT NULL,
  display_format text,
  display_byte_size integer,
  display_sha256 text,
  display_storage_ref text,
  summary text NOT NULL CHECK (institution.research_attachment_text_ok(summary, 500, true)),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (drawing_id, version),
  CHECK (institution.drawing_file_ok(byte_size, 10485760, sha256, storage_ref)),
  CHECK (CASE WHEN display_format IS NULL
              THEN display_byte_size IS NULL AND display_sha256 IS NULL AND display_storage_ref IS NULL
              ELSE institution.drawing_format_ok(display_format, true)
               AND institution.drawing_file_ok(display_byte_size, 5242880, display_sha256,
                                               display_storage_ref) END),
  FOREIGN KEY (drawing_id, institution_id) REFERENCES institution.drawing_attachment (id, institution_id),
  FOREIGN KEY (recorded_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX drawing_attachment_version_recorded_by_idx
  ON institution.drawing_attachment_version (recorded_by);

ALTER TABLE institution.drawing_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.drawing_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY drawing_attachment_owner ON institution.drawing_attachment
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.drawing_attachment_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.drawing_attachment_version FORCE ROW LEVEL SECURITY;
CREATE POLICY drawing_attachment_version_owner ON institution.drawing_attachment_version
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE FUNCTION institution.refuse_drawing_attachment_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'drawing attachment is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER drawing_attachment_immutable BEFORE UPDATE OR DELETE ON institution.drawing_attachment
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_drawing_attachment_change();
CREATE TRIGGER drawing_attachment_no_truncate BEFORE TRUNCATE ON institution.drawing_attachment
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_drawing_attachment_change();
CREATE TRIGGER drawing_attachment_version_immutable BEFORE UPDATE OR DELETE
  ON institution.drawing_attachment_version
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_drawing_attachment_change();
CREATE TRIGGER drawing_attachment_version_no_truncate BEFORE TRUNCATE ON institution.drawing_attachment_version
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_drawing_attachment_change();

-- The versions of the drawings of one work of the caller's institution (from
-- the session, never a parameter): every version, or with p_drawing_id one
-- drawing and with p_version one version of it. Oldest drawing first, then
-- by version.
CREATE FUNCTION institution.drawing_attachment_rows(p_assignment_id uuid, p_student_id uuid,
                                                   p_drawing_id uuid DEFAULT NULL,
                                                   p_version integer DEFAULT NULL)
RETURNS TABLE (drawing_id uuid, title text, created_at timestamptz, version integer, file_name text,
               format text, byte_size integer, sha256 text, storage_ref text, display_format text,
               display_byte_size integer, display_sha256 text, display_storage_ref text, summary text,
               recorded_by uuid, recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT d.id, d.title, d.created_at, v.version, v.file_name, v.format, v.byte_size, v.sha256,
         v.storage_ref, v.display_format, v.display_byte_size, v.display_sha256, v.display_storage_ref,
         v.summary, v.recorded_by, v.recorded_at
    FROM institution.drawing_attachment d
    JOIN institution.drawing_attachment_version v
      ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE d.institution_id = (SELECT r.institution_id FROM institution.require_actor() r)
     AND d.assignment_id = p_assignment_id AND d.student_id = p_student_id
     AND (p_drawing_id IS NULL OR d.id = p_drawing_id)
     AND (p_version IS NULL OR v.version = p_version)
   ORDER BY d.created_at, d.id, v.version
$$;

-- Whether the files of one version are well formed: the drawing, an optional
-- display image (all four or none) and the summary.
CREATE FUNCTION institution.drawing_version_input_ok(p_file_name text, p_format text, p_byte_size integer,
                                                     p_sha256 text, p_storage_ref text,
                                                     p_display_format text, p_display_byte_size integer,
                                                     p_display_sha256 text, p_display_storage_ref text,
                                                     p_summary text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    institution.research_attachment_file_name_ok(p_file_name)
    AND institution.drawing_format_ok(p_format, false)
    AND institution.drawing_file_ok(p_byte_size, 10485760, p_sha256, p_storage_ref)
    AND CASE WHEN p_display_format IS NULL
             THEN p_display_byte_size IS NULL AND p_display_sha256 IS NULL AND p_display_storage_ref IS NULL
             ELSE institution.drawing_format_ok(p_display_format, true)
              AND institution.drawing_file_ok(p_display_byte_size, 5242880, p_display_sha256,
                                              p_display_storage_ref) END
    AND institution.research_attachment_text_ok(p_summary, 500, true),
    false)
$$;

-- Whether one more version of p_byte_size and p_display_byte_size bytes would
-- take the student's work past 500 MiB of drawings together.
CREATE FUNCTION institution.drawing_attachment_full(p_assignment_id uuid, p_student_id uuid, p_byte_size integer,
                                                   p_display_byte_size integer)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(sum(v.byte_size::bigint + coalesce(v.display_byte_size, 0)), 0)
         + p_byte_size + coalesce(p_display_byte_size, 0) > 524288000
    FROM institution.drawing_attachment d
    JOIN institution.drawing_attachment_version v
      ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE d.assignment_id = p_assignment_id AND d.student_id = p_student_id
$$;

-- The student of the work records a new drawing with its first version. A
-- repeat of the same request (a drawing of the work with the same title whose
-- only version has the same drawing and display bytes) answers that version
-- with created false.
CREATE FUNCTION institution.add_drawing_attachment(p_assignment_id uuid, p_title text, p_file_name text,
                                                   p_format text, p_byte_size integer, p_sha256 text,
                                                   p_storage_ref text, p_display_format text,
                                                   p_display_byte_size integer, p_display_sha256 text,
                                                   p_display_storage_ref text, p_summary text)
RETURNS TABLE (drawing_id uuid, title text, created_at timestamptz, version integer, file_name text,
               format text, byte_size integer, sha256 text, storage_ref text, display_format text,
               display_byte_size integer, display_sha256 text, display_storage_ref text, summary text,
               recorded_by uuid, recorded_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.research_attachment_text_ok(p_title, 200, true)
     OR NOT institution.drawing_version_input_ok(p_file_name, p_format, p_byte_size, p_sha256, p_storage_ref,
                                                 p_display_format, p_display_byte_size, p_display_sha256,
                                                 p_display_storage_ref, p_summary) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds and the lock below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('drawing_attachment:' || p_assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(p_assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT d.id INTO v_id
    FROM institution.drawing_attachment d
    JOIN institution.drawing_attachment_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE d.assignment_id = p_assignment_id AND d.student_id = v_user AND d.title = p_title
     AND v.sha256 = p_sha256 AND v.display_sha256 IS NOT DISTINCT FROM p_display_sha256
     AND NOT EXISTS (SELECT 1 FROM institution.drawing_attachment_version x
                      WHERE x.drawing_id = d.id AND x.version > 1)
   ORDER BY d.created_at, d.id
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT r.*, false FROM institution.drawing_attachment_rows(p_assignment_id, v_user, v_id, 1) r;
    RETURN;
  END IF;
  IF (SELECT count(*) >= 50 FROM institution.drawing_attachment d
       WHERE d.assignment_id = p_assignment_id AND d.student_id = v_user)
     OR institution.drawing_attachment_full(p_assignment_id, v_user, p_byte_size, p_display_byte_size) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.drawing_attachment AS d (institution_id, assignment_id, student_id, title)
  VALUES (v_institution, p_assignment_id, v_user, p_title)
  RETURNING d.id INTO v_id;
  INSERT INTO institution.drawing_attachment_version
    (drawing_id, version, institution_id, file_name, format, byte_size, sha256, storage_ref, display_format,
     display_byte_size, display_sha256, display_storage_ref, summary, recorded_by)
  VALUES (v_id, 1, v_institution, p_file_name, p_format, p_byte_size, p_sha256, p_storage_ref, p_display_format,
          p_display_byte_size, p_display_sha256, p_display_storage_ref, p_summary, v_user);
  RETURN QUERY SELECT r.*, true FROM institution.drawing_attachment_rows(p_assignment_id, v_user, v_id, 1) r;
END
$$;

-- The student of the work records the next version of an own drawing. The
-- caller names the version it changes; any other than the newest is ZD409,
-- so two tabs do not overwrite each other. A repeat of the newest version
-- (the same drawing and display bytes) answers it with created false.
CREATE FUNCTION institution.add_drawing_version(p_drawing_id uuid, p_expected_version integer,
                                                p_file_name text, p_format text, p_byte_size integer,
                                                p_sha256 text, p_storage_ref text, p_display_format text,
                                                p_display_byte_size integer, p_display_sha256 text,
                                                p_display_storage_ref text, p_summary text)
RETURNS TABLE (drawing_id uuid, title text, created_at timestamptz, version integer, file_name text,
               format text, byte_size integer, sha256 text, storage_ref text, display_format text,
               display_byte_size integer, display_sha256 text, display_storage_ref text, summary text,
               recorded_by uuid, recorded_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.drawing_attachment;
  v_newest institution.drawing_attachment_version;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_drawing_id IS NULL
     OR NOT coalesce(p_expected_version BETWEEN 1 AND 100, false)
     OR NOT institution.drawing_version_input_ok(p_file_name, p_format, p_byte_size, p_sha256, p_storage_ref,
                                                 p_display_format, p_display_byte_size, p_display_sha256,
                                                 p_display_storage_ref, p_summary) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM institution.drawing_attachment d
   WHERE d.id = p_drawing_id AND d.institution_id = v_institution AND d.student_id = v_user;
  IF v_row.id IS NULL OR institution.work_source_access(v_row.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drawing_attachment:' || v_row.assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(v_row.assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT * INTO v_newest FROM institution.drawing_attachment_version x
   WHERE x.drawing_id = v_row.id AND x.institution_id = v_institution
   ORDER BY x.version DESC LIMIT 1;
  IF v_newest.sha256 = p_sha256 AND v_newest.display_sha256 IS NOT DISTINCT FROM p_display_sha256 THEN
    RETURN QUERY SELECT r.*, false
      FROM institution.drawing_attachment_rows(v_row.assignment_id, v_user, v_row.id, v_newest.version) r;
    RETURN;
  END IF;
  IF v_newest.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_newest.version >= 100
     OR institution.drawing_attachment_full(v_row.assignment_id, v_user, p_byte_size, p_display_byte_size) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.drawing_attachment_version
    (drawing_id, version, institution_id, file_name, format, byte_size, sha256, storage_ref, display_format,
     display_byte_size, display_sha256, display_storage_ref, summary, recorded_by)
  VALUES (v_row.id, v_newest.version + 1, v_institution, p_file_name, p_format, p_byte_size, p_sha256,
          p_storage_ref, p_display_format, p_display_byte_size, p_display_sha256, p_display_storage_ref,
          p_summary, v_user);
  RETURN QUERY SELECT r.*, true
    FROM institution.drawing_attachment_rows(v_row.assignment_id, v_user, v_row.id, v_newest.version + 1) r;
END
$$;

-- Every version of every drawing of one work. With p_student_id null or the
-- caller: the caller's own. Else a reader of that student's work. One STABLE
-- read; writes nothing.
CREATE FUNCTION institution.drawing_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (drawing_id uuid, title text, created_at timestamptz, version integer, file_name text,
               format text, byte_size integer, sha256 text, storage_ref text, display_format text,
               display_byte_size integer, display_sha256 text, display_storage_ref text, summary text,
               recorded_by uuid, recorded_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM institution.drawing_attachment_rows(p_assignment_id, v_student);
END
$$;

-- One version of a drawing by id and number, for the path that reads its
-- bytes: the student of its work or a reader of it. The id alone names no
-- work, so the relation is checked for the work the drawing belongs to; a
-- drawing of another institution, another's work, a version that does not
-- exist or none is ZD403.
CREATE FUNCTION institution.read_drawing_version(p_drawing_id uuid, p_version integer)
RETURNS TABLE (drawing_id uuid, title text, created_at timestamptz, version integer, file_name text,
               format text, byte_size integer, sha256 text, storage_ref text, display_format text,
               display_byte_size integer, display_sha256 text, display_storage_ref text, summary text,
               recorded_by uuid, recorded_at timestamptz, assignment_id uuid, student_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.drawing_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.drawing_attachment d
   WHERE d.id = p_drawing_id AND d.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed
     OR NOT EXISTS (SELECT 1 FROM institution.drawing_attachment_version x
                     WHERE x.drawing_id = v_row.id AND x.institution_id = v_institution
                       AND x.version = p_version) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.*, v_row.assignment_id, v_row.student_id
    FROM institution.drawing_attachment_rows(v_row.assignment_id, v_row.student_id, v_row.id, p_version) r;
END
$$;

REVOKE ALL ON FUNCTION institution.drawing_format_ok(text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.drawing_file_ok(integer, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.refuse_drawing_attachment_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.drawing_attachment_rows(uuid, uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.drawing_version_input_ok(text, text, integer, text, text, text, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.drawing_attachment_full(uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_drawing_attachment(uuid, text, text, text, integer, text, text, text, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_drawing_version(uuid, integer, text, text, integer, text, text, text, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.drawing_attachments(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.read_drawing_version(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_drawing_attachment(uuid, text, text, text, integer, text, text, text, integer, text, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.add_drawing_version(uuid, integer, text, text, integer, text, text, text, integer, text, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.drawing_attachments(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.read_drawing_version(uuid, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.read_drawing_version(uuid, integer);
DROP FUNCTION institution.drawing_attachments(uuid, uuid);
DROP FUNCTION institution.add_drawing_version(uuid, integer, text, text, integer, text, text, text, integer, text, text, text);
DROP FUNCTION institution.add_drawing_attachment(uuid, text, text, text, integer, text, text, text, integer, text, text, text);
DROP FUNCTION institution.drawing_attachment_full(uuid, uuid, integer, integer);
DROP FUNCTION institution.drawing_version_input_ok(text, text, integer, text, text, text, integer, text, text, text);
DROP FUNCTION institution.drawing_attachment_rows(uuid, uuid, uuid, integer);
DROP TABLE institution.drawing_attachment_version;
DROP TABLE institution.drawing_attachment;
DROP FUNCTION institution.refuse_drawing_attachment_change();
DROP FUNCTION institution.drawing_file_ok(integer, integer, text, text);
DROP FUNCTION institution.drawing_format_ok(text, boolean);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
