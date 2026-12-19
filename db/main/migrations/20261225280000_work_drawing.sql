-- migrate:up
-- PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074, Daniel 18. 12.): technical drawings
-- as versioned attachments of a student's work. A drawing (DWG, DXF, SVG, PDF
-- or PNG) is a chain of versions; every version names its file, the image the
-- application shows for it (PDF, PNG or SVG: the file itself when it is one of
-- those, else an exported image the student uploads with it, as a DWG or DXF
-- is never drawn or edited in the application), who added it, when, and an
-- optional summary of what changed. The bytes are stored by the server before
-- the row is written; the row only names them (storage_ref), with the
-- SHA-256 of the exact bytes. The server derives every file type from the
-- bytes, never from the client.
--
-- Both tables are append-only: a version is never changed or removed, and a
-- change of the drawing is the next version. While the work has a live
-- submission request or submission (from the click until a withdrawal),
-- nothing is added (ZD423), with the same hold on the work's document as the
-- research attachments (institution.research_attachment_locked,
-- 20261222230000), so the drawings cannot move under a submission.
--
-- Every version is also recorded in the evidence (evidence.work_drawing_record:
-- who, when, which work and the SHA-256 of the file and the image), through
-- app.record_work_drawing_version, owned by the evidence role and executed
-- only by the owner role of the institution functions below.
--
-- Only through the RPCs: no role but the owner holds a privilege on the
-- tables, and their only policy is the owner's. Who may read comes from the
-- caller's relation to the work (institution.work_source_access, 20261120180000:
-- the student of the work, or a reader of it), never from a document (C-23).
--
--   institution.work_drawing                  the drawings; forced RLS,
--                                             append-only by trigger
--   institution.work_drawing_version          the versions; forced RLS,
--                                             append-only by trigger
--   evidence.work_drawing_record              the evidence of each version;
--                                             forced RLS, append-only
--   institution.add_work_drawing              the student records a new
--                                             drawing of the own work with
--                                             its first version
--   institution.add_work_drawing_version      the student records the next
--                                             version of an own drawing
--   institution.work_drawings                 the drawings of one work with
--                                             every version, for its student
--                                             or a reader
--   institution.read_work_drawing_version     one version by id, for the
--                                             student of its work or a reader
--
-- The institution and the student come from the session, never from a
-- parameter. Errors carry no input: ZD401 no session, ZD403 no relation (one
-- answer for every refusal, also for an assignment, student, drawing or
-- version that does not exist), ZD409 a version that is not the newest, ZD422
-- invalid input or a bound (50 drawings and 512 MiB per work, 100 versions
-- per drawing), ZD423 the work has a live submission.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.work_drawing_record (
  version_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  drawing_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  preview_sha256 text NOT NULL CHECK (preview_sha256 ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (drawing_id, version)
);

CREATE TRIGGER work_drawing_record_immutable BEFORE UPDATE OR DELETE ON evidence.work_drawing_record
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER work_drawing_record_no_truncate BEFORE TRUNCATE ON evidence.work_drawing_record
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

ALTER TABLE evidence.work_drawing_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.work_drawing_record FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_work_drawing_record_owner ON evidence.work_drawing_record
  TO ductus_evidence USING (true) WITH CHECK (true);

-- The evidence of one version the caller just recorded: who and the
-- institution come from current_actor(), never a parameter. The caller (the
-- institution functions below) has already checked that the actor is the
-- student of the work and written the version.
CREATE FUNCTION app.record_work_drawing_version(p_version_id uuid, p_assignment_id uuid, p_drawing_id uuid,
                                                p_version integer, p_sha256 text, p_preview_sha256 text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.institution_id, a.user_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  INSERT INTO evidence.work_drawing_record
    (version_id, institution_id, principal_id, assignment_id, drawing_id, version, sha256, preview_sha256)
  VALUES (p_version_id, v_actor.institution_id, v_actor.user_id, p_assignment_id, p_drawing_id, p_version,
          p_sha256, p_preview_sha256);
END
$$;
REVOKE ALL ON FUNCTION app.record_work_drawing_version(uuid, uuid, uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_work_drawing_version(uuid, uuid, uuid, integer, text, text) TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_identity;

-- The closed lists of file types: the drawing's file, and the image shown for
-- it. DWG and DXF are stored and never drawn, so they always come with an
-- image; SVG is the sanitized file (at most 512 KiB, the sanitizer's bound).
CREATE FUNCTION institution.work_drawing_media_type_ok(p_media_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(p_media_type IN ('image/vnd.dwg', 'image/vnd.dxf', 'image/svg+xml', 'application/pdf',
                                   'image/png'), false)
$$;
CREATE FUNCTION institution.work_drawing_preview_type_ok(p_media_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(p_media_type IN ('image/svg+xml', 'application/pdf', 'image/png'), false)
$$;

-- The shape of one version, the same for the table and the RPCs. The file is
-- at most 16 MiB; a separate image at most 8 MiB; an SVG at most 512 KiB.
-- When the file is its own image, the image fields are the file's.
CREATE FUNCTION institution.work_drawing_version_ok(p_version integer, p_summary text, p_file_name text,
                                                    p_media_type text, p_byte_size integer, p_sha256 text,
                                                    p_storage_ref text, p_preview_media_type text,
                                                    p_preview_byte_size integer, p_preview_sha256 text,
                                                    p_preview_storage_ref text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    p_version BETWEEN 1 AND 100
    AND (p_version = 1 OR p_summary IS NOT NULL)
    AND institution.research_attachment_text_ok(p_summary, 500, false)
    AND institution.research_attachment_file_name_ok(p_file_name)
    AND institution.work_drawing_media_type_ok(p_media_type)
    AND p_byte_size BETWEEN 1 AND 16777216
    AND (p_media_type <> 'image/svg+xml' OR p_byte_size <= 524288)
    AND p_sha256 ~ '^[0-9a-f]{64}$'
    AND char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$'
    AND institution.work_drawing_preview_type_ok(p_preview_media_type)
    AND p_preview_sha256 ~ '^[0-9a-f]{64}$'
    AND char_length(p_preview_storage_ref) <= 1024 AND p_preview_storage_ref ~ '^[!-~]+$'
    AND CASE WHEN p_preview_storage_ref = p_storage_ref
             THEN p_preview_media_type = p_media_type AND p_preview_byte_size = p_byte_size
                  AND p_preview_sha256 = p_sha256
             ELSE p_media_type IN ('image/vnd.dwg', 'image/vnd.dxf')
                  AND p_preview_byte_size BETWEEN 1 AND 8388608
                  AND (p_preview_media_type <> 'image/svg+xml' OR p_preview_byte_size <= 524288)
        END,
    false)
$$;

CREATE TABLE institution.work_drawing (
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
CREATE INDEX work_drawing_work_idx ON institution.work_drawing (assignment_id, student_id);
CREATE INDEX work_drawing_student_idx ON institution.work_drawing (student_id);

CREATE TABLE institution.work_drawing_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  version integer NOT NULL,
  summary text,
  author_id uuid NOT NULL,
  file_name text NOT NULL,
  media_type text NOT NULL,
  byte_size integer NOT NULL,
  sha256 text NOT NULL,
  storage_ref text NOT NULL,
  preview_media_type text NOT NULL,
  preview_byte_size integer NOT NULL,
  preview_sha256 text NOT NULL,
  preview_storage_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (institution.work_drawing_version_ok(version, summary, file_name, media_type, byte_size, sha256,
                                             storage_ref, preview_media_type, preview_byte_size, preview_sha256,
                                             preview_storage_ref)),
  UNIQUE (drawing_id, version),
  FOREIGN KEY (drawing_id, institution_id) REFERENCES institution.work_drawing (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_drawing_version_author_idx ON institution.work_drawing_version (author_id);

ALTER TABLE institution.work_drawing ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_drawing FORCE ROW LEVEL SECURITY;
CREATE POLICY work_drawing_owner ON institution.work_drawing
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.work_drawing_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_drawing_version FORCE ROW LEVEL SECURITY;
CREATE POLICY work_drawing_version_owner ON institution.work_drawing_version
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE FUNCTION institution.refuse_work_drawing_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'work drawing is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER work_drawing_immutable BEFORE UPDATE OR DELETE ON institution.work_drawing
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_work_drawing_change();
CREATE TRIGGER work_drawing_no_truncate BEFORE TRUNCATE ON institution.work_drawing
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_work_drawing_change();
CREATE TRIGGER work_drawing_version_immutable BEFORE UPDATE OR DELETE ON institution.work_drawing_version
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_work_drawing_change();
CREATE TRIGGER work_drawing_version_no_truncate BEFORE TRUNCATE ON institution.work_drawing_version
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_work_drawing_change();

-- Every version of the drawings of one work of the caller's institution (from
-- the session, never a parameter): oldest drawing first, then by id; within a
-- drawing, newest version first.
CREATE FUNCTION institution.work_drawing_rows(p_assignment_id uuid, p_student_id uuid,
                                              p_drawing_id uuid DEFAULT NULL)
RETURNS TABLE (drawing_id uuid, title text, drawing_created_at timestamptz, version_id uuid, version integer,
               summary text, author_id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text, created_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT d.id, d.title, d.created_at, v.id, v.version, v.summary, v.author_id, v.file_name, v.media_type,
         v.byte_size, v.sha256, v.storage_ref, v.preview_media_type, v.preview_byte_size, v.preview_sha256,
         v.preview_storage_ref, v.created_at
    FROM institution.work_drawing d
    JOIN institution.work_drawing_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE d.institution_id = (SELECT r.institution_id FROM institution.require_actor() r)
     AND d.assignment_id = p_assignment_id AND d.student_id = p_student_id
     AND (p_drawing_id IS NULL OR d.id = p_drawing_id)
   ORDER BY d.created_at, d.id, v.version DESC
$$;

-- The bounds of one work, checked under the work's advisory lock: 50
-- drawings, and 512 MiB of stored bytes (a file, and its image when it is a
-- separate file).
CREATE FUNCTION institution.work_drawing_within_bounds(p_assignment_id uuid, p_student_id uuid,
                                                       p_new_drawing boolean, p_new_bytes bigint)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT (NOT p_new_drawing
          OR (SELECT count(*) FROM institution.work_drawing d
               WHERE d.assignment_id = p_assignment_id AND d.student_id = p_student_id) < 50)
     AND (SELECT coalesce(sum(v.byte_size::bigint
                              + CASE WHEN v.preview_storage_ref <> v.storage_ref THEN v.preview_byte_size ELSE 0 END),
                          0)
            FROM institution.work_drawing d
            JOIN institution.work_drawing_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
           WHERE d.assignment_id = p_assignment_id AND d.student_id = p_student_id) + p_new_bytes <= 536870912
$$;

-- The student of the work records a new drawing whose bytes the server has
-- stored, with its first version. A drawing of the same work whose first
-- version has the same file and image (same SHA-256 of both) is answered
-- with created false, so a retry is safe; the title and summary given are
-- then not recorded.
CREATE FUNCTION institution.add_work_drawing(p_assignment_id uuid, p_title text, p_summary text, p_file_name text,
                                             p_media_type text, p_byte_size integer, p_sha256 text,
                                             p_storage_ref text, p_preview_media_type text,
                                             p_preview_byte_size integer, p_preview_sha256 text,
                                             p_preview_storage_ref text)
RETURNS TABLE (drawing_id uuid, title text, drawing_created_at timestamptz, version_id uuid, version integer,
               summary text, author_id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text, created_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_drawing uuid;
  v_version uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.research_attachment_text_ok(p_title, 200, true)
     OR NOT institution.work_drawing_version_ok(1, p_summary, p_file_name, p_media_type, p_byte_size, p_sha256,
                                                p_storage_ref, p_preview_media_type, p_preview_byte_size,
                                                p_preview_sha256, p_preview_storage_ref) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds and the lock below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_drawing:' || p_assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(p_assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT d.id INTO v_drawing
    FROM institution.work_drawing d
    JOIN institution.work_drawing_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE d.assignment_id = p_assignment_id AND d.student_id = v_user AND v.version = 1
     AND v.sha256 = p_sha256 AND v.preview_sha256 = p_preview_sha256
   ORDER BY d.created_at, d.id
   LIMIT 1;
  IF v_drawing IS NOT NULL THEN
    RETURN QUERY SELECT r.*, false FROM institution.work_drawing_rows(p_assignment_id, v_user, v_drawing) r;
    RETURN;
  END IF;
  IF NOT institution.work_drawing_within_bounds(p_assignment_id, v_user, true,
           p_byte_size::bigint + CASE WHEN p_preview_storage_ref <> p_storage_ref THEN p_preview_byte_size ELSE 0 END) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_drawing AS d (institution_id, assignment_id, student_id, title)
  VALUES (v_institution, p_assignment_id, v_user, p_title)
  RETURNING d.id INTO v_drawing;
  INSERT INTO institution.work_drawing_version AS v
    (drawing_id, institution_id, version, summary, author_id, file_name, media_type, byte_size, sha256,
     storage_ref, preview_media_type, preview_byte_size, preview_sha256, preview_storage_ref)
  VALUES (v_drawing, v_institution, 1, p_summary, v_user, p_file_name, p_media_type, p_byte_size, p_sha256,
          p_storage_ref, p_preview_media_type, p_preview_byte_size, p_preview_sha256, p_preview_storage_ref)
  RETURNING v.id INTO v_version;
  PERFORM app.record_work_drawing_version(v_version, p_assignment_id, v_drawing, 1, p_sha256, p_preview_sha256);
  RETURN QUERY SELECT r.*, true FROM institution.work_drawing_rows(p_assignment_id, v_user, v_drawing) r;
END
$$;

-- The student of the work records the next version of an own drawing. The
-- caller names the version it changes; any other than the newest is ZD409, so
-- two tabs do not overwrite each other. A retry of the version just recorded
-- (the newest is the one after the expected, with the same file, image and
-- summary) is answered with created false.
CREATE FUNCTION institution.add_work_drawing_version(p_drawing_id uuid, p_expected_version integer,
                                                     p_summary text, p_file_name text, p_media_type text,
                                                     p_byte_size integer, p_sha256 text, p_storage_ref text,
                                                     p_preview_media_type text, p_preview_byte_size integer,
                                                     p_preview_sha256 text, p_preview_storage_ref text)
RETURNS TABLE (drawing_id uuid, title text, drawing_created_at timestamptz, version_id uuid, version integer,
               summary text, author_id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text, created_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_drawing;
  v_newest institution.work_drawing_version;
  v_version uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_drawing_id IS NULL
     OR NOT coalesce(p_expected_version BETWEEN 1 AND 99, false)
     OR NOT institution.work_drawing_version_ok(p_expected_version + 1, p_summary, p_file_name, p_media_type,
                                                p_byte_size, p_sha256, p_storage_ref, p_preview_media_type,
                                                p_preview_byte_size, p_preview_sha256, p_preview_storage_ref) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM institution.work_drawing d
   WHERE d.id = p_drawing_id AND d.institution_id = v_institution AND d.student_id = v_user;
  IF v_row.id IS NULL OR institution.work_source_access(v_row.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('work_drawing:' || v_row.assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(v_row.assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT * INTO v_newest FROM institution.work_drawing_version x
   WHERE x.drawing_id = v_row.id AND x.institution_id = v_institution
   ORDER BY x.version DESC LIMIT 1;
  IF v_newest.version = p_expected_version + 1 AND v_newest.sha256 = p_sha256
     AND v_newest.preview_sha256 = p_preview_sha256 AND v_newest.summary IS NOT DISTINCT FROM p_summary THEN
    RETURN QUERY SELECT r.*, false FROM institution.work_drawing_rows(v_row.assignment_id, v_user, v_row.id) r;
    RETURN;
  END IF;
  IF v_newest.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF NOT institution.work_drawing_within_bounds(v_row.assignment_id, v_user, false,
           p_byte_size::bigint + CASE WHEN p_preview_storage_ref <> p_storage_ref THEN p_preview_byte_size ELSE 0 END) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_drawing_version AS v
    (drawing_id, institution_id, version, summary, author_id, file_name, media_type, byte_size, sha256,
     storage_ref, preview_media_type, preview_byte_size, preview_sha256, preview_storage_ref)
  VALUES (v_row.id, v_institution, p_expected_version + 1, p_summary, v_user, p_file_name, p_media_type,
          p_byte_size, p_sha256, p_storage_ref, p_preview_media_type, p_preview_byte_size, p_preview_sha256,
          p_preview_storage_ref)
  RETURNING v.id INTO v_version;
  PERFORM app.record_work_drawing_version(v_version, v_row.assignment_id, v_row.id, p_expected_version + 1,
                                          p_sha256, p_preview_sha256);
  RETURN QUERY SELECT r.*, true FROM institution.work_drawing_rows(v_row.assignment_id, v_user, v_row.id) r;
END
$$;

-- The drawings of one work with every version. With p_student_id null or
-- the caller: the caller's own. Else a reader of that student's work. One
-- STABLE read; writes nothing.
CREATE FUNCTION institution.work_drawings(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (drawing_id uuid, title text, drawing_created_at timestamptz, version_id uuid, version integer,
               summary text, author_id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text, created_at timestamptz)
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
  RETURN QUERY SELECT * FROM institution.work_drawing_rows(p_assignment_id, v_student);
END
$$;

-- One version by id, for the path that reads its bytes (the image shown, the
-- file downloaded): the student of its work or a reader of it. The id alone
-- names no work, so the relation is checked for the work the drawing belongs
-- to; a version of another institution, another's work or none is ZD403.
CREATE FUNCTION institution.read_work_drawing_version(p_version_id uuid)
RETURNS TABLE (drawing_id uuid, title text, drawing_created_at timestamptz, version_id uuid, version integer,
               summary text, author_id uuid, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text, created_at timestamptz, assignment_id uuid, student_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_drawing;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT d.* INTO v_row FROM institution.work_drawing d
    JOIN institution.work_drawing_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
   WHERE v.id = p_version_id AND d.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.*, v_row.assignment_id, v_row.student_id
    FROM institution.work_drawing_rows(v_row.assignment_id, v_row.student_id, v_row.id) r
   WHERE r.version_id = p_version_id;
END
$$;

REVOKE ALL ON FUNCTION institution.work_drawing_media_type_ok(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_drawing_preview_type_ok(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_drawing_version_ok(integer, text, text, text, integer, text, text, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.refuse_work_drawing_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_drawing_rows(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_drawing_within_bounds(uuid, uuid, boolean, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_work_drawing(uuid, text, text, text, text, integer, text, text, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_work_drawing_version(uuid, integer, text, text, text, integer, text, text, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_drawings(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.read_work_drawing_version(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_work_drawing(uuid, text, text, text, text, integer, text, text, text, integer, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.add_work_drawing_version(uuid, integer, text, text, text, integer, text, text, text, integer, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.work_drawings(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.read_work_drawing_version(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.read_work_drawing_version(uuid);
DROP FUNCTION institution.work_drawings(uuid, uuid);
DROP FUNCTION institution.add_work_drawing_version(uuid, integer, text, text, text, integer, text, text, text, integer, text, text);
DROP FUNCTION institution.add_work_drawing(uuid, text, text, text, text, integer, text, text, text, integer, text, text);
DROP FUNCTION institution.work_drawing_within_bounds(uuid, uuid, boolean, bigint);
DROP FUNCTION institution.work_drawing_rows(uuid, uuid, uuid);
DROP TABLE institution.work_drawing_version;
DROP TABLE institution.work_drawing;
DROP FUNCTION institution.refuse_work_drawing_change();
DROP FUNCTION institution.work_drawing_version_ok(integer, text, text, text, integer, text, text, text, integer, text, text);
DROP FUNCTION institution.work_drawing_preview_type_ok(text);
DROP FUNCTION institution.work_drawing_media_type_ok(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.record_work_drawing_version(uuid, uuid, uuid, integer, text, text);
ALTER TABLE evidence.work_drawing_record DISABLE TRIGGER work_drawing_record_no_truncate;
DROP TABLE evidence.work_drawing_record;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
