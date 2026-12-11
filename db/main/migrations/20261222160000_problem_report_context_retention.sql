-- migrate:up
-- PIL-PRIJAVA-PROBLEMA-SRV (owner decision 11. 12. 2026., "Upiši sve": check
-- with real users before the pilot). The problem report from the application
-- exists (20261112110000, routing 20261215100000, operator read-only
-- 20261222050000): a signed-in account sends a short description with a
-- closed technical context, at most five an hour, and the confirmed
-- administrator of the institution reads it. This migration adds only what
-- the decision asks for and the report did not have yet:
--
--   * reporter_role  the role the reporter had when sending, derived here
--                    from the session's account, never from the request: one
--                    of a closed set, the first that holds of institution
--                    administrator, network engineer, confirmed teacher,
--                    mentor of an open mentorship, student (an open course
--                    membership or mentorship), else "other". A role, never
--                    a person: the reader still learns nothing that names
--                    the sender;
--   * api_version    the server's API version when the report arrived (a
--                    bare release, 1.2.3). The web process sets it in the
--                    same transaction as app.problem_report_api_version
--                    (local to the transaction), so the signature of the two
--                    submit calls, and with it the port, stays as it was;
--                    without it the column stays NULL, a value outside the
--                    pattern is ZD422 like any other value outside its class;
--   * retention      a report is kept 180 days after it was sent
--                    (identity.problem_report_retention()), then
--                    identity.purge_problem_reports(p_before) removes it with
--                    its state trail. Only ductus_retention executes it; a
--                    cut later than now() minus the 180 days is ZD422, so no
--                    caller removes a younger report. The trail stays
--                    append-only otherwise: UPDATE and TRUNCATE are refused
--                    as before, and a DELETE of a state row is refused unless
--                    its report is older than the retention time.
--
-- Rows sent before this migration keep NULL in both columns: nobody knows
-- their role or API version, and nothing is guessed. Neither column can hold
-- the text of a work, the editor's text or evidence: both are bound to a set
-- or an anchored pattern (pgTAP 122). No table grant changes; the readers
-- still go through the definer functions, which take the account and the
-- institution from the session. No external service and no e-mail.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE identity.problem_report ADD COLUMN reporter_role text;
ALTER TABLE identity.problem_report ADD COLUMN api_version text;
ALTER TABLE identity.problem_report ADD CONSTRAINT problem_report_reporter_role_check
  CHECK (reporter_role IN ('institution_admin', 'network_engineer', 'teacher', 'mentor', 'student', 'other')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE identity.problem_report VALIDATE CONSTRAINT problem_report_reporter_role_check;
ALTER TABLE identity.problem_report ADD CONSTRAINT problem_report_api_version_check
  CHECK (api_version ~ '^(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})$') NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE identity.problem_report VALIDATE CONSTRAINT problem_report_api_version_check;

-- The role of the session's account, the first that holds. The positions
-- that receive reports come from identity.problem_report_reader()
-- (20261215100000), so the appointment table is read in one place; mentor and
-- student from the account's own open mentorships and course memberships.
-- No parameter: the account is the session's. Private to the owner; ZD401
-- without a live session.
CREATE FUNCTION identity.problem_report_reporter_role()
RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_reader record;
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  RETURN CASE
    WHEN v_reader.is_admin THEN 'institution_admin'
    WHEN v_reader.is_engineer THEN 'network_engineer'
    WHEN v_reader.is_teacher THEN 'teacher'
    WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.institution_id = v_reader.institution_id AND m.mentor_id = v_reader.user_id
                    AND m.ended_at IS NULL) THEN 'mentor'
    WHEN EXISTS (SELECT 1 FROM institution.course_member c
                  WHERE c.institution_id = v_reader.institution_id AND c.user_id = v_reader.user_id
                    AND c.role = 'student' AND c.member_to IS NULL)
      OR EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.institution_id = v_reader.institution_id AND m.student_id = v_reader.user_id
                    AND m.ended_at IS NULL) THEN 'student'
    ELSE 'other'
  END;
END
$$;
REVOKE ALL ON FUNCTION identity.problem_report_reporter_role() FROM PUBLIC;

-- The caller's report; returns its reference. ZD401 without a live session,
-- ZD422 for a value outside its class, ZD429 at the hourly limit. As in
-- 20261112110000, and in addition the reporter's role and the API version of
-- the transaction. Signature and grant stay (CREATE OR REPLACE keeps them).
CREATE OR REPLACE FUNCTION identity.submit_problem_report(
  p_category text,
  p_description text,
  p_route text,
  p_app_version text,
  p_browser_family text,
  p_browser_major integer,
  p_sync_state text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_reference text;
  v_attempt integer;
  v_role text;
  v_api_version text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The count below must see what a report that held the lock has committed.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  PERFORM 1 FROM identity.user_account u WHERE u.id = v_user FOR NO KEY UPDATE;
  IF (SELECT pg_catalog.count(*) FROM identity.problem_report r
      WHERE r.user_id = v_user AND r.created_at > pg_catalog.statement_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'too many reports' USING ERRCODE = 'ZD429';
  END IF;
  v_role := identity.problem_report_reporter_role();
  v_api_version := NULLIF(pg_catalog.current_setting('app.problem_report_api_version', true), '');
  -- 40 random bits; a reference already taken is drawn again.
  FOR v_attempt IN 1..5 LOOP
    v_reference := 'PR-' || pg_catalog.upper(pg_catalog.substr(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10));
    BEGIN
      INSERT INTO identity.problem_report (reference, institution_id, user_id, category, description, route,
                                           app_version, browser_family, browser_major, sync_state,
                                           reporter_role, api_version)
      VALUES (v_reference, v_institution, v_user, p_category, p_description, p_route,
              p_app_version, p_browser_family, p_browser_major, p_sync_state, v_role, v_api_version);
      RETURN v_reference;
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
      WHEN check_violation OR not_null_violation OR string_data_right_truncation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END;
  END LOOP;
  RAISE EXCEPTION 'no free reference' USING ERRCODE = 'ZD503';
END
$$;

-- The read gains the two context columns at its end; the body is that of
-- 20261215100000 otherwise. The result type changes, so drop and create; the
-- grant is given again. A web process of the previous release names its
-- fifteen columns in the select list (problem-report-inbox), which the new
-- result still has, so it keeps working during the deploy.
-- squawk-ignore ban-drop-function
DROP FUNCTION identity.routed_problem_reports();
CREATE FUNCTION identity.routed_problem_reports()
RETURNS TABLE (
  reference text, category text, routed_to text, course_id uuid, description text, route text,
  app_version text, browser_family text, browser_major integer, sync_state text, created_at timestamptz,
  status text, status_changed_at timestamptz, status_changed_by_role text, status_changed_by_me boolean,
  reporter_role text, api_version text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  IF NOT (v_reader.is_admin OR v_reader.is_engineer OR v_reader.is_teacher) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT p.reference, p.category, routed.routed_to, p.course_id, p.description, p.route, p.app_version,
         p.browser_family, p.browser_major, p.sync_state, p.created_at,
         coalesce(e.status, 'received'), e.occurred_at, e.actor_role, coalesce(e.actor_id = v_reader.user_id, false),
         p.reporter_role, p.api_version
    FROM identity.problem_report p
   CROSS JOIN LATERAL (SELECT identity.problem_report_routed_to(p.category, p.course_id, v_reader.user_id,
                                                                v_reader.is_admin, v_reader.is_engineer) AS routed_to) routed
    LEFT JOIN LATERAL (SELECT s.status, s.occurred_at, s.actor_role, s.actor_id
                         FROM identity.problem_report_status_event s
                        WHERE s.report_id = p.id AND s.institution_id = p.institution_id
                        ORDER BY s.occurred_at DESC, s.id DESC LIMIT 1) e ON true
   WHERE p.institution_id = v_reader.institution_id AND routed.routed_to IS NOT NULL
   ORDER BY p.created_at DESC, p.reference;
END
$$;
REVOKE ALL ON FUNCTION identity.routed_problem_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.routed_problem_reports() TO ductus_app;

-- How long a report is kept after it was sent. One place for the purge and
-- the guard of the trail; the job's cut (server/support) uses the same days.
CREATE FUNCTION identity.problem_report_retention() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT interval '180 days' $$;
REVOKE ALL ON FUNCTION identity.problem_report_retention() FROM PUBLIC;

-- The trail stays append-only, except that a row of a report past its
-- retention time may go, with its report. Private to the owner.
CREATE FUNCTION identity.problem_report_status_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
       SELECT 1 FROM identity.problem_report p
        WHERE p.id = OLD.report_id AND p.institution_id = OLD.institution_id
          AND p.created_at < pg_catalog.now() - identity.problem_report_retention()) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only row' USING ERRCODE = 'ZD403';
END
$$;
REVOKE ALL ON FUNCTION identity.problem_report_status_event_guard() FROM PUBLIC;
DROP TRIGGER problem_report_status_event_append_only ON identity.problem_report_status_event;
CREATE TRIGGER problem_report_status_event_append_only BEFORE UPDATE OR DELETE ON identity.problem_report_status_event
  FOR EACH ROW EXECUTE FUNCTION identity.problem_report_status_event_guard();

-- Removes every report sent before p_before, with its state trail, and
-- returns how many reports went. The cut is the caller's (the schedule
-- derives it from its slot), so a repeat of one slot removes nothing more.
-- ZD422 for a NULL or infinite cut and for one later than now() minus the
-- retention time. Returns the count alone, never a reference or a text.
CREATE FUNCTION identity.purge_problem_reports(p_before timestamptz) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_before IS NULL OR NOT pg_catalog.isfinite(p_before)
     OR p_before > pg_catalog.now() - identity.problem_report_retention() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Parent first, as identity.set_problem_report_status: a change of state
  -- that holds an expired report makes the purge wait here, so the DELETE of
  -- the trail below (a new snapshot) sees its row; a change that comes after
  -- finds the report gone (ZD404). Without this lock such a row could commit
  -- between the two DELETEs and abort the whole run on the foreign key
  -- (tests/db/problem-report-purge-concurrency.integration.test.ts).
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
REVOKE ALL ON FUNCTION identity.purge_problem_reports(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.purge_problem_reports(timestamptz) TO ductus_retention;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only; staging and production migrate forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION identity.purge_problem_reports(timestamptz);
DROP TRIGGER problem_report_status_event_append_only ON identity.problem_report_status_event;
CREATE TRIGGER problem_report_status_event_append_only BEFORE UPDATE OR DELETE ON identity.problem_report_status_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
DROP FUNCTION identity.problem_report_status_event_guard();
DROP FUNCTION identity.problem_report_retention();

DROP FUNCTION identity.routed_problem_reports();
CREATE FUNCTION identity.routed_problem_reports()
RETURNS TABLE (
  reference text, category text, routed_to text, course_id uuid, description text, route text,
  app_version text, browser_family text, browser_major integer, sync_state text, created_at timestamptz,
  status text, status_changed_at timestamptz, status_changed_by_role text, status_changed_by_me boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  IF NOT (v_reader.is_admin OR v_reader.is_engineer OR v_reader.is_teacher) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT p.reference, p.category, routed.routed_to, p.course_id, p.description, p.route, p.app_version,
         p.browser_family, p.browser_major, p.sync_state, p.created_at,
         coalesce(e.status, 'received'), e.occurred_at, e.actor_role, coalesce(e.actor_id = v_reader.user_id, false)
    FROM identity.problem_report p
   CROSS JOIN LATERAL (SELECT identity.problem_report_routed_to(p.category, p.course_id, v_reader.user_id,
                                                                v_reader.is_admin, v_reader.is_engineer) AS routed_to) routed
    LEFT JOIN LATERAL (SELECT s.status, s.occurred_at, s.actor_role, s.actor_id
                         FROM identity.problem_report_status_event s
                        WHERE s.report_id = p.id AND s.institution_id = p.institution_id
                        ORDER BY s.occurred_at DESC, s.id DESC LIMIT 1) e ON true
   WHERE p.institution_id = v_reader.institution_id AND routed.routed_to IS NOT NULL
   ORDER BY p.created_at DESC, p.reference;
END
$$;
REVOKE ALL ON FUNCTION identity.routed_problem_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.routed_problem_reports() TO ductus_app;

CREATE OR REPLACE FUNCTION identity.submit_problem_report(
  p_category text,
  p_description text,
  p_route text,
  p_app_version text,
  p_browser_family text,
  p_browser_major integer,
  p_sync_state text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_reference text;
  v_attempt integer;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  PERFORM 1 FROM identity.user_account u WHERE u.id = v_user FOR NO KEY UPDATE;
  IF (SELECT pg_catalog.count(*) FROM identity.problem_report r
      WHERE r.user_id = v_user AND r.created_at > pg_catalog.statement_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'too many reports' USING ERRCODE = 'ZD429';
  END IF;
  FOR v_attempt IN 1..5 LOOP
    v_reference := 'PR-' || pg_catalog.upper(pg_catalog.substr(
      pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10));
    BEGIN
      INSERT INTO identity.problem_report (reference, institution_id, user_id, category, description, route,
                                           app_version, browser_family, browser_major, sync_state)
      VALUES (v_reference, v_institution, v_user, p_category, p_description, p_route,
              p_app_version, p_browser_family, p_browser_major, p_sync_state);
      RETURN v_reference;
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
      WHEN check_violation OR not_null_violation OR string_data_right_truncation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END;
  END LOOP;
  RAISE EXCEPTION 'no free reference' USING ERRCODE = 'ZD503';
END
$$;
DROP FUNCTION identity.problem_report_reporter_role();

ALTER TABLE identity.problem_report DROP COLUMN api_version;
ALTER TABLE identity.problem_report DROP COLUMN reporter_role;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
