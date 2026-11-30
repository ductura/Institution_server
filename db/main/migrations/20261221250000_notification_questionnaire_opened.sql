-- migrate:up
-- SRV-DS-OBAVIJESTI (Design Studio): a notification for a student when a questionnaire of
-- their course opens.
--
--   questionnaire_opened   institution.questionnaire moves to state 'open' (inserted as open,
--                          or updated from another state); every active student of its course
--                          gets one. The author is never told, a teacher is not a student of
--                          the course, and a member who has left (member_to set) is not told.
--
-- Written by a trigger on institution.questionnaire, so the notification commits or rolls
-- back with the state change itself: one per questionnaire and student (event_key is the kind
-- and the id, UNIQUE (recipient_id, event_key)), so reopening can never tell twice. The
-- recipients follow the rule of app.student_questionnaires(): an open course_member row with
-- role 'student' (member_to IS NULL) of the same course and institution.
--
-- institution.notification stores identifiers only (D1): kind, the questionnaire as target,
-- the key. No title is copied; the title is read with app.student_questionnaires().
--
-- Contract: the kind is NOT added to notifications.list.get (a wider response enum breaks
-- clients, contracts:breaking). That list leaves it out in the HTTP adapter; clients read it
-- from notifications.questionnaires.list.get, a new route. Reading uses the existing
-- notifications.read.post.
--
--   institution.notify_questionnaire_opened     the trigger function
--   institution.list_questionnaire_notifications  the caller's own, newest first
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed',
                  'questionnaire_opened')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

CREATE FUNCTION institution.notify_questionnaire_opened() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT NEW.institution_id, m.user_id, 'questionnaire_opened', 'questionnaire_opened:' || NEW.id, NEW.id
  FROM institution.course_member m
  WHERE m.course_id = NEW.course_id AND m.institution_id = NEW.institution_id
    AND m.role = 'student' AND m.member_to IS NULL
    AND m.user_id <> NEW.author_id
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.notify_questionnaire_opened() FROM PUBLIC;

CREATE TRIGGER questionnaire_notify_insert AFTER INSERT ON institution.questionnaire
  FOR EACH ROW WHEN (NEW.state = 'open') EXECUTE FUNCTION institution.notify_questionnaire_opened();
CREATE TRIGGER questionnaire_notify_update AFTER UPDATE OF state ON institution.questionnaire
  FOR EACH ROW WHEN (NEW.state = 'open' AND OLD.state IS DISTINCT FROM 'open')
  EXECUTE FUNCTION institution.notify_questionnaire_opened();

-- The caller's own notifications of this kind, newest first, at most 51 (a page of 50 and one
-- to tell there is more). A row is left out when the questionnaire is gone or is a draft
-- again, or when the caller is no longer an active student of its course. A cursor that is
-- not the caller's own, or not of this kind, is ZD403.
CREATE FUNCTION institution.list_questionnaire_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, course_id uuid,
               created_at timestamptz, read_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind = 'questionnaire_opened';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, q.course_id, n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.questionnaire q
    ON q.id = n.target_id AND q.institution_id = n.institution_id AND q.state <> 'draft'
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'questionnaire_opened'
    AND EXISTS (SELECT 1 FROM institution.course_member m
                 WHERE m.course_id = q.course_id AND m.institution_id = q.institution_id
                   AND m.user_id = n.recipient_id AND m.role = 'student' AND m.member_to IS NULL)
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_questionnaire_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_questionnaire_notifications(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261220450000: a database with a notification of the new kind cannot go
-- back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'SRV-DS-OBAVIJESTI (20261221250000) does not go down; recreate the local database';
END
$$;
