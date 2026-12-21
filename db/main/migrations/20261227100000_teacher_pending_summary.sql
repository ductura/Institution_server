-- migrate:up
-- NTE-PLO-1-SRV (Ductus#2077): what waits for the caller as a teacher, for "Što danas" (NTE-PLO-1,
-- ductura/.github docs/plan/EKRANI-ZADACI.md). Reads only; nothing is written, decided or ranked.
--
--   app.teacher_pending_assignments       the assignments the caller has a teacher's relation to:
--                                         of a course the caller teaches or leads a seminar group
--                                         of, or of a mentorship the caller mentors (also as a
--                                         live substitute), with the title of the current version.
--                                         Not callable by any runtime role.
--   app.submitted_works_of_assignment     the submitted, not withdrawn works of one assignment, for
--                                         the function below; owned by ductus_evidence (the owner
--                                         of the submissions) and callable only by ductus_identity
--   app.teacher_pending_works             submitted, not withdrawn works of graded assignments
--                                         without a published grade, of which the caller is a
--                                         teacher (collaboration.actor_role, the relation a grade is
--                                         given under)
--   institution.teacher_pending_deadline_requests pending requests for a longer deadline or a late
--                                         submission, as institution.deadline_requests shows them
--   app.teacher_pending_questions         conversations next to a work whose latest message is the
--                                         student's; never the text of a message
--
-- Who may comes from the relation to the work, never the role alone (C-23); the institution and the
-- teacher come from the session. While an assignment is graded anonymously
-- (collaboration.anonymous_grading_hides) no name is returned, and no function returns an account
-- id of a student, so a row cannot be matched with the roster. Errors carry no input: ZD401 no
-- session, ZD403 without a teacher's role in force.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
-- For the index on collaboration.work_message only.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
-- The read of the requests is of the institution schema, as the requests are.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- No caller check of its own: only app.teacher_pending_works calls it, for its own assignments.
CREATE FUNCTION app.submitted_works_of_assignment(p_assignment_id uuid)
RETURNS TABLE (document_id text, principal_id uuid, submitted_at timestamptz, after_deadline boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.document_id, x.principal_id, x.requested_at, x.after_deadline
    FROM app.current_actor() a
    JOIN evidence.submission x ON x.institution_id = a.institution_id
    JOIN evidence.submission_request r
      ON r.id = x.submission_request_id AND r.institution_id = x.institution_id
   WHERE x.assignment_id = p_assignment_id
     AND NOT evidence.submission_withdrawn(x.id)
$$;
REVOKE ALL ON FUNCTION app.submitted_works_of_assignment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submitted_works_of_assignment(uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.teacher_pending_assignments()
RETURNS TABLE (assignment_id uuid, institution_id uuid, course_id uuid, course_name text,
               title text, is_practice boolean, user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT a.id, a.institution_id, a.course_id, c.name, v.title, a.is_practice, v_actor.user_id
    FROM institution.assignment a
    JOIN institution.assignment_version v
      ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN institution.course c ON c.id = a.course_id AND c.institution_id = a.institution_id
   WHERE a.institution_id = v_actor.institution_id
     AND (EXISTS (SELECT 1 FROM institution.course_member m
                   WHERE m.course_id = a.course_id AND m.institution_id = a.institution_id
                     AND m.user_id = v_actor.user_id AND m.role = 'teacher' AND m.member_to IS NULL)
       OR EXISTS (SELECT 1 FROM institution.seminar_group_teacher t
                   WHERE t.course_id = a.course_id AND t.institution_id = a.institution_id
                     AND t.user_id = v_actor.user_id AND t.valid_to IS NULL)
       OR EXISTS (SELECT 1 FROM institution.mentorship s
                   WHERE s.id = a.mentorship_id AND s.institution_id = a.institution_id
                     AND s.ended_at IS NULL
                     AND (s.mentor_id = v_actor.user_id
                          OR institution.live_substitute(s.id, v_actor.user_id))));
END
$$;

-- grade_draft: a grade is already recorded but the student does not see one yet.
CREATE FUNCTION app.teacher_pending_works()
RETURNS TABLE (assignment_id uuid, title text, course_name text, document_id text,
               given_name text, family_name text, submitted_at timestamptz,
               after_deadline boolean, grade_draft boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH mine AS MATERIALIZED (
    SELECT p.*, collaboration.anonymous_grading_hides(p.assignment_id) AS hidden
      FROM app.teacher_pending_assignments() p
     WHERE NOT p.is_practice
  )
  SELECT m.assignment_id, m.title, m.course_name, x.document_id,
         CASE WHEN NOT m.hidden THEN n.given_name END,
         CASE WHEN NOT m.hidden THEN n.family_name END,
         date_trunc('minute', x.submitted_at, 'UTC'), x.after_deadline,
         EXISTS (SELECT 1 FROM collaboration.work_grade g
                  WHERE g.document_id = x.document_id AND g.institution_id = m.institution_id)
    FROM mine m
    CROSS JOIN LATERAL app.submitted_works_of_assignment(m.assignment_id) x
    LEFT JOIN identity.person_name n
      ON n.user_id = x.principal_id AND n.institution_id = m.institution_id
   WHERE NOT EXISTS (SELECT 1 FROM collaboration.work_grade g
                      WHERE g.document_id = x.document_id AND g.institution_id = m.institution_id
                        AND g.published)
     AND collaboration.actor_role(m.institution_id, m.assignment_id, x.principal_id) = 'teacher'
$$;

CREATE FUNCTION institution.teacher_pending_deadline_requests()
RETURNS TABLE (request_id uuid, assignment_id uuid, title text, course_name text, kind text,
               given_name text, family_name text, proposed_at timestamptz, requested_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- Fixed first: institution.deadline_requests refuses any other relation than 'teacher'.
  WITH mine AS MATERIALIZED (
    SELECT p.*, collaboration.anonymous_grading_hides(p.assignment_id) AS hidden
      FROM app.teacher_pending_assignments() p
     WHERE institution.work_relation(p.user_id, p.assignment_id) = 'teacher'
  )
  SELECT q.id, m.assignment_id, m.title, m.course_name, q.kind,
         CASE WHEN NOT m.hidden THEN n.given_name END,
         CASE WHEN NOT m.hidden THEN n.family_name END,
         q.proposed_at, q.created_at
    FROM mine m
    CROSS JOIN LATERAL institution.deadline_requests(m.assignment_id) q
    LEFT JOIN identity.person_name n
      ON n.user_id = q.student_id AND n.institution_id = m.institution_id
   WHERE q.state = 'pending'
$$;

-- waiting_since: the first of the student's messages that no teacher has answered.
CREATE FUNCTION app.teacher_pending_questions()
RETURNS TABLE (assignment_id uuid, title text, course_name text, document_id text,
               given_name text, family_name text, waiting_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH mine AS MATERIALIZED (
    SELECT p.*, collaboration.anonymous_grading_hides(p.assignment_id) AS hidden
      FROM app.teacher_pending_assignments() p
  ),
  waiting AS (
    SELECT w.document_id, w.assignment_id, w.institution_id, w.owner_id,
           min(w.created_at) AS waiting_since
      FROM mine m
      JOIN collaboration.work_message w
        ON w.assignment_id = m.assignment_id AND w.institution_id = m.institution_id
     WHERE w.sender_role = 'student'
       AND NOT EXISTS (SELECT 1 FROM collaboration.work_message t
                        WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
                          AND t.sender_role = 'teacher' AND t.seq > w.seq)
     GROUP BY w.document_id, w.assignment_id, w.institution_id, w.owner_id
  )
  SELECT m.assignment_id, m.title, m.course_name, w.document_id,
         CASE WHEN NOT m.hidden THEN n.given_name END,
         CASE WHEN NOT m.hidden THEN n.family_name END,
         w.waiting_since
    FROM waiting w
    JOIN mine m ON m.assignment_id = w.assignment_id
    LEFT JOIN identity.person_name n
      ON n.user_id = w.owner_id AND n.institution_id = w.institution_id
   WHERE collaboration.actor_role(w.institution_id, w.assignment_id, w.owner_id) = 'teacher'
$$;

-- For the questions of an assignment. The table is small and dbmate runs in a transaction,
-- so the index is not built concurrently.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX work_message_assignment_idx
  ON collaboration.work_message (assignment_id, institution_id, seq);

REVOKE ALL ON FUNCTION app.teacher_pending_assignments() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_pending_works() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.teacher_pending_deadline_requests() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_pending_questions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_pending_works() TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.teacher_pending_deadline_requests() TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_pending_questions() TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP INDEX collaboration.work_message_assignment_idx;
DROP FUNCTION app.teacher_pending_questions();
DROP FUNCTION institution.teacher_pending_deadline_requests();
DROP FUNCTION app.teacher_pending_works();
DROP FUNCTION app.teacher_pending_assignments();
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submitted_works_of_assignment(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
