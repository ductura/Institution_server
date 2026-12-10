-- migrate:up
-- SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064): the application switch.
-- One state for the whole system, running or stopped, changed only by an
-- operator, always with a reason, and every change kept as a row of the
-- operator's log of actions. The entry screen of every client reads the state
-- without a session (server/http/stanje-app); the switch is an operator path
-- (/api/v1/ops, steps 3 and 8 of the pipeline) and the check below holds even
-- if a route ever calls the functions elsewhere.
--
--   identity.app_state_change   the log of the switch, private to its owner
--       (ductus_identity) and append-only in three layers like
--       settings.change: the owner has only SELECT and INSERT, the only
--       policies are for those two, and a trigger refuses UPDATE, DELETE and
--       TRUNCATE to every role that is not a superuser (ZD409). The newest
--       row is the state; no row is running. A row has the state, the public
--       message (or none), the reason (never public), who changed it (the
--       account and its institution, copied without foreign keys: the log
--       outlives the account) and when.
--   app.app_state()             the state for anyone, no session needed: the
--       state, the public message and when it was set (null before the
--       first change). Never the reason or who.
--   app.set_app_state(state, reason, message)
--       an operator (identity.platform_operator, not revoked) appends one row
--       and gets it back. Without a session ZD401, any other account ZD403,
--       an input of a wrong shape ZD422, the same state and message as now
--       ZD409 (nothing changes, nothing is logged). Writes of the switch take
--       one transaction-level advisory lock, so two operators never both see
--       the same previous state.
--   app.app_state_changes()     the newest 50 rows of the log, reason and who
--       included, for an operator only (ZD401, ZD403 as above).
--
-- The shape of reason and message: reason 3 to 500 characters, message 1 to
-- 280, neither with a C0 or C1 control character nor a space at either end.
-- The rule of server/http/stanje-app (stanje-app-rules.ts) is the same or
-- stricter (any white space at either end, a lone surrogate), so a body it
-- passes is never refused here as a shape.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.app_state_change (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  state text NOT NULL CHECK (state IN ('running', 'stopped')),
  message text CHECK (message IS NULL OR (char_length(message) BETWEEN 1 AND 280
                                          AND message !~ '[\x01-\x1f\x7f-\x9f]' AND message = btrim(message))),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500
                              AND reason !~ '[\x01-\x1f\x7f-\x9f]' AND reason = btrim(reason)),
  changed_by uuid NOT NULL,
  changed_by_institution uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

ALTER TABLE identity.app_state_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.app_state_change FORCE ROW LEVEL SECURITY;
CREATE POLICY app_state_change_owner_read ON identity.app_state_change FOR SELECT TO ductus_identity USING (true);
CREATE POLICY app_state_change_owner_append ON identity.app_state_change FOR INSERT TO ductus_identity WITH CHECK (true);
REVOKE UPDATE, DELETE, TRUNCATE ON identity.app_state_change FROM ductus_identity;

-- SECURITY INVOKER, so current_user is the role that writes, not the owner.
CREATE FUNCTION identity.refuse_app_state_change_rewrite() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RAISE EXCEPTION 'app_state_change is append-only' USING ERRCODE = 'ZD409';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION identity.refuse_app_state_change_rewrite() FROM PUBLIC;
CREATE TRIGGER app_state_change_refuse_row_rewrite BEFORE UPDATE OR DELETE ON identity.app_state_change
  FOR EACH ROW EXECUTE FUNCTION identity.refuse_app_state_change_rewrite();
CREATE TRIGGER app_state_change_refuse_truncate BEFORE TRUNCATE ON identity.app_state_change
  FOR EACH STATEMENT EXECUTE FUNCTION identity.refuse_app_state_change_rewrite();

-- The caller's account and institution when it is an operator, else an
-- error: ZD401 without a session, ZD403 for an account not on the list.
CREATE FUNCTION identity.app_state_operator(OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM app.current_actor() a;
  IF user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = app_state_operator.user_id
                    AND o.institution_id = app_state_operator.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION identity.app_state_operator() FROM PUBLIC;

CREATE FUNCTION app.app_state()
RETURNS TABLE (state text, message text, changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(c.state, 'running'), c.message, pg_catalog.date_trunc('milliseconds', c.changed_at)
    FROM (SELECT 1) AS one
    LEFT JOIN LATERAL (SELECT s.state, s.message, s.changed_at FROM identity.app_state_change s
                        ORDER BY s.id DESC LIMIT 1) c ON true
$$;
REVOKE ALL ON FUNCTION app.app_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.app_state() TO ductus_app;

CREATE FUNCTION app.set_app_state(p_state text, p_reason text, p_message text)
RETURNS TABLE (change_id bigint, state text, message text, reason text, changed_at timestamptz,
               changed_by uuid, changed_by_institution uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_last identity.app_state_change;
BEGIN
  -- The session row is taken FOR SHARE before the actor is asked, as in
  -- settings.set_value(), so a write never follows a confirmed logout.
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.current_setting('app.session_token', true), 'UTF8'))
     FOR SHARE;
  SELECT * INTO v_actor FROM identity.app_state_operator();
  IF p_state IS NULL OR p_state NOT IN ('running', 'stopped')
     OR p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 3 AND 500
     OR p_reason ~ '[\x01-\x1f\x7f-\x9f]' OR p_reason <> btrim(p_reason)
     OR (p_message IS NOT NULL AND (char_length(p_message) NOT BETWEEN 1 AND 280
                                    OR p_message ~ '[\x01-\x1f\x7f-\x9f]' OR p_message <> btrim(p_message))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('identity.app_state_change', 0));
  SELECT * INTO v_last FROM identity.app_state_change c ORDER BY c.id DESC LIMIT 1;
  IF coalesce(v_last.state, 'running') = p_state AND v_last.message IS NOT DISTINCT FROM p_message THEN
    RAISE EXCEPTION 'no change' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY
  INSERT INTO identity.app_state_change AS c (state, message, reason, changed_by, changed_by_institution)
  VALUES (p_state, p_message, p_reason, v_actor.user_id, v_actor.institution_id)
  RETURNING c.id, c.state, c.message, c.reason, pg_catalog.date_trunc('milliseconds', c.changed_at),
            c.changed_by, c.changed_by_institution;
END
$$;
REVOKE ALL ON FUNCTION app.set_app_state(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_app_state(text, text, text) TO ductus_app;

CREATE FUNCTION app.app_state_changes()
RETURNS TABLE (change_id bigint, state text, message text, reason text, changed_at timestamptz,
               changed_by uuid, changed_by_institution uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.app_state_operator();
  RETURN QUERY
  SELECT c.id, c.state, c.message, c.reason, pg_catalog.date_trunc('milliseconds', c.changed_at),
         c.changed_by, c.changed_by_institution
    FROM identity.app_state_change c
   ORDER BY c.id DESC
   LIMIT 50;
END
$$;
REVOKE ALL ON FUNCTION app.app_state_changes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.app_state_changes() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.app_state_changes();
DROP FUNCTION app.set_app_state(text, text, text);
DROP FUNCTION app.app_state();
DROP FUNCTION identity.app_state_operator();
DROP TABLE identity.app_state_change;
DROP FUNCTION identity.refuse_app_state_change_rewrite();
RESET ROLE;
