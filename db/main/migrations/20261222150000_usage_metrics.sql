-- migrate:up
-- PIL-KORISTENJE-SRV (owner decision 11. 12. 2026., Ductus#2064): the basic
-- usage numbers of the pilot for an institution's administrator, aggregate
-- only. It builds on SRV-1906 (20261202190500_pilot_metrics.sql: the same
-- cutoff at the start of the day in Zagreb, the same smallest group of five,
-- the same rounding down) and on SRV-OP-SESIJE-UZIVO
-- (20261221460000_operator_sessions_live.sql: the same administrator check
-- and the same order of roles). No table and no column is added: the numbers
-- are counted on read from rows that already exist, so no aggregate table and
-- no person identifier is stored anywhere new. No external service, no cookie.
--
--   app.institution_usage_active()
--       active accounts of the caller's institution per day and role, for the
--       last 28 complete days before the start of today in Zagreb. An account
--       is active on a day when one of its sessions (identity.session) was in
--       use on that day: issued before the day ended and last seen after it
--       began. 28 days, because ended sessions are removed 30 days after they
--       end (20261207100000_purge_ended_sessions.sql), so every day of the
--       window is still whole. The role is the account's role now, in the
--       order of the live view of sessions; one role per account and day.
--   app.institution_usage_flows()
--       the steps of the two main flows, counted over the whole time before
--       the start of today in Zagreb:
--         student: signed_in (a student account, made at the first login) ->
--                  opened_assignment (a work started, evidence.project) ->
--                  writing (a saved revision after the first, by the student)
--                  -> submitted (a recorded submission);
--         teacher: per submitted work: submitted -> reviewed (a teacher opened
--                  it, audit.access_log as teacher, mentor or seminar
--                  teacher, never as a peer reviewer, or marked it reviewed,
--                  collaboration.work_review) -> feedback (a published teacher
--                  comment, a revision request or a published assessment) ->
--                  graded (a recorded grade).
--       Each step counts only units that also reached every step before it,
--       so the counts never grow along a flow; stopped_after is the number
--       that reached a step and not the next one (where the flow stops), NULL
--       for the last step.
--
-- Both are SECURITY DEFINER, owned by ductus_identity, executable by
-- ductus_app alone, for a confirmed administrator and the own institution
-- only (identity.live_sessions_admin_scope: ZD401 without a session, ZD403
-- for any other account). The institution comes from the session, never from
-- the caller (U1). A count is 0, NULL from 1 to 4, else rounded down to a
-- multiple of five, so no group smaller than five is shown and the numbers of
-- two days never differ by a small exact number. No row names an account, a
-- course, an assignment or a work; no text is read or returned.
--
-- The helpers (identity.usage_*) and the evidence part
-- (app.usage_evidence_works, owned by ductus_evidence, executable by the
-- identity owner alone, as app.pilot_evidence_counts) are private; the tests
-- call the *_at variants with a cutoff of their own, as the owner with a
-- persona's session. None takes an institution: each reads it from
-- app.current_actor(), as identity.live_session_rows does (U1).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, identity TO ductus_identity;

SET LOCAL ROLE ductus_evidence;
-- One row per (student, assignment) with a work started before p_before in
-- the caller's institution (app.current_actor): whether the student saved a revision after the first and
-- whether a submission was recorded, both before p_before. Private to the
-- identity owner, which aggregates; the rows never leave the database.
CREATE FUNCTION app.usage_evidence_works(p_before timestamptz)
RETURNS TABLE (principal_id uuid, assignment_id uuid, wrote boolean, submitted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT p.principal_id, p.assignment_id,
         bool_or(EXISTS (
           SELECT 1 FROM evidence.document d
             JOIN evidence.document_revision r ON r.document_id = d.id AND r.institution_id = d.institution_id
            WHERE d.project_id = p.id AND d.institution_id = p.institution_id
              AND r.principal_id = p.principal_id AND r.revision > 0 AND r.created_at < p_before)),
         bool_or(EXISTS (
           SELECT 1 FROM evidence.submission s
            WHERE s.institution_id = p.institution_id AND s.assignment_id = p.assignment_id
              AND s.principal_id = p.principal_id AND s.recorded_at < p_before))
    FROM evidence.project p
   WHERE p.institution_id = (SELECT a.institution_id FROM app.current_actor() a)
     AND p.created_at < p_before
   GROUP BY p.principal_id, p.assignment_id
$$;
REVOKE ALL ON FUNCTION app.usage_evidence_works(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.usage_evidence_works(timestamptz) TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_identity;
-- 0 stays 0, 1 to 4 is NULL, anything else is rounded down to a multiple of five.
CREATE FUNCTION identity.usage_blur(p_count bigint) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE WHEN p_count BETWEEN 1 AND 4 THEN NULL ELSE (p_count - p_count % 5)::integer END
$$;
REVOKE ALL ON FUNCTION identity.usage_blur(bigint) FROM PUBLIC;

-- The role of an account now, at its own institution: the first that holds,
-- in the order of identity.live_session_rows (20261221460000), kept equal to
-- it by db/main/tests/339-usage-metrics.sql. NULL for no such account.
CREATE FUNCTION identity.usage_account_role(p_user uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = p_user AND r.institution_id = u.institution_id
                           AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
             THEN 'institution_admin'
           WHEN EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                         WHERE n.user_id = p_user AND n.institution_id = u.institution_id
                           AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
             THEN 'network_engineer'
           WHEN EXISTS (SELECT 1 FROM institution.mentorship m
                         WHERE m.mentor_id = p_user AND m.institution_id = u.institution_id
                           AND m.ended_at IS NULL)
             THEN 'mentor'
           WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = p_user AND r.institution_id = u.institution_id
                           AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
             THEN 'teacher'
           WHEN EXISTS (SELECT 1 FROM identity.student_affiliation a
                         WHERE a.user_id = p_user AND a.institution_id = u.institution_id)
             THEN 'student'
           ELSE 'none'
         END
    FROM identity.user_account u
   WHERE u.id = p_user
$$;
REVOKE ALL ON FUNCTION identity.usage_account_role(uuid) FROM PUBLIC;

-- Active accounts of the caller's institution per day (Zagreb) and role for
-- the 28 days before p_before: every day and every role once (6 x 28 rows),
-- in the order of day and role.
CREATE FUNCTION identity.usage_active_at(p_before timestamptz)
RETURNS TABLE (day date, role text, users integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), days AS (
    SELECT g.day,
           (g.day::timestamp AT TIME ZONE 'Europe/Zagreb') AS day_start,
           LEAST(((g.day + 1)::timestamp AT TIME ZONE 'Europe/Zagreb'), p_before) AS day_end
      FROM pg_catalog.generate_series(1, 28) n,
           LATERAL (SELECT (p_before AT TIME ZONE 'Europe/Zagreb')::date - n AS day) g
  ), active AS (
    SELECT DISTINCT d.day, s.user_id
      FROM days d
      JOIN identity.session s
        ON s.institution_id = (SELECT scope.institution_id FROM scope) AND s.created_at < d.day_end AND s.last_seen_at >= d.day_start
  ), roles AS (
    SELECT a.user_id, identity.usage_account_role(a.user_id) AS role
      FROM (SELECT DISTINCT active.user_id FROM active) a
  )
  SELECT d.day, r.role, identity.usage_blur(pg_catalog.count(a.user_id))
    FROM days d
   CROSS JOIN unnest(ARRAY['institution_admin', 'network_engineer', 'mentor', 'teacher', 'student', 'none'])
         WITH ORDINALITY AS r (role, ord)
    LEFT JOIN (active a JOIN roles x ON x.user_id = a.user_id) ON a.day = d.day AND x.role = r.role
   GROUP BY d.day, r.role, r.ord
   ORDER BY d.day, r.ord
$$;
REVOKE ALL ON FUNCTION identity.usage_active_at(timestamptz) FROM PUBLIC;

-- The steps of the student and the teacher flow of the caller's institution
-- before p_before, in order.
CREATE FUNCTION identity.usage_flows_at(p_before timestamptz)
RETURNS TABLE (flow text, step_no integer, step text, reached integer, stopped_after integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), works AS (
    SELECT * FROM app.usage_evidence_works(p_before)
  ), students AS (
    SELECT u.id,
           EXISTS (SELECT 1 FROM works w WHERE w.principal_id = u.id) AS opened,
           EXISTS (SELECT 1 FROM works w WHERE w.principal_id = u.id AND w.wrote) AS wrote,
           EXISTS (SELECT 1 FROM works w WHERE w.principal_id = u.id AND w.submitted) AS submitted
      FROM identity.user_account u
     WHERE u.institution_id = (SELECT scope.institution_id FROM scope) AND u.created_at < p_before
       AND identity.usage_account_role(u.id) = 'student'
  ), submitted AS (
    SELECT w.principal_id, w.assignment_id,
           EXISTS (SELECT 1 FROM audit.access_log a
                    WHERE a.institution_id = (SELECT scope.institution_id FROM scope) AND a.assignment_id = w.assignment_id
                      AND a.owner_id = w.principal_id AND a.opened_at < p_before
                      -- a teacher's opening only, never a peer reviewer's
                      AND a.reader_role IN ('teacher', 'mentor', 'seminar_teacher'))
           OR EXISTS (SELECT 1 FROM collaboration.work_review r
                       WHERE r.institution_id = (SELECT scope.institution_id FROM scope) AND r.assignment_id = w.assignment_id
                         AND r.owner_id = w.principal_id AND r.reviewed_at < p_before) AS reviewed,
           EXISTS (SELECT 1 FROM collaboration.comment c
                     JOIN collaboration.comment_thread t ON t.id = c.thread_id AND t.institution_id = c.institution_id
                    WHERE t.institution_id = (SELECT scope.institution_id FROM scope) AND t.assignment_id = w.assignment_id
                      AND t.owner_id = w.principal_id AND c.author_role = 'teacher'
                      AND c.published_at < p_before)
           OR EXISTS (SELECT 1 FROM collaboration.revision_request q
                       WHERE q.institution_id = (SELECT scope.institution_id FROM scope) AND q.assignment_id = w.assignment_id
                         AND q.owner_id = w.principal_id AND q.created_at < p_before)
           OR EXISTS (SELECT 1 FROM collaboration.assessment_publication p
                       WHERE p.institution_id = (SELECT scope.institution_id FROM scope) AND p.assignment_id = w.assignment_id
                         AND p.owner_id = w.principal_id AND p.published_at < p_before) AS feedback,
           EXISTS (SELECT 1 FROM collaboration.work_grade g
                    WHERE g.institution_id = (SELECT scope.institution_id FROM scope) AND g.assignment_id = w.assignment_id
                      AND g.owner_id = w.principal_id AND g.recorded_at < p_before) AS graded
      FROM works w
     WHERE w.submitted
  ), raw AS (
    SELECT 'student' AS flow, s.step_no, s.step, s.n
      FROM (SELECT pg_catalog.count(*) AS a,
                   pg_catalog.count(*) FILTER (WHERE opened) AS b,
                   pg_catalog.count(*) FILTER (WHERE opened AND wrote) AS c,
                   pg_catalog.count(*) FILTER (WHERE opened AND wrote AND submitted) AS d
              FROM students) x,
           LATERAL (VALUES (1, 'signed_in', x.a), (2, 'opened_assignment', x.b),
                           (3, 'writing', x.c), (4, 'submitted', x.d)) AS s (step_no, step, n)
    UNION ALL
    SELECT 'teacher', s.step_no, s.step, s.n
      FROM (SELECT pg_catalog.count(*) AS a,
                   pg_catalog.count(*) FILTER (WHERE reviewed) AS b,
                   pg_catalog.count(*) FILTER (WHERE reviewed AND feedback) AS c,
                   pg_catalog.count(*) FILTER (WHERE reviewed AND feedback AND graded) AS d
              FROM submitted) x,
           LATERAL (VALUES (1, 'submitted', x.a), (2, 'reviewed', x.b),
                           (3, 'feedback', x.c), (4, 'graded', x.d)) AS s (step_no, step, n)
  )
  SELECT r.flow, r.step_no, r.step, identity.usage_blur(r.n),
         identity.usage_blur(r.n - lead(r.n) OVER (PARTITION BY r.flow ORDER BY r.step_no))
    FROM raw r
   ORDER BY r.flow, r.step_no
$$;
REVOKE ALL ON FUNCTION identity.usage_flows_at(timestamptz) FROM PUBLIC;

-- The administrator's reads: the own institution, up to the start of today in
-- Zagreb. ZD401 without a session, ZD403 for any account that is not a
-- confirmed administrator.
CREATE FUNCTION app.institution_usage_active()
RETURNS TABLE (as_of timestamptz, day date, role text, users integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_before timestamptz := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  RETURN QUERY
  SELECT v_before, r.day, r.role, r.users FROM identity.usage_active_at(v_before) r;
END
$$;
REVOKE ALL ON FUNCTION app.institution_usage_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_usage_active() TO ductus_app;

CREATE FUNCTION app.institution_usage_flows()
RETURNS TABLE (as_of timestamptz, flow text, step_no integer, step text, reached integer, stopped_after integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_before timestamptz := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  RETURN QUERY
  SELECT v_before, r.flow, r.step_no, r.step, r.reached, r.stopped_after
    FROM identity.usage_flows_at(v_before) r;
END
$$;
REVOKE ALL ON FUNCTION app.institution_usage_flows() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_usage_flows() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, identity FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_usage_flows();
DROP FUNCTION app.institution_usage_active();
DROP FUNCTION identity.usage_flows_at(timestamptz);
DROP FUNCTION identity.usage_active_at(timestamptz);
DROP FUNCTION identity.usage_account_role(uuid);
DROP FUNCTION identity.usage_blur(bigint);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.usage_evidence_works(timestamptz);
RESET ROLE;
