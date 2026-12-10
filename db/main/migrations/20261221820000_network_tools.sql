-- migrate:up
-- MI-ALATI-SRV (Ductus#2064; Daniel 10. 12. 2026.): the network engineer's
-- tools for diagnostics and repair, and their trail. A tool is a safe procedure
-- the server runs itself (a connection check, clearing a cache of the web
-- process); the database decides who may run one and keeps the record of every
-- run. Nothing here reaches a work, a submission, evidence or a person's data:
-- a run names only its tool, the account that ran it (an internal id, never a
-- name), its times, its outcome and one number.
--
--   identity.network_tool_run  one run: started by the RPC below, then finished
--                       once with its outcome. Only the transition "unfinished
--                       -> finished" exists; nothing is deleted, for the owner
--                       too. Forced RLS, the owner's policy alone, no privilege
--                       for any other role.
--
--   app.network_tool_begin(tool)          records the start of a run and gives
--                       its id, start, and the caller's account, institution
--                       and role (for the server's log record); the server runs the tool
--                       only after this.
--   app.network_tool_finish(run, outcome, count)  records the outcome of the
--                       caller's own unfinished run, once.
--   app.network_tool_runs(limit)          the runs of the caller's institution,
--                       newest first.
--
-- Who may: an account with a network engineer appointment in force in its own
-- institution (identity.network_engineer_appointment, the same condition as
-- identity.live_session_rows, 20261221460000) or a confirmed administrator of
-- it (Daniel 10. 12. 2026., DOPUNA Ductus#2064 c.7569305021: the institution's
-- administrator has everything the network engineer has), decided on every
-- call. The role gives no access to any content (C-23): the tools read no
-- content. Another
-- institution's run reads as not found. No function takes an institution from
-- its caller (U1).
--
-- Errors carry no input: ZD401 no session, ZD403 neither a network engineer in
-- force nor a confirmed administrator, ZD404 no unfinished own run of that id, ZD422 invalid input, ZD429 more
-- than NETWORK_TOOL_RUNS_PER_MINUTE (20) runs of the account in the last minute.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.network_tool_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  -- No foreign key to identity.user_account: a trail row must never block the
  -- deletion of an account. The RPC only ever writes the session's own account.
  user_id uuid NOT NULL,
  tool text NOT NULL CHECK (tool IN ('connection_check', 'cache_clear')),
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  finished_at timestamptz,
  outcome text CHECK (outcome IN ('completed', 'failed')),
  result_count integer CHECK (result_count BETWEEN 0 AND 1000000000),
  CHECK ((finished_at IS NULL) = (outcome IS NULL)),
  CHECK (result_count IS NULL OR finished_at IS NOT NULL),
  CHECK (finished_at >= started_at)
);
CREATE INDEX network_tool_run_institution_idx ON identity.network_tool_run (institution_id, started_at DESC, id);
CREATE INDEX network_tool_run_user_idx ON identity.network_tool_run (user_id, started_at DESC);

-- A run changes once, from unfinished to finished, and nothing else of it
-- changes; nothing is deleted or truncated.
CREATE FUNCTION identity.network_tool_run_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id
     AND NEW.user_id = OLD.user_id AND NEW.tool = OLD.tool
     AND NEW.started_at = OLD.started_at
     AND OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER network_tool_run_guard BEFORE UPDATE OR DELETE ON identity.network_tool_run
  FOR EACH ROW EXECUTE FUNCTION identity.network_tool_run_guard();
CREATE TRIGGER network_tool_run_no_truncate BEFORE TRUNCATE ON identity.network_tool_run
  FOR EACH STATEMENT EXECUTE FUNCTION identity.network_tool_run_guard();

ALTER TABLE identity.network_tool_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.network_tool_run FORCE ROW LEVEL SECURITY;
CREATE POLICY network_tool_run_owner ON identity.network_tool_run TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.network_tool_run FROM PUBLIC, ductus_app;

-- The caller of every RPC here: the session's account, a confirmed
-- administrator of its own institution (role institution_admin) or else one
-- with a network engineer appointment in force there (role network_engineer).
-- ZD401 no session, ZD403 anyone else.
CREATE FUNCTION identity.network_tool_actor(OUT user_id uuid, OUT institution_id uuid, OUT role text)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM app.current_actor() a;
  IF user_id IS NULL OR institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.user_id = network_tool_actor.user_id
                AND r.institution_id = network_tool_actor.institution_id
                AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
    role := 'institution_admin';
  ELSIF EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                 WHERE n.user_id = network_tool_actor.user_id
                   AND n.institution_id = network_tool_actor.institution_id
                   AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now()) THEN
    role := 'network_engineer';
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION app.network_tool_begin(p_tool text)
RETURNS TABLE (run_id uuid, started_at timestamptz, user_id uuid, institution_id uuid, actor_role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_run identity.network_tool_run;
BEGIN
  SELECT a.user_id, a.institution_id, a.role INTO v_actor FROM identity.network_tool_actor() a;
  IF p_tool IS NULL OR p_tool NOT IN ('connection_check', 'cache_clear') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Serialises the count below per account, so two parallel starts cannot both pass.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('network_tool_run:' || v_actor.user_id::text, 0));
  IF (SELECT count(*) FROM identity.network_tool_run r
       WHERE r.user_id = v_actor.user_id
         AND r.started_at > pg_catalog.clock_timestamp() - interval '1 minute') >= 20 THEN
    RAISE EXCEPTION 'too many runs' USING ERRCODE = 'ZD429';
  END IF;
  INSERT INTO identity.network_tool_run (institution_id, user_id, tool)
  VALUES (v_actor.institution_id, v_actor.user_id, p_tool)
  RETURNING * INTO v_run;
  RETURN QUERY SELECT v_run.id, pg_catalog.date_trunc('milliseconds', v_run.started_at),
                      v_run.user_id, v_run.institution_id, v_actor.role;
END
$$;

CREATE FUNCTION app.network_tool_finish(p_run_id uuid, p_outcome text, p_result_count integer)
RETURNS TABLE (finished_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_run identity.network_tool_run;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM identity.network_tool_actor() a;
  IF p_run_id IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('completed', 'failed')
     OR (p_result_count IS NOT NULL AND p_result_count NOT BETWEEN 0 AND 1000000000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE identity.network_tool_run r
     SET finished_at = greatest(pg_catalog.clock_timestamp(), r.started_at),
         outcome = p_outcome,
         result_count = p_result_count
   WHERE r.id = p_run_id AND r.user_id = v_actor.user_id
     AND r.institution_id = v_actor.institution_id AND r.finished_at IS NULL
  RETURNING * INTO v_run;
  IF v_run.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT pg_catalog.date_trunc('milliseconds', v_run.finished_at);
END
$$;

-- p_limit 1 to 101, so a caller can ask one more than it shows and know more exist.
CREATE FUNCTION app.network_tool_runs(p_limit integer)
RETURNS TABLE (run_id uuid, user_id uuid, tool text, started_at timestamptz,
               finished_at timestamptz, outcome text, result_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM identity.network_tool_actor() a;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT r.id, r.user_id, r.tool,
         pg_catalog.date_trunc('milliseconds', r.started_at),
         pg_catalog.date_trunc('milliseconds', r.finished_at),
         r.outcome, r.result_count
    FROM identity.network_tool_run r
   WHERE r.institution_id = v_actor.institution_id
   ORDER BY r.started_at DESC, r.id
   LIMIT p_limit;
END
$$;

REVOKE ALL ON FUNCTION
  identity.network_tool_run_guard(),
  identity.network_tool_actor(),
  app.network_tool_begin(text),
  app.network_tool_finish(uuid, text, integer),
  app.network_tool_runs(integer)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.network_tool_begin(text),
  app.network_tool_finish(uuid, text, integer),
  app.network_tool_runs(integer)
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.network_tool_runs(integer);
DROP FUNCTION app.network_tool_finish(uuid, text, integer);
DROP FUNCTION app.network_tool_begin(text);
DROP FUNCTION identity.network_tool_actor();
DROP TABLE identity.network_tool_run;
DROP FUNCTION identity.network_tool_run_guard();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
