-- migrate:up
-- OP-PRAVA-PRIJAVE (plan ductura/.github#176 docs/plan/OPERATER-EKRANI.md,
-- "Odluka o ovlastima", Design Studio 11. 12. 2026. on the owner's "ti to
-- odluči"): least privilege and separation of duties. The operator (network
-- engineer) reads the problem reports that reach him, never who sent them, and
-- no longer changes their state; the administrator of the institution sees
-- what the operator sees and is the one who changes it.
--
-- Changes against 20261215100000_problem_report_routing.sql:
--   * a technical report now also reaches a confirmed administrator, through
--     the position "institution_admin" (an account that is both administrator
--     and network engineer reads it as administrator, so it may change it);
--   * the network engineer still reads the technical reports through
--     "network_engineer", but set_problem_report_status refuses him: ZD403 for
--     an account whose only reading position is network engineer (before any
--     lookup, so the answer tells nothing about a reference), and ZD403 for a
--     report that reaches the caller only as network engineer (an engineer who
--     also teaches still changes the reports about his course).
-- The reader still gets no column naming the reporter, the trail stays
-- append-only, and no table grant is widened: the readers go through the same
-- definer functions, which take the account and institution from the session.
-- Signatures and grants stay as they were (CREATE OR REPLACE keeps them).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Through which position a report reaches the account, or NULL when it does
-- not. The administrator comes first for a technical report: the position
-- that may change it. Private to the owner.
CREATE OR REPLACE FUNCTION identity.problem_report_routed_to(
  p_category text, p_course_id uuid, p_user_id uuid, p_is_admin boolean, p_is_engineer boolean)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_category = 'technical' AND p_is_admin THEN 'institution_admin'
    WHEN p_category = 'technical' AND p_is_engineer THEN 'network_engineer'
    WHEN p_category = 'account' AND p_is_admin THEN 'institution_admin'
    WHEN p_category = 'course' AND p_course_id IS NULL AND p_is_admin THEN 'institution_admin'
    WHEN p_category = 'course' AND p_course_id IS NOT NULL
         AND institution.is_course_team_member(p_user_id, p_course_id) THEN 'course_teacher'
  END
$$;

-- Marks a report that reaches the caller "received" or "resolved" and returns
-- the time of its current state (NULL while it was never changed). The same
-- state again records nothing. ZD403 for an account that reads no reports or
-- reads them only as network engineer, and for a report that reaches the
-- caller only as network engineer; ZD422 for a state outside the two or a
-- malformed reference; ZD404 for a report that does not reach the caller (of
-- another institution, another course, another kind).
CREATE OR REPLACE FUNCTION identity.set_problem_report_status(p_reference text, p_status text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
  v_report record;
  v_routed text;
  v_current record;
  v_at timestamptz;
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  -- The operator reads, never changes (OP-PRAVA-PRIJAVE).
  IF NOT (v_reader.is_admin OR v_reader.is_teacher) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('received', 'resolved')
     OR p_reference IS NULL OR p_reference !~ '^PR-[0-9A-F]{10}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Two changes of one report wait for each other here.
  SELECT p.id, p.institution_id, p.category, p.course_id INTO v_report
    FROM identity.problem_report p
   WHERE p.reference = p_reference AND p.institution_id = v_reader.institution_id
   FOR UPDATE;
  IF FOUND THEN
    v_routed := identity.problem_report_routed_to(v_report.category, v_report.course_id, v_reader.user_id,
                                                  v_reader.is_admin, v_reader.is_engineer);
  END IF;
  IF v_routed IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The caller reads this report, but only as network engineer.
  IF v_routed = 'network_engineer' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT s.status, s.occurred_at INTO v_current
    FROM identity.problem_report_status_event s
   WHERE s.report_id = v_report.id AND s.institution_id = v_report.institution_id
   ORDER BY s.occurred_at DESC, s.id DESC LIMIT 1;
  IF coalesce(v_current.status, 'received') = p_status THEN
    RETURN v_current.occurred_at;
  END IF;
  INSERT INTO identity.problem_report_status_event (institution_id, report_id, status, actor_id, actor_role)
  VALUES (v_report.institution_id, v_report.id, p_status, v_reader.user_id, v_routed)
  RETURNING occurred_at INTO v_at;
  RETURN v_at;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only; staging and production migrate forward. Restores the bodies of
-- 20261215100000_problem_report_routing.sql. CREATE OR REPLACE needs CREATE
-- on the schema, which up revoked: granted here only for the down, as in up.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION identity.problem_report_routed_to(
  p_category text, p_course_id uuid, p_user_id uuid, p_is_admin boolean, p_is_engineer boolean)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_category = 'technical' AND p_is_engineer THEN 'network_engineer'
    WHEN p_category = 'account' AND p_is_admin THEN 'institution_admin'
    WHEN p_category = 'course' AND p_course_id IS NULL AND p_is_admin THEN 'institution_admin'
    WHEN p_category = 'course' AND p_course_id IS NOT NULL
         AND institution.is_course_team_member(p_user_id, p_course_id) THEN 'course_teacher'
  END
$$;
CREATE OR REPLACE FUNCTION identity.set_problem_report_status(p_reference text, p_status text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
  v_report record;
  v_routed text;
  v_current record;
  v_at timestamptz;
BEGIN
  SELECT * INTO v_reader FROM identity.problem_report_reader();
  IF NOT (v_reader.is_admin OR v_reader.is_engineer OR v_reader.is_teacher) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('received', 'resolved')
     OR p_reference IS NULL OR p_reference !~ '^PR-[0-9A-F]{10}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT p.id, p.institution_id, p.category, p.course_id INTO v_report
    FROM identity.problem_report p
   WHERE p.reference = p_reference AND p.institution_id = v_reader.institution_id
   FOR UPDATE;
  IF FOUND THEN
    v_routed := identity.problem_report_routed_to(v_report.category, v_report.course_id, v_reader.user_id,
                                                  v_reader.is_admin, v_reader.is_engineer);
  END IF;
  IF v_routed IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT s.status, s.occurred_at INTO v_current
    FROM identity.problem_report_status_event s
   WHERE s.report_id = v_report.id AND s.institution_id = v_report.institution_id
   ORDER BY s.occurred_at DESC, s.id DESC LIMIT 1;
  IF coalesce(v_current.status, 'received') = p_status THEN
    RETURN v_current.occurred_at;
  END IF;
  INSERT INTO identity.problem_report_status_event (institution_id, report_id, status, actor_id, actor_role)
  VALUES (v_report.institution_id, v_report.id, p_status, v_reader.user_id, v_routed)
  RETURNING occurred_at INTO v_at;
  RETURN v_at;
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
