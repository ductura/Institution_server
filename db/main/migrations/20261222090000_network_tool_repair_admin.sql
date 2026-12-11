-- migrate:up
-- OP-PRAVA-ALATI (Ductus#2064; the authority table of Design Studio, 11. 12.
-- 2026., decided on Daniel's "ti to odluči", ductura/.github#176
-- docs/plan/OPERATER-EKRANI.md, "Odluka o ovlastima"): the tools of the
-- network engineer (20261221820000_network_tools.sql) split by what they do.
--
--   diagnostic  reads the state and changes nothing (connection_check): the
--               network engineer and the administrator run it, as before;
--   repair      changes the server's own state (cache_clear, and
--               stuck_job_restart once it exists): only a confirmed
--               administrator of the institution runs it, after the
--               confirmation the route already asks for, and every completed
--               repair is an entry of the administrators' action log
--               ("Dnevnik radnji").
--
-- Least privilege and separation of duties: who watches the system does not
-- change it. Nothing here reaches a work, a submission, evidence or a person.
--
--   app.network_tool_begin(tool)  gains one condition: a repair by anybody but
--                       the administrator is ZD403 and records nothing. The
--                       rest of the function is unchanged (same result, same
--                       grant).
--   app.network_tool_caller()     new: the role the caller acts in for the
--                       tools (institution_admin or network_engineer), or the
--                       same ZD401/ZD403 as every tool RPC; the list route
--                       says from it which tools the caller may run, and the
--                       run route refuses a repair before anything else.
--   app.admin_action_log()        gains one source, tool_repair_completed:
--                       a cache clear that completed, run by an account that
--                       was then a confirmed administrator of the
--                       institution (so an engineer's clear from before this
--                       migration is not passed off as an administrator's).
--                       The time is the finish of the run, the role
--                       institution_admin, the actor the account (its name as
--                       for every other entry), no subject. The source is
--                       identity.network_tool_run, which only ever gains its
--                       outcome and is never deleted, so the entry is neither
--                       changed nor removed. Same result and grant, so
--                       CREATE OR REPLACE.
--
-- The published contract of institution.admin-actions(.page).get is closed
-- against a new kind of action (contracts:breaking), so its routes leave the
-- new kind out, as they do roster_import_confirmed (SRV-ADMIN-2B), until the
-- owner decides how both are published.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.network_tool_begin(p_tool text)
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
  -- OP-PRAVA-ALATI: a repair changes state, so only the administrator runs it.
  IF p_tool = 'cache_clear' AND v_actor.role IS DISTINCT FROM 'institution_admin' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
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

-- The caller's role for the tools; ZD401 without a session, ZD403 for anybody
-- who is neither a confirmed administrator nor a network engineer in force.
CREATE FUNCTION app.network_tool_caller()
RETURNS TABLE (actor_role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT a.role FROM identity.network_tool_actor() a;
END
$$;
REVOKE ALL ON FUNCTION app.network_tool_caller() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.network_tool_caller() TO ductus_app;

-- 20261221830000's log with one more source (tool_repair_completed, below the
-- export approvals); every other line is as it was.
CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          SELECT r.revoked_at, 'operator', 'role_revoked', 'institution_admin', NULL::uuid
            FROM institution.institution_role r
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
          UNION ALL
          -- OP-PRAVA-ALATI: a completed repair by the administrator of the time.
          SELECT t.finished_at, 'institution_admin', 'tool_repair_completed', NULL, t.user_id
            FROM identity.network_tool_run t
           WHERE t.institution_id = v_actor.institution_id AND t.tool = 'cache_clear'
             AND t.outcome = 'completed'
             AND EXISTS (SELECT 1 FROM institution.institution_role a
                          WHERE a.institution_id = t.institution_id AND a.user_id = t.user_id
                            AND a.role = 'admin' AND a.confirmed_at <= t.started_at
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at))
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The two functions as 20261221820000 and 20261221830000 made them.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.network_tool_caller();

CREATE OR REPLACE FUNCTION app.network_tool_begin(p_tool text)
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

CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          SELECT r.revoked_at, 'operator', 'role_revoked', 'institution_admin', NULL::uuid
            FROM institution.institution_role r
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
