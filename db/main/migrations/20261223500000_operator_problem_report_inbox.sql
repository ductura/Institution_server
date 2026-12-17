-- migrate:up
-- NF-O-PRIJAVE-SRV (Ductus#2071; orchestrator 6. 12. 2026., Daniel 6. 12.
-- "napravi apsolutno sve"): the operator's inbox of problem reports across
-- every institution. It holds the technical reports of every institution and
-- the reports an institution escalated, each with the operator's state and
-- assignment. The inboxes of the institutions (identity.routed_problem_reports,
-- 20261215100000, 20261222050000, 20261222160000) keep their scope: nothing
-- here changes who reads what there.
--
--   identity.operator_problem_report  the operator's case of a report: the
--                       state (open, in_progress, resolved), the operator it
--                       is assigned to (or none) and when the institution
--                       escalated it. A technical report is in the inbox
--                       without a row (state open, unassigned); a row is made
--                       by the first escalation or change. Removed with its
--                       report when the report is purged after 180 days:
--                       identity.purge_problem_reports deletes it before the
--                       report (no foreign key of the application cascades).
--   audit.operator_problem_report_event  the trail of the inbox, append-only
--                       (audit.reject_change): one row per escalation (by the
--                       administrator) and per change of state or assignment
--                       (by the operator), with the account and its role.
--
--   app.operator_problem_reports(limit)  the operator's inbox: the reports
--                       not resolved first, then the resolved ones, newest
--                       first. Each carries the reference, the institution,
--                       the category, the closed technical context, when it
--                       was escalated, the state and the assignment.
--   app.operator_problem_report_update(reference, state, assignee)  the
--                       operator sets the state and the assignment of a report
--                       of the inbox. The same state and assignment again
--                       changes nothing (changed false, no trail row). Every
--                       change is a trail row and one row of the operator's
--                       log (audit.operator_action_log, 20261223180000) with
--                       the action support_access and the report's
--                       institution, in the same transaction.
--   app.escalate_problem_report(reference)  a confirmed administrator of the
--                       institution passes a report that reaches it as
--                       institution_admin on to the operator; once (a second
--                       escalation changes nothing). The institution is the
--                       session's, never an input: another institution's
--                       report is ZD404, as is one that does not reach the
--                       administrator.
--   app.my_problem_reports(limit)  the caller's own reports, newest first,
--                       with the state of the institution's inbox and, for a
--                       report in the operator's inbox, the operator's state:
--                       the reporter sees every change of state, never who
--                       made it and never the assignment.
--
-- What the operator reads is the reference and the closed technical context
-- (category, route template, versions, browser, sync state): never the
-- reporter's description, which is free text and may name a person, never who
-- sent it or their role, and never the content of a work (PRODUCT §3). No
-- column holds a share, a score, a suspicion or a ranking (PRODUCT §5); the
-- order is the state and the time of sending. The operator is the session's
-- (identity.infrastructure_operator(), 20261221910000), never an input; the
-- assignee is an operator account in force, named by its internal id.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator (or not a
-- confirmed administrator), ZD404 no report of that reference in reach,
-- ZD422 invalid input (a malformed reference or state, a limit outside 1 to
-- 1001, an assignee that is no operator in force).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.operator_problem_report (
  report_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'in_progress', 'resolved')),
  -- An operator account; no foreign key, as in audit.ops_journal: the
  -- operator's account may belong to any institution.
  assignee_id uuid,
  -- Set once, by the institution's escalation; never taken back.
  escalated_at timestamptz,
  -- The last change of state or assignment by the operator; NULL while none.
  changed_at timestamptz,
  FOREIGN KEY (report_id, institution_id) REFERENCES identity.problem_report (id, institution_id)
);
CREATE INDEX operator_problem_report_institution_idx
  ON identity.operator_problem_report (institution_id, report_id);

-- The report and the institution of a case never change, and an escalation
-- is never taken back or moved.
CREATE FUNCTION identity.operator_problem_report_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF NEW.report_id = OLD.report_id
     AND NEW.institution_id = OLD.institution_id
     AND (OLD.escalated_at IS NULL OR NEW.escalated_at = OLD.escalated_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER operator_problem_report_guard BEFORE UPDATE ON identity.operator_problem_report
  FOR EACH ROW EXECUTE FUNCTION identity.operator_problem_report_guard();

ALTER TABLE identity.operator_problem_report ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.operator_problem_report FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_problem_report_owner ON identity.operator_problem_report
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.operator_problem_report FROM PUBLIC, ductus_app;

-- No foreign keys: a trail row must never block the purge of a report or the
-- deletion of an account. The functions only write ids that exist.
CREATE TABLE audit.operator_problem_report_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('escalated', 'state', 'assignee')),
  state text CHECK (state IN ('open', 'in_progress', 'resolved')),
  assignee_id uuid,
  actor_id uuid NOT NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('institution_admin', 'operator')),
  occurred_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  -- An escalation is the administrator's and names nothing else; a change of
  -- state names the state, a change of assignment the assignee (or none).
  CHECK (CASE kind
           WHEN 'escalated' THEN actor_role = 'institution_admin' AND state IS NULL AND assignee_id IS NULL
           WHEN 'state' THEN actor_role = 'operator' AND state IS NOT NULL AND assignee_id IS NULL
           ELSE actor_role = 'operator' AND state IS NULL
         END)
);
CREATE INDEX operator_problem_report_event_report_idx
  ON audit.operator_problem_report_event (report_id, occurred_at);
CREATE TRIGGER operator_problem_report_event_append_only
  BEFORE UPDATE OR DELETE ON audit.operator_problem_report_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER operator_problem_report_event_no_truncate
  BEFORE TRUNCATE ON audit.operator_problem_report_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.operator_problem_report_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.operator_problem_report_event FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_problem_report_event_owner ON audit.operator_problem_report_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.operator_problem_report_event FROM PUBLIC, ductus_app;

-- The purge of 20261222160000 removes the operator's case of an expired
-- report too, before the report itself; the body is that one otherwise. The
-- inbox's trail stays: it names no text, only ids. Signature, owner and grant
-- stay (CREATE OR REPLACE keeps them).
CREATE OR REPLACE FUNCTION identity.purge_problem_reports(p_before timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_before IS NULL OR NOT pg_catalog.isfinite(p_before)
     OR p_before > pg_catalog.now() - identity.problem_report_retention() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Parent first, as identity.set_problem_report_status and
  -- app.operator_problem_report_update: a change that holds an expired report
  -- makes the purge wait here; one that comes after finds the report gone.
  PERFORM 1 FROM identity.problem_report p WHERE p.created_at < p_before ORDER BY p.id FOR UPDATE;
  DELETE FROM identity.operator_problem_report c
   USING identity.problem_report p
   WHERE p.id = c.report_id AND p.institution_id = c.institution_id AND p.created_at < p_before;
  DELETE FROM identity.problem_report_status_event s
   USING identity.problem_report p
   WHERE p.id = s.report_id AND p.institution_id = s.institution_id AND p.created_at < p_before;
  WITH gone AS (
    DELETE FROM identity.problem_report p WHERE p.created_at < p_before RETURNING 1
  )
  SELECT pg_catalog.count(*)::integer INTO v_count FROM gone;
  RETURN v_count;
END
$$;

-- p_limit 1 to 1001, so a caller can ask one more than it shows and know more exist.
CREATE FUNCTION app.operator_problem_reports(p_limit integer)
RETURNS TABLE (reference text, institution_id uuid, category text, escalated_at timestamptz, route text,
               app_version text, browser_family text, browser_major integer, sync_state text,
               api_version text, created_at timestamptz, state text, assignee_id uuid,
               state_changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT p.reference, p.institution_id, p.category,
         pg_catalog.date_trunc('milliseconds', c.escalated_at),
         p.route, p.app_version, p.browser_family, p.browser_major, p.sync_state, p.api_version,
         pg_catalog.date_trunc('milliseconds', p.created_at),
         coalesce(c.state, 'open'), c.assignee_id,
         pg_catalog.date_trunc('milliseconds', c.changed_at)
    FROM identity.problem_report p
    LEFT JOIN identity.operator_problem_report c
      ON c.report_id = p.id AND c.institution_id = p.institution_id
   WHERE p.category = 'technical' OR c.escalated_at IS NOT NULL
   ORDER BY (coalesce(c.state, 'open') <> 'resolved') DESC, p.created_at DESC, p.reference
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.operator_problem_report_update(p_reference text, p_state text, p_assignee uuid)
RETURNS TABLE (reference text, institution_id uuid, state text, assignee_id uuid,
               state_changed_at timestamptz, changed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_report_id uuid;
  v_institution uuid;
  v_category text;
  v_case identity.operator_problem_report;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_reference IS NULL OR p_reference !~ '^PR-[0-9A-F]{10}$'
     OR p_state IS NULL OR p_state NOT IN ('open', 'in_progress', 'resolved') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_assignee IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = p_assignee AND o.revoked_at IS NULL
                        AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Parent first, as identity.purge_problem_reports: two changes of one
  -- report wait for each other here, and a purged report is not found.
  SELECT p.id, p.institution_id, p.category INTO v_report_id, v_institution, v_category
    FROM identity.problem_report p
   WHERE p.reference = p_reference
   FOR UPDATE;
  IF v_report_id IS NOT NULL THEN
    SELECT * INTO v_case FROM identity.operator_problem_report c WHERE c.report_id = v_report_id;
  END IF;
  -- Only a report of the inbox: technical, or escalated by its institution.
  IF v_report_id IS NULL OR (v_category <> 'technical' AND v_case.escalated_at IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF coalesce(v_case.state, 'open') = p_state AND v_case.assignee_id IS NOT DISTINCT FROM p_assignee THEN
    RETURN QUERY SELECT p_reference, v_institution, p_state, p_assignee,
                        pg_catalog.date_trunc('milliseconds', v_case.changed_at), false;
    RETURN;
  END IF;
  INSERT INTO identity.operator_problem_report AS c (report_id, institution_id, state, assignee_id, changed_at)
  VALUES (v_report_id, v_institution, p_state, p_assignee, v_now)
  ON CONFLICT (report_id) DO UPDATE
    SET state = EXCLUDED.state, assignee_id = EXCLUDED.assignee_id, changed_at = EXCLUDED.changed_at;
  IF coalesce(v_case.state, 'open') <> p_state THEN
    INSERT INTO audit.operator_problem_report_event
      (report_id, institution_id, kind, state, actor_id, actor_role, occurred_at)
    VALUES (v_report_id, v_institution, 'state', p_state, v_operator, 'operator', v_now);
  END IF;
  IF v_case.assignee_id IS DISTINCT FROM p_assignee THEN
    INSERT INTO audit.operator_problem_report_event
      (report_id, institution_id, kind, assignee_id, actor_id, actor_role, occurred_at)
    VALUES (v_report_id, v_institution, 'assignee', p_assignee, v_operator, 'operator', v_now);
  END IF;
  -- The operator's log across every institution: a support action on the
  -- report's institution, never the report or its text.
  INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome, occurred_at)
  VALUES (v_operator, 'support_access', v_institution, 'succeeded', v_now);
  RETURN QUERY SELECT p_reference, v_institution, p_state, p_assignee,
                      pg_catalog.date_trunc('milliseconds', v_now), true;
END
$$;

CREATE FUNCTION app.escalate_problem_report(p_reference text)
RETURNS TABLE (reference text, escalated_at timestamptz, changed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
  v_report record;
  v_at timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  IF NOT v_reader.is_admin THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_reference IS NULL OR p_reference !~ '^PR-[0-9A-F]{10}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT p.id, p.institution_id, p.category, p.course_id INTO v_report
    FROM identity.problem_report p
   WHERE p.reference = p_reference AND p.institution_id = v_reader.institution_id
   FOR UPDATE;
  -- Only a report that reaches the administrator as administrator; another
  -- institution's report, or one only a course team reads, is not found.
  IF NOT FOUND
     OR identity.problem_report_routed_to(v_report.category, v_report.course_id, v_reader.user_id,
                                          v_reader.is_admin, v_reader.is_engineer)
        IS DISTINCT FROM 'institution_admin' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT c.escalated_at INTO v_at FROM identity.operator_problem_report c WHERE c.report_id = v_report.id;
  IF v_at IS NOT NULL THEN
    RETURN QUERY SELECT p_reference, pg_catalog.date_trunc('milliseconds', v_at), false;
    RETURN;
  END IF;
  INSERT INTO identity.operator_problem_report AS c (report_id, institution_id, escalated_at)
  VALUES (v_report.id, v_report.institution_id, v_now)
  ON CONFLICT (report_id) DO UPDATE SET escalated_at = EXCLUDED.escalated_at;
  INSERT INTO audit.operator_problem_report_event (report_id, institution_id, kind, actor_id, actor_role, occurred_at)
  VALUES (v_report.id, v_report.institution_id, 'escalated', v_reader.user_id, 'institution_admin', v_now);
  RETURN QUERY SELECT p_reference, pg_catalog.date_trunc('milliseconds', v_now), true;
END
$$;

CREATE FUNCTION app.my_problem_reports(p_limit integer)
RETURNS TABLE (reference text, category text, created_at timestamptz, status text,
               status_changed_at timestamptz, escalated boolean, operator_state text,
               operator_state_changed_at timestamptz)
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
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT p.reference, p.category,
         pg_catalog.date_trunc('milliseconds', p.created_at),
         coalesce(e.status, 'received'),
         pg_catalog.date_trunc('milliseconds', e.occurred_at),
         c.escalated_at IS NOT NULL,
         CASE WHEN p.category = 'technical' OR c.escalated_at IS NOT NULL THEN coalesce(c.state, 'open') END,
         CASE WHEN p.category = 'technical' OR c.escalated_at IS NOT NULL
              THEN pg_catalog.date_trunc('milliseconds', c.changed_at) END
    FROM identity.problem_report p
    LEFT JOIN identity.operator_problem_report c
      ON c.report_id = p.id AND c.institution_id = p.institution_id
    LEFT JOIN LATERAL (SELECT s.status, s.occurred_at
                         FROM identity.problem_report_status_event s
                        WHERE s.report_id = p.id AND s.institution_id = p.institution_id
                        ORDER BY s.occurred_at DESC, s.id DESC LIMIT 1) e ON true
   WHERE p.user_id = v_user AND p.institution_id = v_institution
   ORDER BY p.created_at DESC, p.reference
   LIMIT p_limit;
END
$$;

REVOKE ALL ON FUNCTION
  app.operator_problem_reports(integer),
  app.operator_problem_report_update(text, text, uuid),
  app.escalate_problem_report(text),
  app.my_problem_reports(integer),
  identity.operator_problem_report_guard()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_problem_reports(integer),
  app.operator_problem_report_update(text, text, uuid),
  app.escalate_problem_report(text),
  app.my_problem_reports(integer)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_problem_reports(integer);
DROP FUNCTION app.escalate_problem_report(text);
DROP FUNCTION app.operator_problem_report_update(text, text, uuid);
DROP FUNCTION app.operator_problem_reports(integer);
CREATE OR REPLACE FUNCTION identity.purge_problem_reports(p_before timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_before IS NULL OR NOT pg_catalog.isfinite(p_before)
     OR p_before > pg_catalog.now() - identity.problem_report_retention() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.problem_report p WHERE p.created_at < p_before ORDER BY p.id FOR UPDATE;
  DELETE FROM identity.problem_report_status_event s
   USING identity.problem_report p
   WHERE p.id = s.report_id AND p.institution_id = s.institution_id AND p.created_at < p_before;
  WITH gone AS (
    DELETE FROM identity.problem_report p WHERE p.created_at < p_before RETURNING 1
  )
  SELECT pg_catalog.count(*)::integer INTO v_count FROM gone;
  RETURN v_count;
END
$$;
DROP TABLE audit.operator_problem_report_event;
DROP TABLE identity.operator_problem_report;
DROP FUNCTION identity.operator_problem_report_guard();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;
