-- migrate:up
-- SRV-IZVJESCA-USTANOVE-CSV (owner decisions 12. 12. 2026., analysis of
-- Ductura Studio, "CSV da", and 13. 12. 2026., Studio II): aggregate reports
-- of an institution for its administrator, exported as CSV files. It builds
-- on PIL-KORISTENJE-SRV (20261222150000_usage_metrics.sql: the same order of
-- roles, the same rounding, identity.usage_blur) and on SRV-MENTOR-OPTEREC
-- (20261222210000_mentor_workload.sql: the same open mentorships and the same
-- rule for a work waiting for the mentor's review). Three reports:
--
--   app.institution_report_activity(week, programme)
--       per complete ISO week (Monday to Monday, Europe/Zagreb) and study
--       programme: the students of the programme (student accounts, by the
--       role now, made before the week ended) and how many of them started a
--       work (evidence.project), saved a revision after the first
--       (evidence.document_revision > 0; in a shared team document the member
--       who sent it, evidence.segment_author) or recorded a submission
--       (evidence.submission) in that week. Without a week the 52 complete
--       weeks before the start of the current one; without a programme every
--       programme.
--   app.institution_report_totals(week, programme)
--       the same four numbers once, for the whole institution or for one
--       programme, over one week or over all the time before the start of
--       the current week.
--   app.institution_report_mentor_workload(programme)
--       per programme of the mentored students, and for all of them: the
--       mentors with an open mentorship, their distinct students and the
--       live submissions of those mentorships waiting for the mentor's
--       review. The mentor is never named, nor is any student.
--
-- The study programme is the level of study the institution supplies
-- (identity.student_study_status: undergraduate, graduate, integrated), or
-- unknown without a row. There is no finer programme in the model.
--
-- Protection of the individual. Every row describes a group of students (the
-- students of the programme in that week, the students in scope, the mentored
-- students of the programme). A row whose group has fewer than five students
-- is not returned at all. Every count of a returned row, the group and the
-- subtotals alike, goes through identity.usage_blur: 0 stays 0, 1 to 4 is
-- NULL, anything else is rounded down to a multiple of five, so no subtotal
-- smaller than five is shown and two rows or two exports never differ by a
-- small exact number. Weeks end at the start of the current week, so a repeat
-- export during the week shows nothing new. No row carries an account, a
-- name, an e-mail, an OIB, a course, an assignment, a work or a text; nothing
-- about the rhythm of writing (tempo, pauses, pastes, deletions) and no
-- estimate of authorship is read or returned.
--
-- Every export is recorded (who, when, which report, which filters) in
-- audit.institution_report_export, in the same transaction as the read: an
-- answer leaves the database only together with its record, and a record
-- that cannot be written fails the read. The table is append-only (no UPDATE,
-- DELETE or TRUNCATE), forced RLS, the owner's policy alone; the application
-- holds no privilege on it. A refused call (ZD401, ZD403, ZD422) records
-- nothing, since nothing is read.
--
-- The three reads are SECURITY DEFINER, owned by ductus_identity, executable
-- by ductus_app alone, for a confirmed administrator and the own institution
-- only (identity.live_sessions_admin_scope: ZD401 without a session, ZD403 for
-- any other account). The institution comes from the session, never from the
-- caller (U1). A week that is not an ISO week (YYYY-Www) of the past or that
-- has not ended, or a programme outside the closed list, is ZD422.
--
-- The helpers are private: identity.report_* (owner only) count;
-- app.report_evidence_weeks (owned by ductus_evidence, executable by the
-- identity owner alone, as app.usage_evidence_works) hands them per student
-- and week which of the three events happened. None takes an institution:
-- each reads it from app.current_actor() (U1).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, identity, audit TO ductus_identity;

SET LOCAL ROLE ductus_evidence;
-- Per student of the caller's institution and ISO week (Zagreb) in
-- [p_from, p_to): whether the student started a work, saved a revision after
-- the first or recorded a submission. Private to the identity owner, which
-- aggregates; the rows never leave the database.
CREATE FUNCTION app.report_evidence_weeks(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (principal_id uuid, week date, started boolean, wrote boolean, submitted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), event AS (
    SELECT p.principal_id, p.created_at AS at, 1 AS kind
      FROM evidence.project p
     WHERE p.institution_id = (SELECT scope.institution_id FROM scope)
       AND p.created_at >= p_from AND p.created_at < p_to
    UNION ALL
    -- The writer of a revision is its principal, except in a shared team
    -- document, whose revisions carry the holder: there the member whose
    -- session sent it (evidence.segment_author, 20261223380000).
    SELECT COALESCE(a.author_id, r.principal_id), r.created_at, 2
      FROM evidence.document_revision r
      JOIN evidence.document d ON d.id = r.document_id AND d.institution_id = r.institution_id
      JOIN evidence.project p
        ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = r.principal_id
      LEFT JOIN evidence.segment_author a
        ON a.document_id = r.document_id AND a.institution_id = r.institution_id AND a.revision = r.revision
     WHERE r.institution_id = (SELECT scope.institution_id FROM scope)
       AND r.revision > 0 AND r.created_at >= p_from AND r.created_at < p_to
    UNION ALL
    SELECT s.principal_id, s.recorded_at, 3
      FROM evidence.submission s
     WHERE s.institution_id = (SELECT scope.institution_id FROM scope)
       AND s.recorded_at >= p_from AND s.recorded_at < p_to
  )
  SELECT e.principal_id,
         pg_catalog.date_trunc('week', e.at AT TIME ZONE 'Europe/Zagreb')::date,
         bool_or(e.kind = 1), bool_or(e.kind = 2), bool_or(e.kind = 3)
    FROM event e
   GROUP BY 1, 2
$$;
REVOKE ALL ON FUNCTION app.report_evidence_weeks(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_evidence_weeks(timestamptz, timestamptz) TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_identity;

-- Who exported which report of which institution, when, with which filters.
CREATE TABLE audit.institution_report_export (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  exported_by uuid NOT NULL,
  exported_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  report text NOT NULL CHECK (report IN ('activity', 'totals', 'mentor-workload')),
  week text CHECK (week ~ '^[0-9]{4}-W[0-9]{2}$'),
  programme text CHECK (programme IN ('undergraduate', 'graduate', 'integrated', 'unknown')),
  row_count integer NOT NULL CHECK (row_count >= 0),
  CHECK (report <> 'mentor-workload' OR week IS NULL),
  FOREIGN KEY (exported_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX institution_report_export_institution_idx
  ON audit.institution_report_export (institution_id, exported_at);
CREATE TRIGGER institution_report_export_append_only BEFORE UPDATE OR DELETE
  ON audit.institution_report_export FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER institution_report_export_no_truncate BEFORE TRUNCATE
  ON audit.institution_report_export FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.institution_report_export ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.institution_report_export FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_report_export_owner ON audit.institution_report_export TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON audit.institution_report_export FROM PUBLIC;

-- The programmes, in the order of every report.
CREATE FUNCTION identity.report_programmes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT ARRAY['undergraduate', 'graduate', 'integrated', 'unknown'] $$;
REVOKE ALL ON FUNCTION identity.report_programmes() FROM PUBLIC;

-- The start of the current ISO week in Zagreb: every report ends there.
CREATE FUNCTION identity.report_cutoff() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT pg_catalog.date_trunc('week', pg_catalog.statement_timestamp(), 'Europe/Zagreb') $$;
REVOKE ALL ON FUNCTION identity.report_cutoff() FROM PUBLIC;

-- The Monday of p_week (YYYY-Www), NULL for NULL. ZD422 for anything that is
-- not an ISO week or for a week that has not ended before p_before.
CREATE FUNCTION identity.report_week_start(p_week text, p_before timestamptz) RETURNS date
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_start date;
BEGIN
  IF p_week IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_week !~ '^[0-9]{4}-W[0-9]{2}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_start := pg_catalog.to_date(p_week, 'IYYY-"W"IW');
  IF pg_catalog.to_char(v_start, 'IYYY-"W"IW') <> p_week
     OR (v_start + 7)::timestamp AT TIME ZONE 'Europe/Zagreb' > p_before THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN v_start;
END
$$;
REVOKE ALL ON FUNCTION identity.report_week_start(text, timestamptz) FROM PUBLIC;

-- ZD422 for a programme outside the closed list; NULL is every programme.
CREATE FUNCTION identity.report_check_programme(p_programme text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_programme IS NOT NULL AND NOT p_programme = ANY (identity.report_programmes()) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.report_check_programme(text) FROM PUBLIC;

-- The student accounts of the caller's institution (the role now, as in the
-- usage numbers) made before p_before, with their programme.
CREATE FUNCTION identity.report_students(p_before timestamptz)
RETURNS TABLE (user_id uuid, programme text, created_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT u.id, COALESCE(s.study_level, 'unknown'), u.created_at
    FROM identity.user_account u
    LEFT JOIN identity.student_study_status s ON s.user_id = u.id AND s.institution_id = u.institution_id
   WHERE u.institution_id = (SELECT a.institution_id FROM app.current_actor() a)
     AND u.created_at < p_before
     AND identity.usage_account_role(u.id) = 'student'
$$;
REVOKE ALL ON FUNCTION identity.report_students(timestamptz) FROM PUBLIC;

-- Raw counts per week and programme: the given week or the 52 complete weeks
-- before p_before, the given programme or all, in the order of week and
-- programme. Every (week, programme) once.
CREATE FUNCTION identity.report_activity_at(p_before timestamptz, p_week date, p_programme text)
RETURNS TABLE (week date, programme text, students bigint, started bigint, writing bigint, submitted bigint)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH weeks AS (
    SELECT w.week, ((w.week + 7)::timestamp AT TIME ZONE 'Europe/Zagreb') AS week_end
      FROM (SELECT p_week AS week WHERE p_week IS NOT NULL
            UNION ALL
            SELECT (p_before AT TIME ZONE 'Europe/Zagreb')::date - 7 * n
              FROM pg_catalog.generate_series(1, 52) n
             WHERE p_week IS NULL) w
  ), programmes AS (
    SELECT g.programme, g.ord
      FROM unnest(identity.report_programmes()) WITH ORDINALITY AS g (programme, ord)
     WHERE p_programme IS NULL OR g.programme = p_programme
  ), students AS (
    SELECT * FROM identity.report_students(p_before)
  ), events AS (
    SELECT * FROM app.report_evidence_weeks(
      (SELECT (pg_catalog.min(weeks.week))::timestamp AT TIME ZONE 'Europe/Zagreb' FROM weeks), p_before)
  )
  SELECT w.week, g.programme,
         (SELECT pg_catalog.count(*) FROM students s
           WHERE s.programme = g.programme AND s.created_at < w.week_end),
         pg_catalog.count(*) FILTER (WHERE e.started),
         pg_catalog.count(*) FILTER (WHERE e.wrote),
         pg_catalog.count(*) FILTER (WHERE e.submitted)
    FROM weeks w
   CROSS JOIN programmes g
    LEFT JOIN (events e JOIN students s ON s.user_id = e.principal_id)
      ON e.week = w.week AND s.programme = g.programme AND s.created_at < w.week_end
   GROUP BY w.week, w.week_end, g.programme, g.ord
   ORDER BY w.week, g.ord
$$;
REVOKE ALL ON FUNCTION identity.report_activity_at(timestamptz, date, text) FROM PUBLIC;

-- Raw totals over one week or over all the time before p_before, for one
-- programme or for all: exactly one row.
CREATE FUNCTION identity.report_totals_at(p_before timestamptz, p_week date, p_programme text)
RETURNS TABLE (students bigint, started bigint, writing bigint, submitted bigint)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH bounds AS (
    SELECT CASE WHEN p_week IS NULL THEN '-infinity'::timestamptz
                ELSE p_week::timestamp AT TIME ZONE 'Europe/Zagreb' END AS from_at,
           CASE WHEN p_week IS NULL THEN p_before
                ELSE (p_week + 7)::timestamp AT TIME ZONE 'Europe/Zagreb' END AS to_at
  ), students AS (
    SELECT s.user_id FROM identity.report_students((SELECT b.to_at FROM bounds b)) s
     WHERE p_programme IS NULL OR s.programme = p_programme
  ), per_student AS (
    SELECT e.principal_id, bool_or(e.started) AS started, bool_or(e.wrote) AS wrote,
           bool_or(e.submitted) AS submitted
      FROM app.report_evidence_weeks((SELECT b.from_at FROM bounds b), (SELECT b.to_at FROM bounds b)) e
      JOIN students s ON s.user_id = e.principal_id
     GROUP BY e.principal_id
  )
  SELECT (SELECT pg_catalog.count(*) FROM students),
         pg_catalog.count(*) FILTER (WHERE p.started),
         pg_catalog.count(*) FILTER (WHERE p.wrote),
         pg_catalog.count(*) FILTER (WHERE p.submitted)
    FROM per_student p
$$;
REVOKE ALL ON FUNCTION identity.report_totals_at(timestamptz, date, text) FROM PUBLIC;

-- Raw mentor workload per programme of the mentored students and, without a
-- programme, for all of them (programme 'all', last). Only programmes with an
-- open mentorship have a row.
CREATE FUNCTION identity.report_mentor_workload_rows(p_programme text)
RETURNS TABLE (programme text, mentors bigint, mentees bigint, awaiting_review bigint)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), open_mentorship AS (
    SELECT m.id, m.mentor_id, m.student_id, COALESCE(s.study_level, 'unknown') AS programme
      FROM institution.mentorship m
      LEFT JOIN identity.student_study_status s
        ON s.user_id = m.student_id AND s.institution_id = m.institution_id
     WHERE m.institution_id = (SELECT scope.institution_id FROM scope) AND m.ended_at IS NULL
  ), scoped AS (
    SELECT * FROM open_mentorship o WHERE p_programme IS NULL OR o.programme = p_programme
  ), waiting AS (
    SELECT o.programme, a.id AS assignment_id, o.student_id, o.mentor_id
      FROM scoped o
      JOIN institution.assignment a
        ON a.mentorship_id = o.id AND a.institution_id = (SELECT scope.institution_id FROM scope)
      JOIN app.mentor_workload_submissions() s
        ON s.assignment_id = a.id AND s.principal_id = o.student_id
     WHERE NOT EXISTS (
       SELECT 1 FROM collaboration.work_review w
        WHERE w.teacher_id = o.mentor_id AND w.assignment_id = a.id AND w.owner_id = o.student_id
          AND w.institution_id = (SELECT scope.institution_id FROM scope)
          AND w.reviewed_revision >= s.revision)
  ), per_programme AS (
    SELECT o.programme, pg_catalog.count(DISTINCT o.mentor_id) AS mentors,
           pg_catalog.count(DISTINCT o.student_id) AS mentees
      FROM scoped o GROUP BY o.programme
  ), all_programmes AS (
    SELECT 'all'::text AS programme, pg_catalog.count(DISTINCT o.mentor_id) AS mentors,
           pg_catalog.count(DISTINCT o.student_id) AS mentees
      FROM scoped o
     WHERE p_programme IS NULL
    HAVING pg_catalog.count(*) > 0
  )
  SELECT x.programme, x.mentors, x.mentees,
         (SELECT pg_catalog.count(*) FROM waiting w
           WHERE x.programme = 'all' OR w.programme = x.programme)
    FROM (SELECT * FROM per_programme UNION ALL SELECT * FROM all_programmes) x
   ORDER BY pg_catalog.array_position(identity.report_programmes(), x.programme) NULLS LAST
$$;
REVOKE ALL ON FUNCTION identity.report_mentor_workload_rows(text) FROM PUBLIC;

-- Records one export of the caller (app.current_actor) and returns nothing.
CREATE FUNCTION identity.report_record_export(p_report text, p_week text, p_programme text, p_rows integer)
RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  INSERT INTO audit.institution_report_export (institution_id, exported_by, report, week, programme, row_count)
  SELECT a.institution_id, a.user_id, p_report, p_week, p_programme, p_rows
    FROM app.current_actor() a
$$;
REVOKE ALL ON FUNCTION identity.report_record_export(text, text, text, integer) FROM PUBLIC;

-- The administrator's exports: the own institution, groups of five students
-- or more, every count blurred, each export recorded. ZD401 without a
-- session, ZD403 for any account that is not a confirmed administrator,
-- ZD422 for a filter outside its bounds.
CREATE FUNCTION app.institution_report_activity(p_week text, p_programme text)
RETURNS TABLE (as_of timestamptz, week text, programme text, students integer, started integer,
               writing integer, submitted integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_before timestamptz := identity.report_cutoff();
  v_week date;
  v_rows integer := 0;
  r record;
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  v_week := identity.report_week_start(p_week, v_before);
  PERFORM identity.report_check_programme(p_programme);
  -- RETURN NEXT only buffers: nothing leaves before the record below is written.
  FOR r IN SELECT x.week AS w, x.programme AS g, x.students AS n, x.started AS a, x.writing AS b,
                  x.submitted AS c
             FROM identity.report_activity_at(v_before, v_week, p_programme) x
            WHERE x.students >= 5 LOOP
    as_of := v_before;
    week := pg_catalog.to_char(r.w, 'IYYY-"W"IW');
    programme := r.g;
    students := identity.usage_blur(r.n);
    started := identity.usage_blur(r.a);
    writing := identity.usage_blur(r.b);
    submitted := identity.usage_blur(r.c);
    v_rows := v_rows + 1;
    RETURN NEXT;
  END LOOP;
  PERFORM identity.report_record_export('activity', p_week, p_programme, v_rows);
END
$$;
REVOKE ALL ON FUNCTION app.institution_report_activity(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_report_activity(text, text) TO ductus_app;

CREATE FUNCTION app.institution_report_totals(p_week text, p_programme text)
RETURNS TABLE (as_of timestamptz, week text, programme text, students integer, started integer,
               writing integer, submitted integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_before timestamptz := identity.report_cutoff();
  v_week date;
  r record;
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  v_week := identity.report_week_start(p_week, v_before);
  PERFORM identity.report_check_programme(p_programme);
  SELECT x.students AS n, x.started AS a, x.writing AS b, x.submitted AS c INTO STRICT r
    FROM identity.report_totals_at(v_before, v_week, p_programme) x;
  IF r.n >= 5 THEN
    as_of := v_before;
    week := p_week;
    programme := p_programme;
    students := identity.usage_blur(r.n);
    started := identity.usage_blur(r.a);
    writing := identity.usage_blur(r.b);
    submitted := identity.usage_blur(r.c);
    RETURN NEXT;
  END IF;
  PERFORM identity.report_record_export('totals', p_week, p_programme, CASE WHEN r.n >= 5 THEN 1 ELSE 0 END);
END
$$;
REVOKE ALL ON FUNCTION app.institution_report_totals(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_report_totals(text, text) TO ductus_app;

CREATE FUNCTION app.institution_report_mentor_workload(p_programme text)
RETURNS TABLE (as_of timestamptz, programme text, mentors integer, mentees integer, awaiting_review integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_rows integer := 0;
  r record;
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  PERFORM identity.report_check_programme(p_programme);
  FOR r IN SELECT x.programme AS g, x.mentors AS m, x.mentees AS n, x.awaiting_review AS w
             FROM identity.report_mentor_workload_rows(p_programme) x
            WHERE x.mentees >= 5 LOOP
    as_of := pg_catalog.statement_timestamp();
    programme := r.g;
    mentors := identity.usage_blur(r.m);
    mentees := identity.usage_blur(r.n);
    awaiting_review := identity.usage_blur(r.w);
    v_rows := v_rows + 1;
    RETURN NEXT;
  END LOOP;
  PERFORM identity.report_record_export('mentor-workload', NULL, p_programme, v_rows);
END
$$;
REVOKE ALL ON FUNCTION app.institution_report_mentor_workload(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_report_mentor_workload(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, identity, audit FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_report_mentor_workload(text);
DROP FUNCTION app.institution_report_totals(text, text);
DROP FUNCTION app.institution_report_activity(text, text);
DROP FUNCTION identity.report_record_export(text, text, text, integer);
DROP FUNCTION identity.report_mentor_workload_rows(text);
DROP FUNCTION identity.report_totals_at(timestamptz, date, text);
DROP FUNCTION identity.report_activity_at(timestamptz, date, text);
DROP FUNCTION identity.report_students(timestamptz);
DROP FUNCTION identity.report_check_programme(text);
DROP FUNCTION identity.report_week_start(text, timestamptz);
DROP FUNCTION identity.report_cutoff();
DROP FUNCTION identity.report_programmes();
ALTER TABLE audit.institution_report_export DISABLE TRIGGER institution_report_export_no_truncate;
DROP TABLE audit.institution_report_export;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.report_evidence_weeks(timestamptz, timestamptz);
RESET ROLE;
