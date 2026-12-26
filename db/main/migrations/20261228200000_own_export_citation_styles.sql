-- migrate:up
-- NOVO-7 (DAN-1679): under which citation style and which version of our
-- printing the files of a person's package of all their works are written, so
-- the package prints a work as its own export does (D-332, DAN-1684).
--
--   a submission  the style and the version of its own moment, as
--                 app.submission_citation_styles_of and
--                 app.submission_print_versions_of
--   a work        submission_id is null: those of the submission that holds, or
--                 the style of now and no version when none holds; for the last
--                 saved version of a work the package has no submission of
--
-- Only for the works and submissions the package already has (20261227720000),
-- only while that own export is approved, and only for the worker. No time and
-- no other submission leaves. No existing function changes and there is no new
-- table.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- Whose the work of each row is: a team's shared document is its holder's.
CREATE FUNCTION app.own_student_data_export_printed(p_export_id uuid)
RETURNS TABLE (document_id text, submission_id uuid, institution_id uuid, assignment_id uuid, principal_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id, NULL::uuid, d.institution_id, l.assignment_id, d.principal_id
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_document_ids(p_export_id) l
    JOIN evidence.document d ON d.id = l.document_id AND d.institution_id = x.institution_id
  UNION ALL
  SELECT q.document_id, s.id, s.institution_id, s.assignment_id, s.principal_id
    FROM app.own_student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
$$;
REVOKE ALL ON FUNCTION app.own_student_data_export_printed(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.own_student_data_export_printed(uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.worker_own_student_data_export_citation_styles(p_export_id uuid)
RETURNS TABLE (document_id text, submission_id uuid, citation_style text, print_version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.document_id, p.submission_id,
         CASE WHEN p.submission_id IS NULL
              THEN app.citation_style_of(p.institution_id, p.assignment_id, p.principal_id)
              ELSE (SELECT c.citation_style
                      FROM app.submission_citation_styles_of(p.institution_id, p.assignment_id, p.principal_id) c
                     WHERE c.submission_id = p.submission_id) END,
         (SELECT v.print_version
            FROM app.submission_print_versions_of(p.institution_id, p.assignment_id, p.principal_id) v
           WHERE CASE WHEN p.submission_id IS NULL THEN v.holds ELSE v.submission_id = p.submission_id END)
    FROM app.own_student_data_export_printed(p_export_id) p
   ORDER BY p.document_id, p.submission_id NULLS FIRST
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_citation_styles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_citation_styles(uuid) TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_own_student_data_export_citation_styles(uuid);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.own_student_data_export_printed(uuid);
RESET ROLE;
