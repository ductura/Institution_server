-- migrate:up
-- The receipt PDF names the work and the assignment instead of their ids. Both
-- titles are fixed at the student's click, so a receipt reads the same after
-- either is renamed. The signed receipt stays as it is and carries no title.
--
-- evidence.submission_request, both null for a submission from before the
-- record, whose PDF stays as it was:
--   assignment_title   the title of the assignment in the version submitted to
--   work_title         the title of the work, null while the student gave none;
--                      of a team's document the one its holder gave
-- The submission itself is never refused for them.
--
--   app.submission_titles_at      the two titles now; called by the trigger only
--   app.submission_titles_of      every submission of a work; for the readers below
--   app.my_submission_titles      admitted as app.my_submission_contents
--   app.teacher_submission_titles admitted as app.teacher_submission_contents;
--                                 a withdrawn submission is not shown
--   app.worker_student_data_export_submission_titles   ductus_worker: the titles
--                                 for the receipts of an approved data export

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.submission_titles_at(p_assignment_id uuid, p_version integer, p_principal_id uuid)
RETURNS TABLE (assignment_title text, work_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT v.title, p.title
    FROM institution.assignment_version v
    LEFT JOIN institution.work_profile p
      ON p.assignment_id = v.assignment_id AND p.student_id = p_principal_id
   WHERE v.assignment_id = p_assignment_id AND v.version_no = p_version
$$;
REVOKE ALL ON FUNCTION app.submission_titles_at(uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_titles_at(uuid, integer, uuid) TO ductus_evidence;

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- NOT VALID: it holds for every new row, and every earlier row is null.
ALTER TABLE evidence.submission_request
  ADD COLUMN assignment_title text,
  ADD COLUMN work_title text,
  ADD CONSTRAINT submission_request_titles
    CHECK (work_title IS NULL OR assignment_title IS NOT NULL) NOT VALID;

CREATE FUNCTION evidence.pin_titles() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  -- As evidence.pin_build: only the click itself, which runs as the owner.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  SELECT t.assignment_title, t.work_title INTO NEW.assignment_title, NEW.work_title
    FROM app.submission_titles_at(NEW.assignment_id, NEW.assignment_version, NEW.principal_id) t;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION evidence.pin_titles() FROM PUBLIC;
CREATE TRIGGER pin_titles BEFORE INSERT ON evidence.submission_request
  FOR EACH ROW EXECUTE FUNCTION evidence.pin_titles();

-- No access check: only the two readers below, which check first, call it.
CREATE FUNCTION app.submission_titles_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (submission_id uuid, withdrawn boolean, assignment_title text, work_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, evidence.submission_withdrawn(s.id), q.assignment_title, q.work_title
    FROM app.current_actor() a
    JOIN evidence.submission s ON s.institution_id = a.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   WHERE s.assignment_id = p_assignment_id AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_titles_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_titles_of(uuid, uuid) TO ductus_identity;

-- As app.worker_student_data_export_submission_contents.
CREATE FUNCTION app.worker_student_data_export_submission_titles(p_export_id uuid)
RETURNS TABLE (submission_id uuid, assignment_title text, work_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, q.assignment_title, q.work_title
    FROM app.student_data_export_subject(p_export_id) x
   CROSS JOIN LATERAL app.student_data_export_submission_ids(p_export_id) k
    JOIN evidence.submission s ON s.id = k.submission_id AND s.institution_id = x.institution_id
    JOIN evidence.submission_request q
      ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   ORDER BY s.id
$$;
REVOKE ALL ON FUNCTION app.worker_student_data_export_submission_titles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_student_data_export_submission_titles(uuid) TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_submission_titles(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, assignment_title text, work_title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT t.submission_id, t.assignment_title, t.work_title
                 FROM app.submission_titles_of(p_assignment_id, v_principal) t;
END
$$;

CREATE FUNCTION app.teacher_submission_titles(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (submission_id uuid, assignment_title text, work_title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The one check of a reader of the student's work: it raises for everyone else.
  PERFORM 1 FROM app.teacher_submission_history(p_assignment_id, p_student_id);
  RETURN QUERY SELECT t.submission_id, t.assignment_title, t.work_title
                 FROM app.submission_titles_of(p_assignment_id, p_student_id) t
                WHERE NOT t.withdrawn;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_titles(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_submission_titles(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_titles(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_submission_titles(uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_submission_titles(uuid, uuid);
DROP FUNCTION app.my_submission_titles(uuid);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_student_data_export_submission_titles(uuid);
DROP FUNCTION app.submission_titles_of(uuid, uuid);
DROP TRIGGER pin_titles ON evidence.submission_request;
DROP FUNCTION evidence.pin_titles();
ALTER TABLE evidence.submission_request DROP COLUMN assignment_title, DROP COLUMN work_title;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.submission_titles_at(uuid, integer, uuid);
RESET ROLE;
