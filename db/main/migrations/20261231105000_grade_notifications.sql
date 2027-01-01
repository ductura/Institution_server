-- migrate:up
-- OC-28 and OC-16 (Ductus#2094): the student is told that a grade was published, and that a
-- published grade was changed. Identifiers only (D1): the kind, the assignment as target and the
-- row of the grade in the key. Never the grade, the points, the reason, a comment or a name.
--
--   grade_published   the first published row of a work.
--   grade_changed     a later published row whose grade or points differ from the ones the student
--                     was shown last. One published change, one notification.
--
-- A working grade (published = false) tells nobody, and neither does publishing again the grade and
-- the points the student already sees. The notification is written by a trigger on the append-only
-- collaboration.work_grade, so it holds for every writer of a grade; the rules of writing one
-- (collaboration.write_work_grade) stay as they are. No row that is already there is told of.
--
-- The recipient is the owner of the work, the only one who reads a published grade
-- (collaboration.read_work_grade), and only while a student of the assignment. Read through
-- institution.list_grade_notifications (ZD401 no session, ZD403 a cursor that is not the caller's
-- own of these kinds); errors carry no input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The new kinds at the end (as 20261226000000): every set already stored keeps its order.
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message', 'retention_warning', 'mentor_substitute',
                  'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
                  'notification_digest', 'rubric_changed', 'grade_published',
                  'grade_changed')) NOT VALID;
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
               'conversation_message', 'retention_warning', 'mentor_substitute',
               'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
               'notification_digest', 'rubric_changed', 'grade_published',
               'grade_changed']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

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
                    'conversation_message', 'retention_warning', 'mentor_substitute',
                    'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
                    'notification_digest', 'rubric_changed', 'grade_published',
                    'grade_changed')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.notification_kind_group(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_kind
    WHEN 'deadline_reminder' THEN 'rokovi'
    WHEN 'deadline_request_new' THEN 'rokovi'
    WHEN 'deadline_request_decided' THEN 'rokovi'
    WHEN 'comment_posted' THEN 'komentari'
    WHEN 'assignment_version' THEN 'predaje'
    WHEN 'submission_recorded' THEN 'predaje'
    WHEN 'submission_received' THEN 'predaje'
    WHEN 'returned_for_revision' THEN 'predaje'
    WHEN 'revision_sent' THEN 'predaje'
    WHEN 'assessment_objection' THEN 'predaje'
    WHEN 'rubric_changed' THEN 'predaje'
    WHEN 'grade_published' THEN 'predaje'
    WHEN 'grade_changed' THEN 'predaje'
    WHEN 'message_posted' THEN 'poruke'
    WHEN 'slot_requested' THEN 'poruke'
    WHEN 'slot_proposed' THEN 'poruke'
    WHEN 'conversation_message' THEN 'poruke'
    WHEN 'mentorship_opened' THEN 'mentorstvo'
    WHEN 'mentorship_requested' THEN 'mentorstvo'
    WHEN 'mentor_changed' THEN 'mentorstvo'
    WHEN 'mentor_substitute' THEN 'mentorstvo'
    WHEN 'course_handover' THEN 'ustanova'
    WHEN 'questionnaire_opened' THEN 'ustanova'
    WHEN 'course_announcement' THEN 'ustanova'
    WHEN 'institution_announcement' THEN 'ustanova'
    WHEN 'retention_warning' THEN 'sustav'
  END
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_group(text) FROM PUBLIC;

CREATE FUNCTION institution.notify_work_grade() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shown record;
  v_kind text := 'grade_published';
BEGIN
  -- A failed notice never fails the grade (C-42): no input in the message.
  BEGIN
    SELECT c.grade, c.points, c.max_points INTO v_shown
      FROM collaboration.work_grade_chain(NEW.document_id, NEW.institution_id) c
     WHERE c.published AND c.id <> NEW.id
     ORDER BY c.ord DESC LIMIT 1;
    IF FOUND THEN
      IF (v_shown.grade, v_shown.points, v_shown.max_points)
           IS NOT DISTINCT FROM (NEW.grade, NEW.points, NEW.max_points) THEN
        RETURN NULL;
      END IF;
      v_kind := 'grade_changed';
    END IF;
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT NEW.institution_id, NEW.owner_id, v_kind, v_kind || ':' || NEW.id, NEW.assignment_id
     WHERE institution.work_relation(NEW.owner_id, NEW.assignment_id) = 'student'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'grade notification not written';
  END;
  RETURN NULL;
END
$$;
CREATE TRIGGER work_grade_notify AFTER INSERT ON collaboration.work_grade
  FOR EACH ROW WHEN (NEW.published) EXECUTE FUNCTION institution.notify_work_grade();

-- The caller's own notifications of the two kinds, newest first, at most 51 (a page of 50 and one to
-- tell there is more), each with the assignment and the work it opens. A row is left out when the
-- caller is no longer the student of the work. A cursor that is not the caller's own or not of
-- these kinds is ZD403.
CREATE FUNCTION institution.list_grade_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, document_id text,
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
      AND n.kind IN ('grade_published', 'grade_changed');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, g.document_id, n.created_at, n.read_at
  FROM institution.notification n
  JOIN collaboration.work_grade g
    ON g.id = substring(n.event_key FROM length(n.kind) + 2)::uuid
   AND g.institution_id = n.institution_id AND g.assignment_id = n.target_id
   AND g.owner_id = n.recipient_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('grade_published', 'grade_changed')
    AND collaboration.actor_role(g.institution_id, g.assignment_id, g.owner_id) = 'student'
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;

REVOKE ALL ON FUNCTION institution.notify_work_grade() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.list_grade_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_grade_notifications(uuid) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261226000000: a database with a notification of the new kinds cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'OC-28 (grade_published, grade_changed) does not go down; recreate the local database';
END
$$;
