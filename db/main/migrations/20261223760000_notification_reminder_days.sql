-- migrate:up
-- POST-SRV-OBAVIJESTI-KANALI (Ductus#2074; train #1650 review thread r4903691671): the deadline
-- reminder follows the days a person chose in notifications.reminder_offsets (personal setting,
-- server/domain/settings/catalogue.ts). Before this, institution.list_notifications always made
-- one reminder in the last 24 hours, so "off" still reminded and 3 or 7 days never did.
--
--   institution.list_notifications(p_before, p_reminder_seconds, p_reminder_days)
--     the same list and the same generation rules as the two-argument function (READ COMMITTED,
--     the advisory lock, the cooldown, one reminder per call, the student who has not submitted
--     and the teacher of the work), but a deadline qualifies only on the chosen days. For a
--     deadline the reminder is the one of the smallest chosen day whose window holds it, so a
--     deadline 12 hours away gets only the 1-day reminder, and a deadline 5 days away with
--     1, 3 and 7 chosen gets the 7-day one now, the 3-day one later and the 1-day one last.
--     Days outside 1, 3 and 7 are ignored; none (or NULL) makes no reminder. The caller passes
--     its own setting (server/database/notifications reads it with the caller's rights in the
--     same transaction), so the function reads no setting and gains no grant; the days change
--     only the caller's own reminders.
--   institution.list_notifications(p_before, p_reminder_seconds)
--     kept for its callers and tests: the three-argument function with the day 1, which is the
--     rule it had.
--
-- Event key: a 1-day reminder keeps the key it had (kind, assignment, effective deadline), so a
-- reminder made before this migration still counts; the 3-day and 7-day reminders add ':3' or
-- ':7', so each chosen day reminds once per effective deadline (an extension still qualifies
-- again). notification_check allows exactly that suffix for deadline_reminder; every other kind
-- is unchanged.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_check CHECK (
    left(event_key, length(kind) + 1) = kind || ':'
    AND substring(event_key FROM length(kind) + 2 FOR 36) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND CASE kind
      WHEN 'assignment_version' THEN substring(event_key FROM length(kind) + 38) ~ '^:[1-9][0-9]{0,9}$'
      WHEN 'deadline_reminder' THEN substring(event_key FROM length(kind) + 38) ~ '^:[0-9]{20}(:[37])?$'
      ELSE length(event_key) = length(kind) + 37
    END
  ) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_check;

CREATE FUNCTION institution.list_notifications(p_before uuid, p_reminder_seconds integer, p_reminder_days integer[])
RETURNS TABLE (id uuid, kind text, target_id uuid, created_at timestamptz, read_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
  reminder_at timestamptz;
  v_days integer[] := ARRAY(SELECT DISTINCT d FROM unnest(coalesce(p_reminder_days, '{}'::integer[])) d
                          WHERE d IN (1, 3, 7) ORDER BY d);
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  -- The API runs at READ COMMITTED. Skip generation under contention or when a
  -- different isolation level could hold a snapshot older than the lock.
  ELSIF cardinality(v_days) > 0
    AND current_setting('transaction_isolation') = 'read committed'
    AND pg_try_advisory_xact_lock(hashtextextended('institution.deadline_reminder:' || actor.user_id, 0)) THEN
    reminder_at := clock_timestamp();
    IF NOT EXISTS (
      SELECT 1 FROM institution.notification n
      WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
        AND n.kind = 'deadline_reminder'
        AND n.created_at > reminder_at - make_interval(secs => greatest(300, p_reminder_seconds))
    ) THEN
      WITH eligible AS MATERIALIZED (
        SELECT a.id, r.role, institution.effective_due_at(a.id,
          CASE WHEN r.role = 'student' THEN actor.user_id END) AS due_at
        FROM institution.assignment a
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
        CROSS JOIN LATERAL (SELECT institution.work_relation(actor.user_id, a.id) AS role) r
        WHERE a.institution_id = actor.institution_id AND v.opens_at <= reminder_at
          AND r.role IN ('student', 'teacher')
      ), due AS (
        -- The smallest chosen day whose window holds the deadline.
        SELECT e.id, e.due_at,
          (SELECT min(d) FROM unnest(v_days) d WHERE e.due_at <= reminder_at + make_interval(days => d)) AS day
        FROM eligible e
        WHERE e.due_at > reminder_at
          AND (e.role = 'teacher' OR NOT app.work_submission_requested(e.id, actor.user_id))
      ), candidates AS (
        SELECT u.id, u.due_at, 'deadline_reminder:' || u.id || ':' ||
          to_char(u.due_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') ||
          CASE WHEN u.day = 1 THEN '' ELSE ':' || u.day END AS event_key
        FROM due u
        WHERE u.day IS NOT NULL
      )
      INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
      SELECT actor.institution_id, actor.user_id, 'deadline_reminder', c.event_key, c.id, clock_timestamp()
      FROM candidates c
      WHERE NOT EXISTS (SELECT 1 FROM institution.notification n
        WHERE n.recipient_id = actor.user_id AND n.event_key = c.event_key)
      ORDER BY c.due_at, c.id LIMIT 1
      ON CONFLICT (recipient_id, event_key) DO NOTHING;
    END IF;
  END IF;

  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, n.created_at, n.read_at FROM institution.notification n
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_notifications(uuid, integer, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_notifications(uuid, integer, integer[]) TO ductus_app;

-- The two-argument function keeps its rule (the day 1) and its grant.
CREATE OR REPLACE FUNCTION institution.list_notifications(p_before uuid, p_reminder_seconds integer)
RETURNS TABLE (id uuid, kind text, target_id uuid, created_at timestamptz, read_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT * FROM institution.list_notifications(p_before, p_reminder_seconds, ARRAY[1])
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- The 3-day and 7-day reminders go (they are made again on reading); the two-argument function
-- gets back its own body from 20261129100000 and the event key its earlier check.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.list_notifications(p_before uuid, p_reminder_seconds integer)
RETURNS TABLE (id uuid, kind text, target_id uuid, created_at timestamptz, read_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
  reminder_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  ELSIF current_setting('transaction_isolation') = 'read committed'
    AND pg_try_advisory_xact_lock(hashtextextended('institution.deadline_reminder:' || actor.user_id, 0)) THEN
    reminder_at := clock_timestamp();
    IF NOT EXISTS (
      SELECT 1 FROM institution.notification n
      WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
        AND n.kind = 'deadline_reminder'
        AND n.created_at > reminder_at - make_interval(secs => greatest(300, p_reminder_seconds))
    ) THEN
      WITH eligible AS MATERIALIZED (
        SELECT a.id, r.role, institution.effective_due_at(a.id,
          CASE WHEN r.role = 'student' THEN actor.user_id END) AS due_at
        FROM institution.assignment a
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
        CROSS JOIN LATERAL (SELECT institution.work_relation(actor.user_id, a.id) AS role) r
        WHERE a.institution_id = actor.institution_id AND v.opens_at <= reminder_at
          AND r.role IN ('student', 'teacher')
      ), candidates AS (
        SELECT e.id, e.due_at, 'deadline_reminder:' || e.id || ':' ||
          to_char(e.due_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') AS event_key
        FROM eligible e
        WHERE e.due_at > reminder_at AND e.due_at <= reminder_at + interval '24 hours'
          AND (e.role = 'teacher' OR NOT app.work_submission_requested(e.id, actor.user_id))
      )
      INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
      SELECT actor.institution_id, actor.user_id, 'deadline_reminder', c.event_key, c.id, clock_timestamp()
      FROM candidates c
      WHERE NOT EXISTS (SELECT 1 FROM institution.notification n
        WHERE n.recipient_id = actor.user_id AND n.event_key = c.event_key)
      ORDER BY c.due_at, c.id LIMIT 1
      ON CONFLICT (recipient_id, event_key) DO NOTHING;
    END IF;
  END IF;

  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, n.created_at, n.read_at FROM institution.notification n
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
DROP FUNCTION institution.list_notifications(uuid, integer, integer[]);
DELETE FROM institution.notification WHERE kind = 'deadline_reminder' AND event_key ~ ':[37]$';
ALTER TABLE institution.notification DROP CONSTRAINT notification_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_check CHECK (
    left(event_key, length(kind) + 1) = kind || ':'
    AND substring(event_key FROM length(kind) + 2 FOR 36) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND CASE kind
      WHEN 'assignment_version' THEN substring(event_key FROM length(kind) + 38) ~ '^:[1-9][0-9]{0,9}$'
      WHEN 'deadline_reminder' THEN substring(event_key FROM length(kind) + 38) ~ '^:[0-9]{20}$'
      ELSE length(event_key) = length(kind) + 37
    END
  );
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
