-- migrate:up
-- 5-M21-SRV (MASTER-5): how late a late submission was and which rule about late submissions
-- (20261231040000) stood at its own deadline, and since when. Shown, never applied: Ductura counts and takes no
-- points (PG-10); what follows is the teacher's decision.
--
--   app.late_submissions_of          the submissions of one principal made after the deadline that held for them
--                                    (evidence.submission: an extension or a team's deadline is already in due_at)
--   app.late_submissions_with_rule   the same with the last rule recorded not later than that deadline. NULLs when
--                                    none was: the record began later (20261231040000) or the assignment was made
--                                    after its deadline. A rule set after the deadline is never shown as the rule.
--   app.my_late_submissions          for a student of the assignment, a team's for its current members
--   app.teacher_late_submissions     for a reader of the student's work, as app.teacher_submission_history
--
-- Both readers go through one function, so the student sees what the teacher sees (PRODUCT §5, rule 5).
-- Errors: ZD401 no session, ZD403 no relation or an unknown assignment.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- No access check: only app.late_submissions_with_rule calls it.
CREATE FUNCTION app.late_submissions_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, requested_at timestamptz, due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT x.id, q.attempt, x.requested_at, x.due_at
    FROM app.current_actor() a
    JOIN evidence.submission x ON x.institution_id = a.institution_id
    JOIN evidence.submission_request q ON q.id = x.submission_request_id AND q.institution_id = x.institution_id
   WHERE x.assignment_id = p_assignment_id AND x.principal_id = p_principal_id AND x.after_deadline
$$;
REVOKE ALL ON FUNCTION app.late_submissions_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.late_submissions_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- No access check: only the two readers below, which check first, call it.
CREATE FUNCTION app.late_submissions_with_rule(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, requested_at timestamptz, due_at timestamptz,
               late_submission_allowed boolean, consequence text, rule_set_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.submission_id, l.attempt, l.requested_at, l.due_at, r.late_submission_allowed, r.consequence, r.set_at
    FROM app.current_actor() a
    CROSS JOIN LATERAL app.late_submissions_of(p_assignment_id, p_principal_id) l
    LEFT JOIN LATERAL (
      SELECT c.late_submission_allowed, c.consequence, c.set_at
        FROM institution.assignment_late_rule_change c
       WHERE c.assignment_id = p_assignment_id AND c.institution_id = a.institution_id AND c.set_at <= l.due_at
       ORDER BY c.change_seq DESC LIMIT 1) r ON true
   ORDER BY l.attempt
$$;
REVOKE ALL ON FUNCTION app.late_submissions_with_rule(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.my_late_submissions(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, requested_at timestamptz, due_at timestamptz,
               late_submission_allowed boolean, consequence text, rule_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.late_submissions_with_rule(p_assignment_id, v_principal);
END
$$;

CREATE FUNCTION app.teacher_late_submissions(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, requested_at timestamptz, due_at timestamptz,
               late_submission_allowed boolean, consequence text, rule_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The one check of a reader of the student's work: it raises for everyone else.
  PERFORM 1 FROM app.teacher_submission_history(p_assignment_id, p_student_id);
  RETURN QUERY SELECT * FROM app.late_submissions_with_rule(p_assignment_id, p_student_id);
END
$$;
REVOKE ALL ON FUNCTION app.my_late_submissions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_late_submissions(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_late_submissions(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_late_submissions(uuid, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_late_submissions(uuid, uuid);
DROP FUNCTION app.my_late_submissions(uuid);
DROP FUNCTION app.late_submissions_with_rule(uuid, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.late_submissions_of(uuid, uuid);
