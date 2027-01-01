-- migrate:up
-- R-94: which file is the submitted work. A PDF is made anew at every download,
-- so its bytes differ and the hash of the submission does not name it. The
-- server therefore keeps the SHA-256 of each PDF it issued from a submission.
-- A reader of the work asks with the hash of the file in front of them: the
-- answer is the revision of the submission the file shows, or nothing for any
-- other file. The file, its text and who downloaded it are never stored.
--
--   evidence.issued_work_file        the hashes; append-only, forced RLS with
--                                    only the owner's policy, no privilege for
--                                    any other role
--   app.issued_work_file_add         private steps, without an access check,
--   app.submitted_file_revision_of   executable only by ductus_identity; the
--                                    institution comes from the session (033, U1)
--   app.record_issued_work_file      executable by ductus_app; both take the
--   app.submitted_file_revision      access decision of app.origin_work_access
--                                    (the student of the work, a teacher of it)
--
-- A withdrawn submission answers nothing, for its canonical file and for the
-- issued ones, as it is no longer read anywhere.
--
-- app.institution_exit_sources() gains the table (class 16, as the submission),
-- and the nightly check of the append-only triggers
-- (evidence.owner_separation_problems) expects its two.
--
-- Errors carry no input: ZD401 no session, ZD403 no access to the work, ZD422
-- a hash that is not one.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.issued_work_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  UNIQUE (submission_id, file_sha256),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.submission (id, institution_id)
);
ALTER TABLE evidence.issued_work_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.issued_work_file FORCE ROW LEVEL SECURITY;
CREATE POLICY issued_work_file_owner ON evidence.issued_work_file TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER issued_work_file_append_only BEFORE UPDATE OR DELETE ON evidence.issued_work_file
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER issued_work_file_no_truncate BEFORE TRUNCATE ON evidence.issued_work_file
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- Records a file issued from the live submission of the work whose text has the
-- given hash; false when the text is not a submitted one.
CREATE FUNCTION app.issued_work_file_add(p_document_id text, p_content_sha256 text, p_file_sha256 text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_submission record;
BEGIN
  SELECT s.id, s.institution_id INTO v_submission
    FROM app.current_actor() a
    JOIN evidence.submission_request r ON r.document_id = p_document_id AND r.institution_id = a.institution_id
    JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
   WHERE s.artifact_hash = p_content_sha256 AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.revision DESC, s.recorded_at DESC, s.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO evidence.issued_work_file (institution_id, submission_id, file_sha256, issued_at)
  VALUES (v_submission.institution_id, v_submission.id, p_file_sha256, now())
  ON CONFLICT (submission_id, file_sha256) DO NOTHING;
  RETURN true;
END
$$;

-- The revision of the live submission of the work the file shows; NULL for any
-- other file. The canonical file of the submission carries its own hash.
CREATE FUNCTION app.submitted_file_revision_of(p_document_id text, p_file_sha256 text)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.revision
    FROM app.current_actor() a
    JOIN evidence.submission_request r ON r.document_id = p_document_id AND r.institution_id = a.institution_id
    JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
   WHERE NOT evidence.submission_withdrawn(s.id)
     AND (s.artifact_hash = p_file_sha256
          OR EXISTS (SELECT 1 FROM evidence.issued_work_file f
                      WHERE f.submission_id = s.id AND f.file_sha256 = p_file_sha256))
   ORDER BY s.revision DESC
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION app.issued_work_file_add(text, text, text), app.submitted_file_revision_of(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.issued_work_file_add(text, text, text), app.submitted_file_revision_of(text, text)
  TO ductus_identity;

-- The nightly check expects the two triggers; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '      (''submission'', ''evidence_submission_closes_package'', ''evidence.close_submitted_packages'', 5),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-94: owner_separation_problems does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '      (''issued_work_file'', ''issued_work_file_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''issued_work_file'', ''issued_work_file_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n'
    || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.record_issued_work_file(p_document_id text, p_content_sha256 text, p_file_sha256 text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM app.origin_work_access(p_document_id, false);
  IF (p_content_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE OR (p_file_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN app.issued_work_file_add(p_document_id, p_content_sha256, p_file_sha256);
END
$$;

CREATE FUNCTION app.submitted_file_revision(p_document_id text, p_file_sha256 text)
RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM app.origin_work_access(p_document_id, false);
  IF (p_file_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN app.submitted_file_revision_of(p_document_id, p_file_sha256);
END
$$;

REVOKE ALL ON FUNCTION app.record_issued_work_file(text, text, text), app.submitted_file_revision(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_issued_work_file(text, text, text), app.submitted_file_revision(text, text)
  TO ductus_app;

-- The institution's exit package gains the new table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''evidence.submission'', 16, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-94: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''evidence.issued_work_file'', 16, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.issued_work_file'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.submitted_file_revision(text, text);
DROP FUNCTION app.record_issued_work_file(text, text, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    '      (''issued_work_file'', ''issued_work_file_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''issued_work_file'', ''issued_work_file_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n', '');
END
$$;
DROP FUNCTION app.submitted_file_revision_of(text, text);
DROP FUNCTION app.issued_work_file_add(text, text, text);
DROP TABLE evidence.issued_work_file;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
