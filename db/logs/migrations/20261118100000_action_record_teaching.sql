-- migrate:up
-- KONZ-NASTAVA-SRV: the actions of teaching join the one record form of
-- public.action_record (20261118040000), in the same columns and chain:
-- - assignment_created, assignment_changed: an assignment made or a new
--   version of it published;
-- - deadline_changed: a due date moved for one or more students (an
--   extension, an approved request, a late-submission exception or setting);
-- - criteria_changed: the rubric of an assignment or a working criterion of
--   a work set;
-- - grade_given, grade_changed: the first level of a criterion of a work, and
--   any later change or removal of it;
-- - submission_returned: a submission returned to its student for revision;
-- - exam_mode_enabled, accommodation_approved: part of the form already, so a
--   route that does them later records them in the same shape (no route does
--   either today).
-- A teaching action is always an account acting as a teacher (every route of
-- these actions is the teacher's of the course, access course_teacher), on an
-- assignment or a work (subject kinds assignment and work, a UUID each). The
-- lists only grow, so every existing row stays valid; the chain, its digest
-- and the rights are unchanged. server/log/action-record.ts holds the same
-- lists (action-record.test.ts reads the newest definition of each CHECK).
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

-- One statement drops each list and adds its longer version, so no guarantee is
-- lost in between; the scan of the new CHECKs reads the few rows of the console,
-- and a NOT VALID CHECK would leave the existing rows unchecked against the form.
ALTER TABLE public.action_record
  -- squawk-ignore ban-drop-constraint
  DROP CONSTRAINT action_record_action,
  -- squawk-ignore ban-drop-constraint
  DROP CONSTRAINT action_record_subject_kind,
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT action_record_action CHECK (action IN (
    'login_succeeded', 'logout', 'session_created', 'session_expired', 'session_revoked',
    'access_denied', 'work_read',
    'sessions_viewed', 'log_read', 'app_state_changed',
    'infrastructure_permission_granted', 'infrastructure_permission_revoked',
    'network_tool_run', 'job_completed', 'job_failed',
    'assignment_created', 'assignment_changed', 'deadline_changed', 'criteria_changed',
    'grade_given', 'grade_changed', 'submission_returned', 'exam_mode_enabled',
    'accommodation_approved')),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT action_record_subject_kind CHECK (subject_kind IN (
    'none', 'account', 'session', 'institution', 'work', 'app_state_change',
    'infrastructure_permission', 'network_tool_run', 'assignment')),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT action_record_teaching CHECK (
    action NOT IN ('assignment_created', 'assignment_changed', 'deadline_changed',
                   'criteria_changed', 'grade_given', 'grade_changed', 'submission_returned',
                   'exam_mode_enabled', 'accommodation_approved')
    OR actor_kind = 'account' AND actor_role = 'teacher'
       AND subject_kind IN ('assignment', 'work'));

-- migrate:down
-- Fails while a teaching row exists: the table is append-only, so a row of
-- the longer lists can never be made to fit the shorter ones.
ALTER TABLE public.action_record
  DROP CONSTRAINT action_record_teaching,
  DROP CONSTRAINT action_record_action,
  DROP CONSTRAINT action_record_subject_kind,
  ADD CONSTRAINT action_record_action CHECK (action IN (
    'login_succeeded', 'logout', 'session_created', 'session_expired', 'session_revoked',
    'access_denied', 'work_read',
    'sessions_viewed', 'log_read', 'app_state_changed',
    'infrastructure_permission_granted', 'infrastructure_permission_revoked',
    'network_tool_run', 'job_completed', 'job_failed')),
  ADD CONSTRAINT action_record_subject_kind CHECK (subject_kind IN (
    'none', 'account', 'session', 'institution', 'work', 'app_state_change',
    'infrastructure_permission', 'network_tool_run'));
