-- migrate:up
-- NF-S-ARHIVA-SRV (Ductus#2071, orchestrator 12 Dec 2026): the student's own
-- archive. Every own work and its submissions, also of a course the student
-- has left (a closed membership, institution.course_member.member_to set),
-- for as long as the work exists. A work removed by retention is gone from
-- evidence.document and so from the archive. The existing readers stay as
-- they are; all of them keep asking for an open membership.
--
--   app.student_own_archive_works   the caller's own works: assignment,
--                                   document, its kind, and the submissions
--                                   of that assignment (time, after the
--                                   deadline, withdrawn)
--   institution.student_archive     per own work: course, academic year and
--                                   the title of the assignment, for a course
--                                   the caller ever was a student of
--
-- Only the caller's own rows: evidence.project, evidence.document and
-- evidence.submission of principal = the caller, who comes from the session
-- only (current_actor, require_actor), never a parameter. No other student,
-- no teacher and no administrator reads anything through these functions of
-- another person. Nothing of a teacher is read: no grade, no comment, no
-- note, no feedback (PRODUCT §5). No text of a work is read either, so no
-- content table is reached and no access-log row is due (rule 17; the
-- content reads stay in server/database/access-log/work-read-paths.ts).
-- The membership check asks that the caller held a student membership of the
-- course at some time, open or closed: a relation, not a role (C-23).
--
-- Both functions are STABLE SECURITY DEFINER with an empty search_path. The
-- helper is for the archive function only (EXECUTE for ductus_identity), the
-- archive function for the web role. No table, policy or grant on a table
-- changes. ZD401 without a live session.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.student_own_archive_works()
RETURNS TABLE (
  assignment_id uuid,
  document_id text,
  document_kind text,
  submitted_at timestamptz[],
  after_deadline boolean[],
  withdrawn boolean[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- One project per assignment, institution and person; its document is the
  -- work. Every submission of the caller on that assignment, oldest first,
  -- the withdrawn ones too (marked); only the time and the deadline flag.
  RETURN QUERY
  SELECT p.assignment_id, d.id, d.document_kind,
    coalesce(s.submitted_at, '{}'::timestamptz[]),
    coalesce(s.after_deadline, '{}'::boolean[]),
    coalesce(s.withdrawn, '{}'::boolean[])
    FROM evidence.project p
    JOIN evidence.document d
      ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
    LEFT JOIN LATERAL (
      SELECT array_agg(x.requested_at ORDER BY x.requested_at, x.id) AS submitted_at,
             array_agg(x.after_deadline ORDER BY x.requested_at, x.id) AS after_deadline,
             array_agg(EXISTS (
               SELECT 1 FROM evidence.submission_withdrawal w
                WHERE w.submission_id = x.id AND w.institution_id = x.institution_id
                  AND w.principal_id = x.principal_id) ORDER BY x.requested_at, x.id) AS withdrawn
        FROM evidence.submission x
       WHERE x.assignment_id = p.assignment_id AND x.institution_id = p.institution_id
         AND x.principal_id = p.principal_id
    ) s ON true
   WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
     AND p.assignment_id IS NOT NULL
   ORDER BY p.assignment_id, d.id;
END
$$;
REVOKE ALL ON FUNCTION app.student_own_archive_works() FROM PUBLIC;
-- Only the archive function below calls it; the web role does not.
GRANT EXECUTE ON FUNCTION app.student_own_archive_works() TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.student_archive()
RETURNS TABLE (
  document_id text,
  document_kind text,
  assignment_id uuid,
  title text,
  course_id uuid,
  course_name text,
  academic_year text,
  submitted_at timestamptz[],
  after_deadline boolean[],
  withdrawn boolean[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT w.document_id, w.document_kind, a.id, v.title, c.id, c.name, c.academic_year,
         w.submitted_at, w.after_deadline, w.withdrawn
    FROM app.student_own_archive_works() w
    JOIN institution.assignment a
      ON a.id = w.assignment_id AND a.institution_id = v_institution
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    JOIN institution.course c
      ON c.id = a.course_id AND c.institution_id = v_institution
   -- Open or closed: the archive outlives the membership.
   WHERE EXISTS (
     SELECT 1 FROM institution.course_member m
      WHERE m.course_id = c.id AND m.institution_id = v_institution
        AND m.user_id = v_user AND m.role = 'student')
   ORDER BY c.academic_year DESC, c.name, v.title, w.document_id;
END
$$;
REVOKE ALL ON FUNCTION institution.student_archive() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_archive() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.student_archive();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.student_own_archive_works();
RESET ROLE;
