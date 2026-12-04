-- migrate:up
-- SRV-OBAV-ARHIVA-MENTOR (Ductus#2063, Daniel 4. 12. „Sad arhiva mentorskih obavijesti”; point 6
-- of c.7396115651): a 'mentorship_opened' notice gets the archive, the snooze and the restore like
-- every other kind. Its list (notifications.mentorship-opened.list.get) now gives archivedAt and
-- snoozedUntil, so a state saved for it is read back on every device of the account.
--
-- Only the body of institution.own_notification_for_update(uuid, uuid) changes (20261221580000
-- stays as it was applied): instead of leaving 'mentorship_opened' out, it names the kinds that may
-- be archived, snoozed and restored. Each of them has a list that gives the state (withStates in
-- server/database/notifications and the mentorship list). A kind added later is outside this list,
-- and so refused with the same ZD403, until its list gives the state and a test says so.
--
-- The signature, the owner, the empty search_path, the lock (FOR UPDATE), the grants and the one
-- ZD403 for a notification of somebody else, an unknown and a null id stay as they were. No new
-- kind, table, route, privilege or trail: archive_notification, snooze_notification and
-- restore_notification still write audit.notification_state_event in the same call, only on a
-- change.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The caller's own notification of a kind that has archive and snooze, locked for the change;
-- ZD403 for anything else. No access check of its own beyond the recipient: only
-- archive_notification, snooze_notification and restore_notification call it, with the session's
-- user. The recipient fixes the institution (its foreign key to identity.user_account), so no
-- institution is passed in (U1: an institution is never an input).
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
                    'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6). Back to the body of
-- 20261221580000: every kind but 'mentorship_opened'.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user AND n.kind <> 'mentorship_opened'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
