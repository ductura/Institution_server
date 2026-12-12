-- migrate:up
-- NF-O-DNEVNIK-SRV (Ductus#2071; orchestrator 6. 12. 2026.): the log of the
-- operator's actions across every institution. One row per action: who (the
-- operator's account), when, which action (onboarding an institution, its
-- first administrator, the institution key, an alarm, a sign-in, a support
-- access, the exit of an institution), on which institution (or none) and the
-- outcome. Append-only (audit.reject_change): nothing is updated, deleted or
-- truncated, for the owner too.
--
--   audit.operator_action_log  the log; forced RLS, the owner's policy alone,
--                       no right for any other role. Written only by the
--                       definer functions below and by the trigger on
--                       audit.ops_journal.
--
--   app.operator_action_record(action, concerned, outcome)  the operator
--                       records one of its own actions. The operator is the
--                       session's (identity.infrastructure_operator()), never
--                       an input; p_concerned is the institution the action
--                       concerned, chosen by the operator, or NULL (U1 holds:
--                       the caller's institution is never an input; the
--                       operator acts above every institution, as p_audience
--                       of app.operator_ops_incident_open).
--   app.operator_action_log(concerned, limit)  the operator reads the log,
--                       newest first: every institution (NULL) or one.
--   app.institution_operator_action_log(limit)   a confirmed administrator
--                       reads the rows of its own institution (the session's,
--                       never an input), newest first; never another's, and
--                       never a row that concerns no institution.
--   identity.operator_action_from_journal()  every acknowledgment of an alarm
--                       in the operator's journal (20261221990000) is also one
--                       row here (action alarm, no institution, succeeded),
--                       in the same transaction and at the same time.
--
-- A row names no student, work, submission or content (PRODUCT §3, §5): an
-- action of the platform, an institution and the operator's internal id.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator (or not a
-- confirmed administrator), ZD404 no institution of that id, ZD422 invalid
-- input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign keys: a row must never block the deletion of an institution or
-- an account. The functions only write ids that exist.
CREATE TABLE audit.operator_action_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('institution_onboarding', 'first_admin', 'institution_key',
                                         'alarm', 'sign_in', 'support_access', 'institution_exit')),
  -- NULL: the action concerned no institution (an alarm of the platform).
  institution_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'refused', 'failed')),
  occurred_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX operator_action_log_time_idx ON audit.operator_action_log (occurred_at DESC, id);
CREATE INDEX operator_action_log_institution_idx
  ON audit.operator_action_log (institution_id, occurred_at DESC, id);
CREATE TRIGGER operator_action_log_append_only
  BEFORE UPDATE OR DELETE ON audit.operator_action_log
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER operator_action_log_no_truncate
  BEFORE TRUNCATE ON audit.operator_action_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.operator_action_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.operator_action_log FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_action_log_owner ON audit.operator_action_log
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.operator_action_log FROM PUBLIC, ductus_app;

CREATE FUNCTION app.operator_action_record(p_action text, p_concerned uuid, p_outcome text)
RETURNS TABLE (entry_id uuid, operator_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_row audit.operator_action_log;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_action IS NULL OR p_action NOT IN ('institution_onboarding', 'first_admin', 'institution_key',
                                          'alarm', 'sign_in', 'support_access', 'institution_exit')
     OR p_outcome IS NULL OR p_outcome NOT IN ('succeeded', 'refused', 'failed') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_concerned IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.institution i WHERE i.id = p_concerned) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome)
  VALUES (v_operator, p_action, p_concerned, p_outcome)
  RETURNING * INTO v_row;
  RETURN QUERY SELECT v_row.id, v_operator, pg_catalog.date_trunc('milliseconds', v_row.occurred_at);
END
$$;

-- p_limit 1 to 1001, so a caller can ask one more than it shows and know more exist.
CREATE FUNCTION app.operator_action_log(p_concerned uuid, p_limit integer)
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

CREATE FUNCTION app.institution_operator_action_log(p_limit integer)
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
                    AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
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

-- An acknowledgment of an alarm is an operator's action of the platform: one
-- row here, with the journal row's operator and time.
CREATE FUNCTION identity.operator_action_from_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
  VALUES (NEW.operator_id, 'alarm', NULL, 'succeeded', NEW.occurred_at);
  RETURN NULL;
END
$$;
CREATE TRIGGER ops_journal_operator_action
  AFTER INSERT ON audit.ops_journal
  FOR EACH ROW WHEN (NEW.kind = 'alarm_acknowledged')
  EXECUTE FUNCTION identity.operator_action_from_journal();

REVOKE ALL ON FUNCTION
  app.operator_action_record(text, uuid, text),
  app.operator_action_log(uuid, integer),
  app.institution_operator_action_log(integer),
  identity.operator_action_from_journal()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_action_record(text, uuid, text),
  app.operator_action_log(uuid, integer),
  app.institution_operator_action_log(integer)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP TRIGGER ops_journal_operator_action ON audit.ops_journal;
DROP FUNCTION identity.operator_action_from_journal();
DROP FUNCTION app.institution_operator_action_log(integer);
DROP FUNCTION app.operator_action_log(uuid, integer);
DROP FUNCTION app.operator_action_record(text, uuid, text);
DROP TABLE audit.operator_action_log;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;
