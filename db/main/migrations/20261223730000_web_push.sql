-- migrate:up
-- SRV-PUSH (Graditelj, Ductus#2071 c.7627669847): Web Push of three kinds of notification, a
-- revision (dorada), a deadline (rok) and a mentor's comment, with the push settings of each
-- account. Off behind the switch PUSH_ENABLED in server/domain/push until the owner turns it on
-- with the VAPID keys in the environment (secrets stay with the owner, CLAUDE.md §6); while off,
-- the web routes refuse a subscription, so no row of push_subscription exists and nothing is sent.
-- Mobile push (FCM, APNs) is a later step.
--
--   institution.push_subscription   a browser's subscription: the push service URL (endpoint)
--                                   and its two public keys (p256dh, auth). The endpoint is on
--                                   the closed list of push services (the worker posts to it),
--                                   one row per endpoint, at most 10 per account.
--   institution.push_preference     the account's three switches; no row is all three on.
--   institution.push_delivery       the queue: one row per subscription and notification. It
--                                   names the notification and the category only: no text, no
--                                   name, no work. The payload the worker encrypts is the same.
--
-- A delivery is queued by a trigger on institution.notification, in the transaction of the
-- notification (a returned work, a sent revision, a published teacher comment), for each of the
-- recipient's subscriptions whose category is on and whose kind the recipient has not muted in
-- the application (institution.notification_muted_kinds). A failure to queue never rolls the
-- notification or its event back: it is a warning. The deadline reminder is made when its list
-- is read (20261129100000); the worker makes it the same way, with the same event key, for an
-- account that has a subscription and the deadline switch on, so the inbox gets no second row.
--
-- Web (ductus_app), the caller only from the session (C-23: an account reaches only its own):
--   institution.subscribe_push           adds or renews the caller's subscription
--   institution.unsubscribe_push         drops the caller's subscription of an endpoint
--   institution.push_preferences         the caller's three switches
--   institution.set_push_preferences     replaces them; a switch turned off drops its queue
-- Worker (ductus_worker), no actor:
--   app.worker_push_deadline_reminders   the due deadline reminders of subscribed accounts
--   app.worker_claim_push_deliveries     expires, purges and claims the next due deliveries
--   app.worker_record_push_delivery      sent, retry, failed, or gone (the subscription is dropped)
--
-- ZD401 not authenticated, ZD422 invalid input; no table has a privilege or policy for a role
-- other than its owner.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The push services the worker may post to (server/domain/push PUSH_SERVICE_HOSTS and
-- PUSH_SERVICE_HOST_SUFFIXES): an https URL, no user, no port, a lower-case host on the list.
CREATE FUNCTION institution.push_endpoint_ok(p_endpoint text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_endpoint IS NOT NULL AND length(p_endpoint) <= 2048
     AND p_endpoint ~ ('^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com'
                       '|web\.push\.apple\.com'
                       '|[a-z0-9-]+(\.[a-z0-9-]+)*\.(notify\.windows\.com|push\.apple\.com))'
                       '/[\x21-\x7e]*$')
$$;
REVOKE ALL ON FUNCTION institution.push_endpoint_ok(text) FROM PUBLIC;

CREATE FUNCTION institution.push_category(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_kind
    WHEN 'returned_for_revision' THEN 'revision'
    WHEN 'revision_sent' THEN 'revision'
    WHEN 'deadline_reminder' THEN 'deadline'
    WHEN 'comment_posted' THEN 'mentor_comment'
  END
$$;
REVOKE ALL ON FUNCTION institution.push_category(text) FROM PUBLIC;

CREATE TABLE institution.push_subscription (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  endpoint text NOT NULL UNIQUE CHECK (institution.push_endpoint_ok(endpoint)),
  -- base64url without padding: a 65-byte P-256 point and a 16-byte secret.
  p256dh text NOT NULL CHECK (p256dh ~ '^B[A-Za-z0-9_-]{86}$'),
  auth text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{21}[AQgw]$'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX push_subscription_user_idx ON institution.push_subscription (user_id, created_at, id);
CREATE INDEX push_subscription_institution_idx ON institution.push_subscription (institution_id, user_id);

CREATE TABLE institution.push_preference (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  revision boolean NOT NULL,
  deadline boolean NOT NULL,
  mentor_comment boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX push_preference_institution_idx ON institution.push_preference (institution_id, user_id);

-- Nothing cascades (033): a subscription's queue is deleted before the subscription. The
-- notification is named by its id only, as the trigger gives it: institution.notification has
-- no key of id and institution to pair with, and a delivery outlives nothing of it but a day.
CREATE TABLE institution.push_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('revision', 'deadline', 'mentor_comment')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  finished_at timestamptz,
  outcome text CHECK (outcome IN ('sent', 'failed', 'expired')),
  CHECK ((finished_at IS NULL) = (outcome IS NULL)),
  UNIQUE (subscription_id, notification_id),
  FOREIGN KEY (subscription_id, institution_id)
    REFERENCES institution.push_subscription (id, institution_id)
);
CREATE INDEX push_delivery_due_idx ON institution.push_delivery (next_attempt_at, id)
  WHERE finished_at IS NULL;
CREATE INDEX push_delivery_finished_idx ON institution.push_delivery (finished_at)
  WHERE finished_at IS NOT NULL;
CREATE INDEX push_delivery_notification_idx ON institution.push_delivery (notification_id);
CREATE INDEX push_delivery_subscription_idx ON institution.push_delivery (subscription_id, institution_id);

ALTER TABLE institution.push_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.push_subscription FORCE ROW LEVEL SECURITY;
CREATE POLICY push_subscription_owner ON institution.push_subscription TO ductus_identity
  USING (true) WITH CHECK (true);
ALTER TABLE institution.push_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.push_preference FORCE ROW LEVEL SECURITY;
CREATE POLICY push_preference_owner ON institution.push_preference TO ductus_identity
  USING (true) WITH CHECK (true);
ALTER TABLE institution.push_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.push_delivery FORCE ROW LEVEL SECURITY;
CREATE POLICY push_delivery_owner ON institution.push_delivery TO ductus_identity
  USING (true) WITH CHECK (true);

-- Deletes subscriptions with their queue first (nothing cascades); how many subscriptions.
CREATE FUNCTION institution.drop_push_subscriptions(p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM institution.push_delivery d WHERE d.subscription_id = ANY (p_ids);
  DELETE FROM institution.push_subscription s WHERE s.id = ANY (p_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;
REVOKE ALL ON FUNCTION institution.drop_push_subscriptions(uuid[]) FROM PUBLIC;

-- Is the category on for the account (no row: all on)?
CREATE FUNCTION institution.push_category_on(p_user uuid, p_category text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT CASE p_category
             WHEN 'revision' THEN p.revision
             WHEN 'deadline' THEN p.deadline
             WHEN 'mentor_comment' THEN p.mentor_comment
           END
      FROM institution.push_preference p WHERE p.user_id = p_user), p_category IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION institution.push_category_on(uuid, text) FROM PUBLIC;

-- Has the account muted the kind in the application?
CREATE FUNCTION institution.push_kind_muted(p_user uuid, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.notification_muted_kinds m
                  WHERE m.user_id = p_user AND p_kind = ANY (m.kinds))
$$;
REVOKE ALL ON FUNCTION institution.push_kind_muted(uuid, text) FROM PUBLIC;

CREATE FUNCTION institution.enqueue_push_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_category text := institution.push_category(NEW.kind);
BEGIN
  IF v_category IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    INSERT INTO institution.push_delivery (institution_id, subscription_id, notification_id, category)
    SELECT s.institution_id, s.id, NEW.id, v_category
      FROM institution.push_subscription s
     WHERE s.user_id = NEW.recipient_id AND s.institution_id = NEW.institution_id
       AND institution.push_category_on(s.user_id, v_category)
       AND NOT institution.push_kind_muted(s.user_id, NEW.kind)
    ON CONFLICT (subscription_id, notification_id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- The notification and its event stand; the push is only a copy of it.
    RAISE WARNING 'push delivery not queued';
  END;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION institution.enqueue_push_delivery() FROM PUBLIC;
CREATE TRIGGER notification_push_enqueue AFTER INSERT ON institution.notification
  FOR EACH ROW EXECUTE FUNCTION institution.enqueue_push_delivery();

-- The caller's subscription of a browser. The browser owns its endpoint: a row of the endpoint
-- for another account, or with other keys, is replaced with its queue, so nothing queued for
-- one account goes to another's browser. Beyond 10 subscriptions the oldest go.
CREATE FUNCTION institution.subscribe_push(p_endpoint text, p_p256dh text, p_auth text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.push_endpoint_ok(p_endpoint)
     OR p_p256dh IS NULL OR p_p256dh !~ '^B[A-Za-z0-9_-]{86}$'
     OR p_auth IS NULL OR p_auth !~ '^[A-Za-z0-9_-]{21}[AQgw]$' THEN
    RAISE EXCEPTION 'invalid push subscription' USING ERRCODE = 'ZD422';
  END IF;
  -- The account first, then the endpoint (always in this order): the trim to 10 below counts
  -- the account's rows with no other subscription of the account in flight.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('institution.push_subscription_account:' || v_actor.user_id, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.push_subscription:' || p_endpoint, 0));
  PERFORM institution.drop_push_subscriptions(ARRAY(
    SELECT s.id FROM institution.push_subscription s
     WHERE s.endpoint = p_endpoint
       AND (s.user_id <> v_actor.user_id OR s.institution_id <> v_actor.institution_id
            OR s.p256dh <> p_p256dh OR s.auth <> p_auth)));
  INSERT INTO institution.push_subscription (institution_id, user_id, endpoint, p256dh, auth)
  VALUES (v_actor.institution_id, v_actor.user_id, p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO NOTHING;
  PERFORM institution.drop_push_subscriptions(ARRAY(
    SELECT s.id FROM institution.push_subscription s
     WHERE s.user_id = v_actor.user_id
     ORDER BY s.created_at DESC, s.id DESC OFFSET 10));
END
$$;
REVOKE ALL ON FUNCTION institution.subscribe_push(text, text, text) FROM PUBLIC;

-- Drops the caller's own subscription of the endpoint; another's or an unknown one is false.
CREATE FUNCTION institution.unsubscribe_push(p_endpoint text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_endpoint IS NULL OR length(p_endpoint) > 2048 THEN
    RAISE EXCEPTION 'invalid push endpoint' USING ERRCODE = 'ZD422';
  END IF;
  RETURN institution.drop_push_subscriptions(ARRAY(
    SELECT s.id FROM institution.push_subscription s
     WHERE s.endpoint = p_endpoint AND s.user_id = v_actor.user_id
       AND s.institution_id = v_actor.institution_id)) > 0;
END
$$;
REVOKE ALL ON FUNCTION institution.unsubscribe_push(text) FROM PUBLIC;

CREATE FUNCTION institution.push_preferences()
RETURNS TABLE (revision boolean, deadline boolean, mentor_comment boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  SELECT institution.push_category_on(v_actor.user_id, 'revision'),
         institution.push_category_on(v_actor.user_id, 'deadline'),
         institution.push_category_on(v_actor.user_id, 'mentor_comment');
END
$$;
REVOKE ALL ON FUNCTION institution.push_preferences() FROM PUBLIC;

CREATE FUNCTION institution.set_push_preferences(p_revision boolean, p_deadline boolean,
                                                 p_mentor_comment boolean)
RETURNS TABLE (revision boolean, deadline boolean, mentor_comment boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_revision IS NULL OR p_deadline IS NULL OR p_mentor_comment IS NULL THEN
    RAISE EXCEPTION 'invalid push preferences' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.push_preference AS p
    (user_id, institution_id, revision, deadline, mentor_comment)
  VALUES (v_actor.user_id, v_actor.institution_id, p_revision, p_deadline, p_mentor_comment)
  ON CONFLICT (user_id) DO UPDATE
    SET revision = excluded.revision, deadline = excluded.deadline,
        mentor_comment = excluded.mentor_comment, updated_at = statement_timestamp();
  -- A switch turned off: what it queued is not sent any more.
  DELETE FROM institution.push_delivery d
   USING institution.push_subscription s
   WHERE d.subscription_id = s.id AND s.user_id = v_actor.user_id AND d.finished_at IS NULL
     AND NOT institution.push_category_on(v_actor.user_id, d.category);
  RETURN QUERY SELECT p_revision, p_deadline, p_mentor_comment;
END
$$;
REVOKE ALL ON FUNCTION institution.set_push_preferences(boolean, boolean, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  institution.subscribe_push(text, text, text),
  institution.unsubscribe_push(text),
  institution.push_preferences(),
  institution.set_push_preferences(boolean, boolean, boolean)
TO ductus_app;

-- The deadline reminders of accounts with a subscription and the deadline switch on, made as
-- institution.list_notifications makes them for the reader (20261129100000): the same rule
-- (the next due date within 24 hours, an open assignment the account studies or teaches, a
-- student who has not submitted), the same event key, at most one per account per call, none
-- while one is younger than 5 minutes, and only when the account's reminder lock is free (a
-- parallel read makes them). The trigger above queues the push. Returns how many were made.
CREATE FUNCTION app.worker_push_deadline_reminders()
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
REVOKE ALL ON FUNCTION app.worker_push_deadline_reminders() FROM PUBLIC;

-- The worker's next due deliveries, at most p_limit (1 to 100). First a delivery older than
-- 24 hours is expired (a late push says nothing the inbox does not), and so is one that is no
-- longer wanted: its category switched off or its kind muted in the application since it was
-- queued, or its notification gone. A delivery under an active lease is never expired: another
-- worker may be sending it right now, and its answer must still be recorded (a sent push stays
-- sent, a gone subscription is still dropped). A finished one older than 7 days is purged. Each claimed
-- row counts an attempt and is leased: until next_attempt_at no other pass takes it, so a
-- worker that dies sends it again later, at most five times. The worker claims one at a time,
-- right before it sends, so what it sends is what is wanted now.
CREATE FUNCTION app.worker_claim_push_deliveries(p_limit integer)
RETURNS TABLE (delivery_id uuid, endpoint text, p256dh text, auth text, category text,
               notification_id uuid, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE institution.push_delivery d SET finished_at = v_now, outcome = 'expired'
   WHERE d.finished_at IS NULL AND d.next_attempt_at <= v_now
     AND (d.created_at <= v_now - interval '24 hours' OR d.attempts >= 5);
  UPDATE institution.push_delivery d SET finished_at = v_now, outcome = 'expired'
    FROM institution.push_subscription s
   WHERE d.finished_at IS NULL AND d.next_attempt_at <= v_now AND s.id = d.subscription_id
     AND (NOT institution.push_category_on(s.user_id, d.category)
          OR NOT EXISTS (SELECT 1 FROM institution.notification n
                          WHERE n.id = d.notification_id AND n.recipient_id = s.user_id
                            AND NOT institution.push_kind_muted(s.user_id, n.kind)));
  DELETE FROM institution.push_delivery d
   WHERE d.finished_at IS NOT NULL AND d.finished_at <= v_now - interval '7 days';
  RETURN QUERY
  WITH due AS (
    SELECT d.id FROM institution.push_delivery d
     WHERE d.finished_at IS NULL AND d.next_attempt_at <= v_now
     ORDER BY d.next_attempt_at, d.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE institution.push_delivery d
       SET attempts = d.attempts + 1, next_attempt_at = v_now + interval '5 minutes'
      FROM due WHERE d.id = due.id
    RETURNING d.id, d.subscription_id, d.category, d.notification_id, d.attempts
  )
  SELECT c.id, s.endpoint, s.p256dh, s.auth, c.category, c.notification_id, c.attempts
    FROM claimed c JOIN institution.push_subscription s ON s.id = c.subscription_id
   ORDER BY c.id;
END
$$;
REVOKE ALL ON FUNCTION app.worker_claim_push_deliveries(integer) FROM PUBLIC;

-- What the push service answered: sent, failed (finished), retry (again after 1, 2, 4, 8
-- minutes; the fifth attempt is the last) or gone (the subscription is no more: it is dropped
-- with its queue). A delivery already finished or unknown is false.
CREATE FUNCTION app.worker_record_push_delivery(p_delivery uuid, p_outcome text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row institution.push_delivery%ROWTYPE;
BEGIN
  IF p_delivery IS NULL OR p_outcome IS NULL
     OR p_outcome NOT IN ('sent', 'failed', 'retry', 'gone') THEN
    RAISE EXCEPTION 'invalid push outcome' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_row FROM institution.push_delivery d
   WHERE d.id = p_delivery AND d.finished_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_outcome = 'gone' THEN
    PERFORM institution.drop_push_subscriptions(ARRAY[v_row.subscription_id]);
  ELSIF p_outcome = 'retry' AND v_row.attempts < 5 THEN
    UPDATE institution.push_delivery d
       SET next_attempt_at = clock_timestamp() + make_interval(mins => power(2, v_row.attempts - 1)::integer)
     WHERE d.id = p_delivery;
  ELSE
    UPDATE institution.push_delivery d
       SET finished_at = clock_timestamp(),
           outcome = CASE p_outcome WHEN 'sent' THEN 'sent' ELSE 'failed' END
     WHERE d.id = p_delivery;
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.worker_record_push_delivery(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.worker_push_deadline_reminders(),
  app.worker_claim_push_deliveries(integer),
  app.worker_record_push_delivery(uuid, text)
TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_record_push_delivery(uuid, text);
DROP FUNCTION app.worker_claim_push_deliveries(integer);
DROP FUNCTION app.worker_push_deadline_reminders();
DROP FUNCTION institution.set_push_preferences(boolean, boolean, boolean);
DROP FUNCTION institution.push_preferences();
DROP FUNCTION institution.unsubscribe_push(text);
DROP FUNCTION institution.subscribe_push(text, text, text);
DROP TRIGGER notification_push_enqueue ON institution.notification;
DROP FUNCTION institution.enqueue_push_delivery();
DROP FUNCTION institution.push_kind_muted(uuid, text);
DROP FUNCTION institution.push_category_on(uuid, text);
DROP FUNCTION institution.drop_push_subscriptions(uuid[]);
DROP TABLE institution.push_delivery;
DROP TABLE institution.push_preference;
DROP TABLE institution.push_subscription;
DROP FUNCTION institution.push_category(text);
DROP FUNCTION institution.push_endpoint_ok(text);
SET LOCAL ROLE ductus_migrator;
