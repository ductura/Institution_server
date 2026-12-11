-- migrate:up
-- NF-A-NOVA-GODINA-SRV (Ductus#2064; orchestrator's decision c.7606102037 of
-- Ductus#2064): opening an academic year. One SECURITY DEFINER function that
-- only reads; no table. The draft is the overview of differences and writes
-- nothing; confirming creates the courses through the existing
-- institution.admin_create_course and institution.create_seminar_group, in
-- the transaction that called this function (server/database/admin-courses.ts).
--
-- institution.admin_year_opening_preview(academic year): only for a
-- confirmed, unrevoked administrator of the session's institution (ZD403
-- otherwise; ZD401 without a session); the year is YYYY/YYYY+1 from 2000
-- (else ZD422). Every course of the institution in the year before, one
-- merged away excepted (audit.teacher_course_event), is one row with its
-- name, AI policy, open holder and the names of its seminar groups, ordered
-- by name key (institution.course_label_key), creation time and id, and an
-- action:
--   exists     the new year already has a course of that name key (one merged
--              away excepted); courseId is the oldest such course;
--   same_name  an earlier row has the same name key;
--   no_holder  the course has no open holder, or its holder is no longer a
--              confirmed, unrevoked teacher of the institution;
--   create     confirming creates it.
-- Nothing about students, works, assignments, submissions, enrolment codes,
-- group members or group teachers is read. The settings and templates of the
-- institution are versioned per institution, not per year, so they carry
-- over unchanged: the answer names the latest version of the faculty rules of
-- each kind of work, of the milestone template and of the work template of
-- each kind of work. More than 1000 courses in the year before, or a course
-- with more than 200 groups, is ZD422.
--
-- So that a confirmation in the same transaction creates each course once,
-- the function takes, until the end of the transaction, an advisory lock on
-- the institution and the new year (two confirmations take turns, and the
-- second one's preview sees the first one's courses) and, in name key order,
-- the lock institution.teacher_open_course takes for each name key of the
-- year before in the new year (a teacher opening the same course waits and
-- is then offered it). The locks change no row.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.admin_year_opening_preview(p_academic_year text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_source text;
  v_key text;
  v_courses jsonb;
  v_count bigint;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT EXISTS (
    SELECT 1 FROM institution.institution_role r
     WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id AND r.role = 'admin'
       AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(
       CASE WHEN p_academic_year ~ '^[0-9]{4}/[0-9]{4}$'
            THEN right(p_academic_year, 4)::integer = left(p_academic_year, 4)::integer + 1
                 AND left(p_academic_year, 4)::integer >= 2000
            ELSE false END,
       false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_source := (left(p_academic_year, 4)::integer - 1)::text || '/' || left(p_academic_year, 4);

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.year_opening:' || actor.institution_id || ':' || p_academic_year, 0));
  FOR v_key IN
    SELECT DISTINCT institution.course_label_key(c.name) AS k
      FROM institution.course c
     WHERE c.institution_id = actor.institution_id AND c.academic_year = v_source
     ORDER BY k
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'institution.teacher_open_course:' || actor.institution_id || ':' || p_academic_year || ':' || v_key, 0));
  END LOOP;

  WITH src AS (
    SELECT c.id, c.name, c.ai_policy, c.created_at,
           institution.course_label_key(c.name) AS k,
           h.user_id AS holder_id,
           (h.user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM institution.institution_role r
               WHERE r.institution_id = actor.institution_id AND r.user_id = h.user_id AND r.role = 'teacher'
                 AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)) AS holder_ok,
           coalesce((SELECT jsonb_agg(g.name ORDER BY g.name) FROM institution.seminar_group g
                      WHERE g.course_id = c.id AND g.institution_id = actor.institution_id), '[]'::jsonb) AS groups
      FROM institution.course c
      LEFT JOIN institution.course_holder h
        ON h.course_id = c.id AND h.institution_id = actor.institution_id AND h.valid_to IS NULL
     WHERE c.institution_id = actor.institution_id AND c.academic_year = v_source
       AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                        WHERE e.course_id = c.id AND e.institution_id = actor.institution_id AND e.kind = 'merged')
  ), ranked AS (
    SELECT s.*, row_number() OVER (PARTITION BY s.k ORDER BY s.created_at, s.id) AS rn,
           (SELECT t.id FROM institution.course t
             WHERE t.institution_id = actor.institution_id AND t.academic_year = p_academic_year
               AND institution.course_label_key(t.name) = s.k
               AND NOT EXISTS (SELECT 1 FROM audit.teacher_course_event e
                                WHERE e.course_id = t.id AND e.institution_id = actor.institution_id
                                  AND e.kind = 'merged')
             ORDER BY t.created_at, t.id
             LIMIT 1) AS existing_id
      FROM src s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'sourceCourseId', r.id, 'name', r.name, 'aiPolicy', r.ai_policy, 'holderId', r.holder_id,
           'groups', r.groups,
           'action', CASE WHEN r.existing_id IS NOT NULL THEN 'exists'
                          WHEN r.rn > 1 THEN 'same_name'
                          WHEN NOT r.holder_ok THEN 'no_holder'
                          ELSE 'create' END,
           'courseId', r.existing_id) ORDER BY r.k, r.created_at, r.id), '[]'::jsonb),
         count(*)
    INTO v_courses, v_count
    FROM ranked r;
  IF v_count > 1000 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_courses) AS x
                                 WHERE jsonb_array_length(x -> 'groups') > 200) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  RETURN jsonb_build_object(
    'academicYear', p_academic_year,
    'sourceYear', v_source,
    'courses', v_courses,
    'settings', jsonb_build_object(
      'facultyRules', coalesce((
        SELECT jsonb_agg(jsonb_build_object('workType', v.work_type, 'version', v.version) ORDER BY v.work_type)
          FROM (SELECT f.work_type, max(f.version_no) AS version FROM institution.faculty_rule_version f
                 WHERE f.institution_id = actor.institution_id GROUP BY f.work_type) v), '[]'::jsonb),
      'milestoneTemplate', (SELECT max(m.version) FROM institution.milestone_template_version m
                             WHERE m.institution_id = actor.institution_id),
      'workTemplates', coalesce((
        SELECT jsonb_agg(jsonb_build_object('workType', v.work_type, 'version', v.version) ORDER BY v.work_type)
          FROM (SELECT w.work_type, max(w.version) AS version FROM institution.work_template_version w
                 WHERE w.institution_id = actor.institution_id GROUP BY w.work_type) v), '[]'::jsonb)));
END
$$;

REVOKE ALL ON FUNCTION institution.admin_year_opening_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_year_opening_preview(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.admin_year_opening_preview(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
