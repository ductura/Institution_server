-- SRV-PUSH (Ductus#2071 c.7627669847): Web Push of a revision, a deadline and a mentor's comment
-- (20261223730000). Behaviour of the subscriptions (closed list of push services, keys, one row per
-- endpoint, the browser owns its endpoint, ten newest), of the three switches, of the queue made by
-- the trigger on institution.notification, and of the worker (deadline reminders, claim with lease,
-- outcomes, expiry, purge). The cells per actor and role are in 030-institution-access-matrix.sql.
-- Every person, endpoint and key below is invented (fixtures/institution.inc: Ana and Dora study in
-- K1 of fak-a, Vesna teaches K1, Boris belongs to no course, Tomo and Lea are of fak-b).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- The web process: p_actor subscribes; the answer is 'ok' or the SQLSTATE.
CREATE FUNCTION pg_temp.sub(p_actor text, p_endpoint text, p_p256dh text DEFAULT 'B' || repeat('A', 86),
                            p_auth text DEFAULT repeat('A', 22)) RETURNS text
LANGUAGE sql AS $$
  SELECT split_part(pg_temp.ask(p_actor, format('SELECT ''ok'' FROM institution.subscribe_push(%L, %L, %L)',
    p_endpoint, p_p256dh, p_auth)), ':', 1)
$$;
-- The worker: no actor.
CREATE FUNCTION pg_temp.w(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
-- A notification of p_recipient, made as the owner; returns its id.
CREATE FUNCTION pg_temp.note(p_recipient text, p_kind text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  v_target uuid := gen_random_uuid();
  v_id uuid;
BEGIN
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT u.institution_id, u.id, p_kind,
         p_kind || ':' || v_target || CASE p_kind WHEN 'assignment_version' THEN ':1'
                                                  WHEN 'deadline_reminder' THEN ':20261214100000000000' ELSE '' END,
         v_target
    FROM person u WHERE u.name = p_recipient
  RETURNING id INTO v_id;
  RETURN v_id;
END
$f$;
CREATE FUNCTION pg_temp.dels(p_notification uuid) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text || coalesce(' ' || min(category), '') FROM institution.push_delivery WHERE notification_id = p_notification
$$;
CREATE FUNCTION pg_temp.subs(p_user text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM institution.push_subscription WHERE user_id = pg_temp.id(p_user)
$$;

-- 1. Catalogue (the grants and the matrix cells are in 030).
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('institution.subscribe_push(text,text,text)'::regprocedure,
                      'institution.unsubscribe_push(text)'::regprocedure,
                      'institution.push_preferences()'::regprocedure,
                      'institution.set_push_preferences(boolean,boolean,boolean)'::regprocedure,
                      'institution.enqueue_push_delivery()'::regprocedure,
                      'app.worker_push_deadline_reminders()'::regprocedure,
                      'app.worker_claim_push_deliveries(integer)'::regprocedure,
                      'app.worker_record_push_delivery(uuid,text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the RPCs and the trigger function are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE')
    AND NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schemas');
SELECT is(institution.push_category(c.kind), c.category, format('the category of %s is %s', c.kind, coalesce(c.category, 'none')))
FROM (VALUES ('comment_posted', 'mentor_comment'), ('returned_for_revision', 'revision'), ('revision_sent', 'revision'),
             ('deadline_reminder', 'deadline'), ('assignment_version', NULL), ('submission_recorded', NULL)) AS c (kind, category);

-- 2. Which subscriptions are refused (ZD422) and which are taken.
SELECT is(pg_temp.sub('ana', c.endpoint), 'ZD422', 'refused endpoint: ' || left(coalesce(c.endpoint, 'NULL'), 70))
FROM (VALUES
  ('http://fcm.googleapis.com/fcm/send/demo-ana-1'),
  ('https://evil.invalid/x'),
  ('https://fcm.googleapis.com.evil.invalid/x'),
  ('https://evil.invalid/https://fcm.googleapis.com/x'),
  ('https://user@fcm.googleapis.com/fcm/send/demo-ana-1'),
  ('https://user:secret@fcm.googleapis.com/fcm/send/demo-ana-1'),
  ('https://fcm.googleapis.com:443/fcm/send/demo-ana-1'),
  ('https://FCM.googleapis.com/fcm/send/demo-ana-1'),
  ('https://fcm.googleapis.com'),
  ('https://fcm.googleapis.com/fcm/send/demo ana'),
  ('https://notify.windows.com/w/demo'),
  ('https://fcm.googleapis.com/fcm/send/' || repeat('a', 2100)),
  ('')
) AS c (endpoint);
SELECT is(pg_temp.ask('ana', 'SELECT ''ok'' FROM institution.subscribe_push(NULL, ''B'' || repeat(''A'', 86), repeat(''A'', 22))') ~ '^ZD422', true,
  'a NULL endpoint is refused');
SELECT is(pg_temp.sub('ana', 'https://fcm.googleapis.com/fcm/send/demo-ana-1', c.p256dh, c.auth), 'ZD422', 'refused keys: ' || c.what)
FROM (VALUES
  ('wrong first character', 'C' || repeat('A', 86), repeat('A', 22)),
  ('p256dh too short', 'B' || repeat('A', 85), repeat('A', 22)),
  ('p256dh too long', 'B' || repeat('A', 87), repeat('A', 22)),
  ('p256dh with padding', 'B' || repeat('A', 85) || '=', repeat('A', 22)),
  ('p256dh with a plus', 'B' || repeat('A', 85) || '+', repeat('A', 22)),
  ('auth too short', 'B' || repeat('A', 86), repeat('A', 21)),
  ('auth too long', 'B' || repeat('A', 86), repeat('A', 23)),
  ('auth last character not of a 16-byte secret', 'B' || repeat('A', 86), repeat('A', 21) || 'B'),
  ('auth with a slash', 'B' || repeat('A', 86), repeat('A', 20) || '/A')
) AS c (what, p256dh, auth);
SELECT is(pg_temp.ask('ana', 'SELECT ''ok'' FROM institution.subscribe_push(''https://fcm.googleapis.com/fcm/send/demo-ana-1'', NULL, repeat(''A'', 22))') ~ '^ZD422'
       AND pg_temp.ask('ana', 'SELECT ''ok'' FROM institution.subscribe_push(''https://fcm.googleapis.com/fcm/send/demo-ana-1'', ''B'' || repeat(''A'', 86), NULL)') ~ '^ZD422',
  true, 'a NULL key is refused');
SELECT is(pg_temp.subs('ana'), 0, 'no refused subscription left a row');
SELECT is(pg_temp.sub('tomo', c.endpoint), 'ok', 'taken endpoint: ' || c.endpoint)
FROM (VALUES
  ('https://fcm.googleapis.com/fcm/send/demo-tomo-1'),
  ('https://updates.push.services.mozilla.com/wpush/v2/demo-tomo-2'),
  ('https://web.push.apple.com/demo-tomo-3'),
  ('https://db5p.notify.windows.com/w/demo-tomo-4'),
  ('https://abc-1.push.apple.com/3/device/demo-tomo-5')
) AS c (endpoint);
SELECT is(pg_temp.subs('tomo'), 5, 'the five push services are all taken');
DELETE FROM institution.push_subscription WHERE user_id = pg_temp.id('tomo');

-- 3. One row per endpoint; the browser owns its endpoint.
SELECT is(pg_temp.sub('ana', 'https://fcm.googleapis.com/fcm/send/demo-shared-1'), 'ok', 'Ana subscribes an endpoint');
CREATE TEMP TABLE first_row AS
  SELECT id, created_at FROM institution.push_subscription WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/demo-shared-1';
SELECT is(pg_temp.sub('ana', 'https://fcm.googleapis.com/fcm/send/demo-shared-1'), 'ok', 'the same subscription again');
SELECT is((SELECT count(*)::int FROM institution.push_subscription s JOIN first_row f USING (id, created_at)
            WHERE s.endpoint = 'https://fcm.googleapis.com/fcm/send/demo-shared-1' AND s.user_id = pg_temp.id('ana')),
  1, 'the same endpoint with the same keys is idempotent: the same row, untouched');
SELECT is(pg_temp.subs('ana'), 1, 'and Ana still has one subscription');

-- Other keys for the same endpoint replace the row and the queue of the old one.
INSERT INTO ref SELECT 'note_shared', pg_temp.note('ana', 'comment_posted')::text;
SELECT is(pg_temp.dels(pg_temp.id('note_shared')), '1 mentor_comment', 'a comment of the mentor is queued for Ana''s subscription');
SELECT is(pg_temp.sub('ana', 'https://fcm.googleapis.com/fcm/send/demo-shared-1', 'B' || repeat('B', 86), repeat('B', 21) || 'g'), 'ok',
  'the browser renews the endpoint with new keys');
SELECT is((SELECT count(*)::int FROM institution.push_subscription s
            WHERE s.endpoint = 'https://fcm.googleapis.com/fcm/send/demo-shared-1' AND s.p256dh = 'B' || repeat('B', 86)
              AND s.auth = repeat('B', 21) || 'g' AND s.id <> (SELECT id FROM first_row)), 1,
  'the row is replaced: one row, the new keys, a new id');
SELECT is(pg_temp.dels(pg_temp.id('note_shared')), '0', 'and what was queued for the old keys is gone');

INSERT INTO ref SELECT 'note_shared2', pg_temp.note('ana', 'comment_posted')::text;
SELECT is(pg_temp.dels(pg_temp.id('note_shared2')), '1 mentor_comment', 'a comment is queued for the renewed subscription');
SELECT is(pg_temp.sub('dora', 'https://fcm.googleapis.com/fcm/send/demo-shared-1'), 'ok',
  'Dora subscribes the endpoint of the same browser');
SELECT is((SELECT string_agg(u.name, ',') FROM institution.push_subscription s JOIN person u ON u.id = s.user_id
            WHERE s.endpoint = 'https://fcm.googleapis.com/fcm/send/demo-shared-1'), 'dora',
  'the endpoint is Dora''s now: one row, not Ana''s');
SELECT is(pg_temp.subs('ana'), 0, 'Ana has no subscription any more');
SELECT is(pg_temp.dels(pg_temp.id('note_shared2')), '0', 'nothing queued for Ana goes to Dora''s browser');

-- Beyond ten the oldest go.
SELECT is(pg_temp.sub('lea', 'https://fcm.googleapis.com/fcm/send/demo-lea-' || n), 'ok', 'Lea subscribes ' || n)
FROM generate_series(1, 10) n;
UPDATE institution.push_subscription SET created_at = now() - interval '1 hour' + (substring(endpoint FROM '[0-9]+$')::int * interval '1 minute')
 WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.subs('lea'), 10, 'Lea has ten subscriptions');
SELECT is(pg_temp.sub('lea', 'https://fcm.googleapis.com/fcm/send/demo-lea-11'), 'ok', 'an eleventh');
SELECT is(pg_temp.subs('lea'), 10, 'she keeps ten');
SELECT is((SELECT string_agg(substring(endpoint FROM '[0-9]+$'), ',' ORDER BY substring(endpoint FROM '[0-9]+$')::int)
             FROM institution.push_subscription WHERE user_id = pg_temp.id('lea')), '2,3,4,5,6,7,8,9,10,11',
  'the oldest went, the newest ten stay');
SELECT is(pg_temp.sub('petra', 'https://fcm.googleapis.com/fcm/send/demo-lea-11'), 'ok', 'another account takes one of Lea''s endpoints');
SELECT is(pg_temp.subs('lea') || '/' || pg_temp.subs('petra'), '9/1', 'and the limit counts per account');
DELETE FROM institution.push_subscription WHERE user_id IN (pg_temp.id('lea'), pg_temp.id('petra'));

-- Dropping: only one's own endpoint.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.unsubscribe_push('https://fcm.googleapis.com/fcm/send/demo-shared-1')::text $$), 'false',
  'Ana cannot drop the endpoint Dora holds');
SELECT is(pg_temp.subs('dora'), 1, 'it stays');
SELECT is(pg_temp.ask('dora', format('SELECT institution.unsubscribe_push(%L)::text', 'https://fcm.googleapis.com/fcm/send/' || repeat('a', 2049))) ~ '^ZD422', true,
  'an endpoint over 2048 characters is refused');
SELECT is(pg_temp.ask('dora', $$ SELECT institution.unsubscribe_push('https://fcm.googleapis.com/fcm/send/demo-shared-1')::text $$), 'true',
  'Dora drops her own');
SELECT is(pg_temp.subs('dora'), 0, 'it is gone');

-- 4. The switches.
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences() $$),
  'truetruetrue', 'with no row all three are on');
SELECT is((SELECT count(*)::int FROM institution.push_preference), 0, 'and reading made no row');
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text || deadline::text || mentor_comment::text
                                  FROM institution.set_push_preferences(false, true, false) $$),
  'falsetruefalse', 'Ana sets her switches');
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences() $$),
  'falsetruefalse', 'and reads them back');
SELECT is(pg_temp.ask('dora', $$ SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences() $$),
  'truetruetrue', 'Dora''s are untouched');
SELECT is(pg_temp.ask('ana', $$ SELECT mentor_comment::text FROM institution.set_push_preferences(true, true, true) $$), 'true',
  'she sets them again');
SELECT is((SELECT count(*)::int FROM institution.push_preference WHERE user_id = pg_temp.id('ana')), 1, 'one row per account');
SELECT is(pg_temp.ask('ana', 'SELECT 1 FROM institution.set_push_preferences(NULL, true, true)') ~ '^ZD422'
       AND pg_temp.ask('ana', 'SELECT 1 FROM institution.set_push_preferences(true, NULL, true)') ~ '^ZD422'
       AND pg_temp.ask('ana', 'SELECT 1 FROM institution.set_push_preferences(true, true, NULL)') ~ '^ZD422', true,
  'a NULL switch is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text || deadline::text || mentor_comment::text FROM institution.push_preferences() $$),
  'truetruetrue', 'and changed nothing');

-- 5. The queue: a trigger on the notification.
SELECT is(pg_temp.sub('ana', 'https://fcm.googleapis.com/fcm/send/demo-ana-2'), 'ok', 'Ana subscribes her first browser');
SELECT is(pg_temp.sub('ana', 'https://updates.push.services.mozilla.com/wpush/v2/demo-ana-3'), 'ok', 'and a second');
SELECT is(pg_temp.sub('dora', 'https://fcm.googleapis.com/fcm/send/demo-dora-1'), 'ok', 'Dora subscribes');
SELECT is(pg_temp.sub('vesna', 'https://fcm.googleapis.com/fcm/send/demo-vesna-1'), 'ok', 'Vesna subscribes');
DELETE FROM institution.push_delivery;

SELECT is(pg_temp.dels(pg_temp.note(c.recipient, c.kind)), c.result, format('%s of %s queues: %s', c.kind, c.recipient, c.result))
FROM (VALUES
  ('ana', 'comment_posted', '2 mentor_comment'),
  ('ana', 'returned_for_revision', '2 revision'),
  ('ana', 'revision_sent', '2 revision'),
  ('ana', 'deadline_reminder', '2 deadline'),
  ('vesna', 'comment_posted', '1 mentor_comment'),
  ('ana', 'assignment_version', '0'),
  ('ana', 'submission_recorded', '0'),
  ('ana', 'message_posted', '0'),
  ('boris', 'comment_posted', '0'),
  ('boris', 'returned_for_revision', '0'),
  ('tomo', 'returned_for_revision', '0')
) AS c (recipient, kind, result);
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE d.attempts = 0 AND d.finished_at IS NULL AND d.outcome IS NULL AND d.next_attempt_at <= clock_timestamp()
              AND s.user_id IN (pg_temp.id('ana'), pg_temp.id('vesna'))), 9,
  'a queued delivery is new, unfinished and due');
SELECT is((SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
            WHERE table_schema = 'institution' AND table_name = 'push_delivery'),
  'id,institution_id,subscription_id,notification_id,category,created_at,attempts,next_attempt_at,finished_at,outcome',
  'a delivery names the subscription, the notification and the category only: no text, name or work');

-- A switch turned off drops its pending queue and stops the next.
UPDATE institution.push_delivery SET finished_at = now(), outcome = 'sent'
 WHERE id = (SELECT d.id FROM institution.push_delivery d WHERE d.category = 'revision' ORDER BY d.id LIMIT 1);
SELECT is(pg_temp.ask('ana', $$ SELECT mentor_comment::text FROM institution.set_push_preferences(true, true, false) $$), 'false',
  'Ana turns the comment switch off');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE d.category = 'mentor_comment' AND s.user_id = pg_temp.id('ana')), 0, 'her pending comment deliveries are deleted');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE d.category <> 'mentor_comment' AND s.user_id = pg_temp.id('ana')), 6, 'the other categories stay');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE d.category = 'mentor_comment' AND s.user_id = pg_temp.id('vesna')), 1, 'and another account''s queue is not touched');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'comment_posted')), '0', 'a comment is not queued while the switch is off');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'returned_for_revision')), '2 revision', 'a revision still is');
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text FROM institution.set_push_preferences(false, true, false) $$), 'false',
  'Ana turns the revision switch off too');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE d.category = 'revision' AND s.user_id = pg_temp.id('ana')), 1,
  'the pending revision deliveries are deleted, the one finished stays');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'revision_sent')), '0', 'nothing is queued for a revision');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'deadline_reminder')), '2 deadline', 'the deadline switch is its own');
SELECT is(pg_temp.ask('ana', $$ SELECT deadline::text FROM institution.set_push_preferences(true, false, true) $$), 'false', 'Ana turns only the deadline off');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'deadline_reminder')), '0', 'no deadline delivery');
SELECT is(pg_temp.dels(pg_temp.note('ana', 'comment_posted')), '2 mentor_comment', 'and the comment is queued again with its switch on');
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text FROM institution.set_push_preferences(true, true, true) $$), 'true', 'Ana turns all on');

-- A kind muted in the application is not pushed.
INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
VALUES (pg_temp.id('dora'), pg_temp.id('fak_a'), '{revision_sent}');
SELECT is(pg_temp.dels(pg_temp.note('dora', 'revision_sent')), '0', 'a muted kind is not queued');
SELECT is(pg_temp.dels(pg_temp.note('dora', 'returned_for_revision')), '1 revision', 'another kind of the same category is');
SELECT is(pg_temp.dels(pg_temp.note('dora', 'comment_posted')), '1 mentor_comment', 'and another category');
DELETE FROM institution.notification_muted_kinds WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.dels(pg_temp.note('dora', 'revision_sent')), '1 revision', 'unmuted, it is queued');

-- Muted after it was queued: the claim expires it instead of handing it out (Codex on #1631).
DELETE FROM institution.push_delivery;
INSERT INTO ref SELECT 'n_late_mute', pg_temp.note('dora', 'revision_sent')::text;
INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
VALUES (pg_temp.id('dora'), pg_temp.id('fak_a'), '{revision_sent}');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0',
  'a kind muted after it was queued is not claimed');
SELECT is((SELECT bool_and(outcome = 'expired' AND attempts = 0) FROM institution.push_delivery
            WHERE notification_id = pg_temp.id('n_late_mute')), true, 'it is expired, never attempted');
DELETE FROM institution.notification_muted_kinds WHERE user_id = pg_temp.id('dora');
-- Its notification gone: expired as well.
DELETE FROM institution.push_delivery;
INSERT INTO ref SELECT 'n_gone', pg_temp.note('dora', 'comment_posted')::text;
DELETE FROM institution.notification WHERE id = pg_temp.id('n_gone');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0',
  'a delivery whose notification is gone is not claimed');

-- 6. The worker: claim with a lease, then the outcomes.
DELETE FROM institution.push_delivery;
INSERT INTO ref SELECT 'n_vesna', pg_temp.note('vesna', 'comment_posted')::text;
INSERT INTO ref SELECT 'n_ana', pg_temp.note('ana', 'returned_for_revision')::text;
INSERT INTO ref SELECT 'n_dora', pg_temp.note('dora', 'comment_posted')::text;
INSERT INTO ref SELECT 'd_' || x.who, d.id::text
  FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
  JOIN (VALUES ('vesna', 'demo-vesna-1'), ('dora', 'demo-dora-1'), ('ana2', 'demo-ana-2'), ('ana3', 'demo-ana-3')) AS x (who, tail)
    ON s.endpoint LIKE '%/' || x.tail;
SELECT is((SELECT count(*)::int FROM ref WHERE name LIKE 'd\_%'), 4, 'four deliveries are queued');

SELECT is(split_part(pg_temp.w(format('SELECT count(*)::text FROM app.worker_claim_push_deliveries(%s)', c.n)), ':', 1), 'ZD422',
  'the limit ' || c.n || ' is refused')
FROM (VALUES ('0'), ('101'), ('-1'), ('NULL')) AS c (n);
SELECT is(pg_temp.w($$ SELECT count(*) FILTER (WHERE endpoint ~ '^https://' AND p256dh ~ '^B' AND length(auth) = 22 AND attempts = 1
                                               AND category IN ('revision', 'mentor_comment'))::text || '/' || count(*)::text
                        FROM app.worker_claim_push_deliveries(2) $$), '2/2',
  'a claim of two returns two due rows with their endpoint, keys and the first attempt');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '2', 'the next claim takes the rest');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0', 'the third takes nothing: every row is leased');
SELECT is((SELECT count(*)::int FROM institution.push_delivery
            WHERE attempts = 1 AND finished_at IS NULL AND next_attempt_at > clock_timestamp() + interval '4 minutes'
              AND next_attempt_at < clock_timestamp() + interval '6 minutes'), 4, 'each is leased for five minutes and counted one attempt');

SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_vesna}, ''sent'')::text'), 'true', 'a delivery is recorded sent');
SELECT is((SELECT outcome || ' ' || (finished_at IS NOT NULL)::text FROM institution.push_delivery WHERE id = pg_temp.id('d_vesna')), 'sent true',
  'it is finished with the outcome sent');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_vesna}, ''sent'')::text'), 'false', 'a finished delivery is false');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_vesna}, ''gone'')::text'), 'false', 'and cannot be turned into gone');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_dora}, ''failed'')::text'), 'true', 'a delivery is recorded failed');
SELECT is((SELECT outcome || ' ' || (finished_at IS NOT NULL)::text FROM institution.push_delivery WHERE id = pg_temp.id('d_dora')), 'failed true',
  'it is finished with the outcome failed');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery(gen_random_uuid(), ''sent'')::text'), 'false', 'an unknown delivery is false');
SELECT is(split_part(pg_temp.w(format('SELECT app.worker_record_push_delivery({d_ana3}, %L)::text', c.outcome)), ':', 1), 'ZD422',
  'the outcome ' || coalesce(c.outcome, 'NULL') || ' is refused')
FROM (VALUES ('expired'), ('bogus'), (''), ('SENT'), (NULL)) AS c (outcome);
SELECT is(split_part(pg_temp.w('SELECT app.worker_record_push_delivery(NULL, ''sent'')::text'), ':', 1), 'ZD422', 'a NULL delivery is refused');
SELECT is((SELECT finished_at IS NULL AND attempts = 1 FROM institution.push_delivery WHERE id = pg_temp.id('d_ana3')), true,
  'a refused outcome changed nothing');

-- Retry: again after 1, 2, 4, 8 minutes; the fifth attempt is the last.
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_ana3}, ''retry'')::text'), 'true', 'a delivery is recorded for a retry');
SELECT is((SELECT finished_at IS NULL AND outcome IS NULL AND next_attempt_at BETWEEN clock_timestamp() + interval '50 seconds'
                                                                                  AND clock_timestamp() + interval '70 seconds'
             FROM institution.push_delivery WHERE id = pg_temp.id('d_ana3')), true, 'after the first attempt it comes again in a minute');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0', 'and is not claimed before');
UPDATE institution.push_delivery SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = pg_temp.id('d_ana3');
SELECT is(pg_temp.w('SELECT string_agg(delivery_id::text || '' '' || attempts, '','') FROM app.worker_claim_push_deliveries(100)'),
  pg_temp.id('d_ana3')::text || ' 2', 'afterwards it is claimed with the second attempt');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_ana3}, ''retry'')::text'), 'true', 'a second retry');
SELECT is((SELECT next_attempt_at BETWEEN clock_timestamp() + interval '110 seconds' AND clock_timestamp() + interval '130 seconds'
             FROM institution.push_delivery WHERE id = pg_temp.id('d_ana3')), true, 'it comes again in two minutes');
UPDATE institution.push_delivery SET attempts = 5 WHERE id = pg_temp.id('d_ana3');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_ana3}, ''retry'')::text'), 'true', 'a retry after the fifth attempt');
SELECT is((SELECT outcome || ' ' || (finished_at IS NOT NULL)::text FROM institution.push_delivery WHERE id = pg_temp.id('d_ana3')), 'failed true',
  'is a failure: the fifth attempt is the last');

-- Gone: the subscription and its queue are dropped; another browser of the account stays.
SELECT is(pg_temp.dels(pg_temp.note('ana', 'comment_posted')), '2 mentor_comment', 'two more are queued for Ana');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({d_ana2}, ''gone'')::text'), 'true', 'a push service answers that a subscription is gone');
SELECT is((SELECT count(*)::int FROM institution.push_subscription WHERE endpoint LIKE '%/demo-ana-2'), 0, 'the subscription is dropped');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d WHERE NOT EXISTS (SELECT 1 FROM institution.push_subscription s WHERE s.id = d.subscription_id)), 0,
  'with every delivery queued for it');
SELECT is(pg_temp.subs('ana'), 1, 'Ana''s other browser stays');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE s.endpoint LIKE '%/demo-ana-3'), 2, 'and its deliveries: the failed one and the new one');

-- 7. Expiry after 24 hours, the retry limit, and the purge after 7 days.
DELETE FROM institution.push_delivery;
INSERT INTO ref SELECT 'e_' || x.name, pg_temp.note('vesna', 'comment_posted')::text FROM (VALUES ('old'), ('five'), ('purge'), ('keep'), ('fresh')) x (name);
UPDATE institution.push_delivery SET created_at = now() - interval '25 hours' WHERE notification_id = pg_temp.id('e_old');
UPDATE institution.push_delivery SET attempts = 5 WHERE notification_id = pg_temp.id('e_five');
UPDATE institution.push_delivery SET finished_at = now() - interval '8 days', outcome = 'sent' WHERE notification_id = pg_temp.id('e_purge');
UPDATE institution.push_delivery SET finished_at = now() - interval '6 days', outcome = 'sent' WHERE notification_id = pg_temp.id('e_keep');
SELECT is(pg_temp.w($$ SELECT string_agg(notification_id::text, ',') FROM app.worker_claim_push_deliveries(100) $$), pg_temp.id('e_fresh')::text,
  'only the fresh delivery is claimed');
SELECT is((SELECT outcome || ' ' || (finished_at IS NOT NULL)::text FROM institution.push_delivery WHERE notification_id = pg_temp.id('e_old')), 'expired true',
  'a delivery older than 24 hours is expired');
SELECT is((SELECT outcome || ' ' || (finished_at IS NOT NULL)::text FROM institution.push_delivery WHERE notification_id = pg_temp.id('e_five')), 'expired true',
  'a delivery with five attempts and no answer is expired');
SELECT is(pg_temp.dels(pg_temp.id('e_purge')), '0', 'a delivery finished 8 days ago is purged');
SELECT is(pg_temp.dels(pg_temp.id('e_keep')), '1 mentor_comment', 'one finished 6 days ago stays');

-- A delivery under an active lease is not expired: another worker may be sending it right now.
DELETE FROM institution.push_delivery;
INSERT INTO ref SELECT 'l_' || x.name, pg_temp.note('vesna', 'comment_posted')::text FROM (VALUES ('five'), ('old')) x (name);
UPDATE institution.push_delivery SET attempts = 5, next_attempt_at = clock_timestamp() + interval '5 minutes'
 WHERE notification_id = pg_temp.id('l_five');
UPDATE institution.push_delivery SET attempts = 1, created_at = now() - interval '25 hours',
       next_attempt_at = clock_timestamp() + interval '5 minutes'
 WHERE notification_id = pg_temp.id('l_old');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0', 'a second worker claims nothing leased');
SELECT is((SELECT count(*)::int FROM institution.push_delivery
            WHERE notification_id IN (pg_temp.id('l_five'), pg_temp.id('l_old')) AND finished_at IS NULL AND outcome IS NULL), 2,
  'and expires neither the leased fifth attempt nor the leased one older than 24 hours');
INSERT INTO ref SELECT 'dl_five', id::text FROM institution.push_delivery WHERE notification_id = pg_temp.id('l_five');
SELECT is(pg_temp.w('SELECT app.worker_record_push_delivery({dl_five}, ''sent'')::text'), 'true', 'the first worker''s answer is recorded');
SELECT is((SELECT outcome FROM institution.push_delivery WHERE id = pg_temp.id('dl_five')), 'sent', 'as sent, not expired');
UPDATE institution.push_delivery SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE notification_id = pg_temp.id('l_old');
SELECT is(pg_temp.w('SELECT count(*)::text FROM app.worker_claim_push_deliveries(100)'), '0', 'once its lease runs out, the old one');
SELECT is((SELECT outcome FROM institution.push_delivery WHERE notification_id = pg_temp.id('l_old')), 'expired', 'is expired');

-- 8. The deadline reminders of subscribed accounts.
DELETE FROM institution.push_delivery;
DELETE FROM institution.notification WHERE kind = 'deadline_reminder';
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO ref (name, val) VALUES ('due-1', '00000000-0000-4000-8000-0000000000d1');
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('due-1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
  opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id('due-1'), 1, v.title, v.instructions, v.work_type, now() - interval '1 day',
  now() + interval '1 hour', v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 1;
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT is(pg_temp.ask('dora', $$ SELECT deadline::text FROM institution.set_push_preferences(true, false, true) $$), 'false',
  'Dora turns the deadline switch off');
SELECT is(pg_temp.subs('boris'), 0, 'Boris studies in K1 and has no subscription');

SELECT is(pg_temp.w('SELECT app.worker_push_deadline_reminders()::text'), '2',
  'the worker makes a reminder for Ana and for Vesna, the subscribed accounts of K1 with the switch on');
SELECT is((SELECT string_agg(u.name, ',' ORDER BY u.name) FROM institution.notification n JOIN person u ON u.id = n.recipient_id
            WHERE n.kind = 'deadline_reminder'), 'ana,vesna', 'and for nobody else: not Dora (switch off), not Boris (no subscription)');
SELECT is((SELECT n.event_key FROM institution.notification n WHERE n.kind = 'deadline_reminder' AND n.recipient_id = pg_temp.id('ana')),
  'deadline_reminder:' || pg_temp.id('due-1') || ':' ||
    to_char(institution.effective_due_at(pg_temp.id('due-1'), pg_temp.id('ana')) AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS'),
  'the event key is the one of the reader''s list: kind, assignment, due time in UTC to the microsecond');
SELECT is((SELECT n.event_key FROM institution.notification n WHERE n.kind = 'deadline_reminder' AND n.recipient_id = pg_temp.id('vesna')),
  'deadline_reminder:' || pg_temp.id('due-1') || ':' ||
    to_char(institution.effective_due_at(pg_temp.id('due-1'), NULL) AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS'),
  'the teacher''s key has the due date of the assignment');
SELECT is((SELECT n.target_id FROM institution.notification n WHERE n.kind = 'deadline_reminder' AND n.recipient_id = pg_temp.id('ana')),
  pg_temp.id('due-1'), 'it targets the assignment');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.notification n ON n.id = d.notification_id
            JOIN institution.push_subscription s ON s.id = d.subscription_id
            WHERE n.kind = 'deadline_reminder' AND d.category = 'deadline' AND s.user_id = n.recipient_id), 2,
  'each reminder has a push delivery for its recipient''s subscription');
SELECT is((SELECT count(*)::int FROM institution.push_delivery), 2, 'and there is no other');
SELECT is(pg_temp.w('SELECT app.worker_push_deadline_reminders()::text'), '0', 'a second pass makes none');

-- The reader makes no second one for the same event, and makes Dora's with the same key format.
UPDATE institution.notification SET created_at = now() - interval '10 minutes' WHERE kind = 'deadline_reminder';
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300) WHERE kind = 'deadline_reminder' $$), '1',
  'Ana''s inbox shows the reminder of the worker once');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'deadline_reminder' AND recipient_id = pg_temp.id('ana')), 1,
  'and the reader made no second row');
SELECT is(pg_temp.w('SELECT app.worker_push_deadline_reminders()::text'), '0', 'nor does another pass of the worker');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300) WHERE kind = 'deadline_reminder' $$), '1',
  'Dora''s own reader makes hers');
SELECT is((SELECT n.event_key FROM institution.notification n WHERE n.kind = 'deadline_reminder' AND n.recipient_id = pg_temp.id('dora')),
  'deadline_reminder:' || pg_temp.id('due-1') || ':' ||
    to_char(institution.effective_due_at(pg_temp.id('due-1'), pg_temp.id('dora')) AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS'),
  'with the same key format');
SELECT is((SELECT count(*)::int FROM institution.push_delivery), 2, 'and no push, as her switch is off');

-- A deadline kind muted in the application is not made by the worker either.
DELETE FROM institution.notification WHERE kind = 'deadline_reminder' AND recipient_id = pg_temp.id('ana');
INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), '{deadline_reminder}');
SELECT is(pg_temp.w('SELECT app.worker_push_deadline_reminders()::text'), '0', 'a muted reminder is not made');
DELETE FROM institution.notification_muted_kinds WHERE user_id = pg_temp.id('ana');

-- 9. A queue that fails does not roll the notification back.
DELETE FROM institution.push_delivery;
ALTER TABLE institution.push_delivery ADD CONSTRAINT push_delivery_test_refuse CHECK (false) NOT VALID;
CREATE TEMP TABLE failed_note (id uuid);
SELECT lives_ok($$ INSERT INTO failed_note SELECT pg_temp.note('vesna', 'comment_posted') $$,
  'a notification is inserted although the delivery cannot be queued');
ALTER TABLE institution.push_delivery DROP CONSTRAINT push_delivery_test_refuse;
SELECT is((SELECT count(*)::int FROM institution.notification n JOIN failed_note f ON f.id = n.id), 1, 'the notification stands');
SELECT is((SELECT count(*)::int FROM institution.push_delivery), 0, 'and no delivery was queued');

SELECT * FROM finish();
ROLLBACK;
