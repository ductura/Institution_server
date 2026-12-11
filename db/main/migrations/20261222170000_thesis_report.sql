-- migrate:up
-- NF-A-IZVJESCE-DEKANAT-SRV (Ductus#2064): the report for the dean's office.
-- The administrator of a faculty reads counts per group: by academic year, by
-- kind of work, by stage of the theses and by exam term. Read only: no table,
-- no write. Only counts per group leave the database; no row names a student
-- or a mentor, and nothing here measures time spent writing or says anything
-- about a use of AI (PRODUCT section 5). The server hides every group below
-- five, and the counts that would give one back by subtraction (the database
-- returns the raw counts to the server only). Every academic year comes back
-- whatever year is asked: the server decides what to hide over every year at
-- once and then cuts out the asked one; the argument only judges the year
-- (ZD404, ZD422).
--
-- Meaning of the counts (all of the session's institution, never an argument):
--   works              mentorships of a thesis in the group;
--   submitted          those whose stage is past "none" (handed in to the office);
--   defended           those whose stage is "defended";
--   courses            courses of the academic year;
--   active_assignments assignments of those courses whose current version is not past its due time.
-- Academic year of a mentorship: the year its start falls in, counted from the
-- 1st of October in Zagreb. Exam term of a work: the standing (not withdrawn)
-- term of the faculty with the latest start on or before the day of the
-- defence (Zagreb) and in the same academic year as that day; a work with no
-- day of the defence, or none in that year, is in no term.
--
-- Who (C-23): the administrator of the institution only; anyone else with a
-- session is ZD403. Errors carry no input: ZD401 no session, ZD403 not allowed,
-- ZD404 no work and no course in the asked academic year, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.read_thesis_report(p_academic_year text)
RETURNS TABLE (
  academic_year text, dimension text, group_key text, group_start date,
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
           coalesce(st.stage, 'none') AS stage,
           (st.defense_at AT TIME ZONE 'Europe/Zagreb')::date AS defense_day
      FROM institution.mentorship m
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
    SELECT w.id, w.academic_year, w.stage, t.name, t.starts_on
      FROM w
      JOIN LATERAL (
        SELECT x.name, x.starts_on FROM institution.faculty_exam_term x
         WHERE x.institution_id = v_institution AND x.withdrawn_at IS NULL
           AND w.defense_day IS NOT NULL AND x.starts_on <= w.defense_day
           AND x.starts_on >= make_date(extract(year FROM w.defense_day)::integer
                                        - CASE WHEN extract(month FROM w.defense_day) >= 10 THEN 0 ELSE 1 END, 10, 1)
         ORDER BY x.starts_on DESC, x.name LIMIT 1) t ON true
  )
  SELECT y.academic_year, 'academic_year'::text, y.academic_year, NULL::date,
         coalesce(wc.works, 0), coalesce(wc.submitted, 0), coalesce(wc.defended, 0),
         coalesce(c.courses, 0), coalesce(c.active_assignments, 0)
    FROM (SELECT w.academic_year FROM w UNION SELECT c2.academic_year FROM c c2) y
    LEFT JOIN (SELECT w.academic_year, count(*)::integer AS works,
                      count(*) FILTER (WHERE w.stage <> 'none')::integer AS submitted,
                      count(*) FILTER (WHERE w.stage = 'defended')::integer AS defended
                 FROM w GROUP BY w.academic_year) wc ON wc.academic_year = y.academic_year
    LEFT JOIN c ON c.academic_year = y.academic_year
  UNION ALL
  SELECT w.academic_year, 'work_type', w.work_type, NULL::date, count(*)::integer,
         count(*) FILTER (WHERE w.stage <> 'none')::integer,
         count(*) FILTER (WHERE w.stage = 'defended')::integer, 0, 0
    FROM w GROUP BY w.academic_year, w.work_type
  UNION ALL
  SELECT w.academic_year, 'stage', w.stage, NULL::date, count(*)::integer,
         count(*) FILTER (WHERE w.stage <> 'none')::integer,
         count(*) FILTER (WHERE w.stage = 'defended')::integer, 0, 0
    FROM w GROUP BY w.academic_year, w.stage
  UNION ALL
  SELECT t.academic_year, 'exam_term', t.name, t.starts_on, count(*)::integer,
         count(*) FILTER (WHERE t.stage <> 'none')::integer,
         count(*) FILTER (WHERE t.stage = 'defended')::integer, 0, 0
    FROM terms t GROUP BY t.academic_year, t.name, t.starts_on
  ORDER BY 1, 2, 3, 4;
END
$$;

REVOKE ALL ON FUNCTION app.read_thesis_report(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_thesis_report(text) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_thesis_report(text);
SET LOCAL ROLE ductus_migrator;
