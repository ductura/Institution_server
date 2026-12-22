-- migrate:up

-- ARH-S9d: the log of the operator's actions (20261223180000) held only the
-- alarms, the problem reports and the code redemptions. The other operator
-- actions already leave a row of their own, written by the SQL function that
-- does the action and in its transaction, so the two reads take those rows
-- too instead of a second copy:
--
--   audit.institution_onboarding_event   created          institution_onboarding
--                                        admin_appointed  first_admin
--                                        branding_set     institution_branding
--   audit.infrastructure_permission_event                 infrastructure_permission
--   identity.app_state_change                             app_state
--
-- The exit of an institution (20261227203000) kept only its latest run, so its
-- actions had no lasting trail. A trigger on identity.institution_exit writes
-- each one to audit.operator_action_log as institution_exit, in the same
-- transaction: the written request recorded and a run started (succeeded), and
-- a run that ended without the package (failed). The exits recorded before
-- this migration get the rows their table still tells of.
--
-- A row carries what the log's rows carry and nothing more: never the person
-- appointed or granted, the request's reference, the reason or the message.
-- An event exists only when its action succeeded.
--
-- app_state concerns every institution: the operator reads it once, without an
-- institution; an administrator reads it as its own institution's, from the
-- time the institution exists. app_state_change has a bigint key, so its
-- entry_id is derived from it and is the same on every read.
--
-- The reads gain p_actions, the actions the caller can show: a client refuses
-- an action it does not know, and the filter must come before the limit. The
-- reads without it stay, for a server older than this migration, and give only
-- the actions such a server knows.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- Each action of an institution's exit is one row of the log. The state of the
-- hand-over (P03) has no function yet; whoever adds it adds its row here.
CREATE FUNCTION identity.institution_exit_action() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
    VALUES (NEW.requested_by, 'institution_exit', NEW.institution_id, 'succeeded', NEW.requested_at);
  ELSIF NEW.state = 'running' AND NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
    VALUES (NEW.started_by, 'institution_exit', NEW.institution_id, 'succeeded', NEW.started_at);
  ELSIF NEW.state = 'failed' AND OLD.state = 'running' THEN
    INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
    VALUES (NEW.started_by, 'institution_exit', NEW.institution_id, 'failed', NEW.finished_at);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION identity.institution_exit_action() FROM PUBLIC;
CREATE TRIGGER institution_exit_action AFTER INSERT OR UPDATE ON identity.institution_exit
  FOR EACH ROW EXECUTE FUNCTION identity.institution_exit_action();

INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
SELECT r.operator_id, 'institution_exit', e.institution_id, r.outcome, r.occurred_at
  FROM identity.institution_exit e
 CROSS JOIN LATERAL (VALUES (e.requested_by, 'succeeded', e.requested_at),
                            (e.started_by, 'succeeded', e.started_at),
                            (e.started_by, 'failed', CASE WHEN e.state = 'failed' THEN e.finished_at END)
                    ) AS r (operator_id, outcome, occurred_at)
 WHERE r.occurred_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM audit.operator_action_log l
                    WHERE l.action = 'institution_exit' AND l.institution_id = e.institution_id
                      AND l.outcome = r.outcome AND l.occurred_at = r.occurred_at);

-- Every operator action, for the two reads below; never granted to the server.
CREATE FUNCTION identity.operator_action_rows(p_actions text[])
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.entry_id, s.operator_id, s.action, s.institution_id, s.outcome, s.occurred_at
    FROM (
      SELECT l.id AS entry_id, l.operator_id, l.action, l.institution_id, l.outcome, l.occurred_at
        FROM audit.operator_action_log l
      UNION ALL
      SELECT e.id, e.operator_id,
             CASE e.kind WHEN 'created' THEN 'institution_onboarding'
                         WHEN 'admin_appointed' THEN 'first_admin'
                         WHEN 'branding_set' THEN 'institution_branding' END,
             e.institution_id, 'succeeded', e.occurred_at
        FROM audit.institution_onboarding_event e
      UNION ALL
      SELECT p.id, p.operator_id, 'infrastructure_permission', p.institution_id, 'succeeded', p.occurred_at
        FROM audit.infrastructure_permission_event p
      UNION ALL
      SELECT pg_catalog.md5('identity.app_state_change:' || c.id::text)::uuid, c.changed_by, 'app_state',
             NULL::uuid, 'succeeded', c.changed_at
        FROM identity.app_state_change c
    ) s
   WHERE s.action = ANY (p_actions)
$$;

CREATE FUNCTION app.operator_action_log(p_concerned uuid, p_limit integer, p_actions text[])
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 OR p_actions IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_concerned IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.institution i WHERE i.id = p_concerned) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT l.entry_id, l.operator_id, l.action, l.institution_id, l.outcome,
         pg_catalog.date_trunc('milliseconds', l.occurred_at)
    FROM identity.operator_action_rows(p_actions) l
   WHERE p_concerned IS NULL OR l.institution_id = p_concerned
   ORDER BY l.occurred_at DESC, l.entry_id
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.institution_operator_action_log(p_limit integer, p_actions text[])
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_since timestamptz;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
                    AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 OR p_actions IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.created_at INTO v_since FROM identity.institution i WHERE i.id = v_institution;
  RETURN QUERY
  SELECT l.entry_id, l.operator_id, l.action, v_institution, l.outcome,
         pg_catalog.date_trunc('milliseconds', l.occurred_at)
    FROM identity.operator_action_rows(p_actions) l
   WHERE l.institution_id = v_institution
      OR (l.action = 'app_state' AND l.institution_id IS NULL AND l.occurred_at >= v_since)
   ORDER BY l.occurred_at DESC, l.entry_id
   LIMIT p_limit;
END
$$;

-- The reads of 20261223180000 and 20261224320000, now over the new ones.
CREATE OR REPLACE FUNCTION app.operator_action_log(p_concerned uuid, p_limit integer)
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM app.operator_action_log(p_concerned, p_limit,
    ARRAY['institution_onboarding', 'first_admin', 'institution_key', 'alarm', 'sign_in',
          'support_access', 'institution_exit'])
$$;

CREATE OR REPLACE FUNCTION app.institution_operator_action_log(p_limit integer)
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM app.institution_operator_action_log(p_limit,
    ARRAY['institution_onboarding', 'first_admin', 'institution_key', 'alarm', 'sign_in',
          'support_access', 'institution_exit'])
$$;

REVOKE ALL ON FUNCTION
  identity.operator_action_rows(text[]),
  app.operator_action_log(uuid, integer, text[]),
  app.institution_operator_action_log(integer, text[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_action_log(uuid, integer, text[]),
  app.institution_operator_action_log(integer, text[])
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The bodies of 20261223180000 and 20261224320000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.operator_action_log(p_concerned uuid, p_limit integer)
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_concerned IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.institution i WHERE i.id = p_concerned) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT l.id, l.operator_id, l.action, l.institution_id, l.outcome,
         pg_catalog.date_trunc('milliseconds', l.occurred_at)
    FROM audit.operator_action_log l
   WHERE p_concerned IS NULL OR l.institution_id = p_concerned
   ORDER BY l.occurred_at DESC, l.id
   LIMIT p_limit;
END
$$;

CREATE OR REPLACE FUNCTION app.institution_operator_action_log(p_limit integer)
RETURNS TABLE (entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text,
               occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
                    AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT l.id, l.operator_id, l.action, l.institution_id, l.outcome,
         pg_catalog.date_trunc('milliseconds', l.occurred_at)
    FROM audit.operator_action_log l
   WHERE l.institution_id = v_institution
   ORDER BY l.occurred_at DESC, l.id
   LIMIT p_limit;
END
$$;

DROP FUNCTION app.institution_operator_action_log(integer, text[]);
DROP FUNCTION app.operator_action_log(uuid, integer, text[]);
DROP FUNCTION identity.operator_action_rows(text[]);
-- The rows stay: the log is append-only.
DROP TRIGGER institution_exit_action ON identity.institution_exit;
DROP FUNCTION identity.institution_exit_action();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
RESET ROLE;
