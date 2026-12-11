-- migrate:up
-- SRV-PRILOZI-ISTR (Ductus#2071, Graditelj c.7627669847): the research
-- attachments of a student's work, a data set, a questionnaire or code the
-- work rests on. Unlike the images of the document (work_attachment,
-- 20261120233000) they are not in the text: the student uploads the file,
-- describes it (title, authors, year, version, description, licence), the
-- server derives the reference for the list of literature from that
-- description, and the student says whether the file goes with the
-- submission. The bytes are stored by the server before the row is written;
-- the row only names them (storage_ref), with the SHA-256 of the exact bytes.
--
-- Both tables are append-only. A file is never changed or removed, and its
-- description is a chain of versions: a change adds the next version, never
-- edits one. So the package of a submission is exact: it is every attachment
-- whose newest version recorded at or before the time of the submission
-- request says "included", with that version's description. While the work
-- has a live submission request (from the click, before its submission is
-- recorded, until a withdrawal), nothing is added and no version is recorded
-- (ZD423), and a write and a request of the same work are serialized on the
-- work's document, so the package cannot move under a submission; after a withdrawal the student may change it again and the
-- next submission takes the state at its own request time.
--
-- Only through the RPCs: no role but the owner holds a privilege on the
-- tables, and their only policy is the owner's. Who may read comes from the
-- caller's relation to the work (institution.work_source_access, 20261120180000:
-- the student of the work, or a reader of it), never from a document (C-23).
-- A reader sees the package of a submission only once it is confirmed by its
-- signed receipt, as for the teacher's view of a submission (F-10).
--
--   institution.research_attachment          the files; forced RLS,
--                                            append-only by trigger
--   institution.research_attachment_version  the descriptions; forced RLS,
--                                            append-only by trigger
--   institution.add_research_attachment      the student records a file of
--                                            the own work with its first
--                                            description
--   institution.describe_research_attachment the student records the next
--                                            description of an own file
--   institution.research_attachments         the files of one work with their
--                                            newest description, for its
--                                            student or a reader
--   institution.read_research_attachment     one file by id, for the student
--                                            of its work or a reader
--   institution.research_attachment_package  the submission package of one
--                                            work: state, request time and
--                                            the included files
--
-- The institution and the student come from the session, never from a
-- parameter. Errors carry no input: ZD401 no session, ZD403 no relation (one
-- answer for every refusal, also for an assignment, student or attachment
-- that does not exist), ZD409 a description that is not the newest, ZD422
-- invalid input or a work at its bound (50 files or 200 MiB together),
-- ZD423 the work has a live submission.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;

-- The evidence side, owned by the evidence role and executed only by the owner
-- role of the institution functions below.
--
-- app.research_attachment_live_request: the request time of the newest live
-- submission request of a student's work in the caller's institution (a
-- request whose submission was not withdrawn, recorded or not yet), or null.
-- A request locks the package from the click on, before its submission is
-- recorded.
--
-- app.research_attachment_hold: the caller's documents of the assignment held
-- FOR SHARE until the transaction ends, then the live request time.
-- app.request_submission reads the click and then takes the document FOR
-- UPDATE, so a write of a research attachment and a submission request of the
-- same work are serialized: a request that comes first is seen here (ZD423),
-- and one that comes later waits for this write to commit. The package of a
-- submission can therefore not change after it is first read.
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.research_attachment_live_request(p_assignment_id uuid, p_student_id uuid)
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT max(r.requested_at)
    FROM app.current_actor() a
    JOIN evidence.submission_request r ON r.institution_id = a.institution_id
   WHERE r.assignment_id = p_assignment_id AND r.principal_id = p_student_id
     AND NOT EXISTS (
       SELECT 1 FROM evidence.submission s
         JOIN evidence.submission_withdrawal w ON w.submission_id = s.id AND w.institution_id = s.institution_id
        WHERE s.submission_request_id = r.id AND s.institution_id = r.institution_id)
$$;
CREATE FUNCTION app.research_attachment_hold(p_assignment_id uuid) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1
     FROM evidence.document d
     JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id
    WHERE p.assignment_id = p_assignment_id AND d.institution_id = v_actor.institution_id
      AND d.principal_id = v_actor.user_id
    ORDER BY d.id
      FOR SHARE OF d;
  RETURN app.research_attachment_live_request(p_assignment_id, v_actor.user_id);
END
$$;
REVOKE ALL ON FUNCTION app.research_attachment_live_request(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.research_attachment_hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.research_attachment_live_request(uuid, uuid) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.research_attachment_hold(uuid) TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_identity;

-- The shape of one description, the same for the table and the RPCs: a title
-- of 1 to 300 characters, 1 to 20 authors of 1 to 200 characters each, a year
-- from 1900 to 2100 or none ("b. g."), and optional version (50), description
-- (2000) and licence (100). No control characters anywhere; text is trimmed
-- by the server, so leading or trailing spaces are refused.
CREATE FUNCTION institution.research_attachment_text_ok(p_value text, p_max integer, p_required boolean)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_value IS NULL THEN NOT p_required
    ELSE char_length(p_value) BETWEEN 1 AND p_max
     AND p_value !~ '[[:cntrl:]]'
     AND p_value = btrim(p_value)
  END
$$;

CREATE FUNCTION institution.research_attachment_description_ok(p_title text, p_authors text[], p_year integer,
                                                              p_version_label text, p_description text,
                                                              p_license text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    institution.research_attachment_text_ok(p_title, 300, true)
    AND p_authors IS NOT NULL
    AND cardinality(p_authors) BETWEEN 1 AND 20
    AND array_ndims(p_authors) = 1
    AND (SELECT bool_and(institution.research_attachment_text_ok(a, 200, true)) FROM unnest(p_authors) a)
    AND (p_year IS NULL OR p_year BETWEEN 1900 AND 2100)
    AND institution.research_attachment_text_ok(p_version_label, 50, false)
    AND institution.research_attachment_text_ok(p_description, 2000, false)
    AND institution.research_attachment_text_ok(p_license, 100, false),
    false)
$$;

-- A file name without a path: 1 to 255 characters, no slash, backslash or
-- control character, not "." or "..", trimmed.
CREATE FUNCTION institution.research_attachment_file_name_ok(p_name text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    institution.research_attachment_text_ok(p_name, 255, true)
    AND p_name !~ '[/\\]'
    AND p_name NOT IN ('.', '..'),
    false)
$$;

-- The closed list of file types: tables (CSV, TSV, XLSX, ODS), text and
-- code (plain text, JSON), documents (PDF, DOCX) and an archive (ZIP) for a
-- folder of code. No HTML, SVG or script type a browser would run.
CREATE FUNCTION institution.research_attachment_media_type_ok(p_media_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(p_media_type IN (
    'text/csv', 'text/tab-separated-values', 'text/plain', 'application/json', 'application/pdf',
    'application/zip', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), false)
$$;

CREATE TABLE institution.research_attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('dataset', 'questionnaire', 'code')),
  file_name text NOT NULL CHECK (institution.research_attachment_file_name_ok(file_name)),
  media_type text NOT NULL CHECK (institution.research_attachment_media_type_ok(media_type)),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_ref text NOT NULL CHECK (char_length(storage_ref) <= 1024 AND storage_ref ~ '^[!-~]+$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  UNIQUE (assignment_id, student_id, sha256),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX research_attachment_student_idx ON institution.research_attachment (student_id);

CREATE TABLE institution.research_attachment_version (
  attachment_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000),
  institution_id uuid NOT NULL,
  title text NOT NULL,
  authors text[] NOT NULL,
  year integer,
  version_label text,
  description text,
  license text,
  included boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (attachment_id, version),
  CHECK (institution.research_attachment_description_ok(title, authors, year, version_label, description, license)),
  FOREIGN KEY (attachment_id, institution_id) REFERENCES institution.research_attachment (id, institution_id)
);

ALTER TABLE institution.research_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.research_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY research_attachment_owner ON institution.research_attachment
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.research_attachment_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.research_attachment_version FORCE ROW LEVEL SECURITY;
CREATE POLICY research_attachment_version_owner ON institution.research_attachment_version
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE FUNCTION institution.refuse_research_attachment_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'research attachment is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER research_attachment_immutable BEFORE UPDATE OR DELETE ON institution.research_attachment
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_research_attachment_change();
CREATE TRIGGER research_attachment_no_truncate BEFORE TRUNCATE ON institution.research_attachment
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_research_attachment_change();
CREATE TRIGGER research_attachment_version_immutable BEFORE UPDATE OR DELETE
  ON institution.research_attachment_version
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_research_attachment_change();
CREATE TRIGGER research_attachment_version_no_truncate BEFORE TRUNCATE ON institution.research_attachment_version
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_research_attachment_change();

-- Whether the caller's work has a live submission request or submission (not
-- withdrawn): then the package is fixed (ZD423). Holds the caller's documents
-- of the assignment until the transaction ends (app.research_attachment_hold).
CREATE FUNCTION institution.research_attachment_locked(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT app.research_attachment_hold(p_assignment_id) IS NOT NULL
      OR coalesce((SELECT s.state <> 'none' FROM app.submission_state_of(p_assignment_id, p_student_id) s LIMIT 1),
                  false)
$$;

-- The newest description of each file of one work of the caller's institution
-- (from the session, never a parameter).
CREATE FUNCTION institution.research_attachment_rows(p_assignment_id uuid, p_student_id uuid,
                                                    p_attachment_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT a.id, a.kind, a.file_name, a.media_type, a.byte_size, a.sha256, a.storage_ref, a.created_at,
         v.version, v.title, v.authors, v.year, v.version_label, v.description, v.license, v.included,
         v.recorded_at
    FROM institution.research_attachment a
    JOIN LATERAL (SELECT * FROM institution.research_attachment_version x
                   WHERE x.attachment_id = a.id AND x.institution_id = a.institution_id
                   ORDER BY x.version DESC LIMIT 1) v ON true
   WHERE a.institution_id = (SELECT r.institution_id FROM institution.require_actor() r)
     AND a.assignment_id = p_assignment_id
     AND a.student_id = p_student_id AND (p_attachment_id IS NULL OR a.id = p_attachment_id)
   ORDER BY a.created_at, a.id
$$;

-- The student of the work records a file whose bytes the server has stored,
-- with its first description. The same bytes (same SHA-256) in the same work
-- answer the row that is already there with its newest description, with
-- created false; the description given is then not recorded.
CREATE FUNCTION institution.add_research_attachment(p_assignment_id uuid, p_kind text, p_file_name text,
                                                    p_media_type text, p_byte_size integer, p_sha256 text,
                                                    p_storage_ref text, p_title text, p_authors text[],
                                                    p_year integer, p_version_label text, p_description text,
                                                    p_license text, p_included boolean)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(p_kind IN ('dataset', 'questionnaire', 'code'), false)
     OR NOT institution.research_attachment_file_name_ok(p_file_name)
     OR NOT institution.research_attachment_media_type_ok(p_media_type)
     OR NOT coalesce(p_byte_size BETWEEN 1 AND 10485760, false)
     OR NOT coalesce(p_sha256 ~ '^[0-9a-f]{64}$', false)
     OR NOT coalesce(char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$', false)
     OR NOT institution.research_attachment_description_ok(p_title, p_authors, p_year, p_version_label,
                                                           p_description, p_license)
     OR p_included IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds and the lock below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('research_attachment:' || p_assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(p_assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT a.id INTO v_id FROM institution.research_attachment a
   WHERE a.assignment_id = p_assignment_id AND a.student_id = v_user AND a.sha256 = p_sha256;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT r.*, false FROM institution.research_attachment_rows(p_assignment_id, v_user, v_id) r;
    RETURN;
  END IF;
  IF (SELECT count(*) >= 50 OR coalesce(sum(a.byte_size), 0) + p_byte_size > 209715200
        FROM institution.research_attachment a
       WHERE a.assignment_id = p_assignment_id AND a.student_id = v_user) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.research_attachment AS a
    (institution_id, assignment_id, student_id, kind, file_name, media_type, byte_size, sha256, storage_ref)
  VALUES (v_institution, p_assignment_id, v_user, p_kind, p_file_name, p_media_type, p_byte_size, p_sha256,
          p_storage_ref)
  RETURNING a.id INTO v_id;
  INSERT INTO institution.research_attachment_version
    (attachment_id, version, institution_id, title, authors, year, version_label, description, license, included)
  VALUES (v_id, 1, v_institution, p_title, p_authors, p_year, p_version_label, p_description, p_license,
          p_included);
  RETURN QUERY SELECT r.*, true FROM institution.research_attachment_rows(p_assignment_id, v_user, v_id) r;
END
$$;

-- The student of the work records the next description of an own file. The
-- caller names the version it changes; any other than the newest is ZD409,
-- so two tabs do not overwrite each other.
CREATE FUNCTION institution.describe_research_attachment(p_attachment_id uuid, p_expected_version integer,
                                                         p_title text, p_authors text[], p_year integer,
                                                         p_version_label text, p_description text,
                                                         p_license text, p_included boolean)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.research_attachment;
  v_newest integer;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_attachment_id IS NULL
     OR NOT coalesce(p_expected_version BETWEEN 1 AND 1000, false)
     OR NOT institution.research_attachment_description_ok(p_title, p_authors, p_year, p_version_label,
                                                           p_description, p_license)
     OR p_included IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM institution.research_attachment a
   WHERE a.id = p_attachment_id AND a.institution_id = v_institution AND a.student_id = v_user;
  IF v_row.id IS NULL OR institution.work_source_access(v_row.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('research_attachment:' || v_row.assignment_id || ':' || v_user, 0));
  IF institution.research_attachment_locked(v_row.assignment_id, v_user) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD423';
  END IF;
  SELECT max(x.version) INTO v_newest FROM institution.research_attachment_version x
   WHERE x.attachment_id = v_row.id AND x.institution_id = v_institution;
  IF v_newest IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_newest >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.research_attachment_version
    (attachment_id, version, institution_id, title, authors, year, version_label, description, license, included)
  VALUES (v_row.id, v_newest + 1, v_institution, p_title, p_authors, p_year, p_version_label, p_description,
          p_license, p_included);
  RETURN QUERY SELECT * FROM institution.research_attachment_rows(v_row.assignment_id, v_user, v_row.id);
END
$$;

-- The files of one work with their newest description, oldest first, then by
-- id. With p_student_id null or the caller: the caller's own. Else a reader
-- of that student's work. One STABLE read; writes nothing.
CREATE FUNCTION institution.research_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz)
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
  RETURN QUERY SELECT * FROM institution.research_attachment_rows(p_assignment_id, v_student);
END
$$;

-- One file by id with its newest description, for the path that reads its
-- bytes: the student of its work or a reader of it. The id alone names no
-- work, so the relation is checked for the work the row belongs to; a file
-- of another institution, another's work or none is ZD403.
CREATE FUNCTION institution.read_research_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz, assignment_id uuid, student_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.research_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.research_attachment a
   WHERE a.id = p_attachment_id AND a.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.*, v_row.assignment_id, v_row.student_id
    FROM institution.research_attachment_rows(v_row.assignment_id, v_row.student_id, v_row.id) r;
END
$$;

-- The submission package of one work. state is the submission state of the
-- work: 'none' (no live submission or request), 'ceka' (requested, recorded or
-- not, receipt pending) or
-- 'potvrdeno' (confirmed). For a live submission, requested_at is its request
-- time and attachments the files whose newest version recorded at or before
-- it says included, with that version, oldest file first; otherwise both are
-- null and an empty list. The student reads the own; a reader of the work
-- reads it only once confirmed (else 'none', as the teacher's view of a
-- submission). One STABLE read; writes nothing.
CREATE FUNCTION institution.research_attachment_package(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (state text, requested_at timestamptz, attachments jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
  v_state text;
  v_requested timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT s.state, s.requested_at INTO v_state, v_requested
    FROM app.submission_state_of(p_assignment_id, v_student) s LIMIT 1;
  v_state := coalesce(v_state, 'none');
  -- A live request whose submission is not recorded yet: pending, at its click.
  IF v_state = 'none' THEN
    v_requested := app.research_attachment_live_request(p_assignment_id, v_student);
    IF v_requested IS NOT NULL THEN
      v_state := 'ceka';
    END IF;
  END IF;
  IF v_state = 'none' OR (v_needed = 'reader' AND v_state <> 'potvrdeno') THEN
    RETURN QUERY SELECT 'none'::text, NULL::timestamptz, '[]'::jsonb;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT v_state, v_requested, coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'kind', a.kind, 'fileName', a.file_name, 'mediaType', a.media_type,
             'byteSize', a.byte_size, 'sha256', a.sha256, 'version', v.version, 'title', v.title,
             'authors', to_jsonb(v.authors), 'year', v.year, 'versionLabel', v.version_label,
             'description', v.description, 'license', v.license)
             ORDER BY a.created_at, a.id), '[]'::jsonb)
      FROM institution.research_attachment a
      JOIN LATERAL (SELECT * FROM institution.research_attachment_version x
                     WHERE x.attachment_id = a.id AND x.institution_id = a.institution_id
                       AND x.recorded_at <= v_requested
                     ORDER BY x.version DESC LIMIT 1) v ON true
     WHERE a.institution_id = v_institution AND a.assignment_id = p_assignment_id AND a.student_id = v_student
       AND v.included;
END
$$;

REVOKE ALL ON FUNCTION institution.research_attachment_text_ok(text, integer, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_description_ok(text, text[], integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_file_name_ok(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_media_type_ok(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.refuse_research_attachment_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_locked(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_rows(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_research_attachment(uuid, text, text, text, integer, text, text, text, text[], integer, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.describe_research_attachment(uuid, integer, text, text[], integer, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachments(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.read_research_attachment(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.research_attachment_package(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_research_attachment(uuid, text, text, text, integer, text, text, text, text[], integer, text, text, text, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.describe_research_attachment(uuid, integer, text, text[], integer, text, text, text, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.research_attachments(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.read_research_attachment(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.research_attachment_package(uuid, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.research_attachment_package(uuid, uuid);
DROP FUNCTION institution.read_research_attachment(uuid);
DROP FUNCTION institution.research_attachments(uuid, uuid);
DROP FUNCTION institution.describe_research_attachment(uuid, integer, text, text[], integer, text, text, text, boolean);
DROP FUNCTION institution.add_research_attachment(uuid, text, text, text, integer, text, text, text, text[], integer, text, text, text, boolean);
DROP FUNCTION institution.research_attachment_rows(uuid, uuid, uuid);
DROP FUNCTION institution.research_attachment_locked(uuid, uuid);
DROP TABLE institution.research_attachment_version;
DROP TABLE institution.research_attachment;
DROP FUNCTION institution.refuse_research_attachment_change();
DROP FUNCTION institution.research_attachment_media_type_ok(text);
DROP FUNCTION institution.research_attachment_file_name_ok(text);
DROP FUNCTION institution.research_attachment_description_ok(text, text[], integer, text, text, text);
DROP FUNCTION institution.research_attachment_text_ok(text, integer, boolean);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.research_attachment_hold(uuid);
DROP FUNCTION app.research_attachment_live_request(uuid, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
