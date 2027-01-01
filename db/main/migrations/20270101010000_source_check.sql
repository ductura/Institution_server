-- migrate:up
-- R-8 (docs/contracts/source-checks-v1.md): what a check of a source in the public catalogues answered, and
-- when. Until now the answer was shown and forgotten, so nothing could later say that a source was checked at
-- the time it was cited. The server asks and records; no caller names the outcome.
--
--   institution.source_check     append only: one row per check. It keeps the id of the source and no text of
--                                it, so it outlives a source the student removes from the list.
--
--   app.source_check_subject     what a check asks about one source of the caller's own work: the stored
--                                record without a year the source does not have, and its DOI. It refuses a work
--                                that is full before anything is asked outside.
--   app.record_source_check      records one outcome for that source and answers its time
--   app.work_source_checks       every check of a work, oldest first
--
-- Who may (C-23, from the relation, app.origin_work_access): the student whose work it is asks and records; the
-- student, the teacher of the assignment and the mentor read. Errors: ZD401 no session, ZD403 no relation or no
-- such source, ZD422 invalid input or a full record (50 checks of one source, 2000 of one work).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.source_check (
  check_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- No foreign key to institution.work_source: a removed source leaves its checks.
  source_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('found', 'weak', 'not_found', 'not_indexed', 'unavailable')),
  -- What the catalogue says about a found source: withdrawn, partly withdrawn or under a notice of concern.
  retraction text CHECK (retraction IN ('retracted', 'partial', 'concern')),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (retraction IS NULL OR outcome = 'found'),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX source_check_work_idx ON institution.source_check (assignment_id, student_id, check_seq);
CREATE INDEX source_check_student_idx ON institution.source_check (student_id);
ALTER TABLE institution.source_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.source_check FORCE ROW LEVEL SECURITY;
CREATE POLICY source_check_owner ON institution.source_check
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.source_check FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_source_check_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'source check is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER source_check_immutable BEFORE UPDATE OR DELETE ON institution.source_check
  FOR EACH ROW EXECUTE FUNCTION institution.reject_source_check_change();
CREATE TRIGGER source_check_no_truncate BEFORE TRUNCATE ON institution.source_check
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_source_check_change();

-- Whether one more check of the source fits. Called only from the definer functions below.
CREATE FUNCTION institution.source_check_fits(p_assignment_id uuid, p_student_id uuid, p_source_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT count(*) < 2000 AND count(*) FILTER (WHERE c.source_id = p_source_id) < 50
    FROM institution.source_check c
   WHERE c.assignment_id = p_assignment_id AND c.student_id = p_student_id
$$;

CREATE FUNCTION app.source_check_subject(p_document_id text, p_source_id uuid)
RETURNS TABLE (record jsonb, doi text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN QUERY
    SELECT CASE WHEN w.undated THEN w.record - 'year' ELSE w.record END, w.doi
      FROM institution.work_source w
     WHERE w.assignment_id = v_access.assignment_id AND w.student_id = v_access.student_id AND w.id = p_source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.source_check_fits(v_access.assignment_id, v_access.student_id, p_source_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
END
$$;

CREATE FUNCTION app.record_source_check(p_document_id text, p_source_id uuid, p_outcome text, p_retraction text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_checked_at timestamptz;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  -- The lock of save_work_source: one writer per work at a time, so the bound holds.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('work_source:' || v_access.assignment_id || ':' || v_access.student_id, 0));
  IF NOT EXISTS (SELECT 1 FROM institution.work_source w
                  WHERE w.assignment_id = v_access.assignment_id AND w.student_id = v_access.student_id
                    AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.source_check_fits(v_access.assignment_id, v_access.student_id, p_source_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.source_check (institution_id, assignment_id, student_id, source_id, outcome, retraction)
  SELECT a.institution_id, a.id, v_access.student_id, p_source_id, p_outcome, p_retraction
    FROM institution.assignment a WHERE a.id = v_access.assignment_id
  RETURNING checked_at INTO STRICT v_checked_at;
  RETURN v_checked_at;
EXCEPTION WHEN check_violation OR not_null_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.work_source_checks(p_document_id text)
RETURNS TABLE (source_id uuid, checked_at timestamptz, outcome text, retraction text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT c.source_id, c.checked_at, c.outcome, c.retraction
      FROM institution.source_check c
     WHERE c.assignment_id = v_access.assignment_id AND c.student_id = v_access.student_id
     ORDER BY c.check_seq;
END
$$;

REVOKE ALL ON FUNCTION institution.reject_source_check_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.source_check_fits(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.source_check_subject(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_source_check(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.work_source_checks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.source_check_subject(text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.record_source_check(text, uuid, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.work_source_checks(text) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.source_note'', 11, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'R-8: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '    (''institution.source_check'', 11, ''{}''::text[]),' || E'\n' || v_line);
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.source_check'', 11, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.work_source_checks(text);
DROP FUNCTION app.record_source_check(text, uuid, text, text);
DROP FUNCTION app.source_check_subject(text, uuid);
DROP FUNCTION institution.source_check_fits(uuid, uuid, uuid);
DROP TABLE institution.source_check;
DROP FUNCTION institution.reject_source_check_change();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
