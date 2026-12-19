-- POST-SRV-PODSJETNIK-OFFSETS (20261225420000): the push worker's deadline reminders
-- (app.worker_push_deadline_reminders) follow each account's own notifications.reminder_offsets,
-- as the reader's list does (366-notification-reminder-days.sql): off makes none, each chosen day
-- one, no row the default 1_3, another person's setting never reaches an account, and neither a
-- second pass nor the reader makes a second row for the same deadline and day.
-- Every person, endpoint and key below is invented (fixtures/institution.inc: Ana and Dora study in
-- K1 of fak-a, Vesna teaches K1).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(27);

-- The worker: no actor.
CREATE FUNCTION pg_temp.w(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
CREATE FUNCTION pg_temp.pass() RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.w('SELECT app.worker_push_deadline_reminders()::text') $$;
-- p_actor's own personal value of the key, through the web process.
CREATE FUNCTION pg_temp.offsets(p_actor text, p_value text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT 'ok' FROM settings.set_value('personal', NULL,
    'notifications.reminder_offsets', %L) $q$, p_value))
$$;
-- The reminders of one person as "<deadline>:<day>", in order.
CREATE FUNCTION pg_temp.reminders(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(r.name || coalesce(substring(n.event_key FROM '(:[37])$'), ':1'), ' '
                             ORDER BY r.name, n.event_key), '')
  FROM institution.notification n JOIN ref r ON r.val = n.target_id::text AND r.name LIKE 'rem-%'
  WHERE n.recipient_id = pg_temp.id(p_who) AND n.kind = 'deadline_reminder'
$$;
-- The cooldown passes: every reminder is 6 minutes older (the worker's cooldown is 5 minutes).
CREATE FUNCTION pg_temp.later() RETURNS void LANGUAGE sql AS $$
  UPDATE institution.notification SET created_at = created_at - interval '6 minutes'
  WHERE kind = 'deadline_reminder'
$$;

-- 1. Rights: the same as 20261223730000 gave.
SELECT is_empty(
  $$ SELECT 1 FROM pg_proc p WHERE p.oid = 'app.worker_push_deadline_reminders()'::regprocedure
       AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the worker''s reminders stay a SECURITY DEFINER function of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT x.grantee::regrole::text FROM pg_proc p, aclexplode(p.proacl) x
      WHERE p.oid = 'app.worker_push_deadline_reminders()'::regprocedure
        AND x.privilege_type = 'EXECUTE' AND x.grantee <> p.proowner $$,
  ARRAY['ductus_worker'], 'only the worker role is granted EXECUTE');
SELECT ok(NOT has_function_privilege('public', 'app.worker_push_deadline_reminders()', 'EXECUTE'),
  'and PUBLIC does not');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration the identity role keeps no CREATE on app');
SELECT matches(pg_temp.ask('ana', 'SELECT app.worker_push_deadline_reminders()::text'), '^42501:',
  'the web process cannot run it');

-- 2. Four invented deadlines of K1: 12 hours, 2 days, 5 days and 20 days away (Z1 is 30 days away).
INSERT INTO ref (name, val) VALUES
  ('rem-near', '00000000-0000-4000-8000-0000000000f1'),
  ('rem-two', '00000000-0000-4000-8000-0000000000f2'),
  ('rem-five', '00000000-0000-4000-8000-0000000000f3'),
  ('rem-far', '00000000-0000-4000-8000-0000000000f4');
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id(x.name), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
FROM (VALUES ('rem-near'), ('rem-two'), ('rem-five'), ('rem-far')) x(name);
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
  opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id(x.name), 1, v.title, v.instructions, v.work_type, now() - interval '1 day',
  now() + x.remaining, v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
FROM institution.assignment_version v CROSS JOIN (VALUES
  ('rem-near', interval '12 hours'), ('rem-two', interval '2 days'), ('rem-five', interval '5 days'),
  ('rem-far', interval '20 days')) x(name, remaining)
WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 1;
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;

-- Ana, Dora and Vesna subscribe; the deadline switch is on (no preference row).
SELECT is(pg_temp.ask(s.who, format('SELECT ''ok'' FROM institution.subscribe_push(%L, %L, %L)',
    'https://fcm.googleapis.com/fcm/send/demo-offsets-' || s.who, 'B' || repeat('A', 86), repeat('A', 22))),
  'ok', s.who || ' subscribes')
FROM (VALUES ('ana'), ('dora'), ('vesna')) s(who);

-- Ana chooses off, Vesna 1, 3 and 7; Dora chooses nothing (the default 1_3).
SELECT is(pg_temp.offsets('ana', '"off"'), 'ok', 'Ana chooses off');
SELECT is(pg_temp.offsets('vesna', '"1_3_7"'), 'ok', 'Vesna chooses 1, 3 and 7');

-- 3. Each pass makes at most one reminder per account, the nearest deadline first.
SELECT is(pg_temp.pass(), '2', 'the first pass makes one for Dora and one for Vesna');
SELECT is(pg_temp.pass(), '0', 'a second pass inside the cooldown makes none');
SELECT pg_temp.later();
SELECT is(pg_temp.pass(), '2', 'after the cooldown, the 3-day reminders of Dora and Vesna');
SELECT pg_temp.later();
SELECT is(pg_temp.pass(), '1', 'then the 7-day reminder of Vesna alone');
SELECT pg_temp.later();
SELECT is(pg_temp.pass(), '0', 'and then none: every chosen day has reminded once per deadline');

SELECT is(pg_temp.reminders('ana'), '', 'off makes no reminder, although Ana studies in K1 and is subscribed');
SELECT is(pg_temp.reminders('dora'), 'rem-near:1 rem-two:3',
  'with no row Dora gets the default 1 and 3: 5 days away is outside, and Vesna''s 7 is not hers');
SELECT is(pg_temp.reminders('vesna'), 'rem-five:7 rem-near:1 rem-two:3',
  'several days make one reminder each, at the smallest chosen day that holds the deadline; 20 days is outside');
SELECT is((SELECT count(*)::int FROM institution.push_delivery d JOIN institution.notification n ON n.id = d.notification_id
            WHERE n.kind = 'deadline_reminder'), 5, 'each reminder has one push delivery');

-- 4. The reader makes no second row for the same deadline and day.
SELECT pg_temp.later();
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}')
  WHERE kind = 'deadline_reminder' $$), '3', 'Vesna''s own list shows the worker''s three reminders');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3}')
  WHERE kind = 'deadline_reminder' $$), '2', 'and Dora''s her two');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'deadline_reminder'), 5,
  'reading again made no duplicate');

-- 5. A value that is not one of the list, or not a JSON string, makes none; a change takes effect.
SELECT pg_temp.later();
SELECT is(pg_temp.offsets('ana', '7'), 'ok', 'Ana stores the number 7, not the string');
SELECT is(pg_temp.pass(), '0', 'a value that is not a JSON string of the list makes no reminder');
SELECT is(pg_temp.offsets('ana', '"3"'), 'ok', 'Ana chooses 3');
SELECT is(pg_temp.pass(), '1', 'her own change takes effect on the next pass');
SELECT is(pg_temp.reminders('ana'), 'rem-near:3', 'with 3 alone, 12 hours away gets the 3-day reminder');

SELECT * FROM finish();
ROLLBACK;
