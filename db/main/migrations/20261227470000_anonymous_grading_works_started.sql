-- migrate:up
-- Whether any work of the assignment has been started, for a teacher of the assignment (S8c). Names
-- can be hidden also after students have started, so the page asks this first and warns the teacher
-- that works already opened may be recognised. One boolean and nothing else: no count, no student.
--
-- Refusals are those of anonymous_grading_state: ZD401, ZD403, ZD422.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.anonymous_grading_works_started(p_assignment_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
BEGIN
  IF p_assignment_id IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN EXISTS (SELECT 1 FROM app.assignment_works(p_assignment_id));
END
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_works_started(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.anonymous_grading_works_started(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.anonymous_grading_works_started(uuid);
RESET ROLE;
