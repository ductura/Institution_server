-- migrate:up
-- SRV-IZVJESCA-USTANOVE-DODATAK (Studio II, owner 13. 12. 2026.): the report
-- for the dean's office narrowed by study programme. Like
-- app.read_thesis_report (20261222180000_thesis_report.sql) this only reads:
-- no table, no write. It returns the raw counts of every academic year and of
-- every programme to the server only; the server hides every group below
-- five, and the counts that would give one back by subtraction, once over
-- every year, every programme and the totals, and then cuts out the asked
-- slice. The year and the programme only get judged here (ZD404, ZD422). The
-- filter by week is left for a later task (orchestrator, Ductus#2074
-- c.7826796409): its hiding must cover neighbouring weeks too.
--
-- Programme of a work: the level of study of its student the institution
-- supplies (identity.student_study_status), or unknown without a row; the
-- level now, as in the CSV reports of the institution
-- (20261223580000_institution_reports_csv.sql). Rows of works carry it; the
-- one row per year that carries the courses and the active assignments has
-- none (NULL): a course is of no programme. The counts are those of
-- app.read_thesis_report, split by programme.
--
-- Who (C-23): the confirmed administrator of the institution only; anyone else
-- with a session is ZD403 before any argument is judged. Errors carry no
-- input: ZD401 no session, ZD403 not allowed, ZD404 no work and no course in
-- the asked academic year, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.read_thesis_report_filtered(p_academic_year text, p_programme text)
RETURNS TABLE (
  academic_year text, programme text, dimension text, group_key text, group_start date,
  works integer, submitted integer, defended integer, courses integer, active_assignments integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_academic_year IS NOT NULL
     AND NOT coalesce(CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
                           THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                      END, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- ZD422 for a programme outside the closed list.
  PERFORM identity.report_check_programme(p_programme);
  IF p_academic_year IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM institution.course c
        WHERE c.institution_id = v_institution AND c.academic_year = p_academic_year
       UNION ALL
       SELECT 1 FROM institution.mentorship m
        WHERE m.institution_id = v_institution
          AND (CASE WHEN extract(month FROM m.started_at AT TIME ZONE 'Europe/Zagreb') >= 10
                    THEN extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer
                    ELSE extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer - 1 END)::text
              || '/' ||
              (CASE WHEN extract(month FROM m.started_at AT TIME ZONE 'Europe/Zagreb') >= 10
                    THEN extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer + 1
                    ELSE extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer END)::text
              = p_academic_year) THEN
    RAISE EXCEPTION 'no such academic year' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  WITH w AS (
    SELECT m.id, m.work_type,
           (CASE WHEN extract(month FROM m.started_at AT TIME ZONE 'Europe/Zagreb') >= 10
                 THEN extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer
                 ELSE extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer - 1 END)::text
           || '/' ||
           (CASE WHEN extract(month FROM m.started_at AT TIME ZONE 'Europe/Zagreb') >= 10
                 THEN extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer + 1
                 ELSE extract(year FROM m.started_at AT TIME ZONE 'Europe/Zagreb')::integer END)::text AS academic_year,
           coalesce(ss.study_level, 'unknown') AS programme,
           coalesce(st.stage, 'none') AS stage,
           (st.defense_at AT TIME ZONE 'Europe/Zagreb')::date AS defense_day
      FROM institution.mentorship m
      LEFT JOIN identity.student_study_status ss
        ON ss.user_id = m.student_id AND ss.institution_id = m.institution_id
      LEFT JOIN LATERAL (
        SELECT d.document_id AS id
          FROM institution.assignment a
          JOIN app.thesis_work_documents() d
            ON d.assignment_id = a.id AND d.student_id = m.student_id
         WHERE a.mentorship_id = m.id AND a.institution_id = m.institution_id
         ORDER BY d.document_id LIMIT 1) doc ON true
      LEFT JOIN LATERAL (
        SELECT x.stage, x.defense_at FROM institution.work_thesis_stage_event x
         WHERE doc.id IS NOT NULL AND x.institution_id = m.institution_id AND x.document_id = doc.id
         ORDER BY x.seq DESC LIMIT 1) st ON true
     WHERE m.institution_id = v_institution
  ), c AS (
    SELECT co.academic_year, count(DISTINCT co.id)::integer AS courses,
           count(DISTINCT a.id) FILTER (WHERE v.due_at >= now())::integer AS active_assignments
      FROM institution.course co
      LEFT JOIN institution.assignment a ON a.course_id = co.id
      LEFT JOIN institution.assignment_version v
        ON v.assignment_id = a.id AND v.version_no = a.current_version
     WHERE co.institution_id = v_institution
     GROUP BY co.academic_year
  ), terms AS (
    SELECT w.id, w.academic_year, w.programme, w.stage, t.name, t.starts_on
      FROM w
      JOIN LATERAL (
        SELECT x.name, x.starts_on FROM institution.faculty_exam_term x
         WHERE x.institution_id = v_institution AND x.withdrawn_at IS NULL
           AND w.defense_day IS NOT NULL AND x.starts_on <= w.defense_day
           AND x.starts_on >= make_date(extract(year FROM w.defense_day)::integer
                                        - CASE WHEN extract(month FROM w.defense_day) >= 10 THEN 0 ELSE 1 END, 10, 1)
         ORDER BY x.starts_on DESC, x.name LIMIT 1) t ON true
  )
  SELECT w.academic_year, w.programme, 'academic_year'::text, w.academic_year, NULL::date,
         count(*)::integer,
         count(*) FILTER (WHERE w.stage <> 'none')::integer,
         count(*) FILTER (WHERE w.stage = 'defended')::integer, 0, 0
    FROM w GROUP BY w.academic_year, w.programme
  UNION ALL
  SELECT c.academic_year, NULL::text, 'academic_year', c.academic_year, NULL::date,
         0, 0, 0, c.courses, c.active_assignments
    FROM c
  UNION ALL
  SELECT w.academic_year, w.programme, 'work_type', w.work_type, NULL::date, count(*)::integer,
         count(*) FILTER (WHERE w.stage <> 'none')::integer,
         count(*) FILTER (WHERE w.stage = 'defended')::integer, 0, 0
    FROM w GROUP BY w.academic_year, w.programme, w.work_type
  UNION ALL
  SELECT w.academic_year, w.programme, 'stage', w.stage, NULL::date, count(*)::integer,
         count(*) FILTER (WHERE w.stage <> 'none')::integer,
         count(*) FILTER (WHERE w.stage = 'defended')::integer, 0, 0
    FROM w GROUP BY w.academic_year, w.programme, w.stage
  UNION ALL
  SELECT t.academic_year, t.programme, 'exam_term', t.name, t.starts_on, count(*)::integer,
         count(*) FILTER (WHERE t.stage <> 'none')::integer,
         count(*) FILTER (WHERE t.stage = 'defended')::integer, 0, 0
    FROM terms t GROUP BY t.academic_year, t.programme, t.name, t.starts_on
  ORDER BY 1, 3, 2, 4, 5;
END
$$;

REVOKE ALL ON FUNCTION app.read_thesis_report_filtered(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_thesis_report_filtered(text, text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_thesis_report_filtered(text, text);
SET LOCAL ROLE ductus_migrator;
