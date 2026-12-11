-- migrate:up
-- SRV-MENTOR-OPTEREC (owner decision 11. 12. 2026., Ductus#2071, Graditelj
-- c.7627669847): the workload of the mentors of an institution, for its
-- administrator. Per mentor only two numbers: how many students the mentor
-- mentors now and how many of their works wait for the mentor's review. No
-- table and no column is added: both are counted on read from rows that
-- already exist, so nothing about a student is stored anywhere new and no
-- student, work, assignment or text ever leaves the database.
--
--   app.institution_mentor_workload()
--       one row per mentor of the caller's institution: every account with a
--       confirmed, unrevoked teacher role there (the accounts that may become
--       mentors, institution.lock_teacher_role) and every account that has an
--       open mentorship there (one whose teacher role ended still carries its
--       students). For each:
--         mentees          the distinct students of the mentor's open
--                          mentorships (institution.mentorship, ended_at null);
--         awaiting_review  the live submissions (a recorded submission that
--                          was not withdrawn, at most one per student and
--                          assignment) of the assignments of those open
--                          mentorships, by the mentored student, whose
--                          submitted revision the mentor has not marked
--                          reviewed (N-05, collaboration.work_review: a mark
--                          at that revision or a later one). The same rule as
--                          the review rows of institution.upcoming_deadlines.
--       The name is the pair of AAI@EduHr attributes (identity.person_name),
--       NULL when the provider released none. Ordered by family name, given
--       name and id, never by the numbers: the list ranks nobody.
--
-- SECURITY DEFINER, owned by ductus_identity, executable by ductus_app alone,
-- for a confirmed administrator and the own institution only
-- (identity.live_sessions_admin_scope: ZD401 without a session, ZD403 for any
-- other account). The institution comes from the session, never from the
-- caller (U1). The counts are exact: they describe the mentor's own work and
-- name no student, and the administrator already confirms every mentorship.
-- There is no department in the model yet, so there is no department view.
--
-- The helpers are private: identity.mentor_workload_rows (invoker, owner
-- only) does the counting, app.mentor_workload_submissions (owned by
-- ductus_evidence, executable by the identity owner alone, as
-- app.usage_evidence_works) hands it the live submissions of the caller's
-- institution. Neither takes an institution: each reads it from
-- app.current_actor() (U1).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, identity TO ductus_identity;

SET LOCAL ROLE ductus_evidence;
-- The live submissions of the caller's institution (app.current_actor): the
-- assignment, the student and the submitted revision. Private to the identity
-- owner, which aggregates; the rows never leave the database.
CREATE FUNCTION app.mentor_workload_submissions()
RETURNS TABLE (assignment_id uuid, principal_id uuid, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.assignment_id, s.principal_id, s.revision
    FROM evidence.submission s
   WHERE s.institution_id = (SELECT a.institution_id FROM app.current_actor() a)
     AND NOT evidence.submission_withdrawn(s.id)
$$;
REVOKE ALL ON FUNCTION app.mentor_workload_submissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mentor_workload_submissions() TO ductus_identity;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_identity;
-- The mentors of the caller's institution and their two numbers; nothing
-- without a session (no institution).
CREATE FUNCTION identity.mentor_workload_rows()
RETURNS TABLE (mentor_id uuid, given_name text, family_name text, mentees integer, awaiting_review integer)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH scope AS (
    SELECT a.institution_id FROM app.current_actor() a
  ), open_mentorship AS (
    SELECT m.id, m.mentor_id, m.student_id
      FROM institution.mentorship m
     WHERE m.institution_id = (SELECT scope.institution_id FROM scope) AND m.ended_at IS NULL
  ), mentor AS (
    SELECT u.id
      FROM identity.user_account u
     WHERE u.institution_id = (SELECT scope.institution_id FROM scope)
       AND (EXISTS (SELECT 1 FROM institution.institution_role r
                     WHERE r.institution_id = u.institution_id AND r.user_id = u.id AND r.role = 'teacher'
                       AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
            OR EXISTS (SELECT 1 FROM open_mentorship o WHERE o.mentor_id = u.id))
  ), waiting AS (
    SELECT o.mentor_id, pg_catalog.count(*) AS n
      FROM open_mentorship o
      JOIN institution.assignment a
        ON a.mentorship_id = o.id AND a.institution_id = (SELECT scope.institution_id FROM scope)
      JOIN app.mentor_workload_submissions() s
        ON s.assignment_id = a.id AND s.principal_id = o.student_id
     WHERE NOT EXISTS (
       SELECT 1 FROM collaboration.work_review w
        WHERE w.teacher_id = o.mentor_id AND w.assignment_id = a.id AND w.owner_id = o.student_id
          AND w.institution_id = (SELECT scope.institution_id FROM scope)
          AND w.reviewed_revision >= s.revision)
     GROUP BY o.mentor_id
  )
  SELECT x.id, n.given_name, n.family_name,
         (SELECT pg_catalog.count(DISTINCT o.student_id) FROM open_mentorship o WHERE o.mentor_id = x.id)::integer,
         COALESCE((SELECT w.n FROM waiting w WHERE w.mentor_id = x.id), 0)::integer
    FROM mentor x
    LEFT JOIN identity.person_name n
      ON n.user_id = x.id AND n.institution_id = (SELECT scope.institution_id FROM scope)
   ORDER BY n.family_name NULLS LAST, n.given_name NULLS LAST, x.id
$$;
REVOKE ALL ON FUNCTION identity.mentor_workload_rows() FROM PUBLIC;

-- The administrator's read: the own institution, now. ZD401 without a
-- session, ZD403 for any account that is not a confirmed administrator.
CREATE FUNCTION app.institution_mentor_workload()
RETURNS TABLE (as_of timestamptz, mentor_id uuid, given_name text, family_name text,
               mentees integer, awaiting_review integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.live_sessions_admin_scope();
  RETURN QUERY
  SELECT pg_catalog.statement_timestamp(), r.mentor_id, r.given_name, r.family_name, r.mentees, r.awaiting_review
    FROM identity.mentor_workload_rows() r;
END
$$;
REVOKE ALL ON FUNCTION app.institution_mentor_workload() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_mentor_workload() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, identity FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_mentor_workload();
DROP FUNCTION identity.mentor_workload_rows();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.mentor_workload_submissions();
RESET ROLE;
