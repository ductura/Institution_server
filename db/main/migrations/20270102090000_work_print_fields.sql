-- migrate:up
-- ED-POB-132-SRV: the title of the work and its mentor, for the fields the
-- student puts in the text (document format v5, field "title" and "mentor").
--
--   title    the topic the mentor approved, otherwise the title of the
--            assignment, as in the package for the repository
--   mentor   the mentor of the thesis, or the holder of the course, as on the
--            title page (app.read_assignment_title_page); null without a name
--
-- A submission keeps the topic, the version of the assignment and the holder
-- of its own moment. Names have no history, so a name is the one of now.
--
--   app.submission_print_moment        when a submission of a work was made and
--                                      for which version of the assignment
--   app.print_fields_of                the two values, for the readers below
--   app.work_export_print_fields       of the submission an export follows, or
--                                      of now; admitted as app.work_export_format,
--                                      so the student and the teacher get the same
--   app.worker_own_student_data_export_print_fields
--                                      for the rows of the package of all works
--                                      of a person, as
--                                      app.worker_own_student_data_export_citation_styles
-- No existing function changes and there is no new table.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.submission_print_moment(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_submission_id uuid
) RETURNS TABLE (requested_at timestamptz, assignment_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.requested_at, s.assignment_version
    FROM evidence.submission s
   WHERE s.id = p_submission_id
     AND s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_print_moment(uuid, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_print_moment(uuid, uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No row: the submission is not one of this work. The caller has checked access.
CREATE FUNCTION app.print_fields_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_document_id text, p_submission_id uuid
) RETURNS TABLE (title text, mentor text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(topic.title, v.title), n.given_name || ' ' || n.family_name
    FROM (SELECT 'infinity'::timestamptz AS requested_at, NULL::integer AS assignment_version
           WHERE p_submission_id IS NULL
          UNION ALL
          SELECT m.requested_at, m.assignment_version
            FROM app.submission_print_moment(p_institution_id, p_assignment_id, p_principal_id, p_submission_id) m) at
    JOIN institution.assignment a ON a.id = p_assignment_id AND a.institution_id = p_institution_id
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.institution_id = a.institution_id
     AND v.version_no = coalesce(at.assignment_version, a.current_version)
    LEFT JOIN institution.mentorship m ON m.id = a.mentorship_id AND m.institution_id = a.institution_id
    LEFT JOIN institution.course_holder h
      ON h.course_id = a.course_id AND h.institution_id = a.institution_id
     AND h.valid_from <= at.requested_at AND (h.valid_to IS NULL OR h.valid_to > at.requested_at)
    LEFT JOIN identity.person_name n
      ON n.user_id = coalesce(m.mentor_id, h.user_id) AND n.institution_id = a.institution_id
    -- The newest topic of that moment, and only when its newest decision approves it.
    LEFT JOIN LATERAL (
      SELECT CASE WHEN (
               SELECT d.decision FROM institution.work_thesis_topic_decision d
                WHERE d.institution_id = t.institution_id AND d.document_id = t.document_id
                  AND d.version = t.version AND d.decided_at <= at.requested_at
                ORDER BY d.seq DESC LIMIT 1) = 'approved' THEN t.title END AS title
        FROM institution.work_thesis_topic_version t
       WHERE t.institution_id = p_institution_id AND t.document_id = p_document_id
         AND t.proposed_at <= at.requested_at
       ORDER BY t.version DESC LIMIT 1) topic ON true
$$;
REVOKE ALL ON FUNCTION app.print_fields_of(uuid, uuid, uuid, text, uuid) FROM PUBLIC;

CREATE FUNCTION app.work_export_print_fields(p_document_id text, p_submission_id uuid)
RETURNS TABLE (title text, mentor text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  -- No row: the caller may not read the work, or the submission is not of it.
  IF v_scope.institution_id IS NULL
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT f.title, f.mentor
      FROM app.print_fields_of(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id,
                               p_document_id, p_submission_id) f;
END
$$;
REVOKE ALL ON FUNCTION app.work_export_print_fields(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_export_print_fields(text, uuid) TO ductus_app;

-- A work (submission_id is null) has the values of the submission that holds,
-- and of now when none does.
CREATE FUNCTION app.worker_own_student_data_export_print_fields(p_export_id uuid)
RETURNS TABLE (document_id text, submission_id uuid, title text, mentor text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.document_id, p.submission_id, f.title, f.mentor
    FROM app.own_student_data_export_printed(p_export_id) p
   CROSS JOIN LATERAL app.print_fields_of(
     p.institution_id, p.assignment_id, p.principal_id, p.document_id,
     coalesce(p.submission_id, (
       SELECT v.submission_id
         FROM app.submission_print_versions_of(p.institution_id, p.assignment_id, p.principal_id) v
        WHERE v.holds))) f
   ORDER BY p.document_id, p.submission_id NULLS FIRST
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_print_fields(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_print_fields(uuid) TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_own_student_data_export_print_fields(uuid);
DROP FUNCTION app.work_export_print_fields(text, uuid);
DROP FUNCTION app.print_fields_of(uuid, uuid, uuid, text, uuid);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submission_print_moment(uuid, uuid, uuid, uuid);
RESET ROLE;
