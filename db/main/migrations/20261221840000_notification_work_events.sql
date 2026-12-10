-- migrate:up
-- NF-N-OBAV-SRV (Ductus#2064; orchestrator 6 Dec 2026 after Daniel's „napravi apsolutno sve”):
-- in-app notifications for the teacher and the mentor of a work. Three new kinds:
--
--   submission_received   the student owner submitted the work; every teacher of the work gets one
--   revision_sent         the student owner sent a revision for review ("Pošalji doradu",
--                         collaboration.revision_send); every teacher of the work gets one
--   mentorship_requested  a student asked a teacher to be their mentor; the teacher asked gets one
--
-- Recipients come from the relation only (C-23): the teachers of the work are
-- institution.work_teachers() (the open teacher members of the course who did not join after the
-- work started, or the mentor of its open mentorship, each with a confirmed, unrevoked teacher
-- role); the mentor of a request is the teacher it names. The student is never told of their own
-- act, a teacher of another assignment is never told, an administrator is never told.
--
-- One notification per event and recipient: event_key is the kind and the id of the submission,
-- the send or the request, UNIQUE (recipient_id, event_key), ON CONFLICT DO NOTHING, so a repeated
-- event never writes twice. The store stays identifiers only (D1): the kind and the target (the
-- assignment, or the request); no text of the work, no title, nothing about origin, AI or gaps
-- (PRODUCT §5.1-5.3).
--
-- A failed notification never fails the act it tells of (C-42, §5.11): each insert for the
-- teachers runs in its own subtransaction and a failure leaves only a warning without data. The
-- submission path is the existing app.notify_submission_owner (called by the evidence trigger
-- app.notify_bound_receipt in the transaction of the receipt): its body changes from SQL to
-- PL/pgSQL so the teachers' insert can be caught; the student's 'submission_recorded' stays as it
-- was, with the same signature, owner and grants.
--
-- Contract: the kinds are NOT added to notifications.list.get (a wider response enum breaks
-- clients, contracts:breaking): that list leaves them out in the HTTP adapter, clients read them
-- from notifications.work-events.list.get (a new route) and mark them with notifications.read.post.
-- They can be archived, snoozed and restored (own_notification_for_update names them; the new list
-- gives archivedAt and snoozedUntil) and muted (notification_kind_order names them, at the end, so
-- every stored set stays in order).
--
--   app.submission_work_of                       the work of a submission, for the identity role
--   institution.notify_revision_sent             the trigger on collaboration.revision_send
--   institution.notify_mentorship_requested      the trigger on institution.mentorship_request
--   institution.list_work_event_notifications    the caller's own, newest first
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

-- The new kinds at the end: every set already stored keeps its order and stays valid.
CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261221610000, with the three new kinds: each has a list that gives the state
-- (notifications.work-events.list.get).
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
                    'submission_received', 'revision_sent', 'mentorship_requested')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The submission path (evidence): the student owner is told as before; then every teacher of the
-- work, in a subtransaction whose failure never reaches the submission (C-42).
CREATE OR REPLACE FUNCTION app.notify_submission_owner(p_submission uuid, p_student uuid, p_assignment uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT a.institution_id, p_student, 'submission_recorded', 'submission_recorded:' || p_submission, a.id
  FROM institution.assignment a
  WHERE a.id = p_assignment
    AND institution.work_relation(p_student, a.id) = 'student'
  ON CONFLICT (recipient_id, event_key) DO NOTHING;
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT a.institution_id, w.user_id, 'submission_received', 'submission_received:' || p_submission, a.id
    FROM institution.assignment a
    CROSS JOIN LATERAL institution.work_teachers(a.id, p_student, p_student) w
    WHERE a.id = p_assignment
      AND institution.work_relation(p_student, a.id) = 'student'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the submission goes on without the teachers' notice.
    RAISE WARNING 'submission_received notification not written';
  END;
END
$$;
REVOKE ALL ON FUNCTION app.notify_submission_owner(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notify_submission_owner(uuid, uuid, uuid) TO ductus_evidence;

-- A student sent a revision for review: every teacher of the work, never the student.
CREATE FUNCTION institution.notify_revision_sent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT NEW.institution_id, w.user_id, 'revision_sent', 'revision_sent:' || NEW.id, NEW.assignment_id
    FROM institution.work_teachers(NEW.assignment_id, NEW.owner_id, NEW.owner_id) w
    WHERE institution.work_relation(NEW.owner_id, NEW.assignment_id) = 'student'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'revision_sent notification not written';
  END;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.notify_revision_sent() FROM PUBLIC;
CREATE TRIGGER revision_send_notify AFTER INSERT ON collaboration.revision_send
  FOR EACH ROW EXECUTE FUNCTION institution.notify_revision_sent();

-- A student asked a teacher to be their mentor: the teacher asked, never anybody else.
-- institution.request_mentorship has checked the teacher's confirmed role under its lock.
CREATE FUNCTION institution.notify_mentorship_requested() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT NEW.institution_id, NEW.teacher_id, 'mentorship_requested', 'mentorship_requested:' || NEW.id, NEW.id
    WHERE NEW.teacher_id <> NEW.student_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'mentorship_requested notification not written';
  END;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.notify_mentorship_requested() FROM PUBLIC;
CREATE TRIGGER mentorship_request_notify AFTER INSERT ON institution.mentorship_request
  FOR EACH ROW EXECUTE FUNCTION institution.notify_mentorship_requested();

-- The work of one submission, for the list below: the identity role reads no evidence table.
-- Owned by the evidence role, executable by the identity role only (as app.submission_state_of);
-- the institution is an output, never an input (U1).
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.submission_work_of(p_submission uuid)
RETURNS TABLE (scope_id uuid, assignment_id uuid, student_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.institution_id, s.assignment_id, s.principal_id FROM evidence.submission s WHERE s.id = p_submission
$$;
REVOKE ALL ON FUNCTION app.submission_work_of(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_work_of(uuid) TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The caller's own notifications of the three kinds, newest first, at most 51 (a page of 50 and
-- one to tell there is more), each with the student of the work or of the request. A row is left
-- out when its record is gone or the caller has lost the relation it was made for: a teacher of
-- the work (submission_received, revision_sent), the teacher a request names, with a confirmed
-- teacher role, while the student has not withdrawn it (mentorship_requested). A cursor that is
-- not the caller's own, or not of these kinds, is ZD403.
CREATE FUNCTION institution.list_work_event_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, student_id uuid,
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
      AND n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, r.student_id, n.created_at, n.read_at
  FROM institution.notification n
  -- Each of the three kinds keys its record as kind, colon, one UUID (notification_check).
  CROSS JOIN LATERAL (
    SELECT CASE WHEN n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested')
                THEN substring(n.event_key FROM length(n.kind) + 2)::uuid END AS id
  ) key
  CROSS JOIN LATERAL (
    SELECT s.student_id
      FROM app.submission_work_of(CASE WHEN n.kind = 'submission_received' THEN key.id END) s
     WHERE n.kind = 'submission_received'
       AND s.scope_id = n.institution_id AND s.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, n.target_id) = 'teacher'
    UNION ALL
    SELECT v.owner_id
      FROM collaboration.revision_send v
     WHERE n.kind = 'revision_sent'
       AND v.id = key.id
       AND v.institution_id = n.institution_id AND v.assignment_id = n.target_id
       AND institution.work_relation(n.recipient_id, n.target_id) = 'teacher'
    UNION ALL
    SELECT q.student_id
      FROM institution.mentorship_request q
     WHERE n.kind = 'mentorship_requested'
       AND q.id = n.target_id AND q.institution_id = n.institution_id
       AND q.teacher_id = n.recipient_id AND q.withdrawn_at IS NULL
       AND institution.actor_has_role('teacher')
  ) r
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested')
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_work_event_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_work_event_notifications(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Forward only, as 20261221270000: a database with a notification of the new kinds cannot go
-- back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-N-OBAV-SRV (20261221830000) does not go down; recreate the local database';
END
$$;
