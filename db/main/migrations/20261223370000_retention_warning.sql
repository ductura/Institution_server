-- migrate:up
-- NF-S-ROK-BRISANJA-SRV (Ductus#2071, orchestrator 12 Dec 2026): a notification in the
-- application, 30 days before a work is deleted under its retention period. The student owner is
-- told once per work (kind retention_warning, event key retention_warning:<assignment>), when the
-- owner reads the list of the kind: it is made on reading, as deadline_reminder is, idempotent.
-- Never by e-mail.
--
--   app.work_retention_days            the days a work is kept after its last live submission;
--                                      NULL while the owner decision D-30 is open, so no work has
--                                      a date and no notification is made. Nothing here decides
--                                      D-30: the retention catalogue (retentionDays null) stays as
--                                      it is, and a test sets the days only in its own transaction.
--   app.own_retention_works            the caller's own works that still exist and have a date of
--                                      deletion: the last live (not withdrawn) submission + days
--   institution.list_retention_warning_notifications
--                                      makes the caller's due notifications (the date within 30
--                                      days) and lists them, newest first, at most 51: the work
--                                      (assignment and document) and its date of deletion
--
-- The row names the work and the date only; nothing of its content, of the record or of a
-- teacher (PRODUCT §5). The client links to the archive (student.archive.get) and to the export
-- of the work (student.evidence-export.get, by its document). A row whose work is gone, has no
-- live submission any more or whose date has passed is left out of the list.
--
-- Only the caller's own works: evidence.project, evidence.document and evidence.submission of
-- principal = the caller, who comes from the session only, never a parameter. The work is the
-- caller's own, so the notification outlives a closed membership, as the archive does.
--
-- The list is generated outside institution.list_notifications: the kind has its own list
-- (notifications.retention-warnings.list.get) and the inbox list leaves it out, as it does every
-- newer kind. A new kind of notification: notification_kind_check, notification_kind_order and
-- own_notification_for_update name it at the end (as 20261223210000).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- D-30 is open: no number of days. Replaced by the migration that carries the decision.
CREATE FUNCTION app.work_retention_days() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT NULL::integer $$;
REVOKE ALL ON FUNCTION app.work_retention_days() FROM PUBLIC;

CREATE FUNCTION app.own_retention_works()
RETURNS TABLE (assignment_id uuid, document_id text, deletes_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- One project per assignment, institution and person; its document is the work (as
  -- app.student_own_archive_works). The date runs from the last live submission of the caller.
  RETURN QUERY
  SELECT w.assignment_id, w.document_id, w.deletes_at FROM (
    SELECT DISTINCT ON (p.assignment_id) p.assignment_id, d.id AS document_id,
           s.requested_at + make_interval(days => app.work_retention_days()) AS deletes_at
      FROM evidence.project p
      JOIN evidence.document d
        ON d.project_id = p.id AND d.institution_id = p.institution_id AND d.principal_id = p.principal_id
      CROSS JOIN LATERAL (
        SELECT x.requested_at FROM evidence.submission x
         WHERE x.assignment_id = p.assignment_id AND x.institution_id = p.institution_id
           AND x.principal_id = p.principal_id AND NOT evidence.submission_withdrawn(x.id)
         ORDER BY x.requested_at DESC, x.recorded_at DESC
         LIMIT 1
      ) s
     WHERE p.institution_id = v_actor.institution_id AND p.principal_id = v_actor.user_id
       AND p.assignment_id IS NOT NULL
     ORDER BY p.assignment_id, d.id
  ) w
  WHERE w.deletes_at IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION app.own_retention_works() FROM PUBLIC;
-- Only the list below calls it; the web role does not.
GRANT EXECUTE ON FUNCTION app.own_retention_works() TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The new kind at the end (as 20261223330000, which added conversation_message).
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message', 'retention_warning')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement', 'mentor_changed', 'assessment_objection',
               'conversation_message', 'retention_warning']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261223210000, with the new kind: its list gives the state
-- (notifications.retention-warnings.list.get).
CREATE OR REPLACE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user
     AND n.kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                    'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                    'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                    'submission_received', 'revision_sent', 'mentorship_requested',
                    'course_announcement', 'mentor_changed', 'assessment_objection',
                    'conversation_message', 'retention_warning')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The caller's notifications of the kind. The first page (no cursor) first makes the due ones:
-- every own work whose date of deletion is within 30 days and not yet passed, one per work for
-- good (ON CONFLICT on recipient and event key). As institution.list_notifications makes
-- deadline_reminder: only at READ COMMITTED, where the statement after the lock sees what another
-- committed, and only when the caller's lock is free (a parallel read makes them). Then the rows,
-- newest first, at most 51, each with its date of now; a row whose work has no date any more is
-- left out. A cursor that is not the caller's own, or not of this kind, is ZD403.
CREATE FUNCTION institution.list_retention_warning_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, document_id text, deletes_at timestamptz,
               created_at timestamptz, read_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind = 'retention_warning';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  ELSIF current_setting('transaction_isolation') = 'read committed'
    AND pg_try_advisory_xact_lock(hashtextextended('institution.retention_warning:' || actor.user_id, 0)) THEN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
    SELECT actor.institution_id, actor.user_id, 'retention_warning', 'retention_warning:' || w.assignment_id,
           w.assignment_id, clock_timestamp()
      FROM app.own_retention_works() w
     WHERE w.deletes_at > now() AND w.deletes_at <= now() + interval '30 days'
     ORDER BY w.deletes_at, w.assignment_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, w.document_id, w.deletes_at, n.created_at, n.read_at
  FROM institution.notification n
  JOIN app.own_retention_works() w ON w.assignment_id = n.target_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'retention_warning'
    AND w.deletes_at > now()
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_retention_warning_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_retention_warning_notifications(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Forward only, as 20261223210000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-S-ROK-BRISANJA-SRV (retention_warning) does not go down; recreate the local database';
END
$$;
