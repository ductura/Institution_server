-- migrate:up
-- The shared request key (20261227380000) on a new empty team of an assignment, where a request sent
-- twice leaves two teams.
-- The function serves the second route of the action, whose body requires the key. It wraps the one
-- without the key, which stays as it is for the older route without a body:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- A repeat answers with its team also after teams were turned off: it creates nothing. The key with
-- another assignment is ZD409 from the helper; the route declares 409.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.teacher_create_team_with_key(p_assignment_id uuid, p_request_key uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.work-teams-second.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.work_team_context(p_assignment_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('assignment', p_assignment_id));
  IF v_key.replayed THEN
    PERFORM institution.work_team_context(p_assignment_id, 'teacher');
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.teacher_create_team(p_assignment_id);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION app.teacher_create_team_with_key(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_create_team_with_key(uuid, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_create_team_with_key(uuid, uuid);
RESET ROLE;
