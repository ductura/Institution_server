-- migrate:up
-- A teacher preparing explicit feedback reads only the current definition of a scoped practice work.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.read_exercise_rubric_definition(p_document_id text)
RETURNS TABLE (version integer, criteria jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR v_scope.principal_id IS NOT DISTINCT FROM v_actor.user_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
          IS DISTINCT FROM 'teacher'
     OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id AND a.is_practice
     ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT v.version, v.criteria
      FROM institution.assignment_rubric_version v
     WHERE v.assignment_id = v_scope.assignment_id AND v.institution_id = v_scope.institution_id
     ORDER BY v.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, '[]'::jsonb;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION collaboration.read_exercise_rubric_definition(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_exercise_rubric_definition(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_exercise_rubric_definition(text);
SET LOCAL ROLE ductus_migrator;
