-- migrate:up
-- R-146 (3-R08, 3-R28): a student reports a source they left out. Before the
-- submission the declaration and the sources are simply corrected in the draft
-- and nobody is told. After it the report is a new record with its own time
-- beside the submission, which stays exactly as it was submitted.
--
-- The text and the time are those of a note (evidence.submission_note), so the
-- report is read where the notes are read, by the same readers. This table only
-- says which notes are such reports, and of which submission.
--
--   evidence.source_self_report      the mark; append-only, forced RLS with only
--                                    the owner's policy, no privilege for any
--                                    other role
--   app.source_self_report_mark      private steps, without an access check,
--   app.source_self_reports_of       executable only by ductus_identity; the
--                                    institution comes from the session (033, U1)
--   app.add_source_self_report       executable by ductus_app: the student of the
--                                    assignment, with a live submission
--   app.source_self_reports          executable by ductus_app: the marks of the
--                                    notes app.submission_notes shows the caller
--
-- app.institution_exit_sources() gains the table (class 16, as the note), and
-- the nightly check of the append-only triggers
-- (evidence.owner_separation_problems) expects its two.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation to the work, ZD409
-- the request key with other content, ZD410 nothing is submitted (correct the
-- draft instead), ZD422 an invalid text.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The mark's key to its note carries the institution (033).
-- A note is at most 600 characters a student writes after submitting: a small table, a short lock.
-- squawk-ignore disallowed-unique-constraint, constraint-missing-not-valid
ALTER TABLE evidence.submission_note ADD CONSTRAINT submission_note_id_institution_key UNIQUE (id, institution_id);

CREATE TABLE evidence.source_self_report (
  note_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  FOREIGN KEY (note_id, institution_id) REFERENCES evidence.submission_note (id, institution_id),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.submission (id, institution_id)
);
ALTER TABLE evidence.source_self_report ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.source_self_report FORCE ROW LEVEL SECURITY;
CREATE POLICY source_self_report_owner ON evidence.source_self_report TO ductus_evidence USING (true) WITH CHECK (true);
CREATE TRIGGER source_self_report_append_only BEFORE UPDATE OR DELETE ON evidence.source_self_report
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER source_self_report_no_truncate BEFORE TRUNCATE ON evidence.source_self_report
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- Marks a note as a report on the live submission of the principal and returns
-- its revision; NULL, and no mark, when there is no live submission.
CREATE FUNCTION app.source_self_report_mark(p_note_id uuid, p_principal_id uuid)
RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_submission record;
BEGIN
  SELECT s.id, s.institution_id, s.revision INTO v_submission
    FROM app.current_actor() a
    JOIN evidence.submission_note n ON n.id = p_note_id AND n.institution_id = a.institution_id
    JOIN evidence.submission s ON s.assignment_id = n.assignment_id AND s.institution_id = n.institution_id
     AND s.principal_id = p_principal_id
   WHERE NOT evidence.submission_withdrawn(s.id)
   ORDER BY s.revision DESC, s.recorded_at DESC, s.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO evidence.source_self_report (note_id, institution_id, submission_id)
  VALUES (p_note_id, v_submission.institution_id, v_submission.id);
  RETURN v_submission.revision;
END
$$;

CREATE FUNCTION app.source_self_reports_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (note_id uuid, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.note_id, s.revision
    FROM app.current_actor() a
    JOIN evidence.submission_note n ON n.institution_id = a.institution_id
     AND n.assignment_id = p_assignment_id AND n.student_id = p_student_id
    JOIN evidence.source_self_report r ON r.note_id = n.id
    JOIN evidence.submission s ON s.id = r.submission_id AND s.institution_id = r.institution_id
$$;

REVOKE ALL ON FUNCTION app.source_self_report_mark(uuid, uuid), app.source_self_reports_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.source_self_report_mark(uuid, uuid), app.source_self_reports_of(uuid, uuid)
  TO ductus_identity;

-- The nightly check expects the two triggers; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '      (''submission_note'', ''submission_note_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-146: owner_separation_problems does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '      (''source_self_report'', ''source_self_report_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''source_self_report'', ''source_self_report_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n'
    || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The report, the mark and the request key are written together or not at all:
-- every refusal is raised. Without a key every call is a new report.
CREATE FUNCTION app.add_source_self_report(p_assignment_id uuid, p_request_key uuid, p_text text)
RETURNS TABLE (id uuid, text text, created_at timestamptz, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'student.source-self-reports.post';
  v_user uuid;
  v_principal uuid;
  v_key record;
  v_note record;
  v_revision bigint;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  -- The student the work is submitted for; for every member of a team, the holder of its document.
  v_principal := app.my_submission_principal(p_assignment_id);
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
      'assignment', p_assignment_id, 'text', p_text));
    IF v_key.replayed THEN
      -- A relation that ended while this waited must not learn from the key.
      IF app.my_submission_principal(p_assignment_id) IS NULL THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
      END IF;
      RETURN QUERY SELECT n.id, n.text, n.created_at, m.revision
                     FROM app.submission_notes_of(p_assignment_id, v_user) n
                     JOIN app.source_self_reports_of(p_assignment_id, v_user) m ON m.note_id = n.id
                    WHERE n.id = v_key.outcome_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
      END IF;
      RETURN;
    END IF;
  END IF;
  SELECT * INTO STRICT v_note FROM app.add_submission_note(p_assignment_id, p_text);
  v_revision := app.source_self_report_mark(v_note.id, v_principal);
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'not submitted' USING ERRCODE = 'ZD410';
  END IF;
  IF p_request_key IS NOT NULL THEN
    PERFORM institution.record_request_key(c_action, p_request_key, v_note.id);
  END IF;
  RETURN QUERY SELECT v_note.id, v_note.text, v_note.created_at, v_revision;
END
$$;

-- app.submission_notes checks the access and the rows; this only adds the marks.
CREATE FUNCTION app.source_self_reports(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (note_id uuid, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.note_id, m.revision
    FROM app.submission_notes(p_assignment_id, p_student_id) n
    JOIN app.source_self_reports_of(
           p_assignment_id, coalesce(p_student_id, (SELECT a.user_id FROM app.current_actor() a))) m ON m.note_id = n.id
$$;

REVOKE ALL ON FUNCTION app.add_source_self_report(uuid, uuid, text), app.source_self_reports(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_source_self_report(uuid, uuid, text), app.source_self_reports(uuid, uuid)
  TO ductus_app;

-- The institution's exit package gains the new table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''evidence.submission_note'', 16, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-146: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, '    (''evidence.source_self_report'', 16, ''{}''::text[]),' || E'\n' || v_line);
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
    '    (''evidence.source_self_report'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.source_self_reports(uuid, uuid);
DROP FUNCTION app.add_source_self_report(uuid, uuid, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('evidence.owner_separation_problems()'::regprocedure),
    '      (''source_self_report'', ''source_self_report_append_only'', ''evidence.reject_append_only_change'', 27),' || E'\n'
    || '      (''source_self_report'', ''source_self_report_no_truncate'', ''evidence.reject_append_only_change'', 34),' || E'\n', '');
END
$$;
DROP FUNCTION app.source_self_reports_of(uuid, uuid);
DROP FUNCTION app.source_self_report_mark(uuid, uuid);
DROP TABLE evidence.source_self_report;
ALTER TABLE evidence.submission_note DROP CONSTRAINT submission_note_id_institution_key;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
