-- migrate:up
-- NTE-KLG-1-SRV (Nastavnička BLOK c.7868907662): the course roster of
-- teacher.course-students.get gets, per work, when it was last changed and
-- whether a grade is recorded, so the teacher's list shows "Zadnja aktivnost"
-- and "Ocijenjeno" without one call per work.
--
--   app.assignment_work_heads(uuid)     the minute of the current revision of
--                                       each work the caller may read; only the
--                                       function below calls it
--   app.assignment_work_activity(uuid)  that minute and whether the work has a
--                                       grade entry (collaboration.work_grade)
--
-- The works come only from app.teacher_assignment_students and
-- app.assignment_works, the same as the overview and the roster: a teacher or
-- collaborator of the course, a seminar group teacher for the own group, a
-- mentor (C-23). Any other caller gets no row. The time is cut to the minute,
-- as the other times of the teacher's lists; it is the time of the latest
-- saved revision, which the teacher already sees live (PRODUCT §5 rule 7).
-- graded is true once any grade entry exists, published or not: the teacher's
-- own working grade, never shown to the student by this read. Nothing here
-- returns text, a hash or a grade value, and nothing is written, so no
-- audit.access_log row (a list without content, P-5). No session: ZD401.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.assignment_work_heads(p_assignment_id uuid)
RETURNS TABLE (student_id uuid, document_id text, last_activity_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY
  SELECT d.principal_id, d.id, date_trunc('minute', r.created_at)
    FROM app.teacher_assignment_students(p_assignment_id) s
    JOIN evidence.project p
      ON p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id AND p.principal_id = s.student_id
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    JOIN evidence.document_revision r
      ON r.document_id = d.id AND r.institution_id = d.institution_id AND r.revision = d.current_revision
   ORDER BY d.principal_id, d.id;
END
$$;
REVOKE ALL ON FUNCTION app.assignment_work_heads(uuid) FROM PUBLIC;
-- Only app.assignment_work_activity calls it; the web role does not.
GRANT EXECUTE ON FUNCTION app.assignment_work_heads(uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.assignment_work_activity(p_assignment_id uuid)
RETURNS TABLE (student_id uuid, document_id text, last_activity_at timestamptz, graded boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  SELECT w.student_id, w.document_id, h.last_activity_at,
         EXISTS (SELECT 1 FROM collaboration.work_grade g
                  WHERE g.document_id = w.document_id AND g.institution_id = v_actor.institution_id
                    AND g.assignment_id = p_assignment_id AND g.owner_id = w.student_id)
    FROM app.assignment_works(p_assignment_id) w
    LEFT JOIN app.assignment_work_heads(p_assignment_id) h
      ON h.student_id = w.student_id AND h.document_id = w.document_id
   ORDER BY w.student_id, w.document_id;
END
$$;
REVOKE ALL ON FUNCTION app.assignment_work_activity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_work_activity(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.assignment_work_activity(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.assignment_work_heads(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
