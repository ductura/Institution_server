-- migrate:up
-- OC-308: the same window after the deadline for everyone. The teacher gives an assignment a number of hours
-- after its deadline; a submission made in them is in time, for every student and every team alike, whether
-- or not a late submission is allowed. Without a window nothing changes.
--
--   institution.assignment_deadline_window   append only: the window from set_at until the next row; hours NULL
--                   takes it away. An assignment without a row has none.
--   institution.set_assignment_deadline_window   the teacher of the assignment. Published ahead: before the
--                   assignment opens any change; once it is open a window is only given or lengthened, so nobody
--                   loses time they were promised; after the deadline of everyone it stays as it is (ZD409).
--                   The window in force again writes nothing and keeps its time.
--   app.my_assignment_deadline_window        for a student of the assignment, with the deadline that holds for
--                   them (their extension, or their team's for a shared document)
--   app.teacher_assignment_deadline_window   for the teacher, with the deadline of everyone
--   app.student_deadline_window              the bridge of app.request_submission, as
--                   app.student_late_submission_allowed
--
-- app.request_submission pins the end of the window as the deadline of the submission, so after_deadline, the
-- receipt and every view of a submission follow from it. The deadline itself stays what it was everywhere else,
-- withdrawal included: what was submitted in the window cannot be withdrawn.
-- Who may (C-23, from the relation). Errors: ZD401 no session, ZD403 not the teacher, ZD422 invalid input,
-- ZD409 too late for this change; the reads answer not_found.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.assignment_deadline_window (
  change_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  -- At most 14 days.
  hours integer CHECK (hours BETWEEN 1 AND 336),
  -- The clock, not the start of the statement: a setter that waited for the row records when it changed it.
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assignment_deadline_window_assignment_idx
  ON institution.assignment_deadline_window (assignment_id, change_seq DESC);
ALTER TABLE institution.assignment_deadline_window ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_deadline_window FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_deadline_window_owner ON institution.assignment_deadline_window
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_deadline_window FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_assignment_deadline_window_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment deadline window is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_deadline_window_immutable BEFORE UPDATE OR DELETE ON institution.assignment_deadline_window
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_deadline_window_change();
CREATE TRIGGER assignment_deadline_window_no_truncate BEFORE TRUNCATE ON institution.assignment_deadline_window
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_assignment_deadline_window_change();

-- The window in force: one row, or none when none was ever given.
CREATE FUNCTION institution.deadline_window_of(p_assignment_id uuid)
RETURNS TABLE (window_hours integer, set_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT w.hours, w.set_at FROM institution.assignment_deadline_window w
   WHERE w.assignment_id = p_assignment_id
   ORDER BY w.change_seq DESC LIMIT 1
$$;

CREATE FUNCTION institution.set_assignment_deadline_window(p_assignment_id uuid, p_hours integer)
RETURNS TABLE (window_hours integer, due_at timestamptz, set_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_hours integer;
  v_opens timestamptz;
  v_due timestamptz;
  v_now timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_hours NOT BETWEEN 1 AND 336 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The row first, as institution.set_late_submission_allowed: a submission in progress holds it FOR SHARE.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     FOR UPDATE;
  IF NOT FOUND OR NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT w.window_hours INTO v_hours FROM institution.deadline_window_of(p_assignment_id) w;
  v_due := institution.effective_due_at(p_assignment_id, NULL);
  IF v_hours IS DISTINCT FROM p_hours THEN
    -- After the wait for the row.
    v_now := pg_catalog.clock_timestamp();
    SELECT v.opens_at INTO v_opens FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE a.id = p_assignment_id;
    IF v_due IS NULL OR v_now > v_due
       OR (v_opens <= v_now AND (p_hours IS NULL OR p_hours < v_hours)) THEN
      RAISE EXCEPTION 'deadline window cannot change now' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.assignment_deadline_window (assignment_id, institution_id, hours)
    VALUES (p_assignment_id, v_institution, p_hours);
  END IF;
  RETURN QUERY
    SELECT w.window_hours, v_due, w.set_at
      FROM (SELECT 1) one LEFT JOIN institution.deadline_window_of(p_assignment_id) w ON true;
END
$$;

CREATE FUNCTION app.my_assignment_deadline_window(p_assignment_id uuid)
RETURNS TABLE (outcome text, window_hours integer, due_at timestamptz, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'found'::text, w.window_hours,
           CASE WHEN app.shared_document_team_of(p_assignment_id, v_user) IS NULL
                THEN app.student_effective_due_at(p_assignment_id)
                ELSE app.team_effective_due_at(p_assignment_id) END,
           w.set_at
      FROM (SELECT 1) one LEFT JOIN institution.deadline_window_of(p_assignment_id) w ON true;
END
$$;

CREATE FUNCTION app.teacher_assignment_deadline_window(p_assignment_id uuid)
RETURNS TABLE (outcome text, window_hours integer, due_at timestamptz, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'found'::text, w.window_hours, institution.effective_due_at(p_assignment_id, NULL), w.set_at
      FROM (SELECT 1) one LEFT JOIN institution.deadline_window_of(p_assignment_id) w ON true;
END
$$;

-- Zero without a window; NULL for anyone but a student of the assignment.
CREATE FUNCTION app.student_deadline_window(p_assignment_id uuid) RETURNS interval
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.make_interval(hours => coalesce(
           (SELECT w.window_hours FROM institution.deadline_window_of(a.id) w), 0))
    FROM institution.assignment a
    JOIN app.current_actor() c ON a.institution_id = c.institution_id
   WHERE a.id = p_assignment_id
     AND institution.work_relation(c.user_id, a.id) = 'student'
$$;

REVOKE ALL ON FUNCTION institution.reject_assignment_deadline_window_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.deadline_window_of(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_assignment_deadline_window(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_assignment_deadline_window(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_assignment_deadline_window(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.student_deadline_window(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_assignment_deadline_window(uuid, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_assignment_deadline_window(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_assignment_deadline_window(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.student_deadline_window(uuid) TO ductus_evidence;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_late_rule_change'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'OC-308: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_deadline_window'', 9, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  v_next constant text := '  IF v_due IS NULL THEN' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_next, '')) <> pg_catalog.length(v_next) THEN
    RAISE EXCEPTION 'OC-308: request_submission does not contain the expected line once: %', v_next;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_next,
    '  -- OC-308: the same window for everyone; the setter takes the assignment FOR UPDATE.' || E'\n'
    || '  v_due := v_due + app.student_deadline_window(v_project.assignment_id);' || E'\n' || v_next);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure),
    '  -- OC-308: the same window for everyone; the setter takes the assignment FOR UPDATE.' || E'\n'
    || '  v_due := v_due + app.student_deadline_window(v_project.assignment_id);' || E'\n', '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.assignment_deadline_window'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.student_deadline_window(uuid);
DROP FUNCTION app.teacher_assignment_deadline_window(uuid);
DROP FUNCTION app.my_assignment_deadline_window(uuid);
DROP FUNCTION institution.set_assignment_deadline_window(uuid, integer);
DROP FUNCTION institution.deadline_window_of(uuid);
DROP TABLE institution.assignment_deadline_window;
DROP FUNCTION institution.reject_assignment_deadline_window_change();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
