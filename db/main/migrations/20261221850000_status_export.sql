-- migrate:up
-- NF-N-IZVOZ-SRV (Ductus#2064; orkestrator 10. 12. 2026., NAS-R20: a new
-- narrow route, no wider existing access): the teacher's export of the
-- submission state of one assignment or of a whole course, as CSV or XLSX.
-- The data are those of teacher.assignment-overview.get (app.assignment_overview)
-- and of the course summary (N-17); the file itself is written by the server.
--
--   audit.status_export_event
--          append-only trail of every export: who, which assignment or
--          course, which format and how many rows, written in the same
--          call that reads the rows. No name, no student and no content of
--          a work is in it.
--   app.assignment_status_export(assignment, format)
--   app.course_status_export(course, format)
--          read only for the export (and the trail row). Only a teacher of
--          the course of the assignment (institution.actor_assignment_role,
--          the relation of C-23); an existing assignment or course of the
--          caller's institution without that relation is 'forbidden' (a
--          teacher of another course, an administrator, a student), which
--          the route returns as 403; a null, unknown or another
--          institution's id is 'not_found' (404). A practice assignment
--          (is_practice, P-D1) is never exported: alone it is 'not_found',
--          in a course it is left out. Allowed with no student is one row
--          'ok' with a null student, so empty is not a refusal.
--   app.status_export_rows(assignment)
--          the rows of one assignment for a caller already checked; not
--          granted to the application.
--
-- A row per student visible to the caller (app.assignment_submissions, as
-- the overview): the name, the state of the work ('not_started' no work,
-- 'in_progress' a work without a live submission, 'submitted'), the UTC
-- minute of the submission and its lateness as recorded at submission
-- against the deadline that held for the student then (SRV-1108C, so an
-- approved extension counts), the student's extended deadline when an
-- extension moved it past the due date of the current version, and the
-- number of revision requests the student received on the assignment
-- (every state but withdrawn). No column of origin, AI, gaps, time or
-- rhythm of writing (PRODUCT §5.2-5.4). The rows come in the order of the
-- file: family name, given name (Croatian collation, hr-x-icu), student, and
-- in a course the order the assignments were made; never by a time or a
-- count. No existing function, policy or grant changes.
--
-- Errors carry no input: ZD401 no session, ZD422 a format other than csv or
-- xlsx.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE audit.status_export_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  actor_id uuid NOT NULL,
  course_id uuid NOT NULL,
  -- Null: the export of the whole course.
  assignment_id uuid,
  format text NOT NULL CHECK (format IN ('csv', 'xlsx')),
  row_count integer NOT NULL CHECK (row_count >= 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX status_export_event_course_idx ON audit.status_export_event (institution_id, course_id, occurred_at);
CREATE INDEX status_export_event_assignment_idx ON audit.status_export_event (assignment_id, institution_id);
CREATE INDEX status_export_event_actor_idx ON audit.status_export_event (actor_id, institution_id);
CREATE TRIGGER status_export_event_append_only
  BEFORE UPDATE OR DELETE ON audit.status_export_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER status_export_event_no_truncate
  BEFORE TRUNCATE ON audit.status_export_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.status_export_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.status_export_event FORCE ROW LEVEL SECURITY;
CREATE POLICY status_export_event_owner ON audit.status_export_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- The rows of one assignment, for a caller the export functions have
-- already found to be a teacher of its course.
CREATE FUNCTION app.status_export_rows(p_assignment_id uuid)
RETURNS TABLE (
  student_id uuid, given_name text, family_name text, work_state text,
  submitted_minute timestamptz, after_deadline boolean, extended_due_at timestamptz, revision_count integer
)
-- plpgsql, so the body (with its ICU collation) is planned at the first call,
-- as the other hr-x-icu orders of the migrations are.
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT s.student_id, n.given_name, n.family_name,
         CASE WHEN s.submitted THEN 'submitted'
              WHEN EXISTS (SELECT 1 FROM app.assignment_works(p_assignment_id) w WHERE w.student_id = s.student_id)
                THEN 'in_progress'
              ELSE 'not_started' END,
         s.requested_minute, s.after_deadline,
         CASE WHEN e.due_at > v.due_at THEN e.due_at END,
         (SELECT count(*)::integer FROM collaboration.revision_request q
           WHERE q.assignment_id = p_assignment_id AND q.owner_id = s.student_id
             AND q.institution_id = a.institution_id AND q.state <> 'withdrawn')
    FROM app.assignment_submissions(p_assignment_id) s
    JOIN institution.assignment a ON a.id = p_assignment_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    CROSS JOIN LATERAL (SELECT institution.effective_due_at(p_assignment_id, s.student_id) AS due_at) e
    LEFT JOIN identity.person_name n ON n.user_id = s.student_id AND n.institution_id = a.institution_id
   ORDER BY n.family_name COLLATE "hr-x-icu", n.given_name COLLATE "hr-x-icu", s.student_id;
END
$$;
REVOKE ALL ON FUNCTION app.status_export_rows(uuid) FROM PUBLIC;

CREATE FUNCTION app.assignment_status_export(p_assignment_id uuid, p_format text)
RETURNS TABLE (
  outcome text, student_id uuid, given_name text, family_name text, work_state text,
  submitted_minute timestamptz, after_deadline boolean, extended_due_at timestamptz, revision_count integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_row record;
  v_count integer;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  IF p_format IS NULL OR p_format NOT IN ('csv', 'xlsx') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.course_id, a.is_practice INTO v_row
    FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id;
  IF v_row.course_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
    RETURN;
  END IF;
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
    RETURN;
  END IF;
  IF v_row.is_practice THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.* FROM app.status_export_rows(p_assignment_id) r
   ORDER BY r.family_name COLLATE "hr-x-icu", r.given_name COLLATE "hr-x-icu", r.student_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    RETURN QUERY SELECT 'ok'::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
  END IF;
  INSERT INTO audit.status_export_event (institution_id, actor_id, course_id, assignment_id, format, row_count)
  VALUES (v_actor.institution_id, v_actor.user_id, v_row.course_id, p_assignment_id, p_format, v_count);
END
$$;
REVOKE ALL ON FUNCTION app.assignment_status_export(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_status_export(uuid, text) TO ductus_app;

-- The whole course: every assignment of it that is not a practice one; the
-- rows of a student together, the assignments in the order they were made. A course with no such assignment, or
-- with no student, is one row 'ok' with a null assignment.
CREATE FUNCTION app.course_status_export(p_course_id uuid, p_format text)
RETURNS TABLE (
  outcome text, assignment_id uuid, assignment_title text, student_id uuid, given_name text, family_name text,
  work_state text, submitted_minute timestamptz, after_deadline boolean, extended_due_at timestamptz,
  revision_count integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_count integer;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  IF p_format IS NULL OR p_format NOT IN ('csv', 'xlsx') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.course c
                  WHERE c.id = p_course_id AND c.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
    RETURN;
  END IF;
  IF institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RETURN QUERY SELECT 'forbidden'::text, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT 'ok'::text, a.id, v.title, r.*
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    CROSS JOIN LATERAL app.status_export_rows(a.id) r
   WHERE a.course_id = p_course_id AND a.institution_id = v_actor.institution_id AND NOT a.is_practice
   ORDER BY r.family_name COLLATE "hr-x-icu", r.given_name COLLATE "hr-x-icu", r.student_id, a.created_at, a.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 0 THEN
    RETURN QUERY SELECT 'ok'::text, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::text,
                        NULL::timestamptz, NULL::boolean, NULL::timestamptz, NULL::integer;
  END IF;
  INSERT INTO audit.status_export_event (institution_id, actor_id, course_id, assignment_id, format, row_count)
  VALUES (v_actor.institution_id, v_actor.user_id, p_course_id, NULL, p_format, v_count);
END
$$;
REVOKE ALL ON FUNCTION app.course_status_export(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.course_status_export(uuid, text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.course_status_export(uuid, text);
DROP FUNCTION app.assignment_status_export(uuid, text);
DROP FUNCTION app.status_export_rows(uuid);
DROP TABLE audit.status_export_event;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
