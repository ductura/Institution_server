-- migrate:up
-- POST-SRV-PODSJETNIK-OFFSETS (Ductus#2074; train #1650, review thread r4903567366): the second
-- generator of deadline reminders follows notifications.reminder_offsets too. The reader's own
-- list, institution.list_notifications, takes the person's days since 20261223760000 (#1647), but
-- the push worker's app.worker_push_deadline_reminders (20261223730000) still made one reminder
-- in a fixed window of 24 hours for every subscribed account: a person who chose "off" was still
-- reminded (in the inbox and by push), and a person who chose 3 or 7 days was reminded only on
-- the last day.
--
--   app.worker_push_deadline_reminders()
--     the same accounts (a subscription, the deadline switch on, the kind not muted), the same
--     lock, the same cooldown of 5 minutes and at most one reminder per account per call, but a
--     deadline qualifies only on the account's chosen days, by the rule of the three-argument
--     list_notifications: the reminder is the one of the smallest chosen day whose window holds
--     the deadline, with the same event key (':3' or ':7' after the 1-day key), so the worker and
--     the reader never make a second row for the same deadline and day.
--
-- The days are read from the account's own personal row of notifications.reminder_offsets, as
-- server/domain/settings/reminders.ts reads the value (reminderDays): off none, 1, 3, 7, 1_3,
-- 1_3_7; a value outside that list, or not a JSON string, none. No row is the catalogue's default
-- 1_3 (server/domain/settings/catalogue.ts). The key has the personal level alone, so no higher
-- level bounds it. Each account's days are its own row: another person's setting never reaches it.
--
-- Rights: none change. The function keeps its owner (ductus_identity, the owner of settings.value
-- with its value_owner policy), SECURITY DEFINER, the empty search_path and EXECUTE for
-- ductus_worker alone (CREATE OR REPLACE keeps the ACL). 131-settings-levels.sql names it among
-- the definer functions that may read settings.value, as it names the others.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.worker_push_deadline_reminders()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user record;
  v_days integer[];
  v_at timestamptz;
  v_made integer := 0;
  v_rows integer;
BEGIN
  FOR v_user IN
    SELECT u.user_id, u.institution_id, coalesce((
      -- The account's own row; none is the catalogue's default 1_3.
      SELECT CASE WHEN pg_catalog.jsonb_typeof(sv.value) = 'string' THEN
               CASE sv.value #>> '{}'
                 WHEN '1' THEN '{1}'::integer[] WHEN '3' THEN '{3}'::integer[]
                 WHEN '7' THEN '{7}'::integer[] WHEN '1_3' THEN '{1,3}'::integer[]
                 WHEN '1_3_7' THEN '{1,3,7}'::integer[]
                 ELSE '{}'::integer[] END  -- off, or a value outside the list
             ELSE '{}'::integer[] END
        FROM settings.value sv
       WHERE sv.level = 'personal' AND sv.user_id = u.user_id AND sv.institution_id = u.institution_id
         AND sv.key = 'notifications.reminder_offsets'), '{1,3}'::integer[]) AS days
      FROM (SELECT DISTINCT s.user_id, s.institution_id FROM institution.push_subscription s
             WHERE institution.push_category_on(s.user_id, 'deadline')
               AND NOT institution.push_kind_muted(s.user_id, 'deadline_reminder')) u
     ORDER BY u.user_id
  LOOP
    v_days := v_user.days;
    CONTINUE WHEN cardinality(v_days) = 0;
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('institution.deadline_reminder:' || v_user.user_id, 0));
    v_at := clock_timestamp();
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM institution.notification n
       WHERE n.recipient_id = v_user.user_id AND n.institution_id = v_user.institution_id
         AND n.kind = 'deadline_reminder' AND n.created_at > v_at - interval '5 minutes');
    WITH eligible AS MATERIALIZED (
      SELECT a.id, r.role, institution.effective_due_at(a.id,
        CASE WHEN r.role = 'student' THEN v_user.user_id END) AS due_at
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
      CROSS JOIN LATERAL (SELECT institution.work_relation(v_user.user_id, a.id) AS role) r
      WHERE a.institution_id = v_user.institution_id AND v.opens_at <= v_at
        AND r.role IN ('student', 'teacher')
    ), due AS (
      -- The smallest chosen day whose window holds the deadline (as list_notifications).
      SELECT e.id, e.due_at,
        (SELECT min(d) FROM unnest(v_days) d WHERE e.due_at <= v_at + make_interval(days => d)) AS day
      FROM eligible e
      WHERE e.due_at > v_at
        AND (e.role = 'teacher' OR NOT app.work_submission_requested(e.id, v_user.user_id))
    ), candidates AS (
      SELECT u.id, u.due_at, 'deadline_reminder:' || u.id || ':' ||
        to_char(u.due_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') ||
        CASE WHEN u.day = 1 THEN '' ELSE ':' || u.day END AS event_key
      FROM due u
      WHERE u.day IS NOT NULL
    )
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
    SELECT v_user.institution_id, v_user.user_id, 'deadline_reminder', c.event_key, c.id, clock_timestamp()
    FROM candidates c
    WHERE NOT EXISTS (SELECT 1 FROM institution.notification n
      WHERE n.recipient_id = v_user.user_id AND n.event_key = c.event_key)
    ORDER BY c.due_at, c.id LIMIT 1
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_made := v_made + v_rows;
  END LOOP;
  RETURN v_made;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- The worker gets back its body from 20261223730000 (the next due date within 24 hours, every
-- subscribed account). Reminders it made on 3 or 7 days stay: 20261223760000 allows their keys.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.worker_push_deadline_reminders()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user record;
  v_at timestamptz;
  v_made integer := 0;
  v_rows integer;
BEGIN
  FOR v_user IN
    SELECT DISTINCT s.user_id, s.institution_id FROM institution.push_subscription s
     WHERE institution.push_category_on(s.user_id, 'deadline')
       AND NOT institution.push_kind_muted(s.user_id, 'deadline_reminder')
     ORDER BY s.user_id
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('institution.deadline_reminder:' || v_user.user_id, 0));
    v_at := clock_timestamp();
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM institution.notification n
       WHERE n.recipient_id = v_user.user_id AND n.institution_id = v_user.institution_id
         AND n.kind = 'deadline_reminder' AND n.created_at > v_at - interval '5 minutes');
    WITH eligible AS MATERIALIZED (
      SELECT a.id, r.role, institution.effective_due_at(a.id,
        CASE WHEN r.role = 'student' THEN v_user.user_id END) AS due_at
      FROM institution.assignment a
      JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
      CROSS JOIN LATERAL (SELECT institution.work_relation(v_user.user_id, a.id) AS role) r
      WHERE a.institution_id = v_user.institution_id AND v.opens_at <= v_at
        AND r.role IN ('student', 'teacher')
    ), candidates AS (
      SELECT e.id, e.due_at, 'deadline_reminder:' || e.id || ':' ||
        to_char(e.due_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') AS event_key
      FROM eligible e
      WHERE e.due_at > v_at AND e.due_at <= v_at + interval '24 hours'
        AND (e.role = 'teacher' OR NOT app.work_submission_requested(e.id, v_user.user_id))
    )
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
    SELECT v_user.institution_id, v_user.user_id, 'deadline_reminder', c.event_key, c.id, clock_timestamp()
    FROM candidates c
    WHERE NOT EXISTS (SELECT 1 FROM institution.notification n
      WHERE n.recipient_id = v_user.user_id AND n.event_key = c.event_key)
    ORDER BY c.due_at, c.id LIMIT 1
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_made := v_made + v_rows;
  END LOOP;
  RETURN v_made;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
