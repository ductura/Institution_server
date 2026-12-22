-- migrate:up
-- Whether the lists of an assignment show labels to the caller (anonymous grading, S8c). A list whose
-- rows would carry a permanent id, a time or a name answers in its withheld form exactly when this
-- says true. STABLE: called in the statement that reads the rows and converts the ids
-- (shown_student_refs, shown_work_refs), it sees the same state as they do, so a list is never half
-- in one form and half in the other. False for someone who does not teach the assignment, and for
-- every assignment until work_refs_use_labels() says true.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.work_refs_hide(p_assignment_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT collaboration.work_refs_use_labels() AND collaboration.anonymous_grading_hides(p_assignment_id)
$$;
REVOKE ALL ON FUNCTION collaboration.work_refs_hide(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.work_refs_hide(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.work_refs_hide(uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
