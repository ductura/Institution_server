-- POST-SRV-OBAVIJESTI-KANALI (20261223760000): the deadline reminder follows the chosen days of
-- notifications.reminder_offsets, passed to institution.list_notifications as p_reminder_days.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT plan(14);

-- Three invented deadlines of K1, 12 hours, 5 days and 20 days away (Z1 is 30 days away).
INSERT INTO ref (name, val) VALUES
  ('rem-near', '00000000-0000-4000-8000-0000000000e1'),
  ('rem-five', '00000000-0000-4000-8000-0000000000e2'),
  ('rem-far', '00000000-0000-4000-8000-0000000000e3');
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id(x.name), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
FROM (VALUES ('rem-near'), ('rem-five'), ('rem-far')) x(name);
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
  opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id(x.name), 1, v.title, v.instructions, v.work_type, now() - interval '1 day',
  now() + x.remaining, v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
FROM institution.assignment_version v CROSS JOIN (VALUES
  ('rem-near', interval '12 hours'), ('rem-five', interval '5 days'), ('rem-far', interval '20 days')) x(name, remaining)
WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 1;
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;

-- The reminders of one person as "<deadline>:<day>", in order.
CREATE FUNCTION pg_temp.reminders(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(r.name || coalesce(substring(n.event_key FROM '(:[37])$'), ':1'), ' '
                             ORDER BY r.name, n.event_key), '')
  FROM institution.notification n JOIN ref r ON r.val = n.target_id::text AND r.name LIKE 'rem-%'
  WHERE n.recipient_id = pg_temp.id(p_who) AND n.kind = 'deadline_reminder'
$$;
-- The cooldown passes: every reminder is 6 minutes older (the cooldown below is 300 s).
CREATE FUNCTION pg_temp.later() RETURNS void LANGUAGE sql AS $$
  UPDATE institution.notification SET created_at = created_at - interval '6 minutes'
  WHERE kind = 'deadline_reminder'
$$;

SELECT is(pg_temp.ask('anon', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1}') $$),
  'ZD401: not authenticated', 'anonymous cannot list');

SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{}') $$);
SELECT pg_temp.later();
SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, NULL) $$);
SELECT pg_temp.later();
SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{0,2,5,-1}') $$);
SELECT is(pg_temp.reminders('ana'), '', 'off, NULL and days outside 1, 3 and 7 make no reminder');

SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{7,3,1}') $$);
SELECT is(pg_temp.reminders('ana'), 'rem-near:1',
  'a deadline 12 hours away gets only the reminder of the smallest chosen day');
SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}') $$);
SELECT is(pg_temp.reminders('ana'), 'rem-near:1', 'one reminder per cooldown, as before');
SELECT pg_temp.later();
SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}') $$);
SELECT is(pg_temp.reminders('ana'), 'rem-five:7 rem-near:1', 'a deadline 5 days away gets the 7-day reminder');
SELECT pg_temp.later();
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}')
  WHERE kind = 'deadline_reminder' AND target_id IN ({rem-near}, {rem-five}, {rem-far}) $$), '2',
  'each chosen day reminds once per deadline, and 20 days is outside every day');

SELECT pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{3}') $$);
SELECT pg_temp.later();
SELECT pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{3}') $$);
SELECT is(pg_temp.reminders('dora'), 'rem-near:3', 'with 3 alone, 12 hours is inside and 5 days outside');

SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1}') $$);
SELECT pg_temp.later();
SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1}') $$);
SELECT is(pg_temp.reminders('vesna'), 'rem-near:1', 'the teacher of the work follows her own days');

SELECT is(pg_temp.ask('tomo', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}')
  WHERE kind = 'deadline_reminder' $$), '0', 'a deadline cannot cross institutions');

SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications({rem-near}, 300, '{1,3,7}') $$),
  'ZD403: forbidden', 'a cursor that is not a notification of the caller is denied');

-- An extension is a new effective deadline: the chosen day qualifies again.
SELECT matches(pg_temp.ask('vesna', $$ SELECT id FROM institution.extend_assignment_deadline({rem-near}, {ana}, now() + interval '20 hours', 'justified') $$),
  '^[0-9a-f-]{36}$', 'extend the nearest deadline only for Ana');
SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300, '{1,3,7}') $$);
SELECT is(pg_temp.reminders('ana'), 'rem-five:7 rem-near:1 rem-near:1', 'the extended deadline gets its own reminder');

-- The two-argument function keeps the day 1 (199-in-app-notifications.sql has its cases).
SELECT pg_temp.later();
SELECT pg_temp.ask('dora', $$ SELECT count(*) FROM institution.list_notifications(NULL, 300) $$);
SELECT is(pg_temp.reminders('dora'), 'rem-near:1 rem-near:3', 'the two-argument function reminds on the day 1');

-- The key allows only the 3-day and 7-day suffixes.
SELECT throws_ok($$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('ana'), 'deadline_reminder',
          'deadline_reminder:' || pg_temp.id('rem-far') || ':20990101000000000000:5', pg_temp.id('rem-far')) $$,
  '23514', NULL, 'a reminder key with another day is refused');

SELECT * FROM finish();
ROLLBACK;
