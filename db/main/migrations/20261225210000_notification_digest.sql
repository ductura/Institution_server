-- migrate:up
-- POST-SRV-SAZETAK (Ductus#2074; Daniel 12 Dec 2026, settings and sounds): the digest of a
-- person's notifications. A person chooses notifications.digest (off, daily, weekly) and
-- notifications.digest_hour (0 to 23, in the person's own time zone, locale.time_zone); weekly
-- starts on the person's locale.week_start. Once in each period one notification of the new kind
-- notification_digest is made, with the number of the person's unread notifications in each
-- group of the settings (NOTIFICATION_GROUPS, server/domain/settings/catalogue.ts). It carries
-- numbers only: no text of a work, a comment or a message, no title and no name (PRODUCT §5).
-- A period with nothing unread makes no digest at all.
--
--   institution.notification_digest      one digest: its notification, the period (frequency,
--                                        local day and start) and the unread count of each group;
--                                        at most one per person and local day. Forced RLS, only
--                                        the owner role; the web process has no grant.
--   institution.notification_kind_group  the group of a kind of notification, the closed list of
--                                        the settings; NULL for notification_digest itself
--   institution.list_notification_digests
--                                        the caller's digests, newest first, at most 51; the
--                                        first page (no cursor) first makes the digest of the
--                                        current period when it is due and not empty
--
-- When it is made: on reading the first page of the list, as deadline_reminder and
-- retention_warning are made (READ COMMITTED, the caller's advisory lock, idempotent). The
-- period is the current one only: daily, from digest_hour today (or yesterday, before that hour);
-- weekly, from digest_hour on the first day of the week. A missed period is not made later. The
-- caller passes its own settings (server/database/notifications reads them with the caller's
-- rights in the same transaction), as list_notifications takes the reminder days; the function
-- reads no setting and gains no grant, and the values change only the caller's own digests. The
-- clock is the database's, never the caller's.
--
-- What is counted: the caller's own notifications in this institution that are unread, not in
-- the archive, not snoozed now and not of a kind the caller muted (notification_muted_kinds), by
-- the group of their kind; a digest is never counted. Quiet hours (notifications.quiet.*) do
-- not hold an in-app notification back (server/domain/settings/quiet-hours.ts), so they do not
-- hold the digest back either. E-mail of the digest waits for a provider (D-241); nothing is sent.
--
-- Contract: notification_digest is not added to notifications.list.get nor to the muted kinds of
-- the contract (a wider response enum breaks clients). Clients read it from
-- notifications.digest.list.get, mark it with notifications.read.post and may archive, snooze and
-- restore it (own_notification_for_update names it; the list gives the state). A new kind:
-- notification_kind_check, notification_kind_order and own_notification_for_update name it at the
-- end (as 20261223770000).
--
-- Errors carry no input: ZD401 no session, ZD403 a cursor that is not the caller's own digest,
-- ZD422 a setting outside its values.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The new kind at the end (as 20261223770000, which added institution_announcement).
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
                  'notification_digest')) NOT VALID;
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
               'notification_digest']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261223770000, with the new kind: its list gives the state (notifications.digest.list.get).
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
                    'notification_digest')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The group of each kind; the first 14 as NOTIFICATION_KIND_GROUPS of the settings catalogue, the
-- newer kinds by what they are about. Every kind of notification_kind_order() but the digest has
-- one (pgTAP 404-notification-digest.sql holds that).
CREATE FUNCTION institution.notification_kind_group(p_kind text) RETURNS text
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

-- One digest. The notification is its row in the inbox (kind notification_digest, the target and
-- the key its own id); the counts are the numbers of that moment and never change. As for
-- push_delivery, the notification is named by its id only (033: nothing cascades, and
-- institution.notification has no key of id and institution to pair with); the one function that
-- writes here writes both rows in one transaction, and the list reads them joined.
CREATE TABLE institution.notification_digest (
  notification_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekly')),
  -- The local day the period starts on, in the recipient's time zone: one digest a day at most.
  period_day date NOT NULL,
  period_start timestamptz NOT NULL,
  rokovi integer NOT NULL CHECK (rokovi >= 0),
  komentari integer NOT NULL CHECK (komentari >= 0),
  predaje integer NOT NULL CHECK (predaje >= 0),
  poruke integer NOT NULL CHECK (poruke >= 0),
  mentorstvo integer NOT NULL CHECK (mentorstvo >= 0),
  ustanova integer NOT NULL CHECK (ustanova >= 0),
  sustav integer NOT NULL CHECK (sustav >= 0),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  -- An empty digest is never stored.
  CHECK (rokovi + komentari + predaje + poruke + mentorstvo + ustanova + sustav > 0),
  UNIQUE (recipient_id, institution_id, period_day),
  FOREIGN KEY (recipient_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE TRIGGER notification_digest_fixed BEFORE UPDATE
  ON institution.notification_digest FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER notification_digest_no_truncate BEFORE TRUNCATE
  ON institution.notification_digest FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE institution.notification_digest ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.notification_digest FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the definer below; the web process has no grant on the table.
CREATE POLICY notification_digest_owner ON institution.notification_digest
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.notification_digest FROM PUBLIC;

-- The caller's digests. The first page (no cursor), with a frequency other than 'off', first
-- makes the digest of the current period: only at READ COMMITTED and only when the caller's lock
-- is free (as list_retention_warning_notifications), only when none is stored for the period's
-- local day, and only when something is unread. Then the rows, newest first, at most 51. A cursor
-- that is not the caller's own digest is ZD403; a value outside the settings is ZD422.
CREATE FUNCTION institution.list_notification_digests(p_before uuid, p_frequency text, p_hour integer,
                                                      p_time_zone text, p_week_start text)
RETURNS TABLE (id uuid, kind text, frequency text, period_start timestamptz, rokovi integer,
               komentari integer, predaje integer, poruke integer, mentorstvo integer,
               ustanova integer, sustav integer, created_at timestamptz, read_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  cursor_at timestamptz;
  v_local timestamp;
  v_start timestamp;
  v_id uuid;
  v_muted text[];
  c record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_frequency IS NULL OR p_frequency NOT IN ('off', 'daily', 'weekly')
     OR (p_frequency <> 'off' AND (p_hour IS NULL OR p_hour NOT BETWEEN 0 AND 23
         OR p_week_start IS NULL OR p_week_start NOT IN ('monday', 'sunday') OR p_time_zone IS NULL)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_frequency <> 'off' THEN
    BEGIN
      v_local := now() AT TIME ZONE p_time_zone;
    EXCEPTION WHEN invalid_parameter_value THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END;
  END IF;

  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
     WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
       AND n.kind = 'notification_digest';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  ELSIF p_frequency <> 'off' AND current_setting('transaction_isolation') = 'read committed'
    AND pg_try_advisory_xact_lock(hashtextextended('institution.notification_digest:' || actor.user_id, 0)) THEN
    IF p_frequency = 'daily' THEN
      v_start := date_trunc('day', v_local) + make_interval(hours => p_hour);
      IF v_start > v_local THEN v_start := v_start - interval '1 day'; END IF;
    ELSE
      v_start := CASE p_week_start
                   WHEN 'monday' THEN date_trunc('week', v_local)
                   ELSE date_trunc('week', v_local + interval '1 day') - interval '1 day'
                 END + make_interval(hours => p_hour);
      IF v_start > v_local THEN v_start := v_start - interval '7 days'; END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM institution.notification_digest d
                    WHERE d.recipient_id = actor.user_id AND d.institution_id = actor.institution_id
                      AND d.period_day = v_start::date) THEN
      SELECT m.kinds INTO v_muted FROM institution.notification_muted_kinds m
       WHERE m.user_id = actor.user_id AND m.institution_id = actor.institution_id;
      SELECT count(*) FILTER (WHERE x.g = 'rokovi')::integer AS rokovi,
             count(*) FILTER (WHERE x.g = 'komentari')::integer AS komentari,
             count(*) FILTER (WHERE x.g = 'predaje')::integer AS predaje,
             count(*) FILTER (WHERE x.g = 'poruke')::integer AS poruke,
             count(*) FILTER (WHERE x.g = 'mentorstvo')::integer AS mentorstvo,
             count(*) FILTER (WHERE x.g = 'ustanova')::integer AS ustanova,
             count(*) FILTER (WHERE x.g = 'sustav')::integer AS sustav
        INTO c
        FROM (SELECT institution.notification_kind_group(n.kind) AS g
                FROM institution.notification n
               WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
                 AND n.read_at IS NULL AND n.archived_at IS NULL
                 AND (n.snoozed_until IS NULL OR n.snoozed_until <= now())
                 AND n.kind <> ALL (coalesce(v_muted, '{}'::text[]))) x;
      IF c.rokovi + c.komentari + c.predaje + c.poruke + c.mentorstvo + c.ustanova + c.sustav > 0 THEN
        v_id := gen_random_uuid();
        INSERT INTO institution.notification (id, institution_id, recipient_id, kind, event_key, target_id, created_at)
        VALUES (v_id, actor.institution_id, actor.user_id, 'notification_digest',
                'notification_digest:' || v_id, v_id, clock_timestamp());
        INSERT INTO institution.notification_digest
          (notification_id, institution_id, recipient_id, frequency, period_day, period_start,
           rokovi, komentari, predaje, poruke, mentorstvo, ustanova, sustav)
        VALUES (v_id, actor.institution_id, actor.user_id, p_frequency, v_start::date,
                v_start AT TIME ZONE p_time_zone, c.rokovi, c.komentari, c.predaje, c.poruke,
                c.mentorstvo, c.ustanova, c.sustav);
      END IF;
    END IF;
  END IF;

  RETURN QUERY
  SELECT n.id, n.kind, d.frequency, d.period_start, d.rokovi, d.komentari, d.predaje, d.poruke,
         d.mentorstvo, d.ustanova, d.sustav, n.created_at, n.read_at
    FROM institution.notification n
    JOIN institution.notification_digest d ON d.notification_id = n.id
   WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
     AND n.kind = 'notification_digest'
     AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
   ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_notification_digests(uuid, text, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_notification_digests(uuid, text, integer, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Forward only, as 20261223770000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'POST-SRV-SAZETAK (notification_digest) does not go down; recreate the local database';
END
$$;
