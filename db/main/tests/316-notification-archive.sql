-- SRV-OBAV-ARHIVA (Ductus#2063): the archive, the snooze (until a time) and the muted kinds of
-- notifications are kept per account on the server. Only the recipient of a notification archives,
-- snoozes, restores or reads its state; an account reads and sets only its own muted kinds; access
-- comes from the relation (C-23). Every change is in audit.notification_state_event, a repeat that
-- changes nothing writes nothing. Personas of institution.inc: Ana and Dora study in K1 of fak-a,
-- Vesna teaches K1, Tomo studies in K3 of fak-b. Every person and identifier is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- A notification of p_recipient, kept under p_name in ref ({p_name} in pg_temp.ask).
CREATE FUNCTION pg_temp.mk(p_name text, p_recipient text, p_uuid text) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v_id uuid;
BEGIN
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT u.institution_id, u.id, 'comment_posted', 'comment_posted:' || p_uuid, p_uuid::uuid
    FROM person u WHERE u.name = p_recipient
  RETURNING id INTO v_id;
  INSERT INTO ref VALUES (p_name, v_id::text);
END
$f$;
-- The state of a notification as the test role reads it: archived, snoozed.
CREATE FUNCTION pg_temp.row_state(p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT (n.archived_at IS NOT NULL)::text || ' ' || (n.snoozed_until IS NOT NULL)::text
    FROM institution.notification n WHERE n.id = pg_temp.id(p_name)
$f$;
CREATE FUNCTION pg_temp.archive(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.archive_notification(%s)::text',
    CASE WHEN p_name = 'NULL' THEN 'NULL' ELSE '{' || p_name || '}' END))
$f$;
CREATE FUNCTION pg_temp.snooze(p_actor text, p_name text, p_until text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.snooze_notification({%s}, %s)::text', p_name, p_until))
$f$;
CREATE FUNCTION pg_temp.restore(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.restore_notification({%s})::text', p_name))
$f$;
-- The states the actor gets for the named notifications, in that order, with names for ids.
CREATE FUNCTION pg_temp.states(p_actor text, p_names text[]) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_out text; r record;
BEGIN
  v_out := pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(s.id::text || ' ' || (s.archived_at IS NOT NULL)::text || ' '
                                   || (s.snoozed_until IS NOT NULL)::text, ', ' ORDER BY array_position(x.a, s.id)), '')
          FROM (SELECT ARRAY[%s]::uuid[] AS a) x, institution.notification_states(x.a) s $q$,
    (SELECT string_agg('{' || n || '}', ', ' ORDER BY o) FROM unnest(p_names) WITH ORDINALITY u (n, o))));
  FOR r IN SELECT name, val FROM ref LOOP
    v_out := replace(v_out, r.val, r.name);
  END LOOP;
  RETURN v_out;
END
$f$;
CREATE FUNCTION pg_temp.mute(p_actor text, p_kinds text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.set_muted_notification_kinds(%s)::text', p_kinds))
$f$;
CREATE FUNCTION pg_temp.muted(p_actor text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, 'SELECT institution.muted_notification_kinds()::text')
$f$;
-- The trail in order: action and author.
CREATE FUNCTION pg_temp.events() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(e.action || ':' || p.name, ', ' ORDER BY e.occurred_at, e.id), '')
    FROM audit.notification_state_event e JOIN person p ON p.id = e.actor_id
$f$;

INSERT INTO ref VALUES
  ('t1', (now() + interval '1 day')::text), ('t2', (now() + interval '2 days')::text),
  ('t30', (now() + interval '30 days')::text);
SELECT pg_temp.mk('na1', 'ana', '0a000000-0000-4000-8000-000000000001');
SELECT pg_temp.mk('na2', 'ana', '0a000000-0000-4000-8000-000000000002');
SELECT pg_temp.mk('na3', 'ana', '0a000000-0000-4000-8000-000000000003');
SELECT pg_temp.mk('na4', 'ana', '0a000000-0000-4000-8000-000000000004');
SELECT pg_temp.mk('nd1', 'dora', '0a000000-0000-4000-8000-000000000005');
SELECT pg_temp.mk('nt1', 'tomo', '0a000000-0000-4000-8000-000000000006');
-- A notice that a mentorship opened for Ana: its own list gives no archive or snooze, so it is
-- refused like an unknown one (SRV-OBAV-ARHIVA, codex review of #1255).
WITH m AS (
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT u.institution_id, u.id, 'mentorship_opened', 'mentorship_opened:0a000000-0000-4000-8000-000000000007',
         '0a000000-0000-4000-8000-000000000007'::uuid
    FROM person u WHERE u.name = 'ana'
  RETURNING id)
INSERT INTO ref SELECT 'nm1', id::text FROM m;

-- 1. Catalogue: six definers for the web process, three helpers for nobody; the two new tables belong
-- to the identity owner, have forced RLS and no privilege for any other role; the web process cannot
-- write the new columns.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN 'search_path=""' = ANY (p.proconfig) THEN ' sp' ELSE '' END
          || CASE WHEN pg_get_userbyid(p.proowner) = 'ductus_identity' THEN ' identity' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END,
          ' | ' ORDER BY p.proname)
     FROM pg_proc p
    WHERE p.pronamespace = 'institution'::regnamespace
      AND p.proname IN ('archive_notification', 'snooze_notification', 'restore_notification', 'notification_states',
                        'muted_notification_kinds', 'set_muted_notification_kinds', 'notification_kind_order',
                        'is_notification_kinds', 'own_notification_for_update')),
  'archive_notification definer sp identity app | is_notification_kinds sp identity'
    || ' | muted_notification_kinds definer sp identity app | notification_kind_order sp identity'
    || ' | notification_states definer sp identity app | own_notification_for_update sp identity'
    || ' | restore_notification definer sp identity app | set_muted_notification_kinds definer sp identity app'
    || ' | snooze_notification definer sp identity app',
  'six definers with an empty search_path for ductus_app; the helpers are executable by it no more');
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence',
                         'ductus_auth', 'ductus_test_stranger', 'ductus_migrator', 'public']) r
      CROSS JOIN unnest(ARRAY['institution.archive_notification(uuid)', 'institution.snooze_notification(uuid,timestamptz)',
                              'institution.restore_notification(uuid)', 'institution.notification_states(uuid[])',
                              'institution.muted_notification_kinds()', 'institution.set_muted_notification_kinds(text[])',
                              'institution.notification_kind_order()', 'institution.is_notification_kinds(text[])',
                              'institution.own_notification_for_update(uuid,uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_app institution.archive_notification(uuid)', 'ductus_app institution.snooze_notification(uuid,timestamptz)',
        'ductus_app institution.restore_notification(uuid)', 'ductus_app institution.notification_states(uuid[])',
        'ductus_app institution.muted_notification_kinds()', 'ductus_app institution.set_muted_notification_kinds(text[])'],
  'who executes what, besides the owners: only the web role, only the six functions');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  format('%s has forced RLS, the identity owner and no privilege for another role', c.oid::regclass))
  FROM pg_class c WHERE c.oid IN ('institution.notification_muted_kinds'::regclass, 'audit.notification_state_event'::regclass)
  ORDER BY c.relname;
SELECT ok(NOT has_column_privilege('ductus_app', 'institution.notification', 'archived_at', 'UPDATE')
    AND NOT has_column_privilege('ductus_app', 'institution.notification', 'snoozed_until', 'UPDATE')
    AND NOT has_column_privilege('ductus_app', 'institution.notification', 'archived_at', 'INSERT')
    AND NOT has_column_privilege('ductus_app', 'institution.notification', 'snoozed_until', 'INSERT'),
  'the web process cannot write the archive or the snooze of a notification directly');
SELECT is((SELECT count(*)::int FROM pg_roles r
            WHERE r.rolname LIKE 'ductus\_%' AND r.rolname NOT IN ('ductus_identity', 'ductus_migrator')
              AND (has_column_privilege(r.oid, 'institution.notification', 'archived_at', 'UPDATE')
                OR has_column_privilege(r.oid, 'institution.notification', 'snoozed_until', 'UPDATE'))), 0,
  'no other role writes the new columns either');
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ UPDATE institution.notification SET archived_at = now() $$), '^42501',
  'a direct update of the archive by the web role is refused');
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ INSERT INTO institution.notification_muted_kinds
  (user_id, institution_id, kinds) SELECT user_id, institution_id, '{}' FROM institution.require_actor() $$), '^42501',
  'the web role cannot write the muted kinds directly');
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ SELECT count(*)::text FROM institution.notification_muted_kinds $$), '^42501',
  'nor read them directly');
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ INSERT INTO audit.notification_state_event
  (institution_id, actor_id, action, notification_id) SELECT institution_id, user_id, 'archive', gen_random_uuid()
  FROM institution.require_actor() $$), '^42501', 'the web role cannot write the trail directly');
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ SELECT count(*)::text FROM audit.notification_state_event $$), '^42501',
  'nor read it');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE archived_at IS NOT NULL OR snoozed_until IS NOT NULL), 0,
  'the existing and new notifications start in the inbox');

-- 2. Refusals first: nobody but the recipient reaches Ana's notification; one answer for all of them
-- (a notification of another account, of another institution, an unknown and a null id).
SELECT is(substr(pg_temp.archive(c.actor, 'na1'), 1, 5), c.result, format('%s archives the notification of Ana: %s', c.actor, c.result))
FROM (VALUES ('dora', 'ZD403'), ('tomo', 'ZD403'), ('vesna', 'ZD403'), ('anon', 'ZD401'), ('expired', 'ZD401'),
             ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.snooze(c.actor, 'na1', '{t1}::timestamptz'), 1, 5), c.result,
  format('%s snoozes the notification of Ana: %s', c.actor, c.result))
FROM (VALUES ('dora', 'ZD403'), ('tomo', 'ZD403'), ('vesna', 'ZD403'), ('anon', 'ZD401'), ('expired', 'ZD401'),
             ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.restore(c.actor, 'na1'), 1, 5), c.result, format('%s restores the notification of Ana: %s', c.actor, c.result))
FROM (VALUES ('dora', 'ZD403'), ('tomo', 'ZD403'), ('vesna', 'ZD403'), ('anon', 'ZD401'), ('expired', 'ZD401'),
             ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.archive('ana', c.id), 1, 5), 'ZD403', format('Ana archives %s: ZD403', c.id))
FROM (VALUES ('nobody'), ('nt1'), ('NULL')) AS c (id);
SELECT is(substr(pg_temp.snooze('ana', 'nt1', '{t1}::timestamptz'), 1, 5), 'ZD403', 'Ana snoozes the notification of Tomo: ZD403');
SELECT is(substr(pg_temp.snooze('ana', 'nobody', '{t1}::timestamptz'), 1, 5), 'ZD403', 'Ana snoozes an unknown id: ZD403');
SELECT is(substr(pg_temp.ask('ana', 'SELECT institution.snooze_notification(NULL, {t1}::timestamptz)::text'), 1, 5), 'ZD403',
  'Ana snoozes a null id: ZD403');
SELECT is(substr(pg_temp.restore('ana', 'nt1'), 1, 5), 'ZD403', 'Ana restores the notification of Tomo: ZD403');
SELECT is(substr(pg_temp.restore('ana', 'nobody'), 1, 5), 'ZD403', 'Ana restores an unknown id: ZD403');
SELECT is(substr(pg_temp.ask('ana', 'SELECT institution.restore_notification(NULL)::text'), 1, 5), 'ZD403',
  'Ana restores a null id: ZD403');
SELECT is(substr(pg_temp.archive('tomo', 'na1'), 1, 5), 'ZD403', 'Tomo of another institution gets the same ZD403');
SELECT is(pg_temp.ask('dora', $$ SELECT institution.archive_notification({na1})::text $$), 'ZD403: forbidden', 'the error carries no input');
SELECT is(substr(pg_temp.archive('ana', 'nm1'), 1, 5), 'ZD403', 'Ana archives the notice of her opened mentorship: ZD403');
SELECT is(substr(pg_temp.snooze('ana', 'nm1', '{t1}::timestamptz'), 1, 5), 'ZD403',
  'Ana snoozes the notice of her opened mentorship: ZD403');
SELECT is(substr(pg_temp.restore('ana', 'nm1'), 1, 5), 'ZD403', 'Ana restores the notice of her opened mentorship: ZD403');
SELECT is(pg_temp.row_state('nm1'), 'false false', 'the notice stays in the inbox');
SELECT is(pg_temp.row_state('na1') || ', ' || pg_temp.row_state('nt1') || ', ' || pg_temp.row_state('nd1'),
  'false false, false false, false false', 'no refused call changed a notification');
SELECT is(pg_temp.events(), '', 'no refused call wrote an audit row');

-- 3. Archive: the first time stays, a repeat writes nothing.
SELECT is(pg_temp.archive('ana', 'na1'), '', 'Ana archives her notification');
SELECT is(pg_temp.row_state('na1'), 'true false', 'it is archived and not snoozed');
SELECT is(pg_temp.events(), 'archive:ana', 'one audit row with Ana as the author');
SELECT is((SELECT concat_ws(' ', e.institution_id = pg_temp.id('fak_a'), e.notification_id = pg_temp.id('na1'),
                            e.snoozed_until IS NULL, e.kinds IS NULL)
             FROM audit.notification_state_event e), 't t t t', 'the row names the institution and the notification only');
INSERT INTO ref SELECT 'arch1', archived_at::text FROM institution.notification WHERE id = pg_temp.id('na1');
SELECT is(pg_temp.archive('ana', 'na1'), '', 'Ana archives it again');
SELECT is((SELECT archived_at = (SELECT val::timestamptz FROM ref WHERE name = 'arch1')
             FROM institution.notification WHERE id = pg_temp.id('na1')), true, 'the first time stays');
SELECT is(pg_temp.events(), 'archive:ana', 'the repeat wrote no second audit row');
SELECT is(pg_temp.row_state('na2') || ', ' || pg_temp.row_state('nd1'), 'false false, false false',
  'no other notification changed');

-- 4. Snooze: a time later than now and at most 30 days ahead.
SELECT is(substr(pg_temp.snooze('ana', 'na2', c.until), 1, 5), 'ZD422', format('Ana snoozes until %s: ZD422', c.label))
FROM (VALUES ('the past', $$now() - interval '1 hour'$$), ('now', 'now()'), ('null', 'NULL::timestamptz'),
             ('31 days ahead', $$now() + interval '31 days'$$), ('a year ahead', $$now() + interval '1 year'$$)) AS c (label, until);
SELECT is(pg_temp.ask('ana', $$ SELECT institution.snooze_notification({na2}, now() - interval '1 hour')::text $$), 'ZD422: invalid input',
  'the error carries no input');
SELECT is(pg_temp.row_state('na2'), 'false false', 'an invalid time changed nothing');
SELECT is(pg_temp.events(), 'archive:ana', 'an invalid time wrote no audit row');
SELECT is(pg_temp.snooze('ana', 'na2', '{t1}::timestamptz'), '', 'Ana snoozes until tomorrow');
SELECT is((SELECT concat_ws(' ', n.archived_at IS NULL, n.snoozed_until = (SELECT val::timestamptz FROM ref WHERE name = 't1'))
             FROM institution.notification n WHERE n.id = pg_temp.id('na2')), 't t', 'snoozed until exactly that time, not archived');
SELECT is(pg_temp.events(), 'archive:ana, snooze:ana', 'one snooze row');
SELECT is((SELECT concat_ws(' ', e.notification_id = pg_temp.id('na2'), e.snoozed_until = (SELECT val::timestamptz FROM ref WHERE name = 't1'),
                            e.kinds IS NULL) FROM audit.notification_state_event e WHERE e.action = 'snooze'),
  't t t', 'it holds the notification and the time');
SELECT is(pg_temp.snooze('ana', 'na2', '{t1}::timestamptz'), '', 'the same time again');
SELECT is(pg_temp.events(), 'archive:ana, snooze:ana', 'the same time again writes nothing');
SELECT is(pg_temp.snooze('ana', 'na2', '{t2}::timestamptz'), '', 'another time replaces it');
SELECT is((SELECT n.snoozed_until = (SELECT val::timestamptz FROM ref WHERE name = 't2') FROM institution.notification n
            WHERE n.id = pg_temp.id('na2')), true, 'now snoozed until the other time');
SELECT is(pg_temp.events(), 'archive:ana, snooze:ana, snooze:ana', 'and it is audited');
SELECT is(pg_temp.snooze('ana', 'na2', '{t30}::timestamptz'), '', 'thirty days ahead is the limit and is accepted');
SELECT is(pg_temp.events(), 'archive:ana, snooze:ana, snooze:ana, snooze:ana', 'audited');

-- 5. Restore: out of the archive and no longer snoozed; nothing to restore writes nothing.
SELECT is(pg_temp.restore('ana', 'na1'), '', 'Ana restores the archived one');
SELECT is(pg_temp.row_state('na1'), 'false false', 'it is back in the inbox');
SELECT is(pg_temp.restore('ana', 'na2'), '', 'Ana restores the snoozed one');
SELECT is(pg_temp.row_state('na2'), 'false false', 'its snooze is gone');
SELECT is(pg_temp.events(), 'archive:ana, snooze:ana, snooze:ana, snooze:ana, restore:ana, restore:ana', 'both restores are audited');
SELECT is((SELECT concat_ws(' ', count(*) FILTER (WHERE e.snoozed_until IS NOT NULL OR e.kinds IS NOT NULL), count(*))
             FROM audit.notification_state_event e WHERE e.action = 'restore'), '0 2', 'a restore row carries only the notification');
SELECT is(pg_temp.restore('ana', 'na4'), '', 'Ana restores one that is in the inbox already');
SELECT is(pg_temp.restore('ana', 'na1'), '', 'and one restored already');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event), 6, 'they wrote nothing');
-- One that is archived and snoozed comes back whole, with one row.
SELECT is(pg_temp.archive('ana', 'na4') || pg_temp.snooze('ana', 'na4', '{t1}::timestamptz'), '', 'Ana archives and snoozes na4');
SELECT is(pg_temp.row_state('na4'), 'true true', 'both are set');
SELECT is(pg_temp.restore('ana', 'na4'), '', 'one restore takes it back');
SELECT is(pg_temp.row_state('na4'), 'false false', 'out of the archive and not snoozed');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE action = 'restore'), 3, 'with a single restore row');

-- 6. Reading the states: only the caller's own, a passed snooze reads as none.
SELECT is(pg_temp.archive('ana', 'na1'), '', 'Ana archives na1 again');
SELECT is(pg_temp.snooze('ana', 'na2', '{t1}::timestamptz'), '', 'and snoozes na2');
UPDATE institution.notification SET snoozed_until = now() - interval '1 hour' WHERE id = pg_temp.id('na3');
SELECT is(pg_temp.snooze('dora', 'nd1', '{t2}::timestamptz'), '', 'Dora snoozes hers');
SELECT is(pg_temp.states('ana', ARRAY['na1', 'na2', 'na3', 'na4']),
  'na1 true false, na2 false true, na3 false false, na4 false false',
  'Ana reads the archive and the snooze; the passed snooze of na3 reads as none');
SELECT is(pg_temp.states('ana', ARRAY['nd1', 'nt1', 'nobody', 'na2']), 'na2 false true',
  'ids of Dora, of Tomo and an unknown one are left out');
SELECT is(pg_temp.states('dora', ARRAY['na1', 'na2', 'nd1', 'nt1']), 'nd1 false true', 'Dora reads only hers');
SELECT is(pg_temp.states('tomo', ARRAY['na1', 'nd1', 'nt1']), 'nt1 false false', 'Tomo reads only his');
SELECT is(pg_temp.states('vesna', ARRAY['na1', 'na2', 'nd1', 'nt1']), '', 'a teacher of the course reads none of them');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.notification_states('{}'::uuid[]) $$), '0', 'no ids: nothing');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.notification_states(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 64))) $$),
  '0', '64 ids are accepted');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.notification_states(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 65))) $$), 1, 5),
  'ZD422', '65 ids are refused');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.notification_states(NULL) $$), 1, 5), 'ZD422', 'a null list is refused');
SELECT is(substr(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM institution.notification_states(ARRAY[{na1}]::uuid[])'), 1, 5), 'ZD401',
  format('%s reads the states: ZD401', c.actor))
FROM (VALUES ('anon'), ('expired'), ('unknown')) AS c (actor);
SELECT is(pg_temp.states('ana', ARRAY['na1', 'na2']), 'na1 true false, na2 false true', 'reading changed nothing');

-- 7. Muted kinds: none by default, kept in the fixed order, refused when not a set of known kinds.
SELECT is(pg_temp.muted(c.actor), '{}', format('%s mutes nothing by default', c.actor))
FROM (VALUES ('ana'), ('dora'), ('vesna'), ('tomo')) AS c (actor);
SELECT is(substr(pg_temp.muted(c.actor), 1, 5), 'ZD401', format('%s reads the muted kinds: ZD401', c.actor))
FROM (VALUES ('anon'), ('expired'), ('unknown')) AS c (actor);
SELECT is(substr(pg_temp.mute(c.actor, $$'{}'$$), 1, 5), 'ZD401', format('%s sets the muted kinds: ZD401', c.actor))
FROM (VALUES ('anon'), ('expired'), ('unknown')) AS c (actor);
SELECT is(pg_temp.mute('ana', $$'{}'$$), '{}', 'Ana sets none on an account without a row');
SELECT is((SELECT count(*)::int FROM institution.notification_muted_kinds), 0, 'that wrote no row');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE action = 'mute'), 0, 'and no audit row');
SELECT is(pg_temp.mute('ana', $$ARRAY['questionnaire_opened', 'comment_posted', 'message_posted']$$),
  '{comment_posted,message_posted,questionnaire_opened}', 'Ana sets three in any order and gets them in the fixed order');
SELECT is(pg_temp.muted('ana'), '{comment_posted,message_posted,questionnaire_opened}', 'she reads them back');
SELECT is((SELECT kinds::text FROM audit.notification_state_event WHERE action = 'mute' AND actor_id = pg_temp.id('ana')),
  '{comment_posted,message_posted,questionnaire_opened}', 'one audit row holds the whole set');
SELECT is((SELECT concat_ws(' ', e.institution_id = pg_temp.id('fak_a'), e.notification_id IS NULL, e.snoozed_until IS NULL)
             FROM audit.notification_state_event e WHERE e.action = 'mute'), 't t t', 'it names no notification and no time');
SELECT is(pg_temp.mute('ana', $$ARRAY['message_posted', 'questionnaire_opened', 'comment_posted']$$),
  '{comment_posted,message_posted,questionnaire_opened}', 'the same set in another order');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE action = 'mute'), 1, 'writes no audit row');
SELECT is(pg_temp.mute('ana', $$'{comment_posted,message_posted,questionnaire_opened}'$$),
  '{comment_posted,message_posted,questionnaire_opened}', 'the same set as a literal');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE action = 'mute'), 1, 'writes none either');
SELECT is(substr(pg_temp.mute('ana', c.arg), 1, 5), 'ZD422', format('Ana sets %s: ZD422', c.label))
FROM (VALUES ('an unknown kind', $$ARRAY['comment_posted', 'nonsense']$$), ('only an unknown kind', $$ARRAY['nonsense']$$),
             ('a kind in capitals', $$ARRAY['Comment_posted']$$),
             ('a duplicate', $$ARRAY['comment_posted', 'comment_posted']$$), ('a null element', $$ARRAY['comment_posted', NULL]::text[]$$),
             ('only a null element', $$ARRAY[NULL]::text[]$$), ('null', $$NULL::text[]$$),
             ('a two-dimensional array', $$ARRAY[['comment_posted'], ['message_posted']]$$),
             ('a two-dimensional column', $$ARRAY[['comment_posted', 'message_posted']]$$)) AS c (label, arg);
SELECT is(pg_temp.mute('ana', $$ARRAY['nonsense']$$), 'ZD422: invalid input', 'the error carries no input');
SELECT is(pg_temp.muted('ana'), '{comment_posted,message_posted,questionnaire_opened}', 'a refused set changed nothing');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE action = 'mute'), 1, 'and wrote no audit row');
SELECT is(pg_temp.muted('dora'), '{}', 'Dora still mutes nothing');
SELECT is(pg_temp.muted('tomo'), '{}', 'nor does Tomo');
SELECT is(pg_temp.mute('dora', $$ARRAY['deadline_reminder']$$), '{deadline_reminder}', 'Dora mutes one');
SELECT is(pg_temp.mute('tomo', $$ARRAY['slot_proposed', 'course_handover']$$), '{course_handover,slot_proposed}', 'Tomo, of another institution, mutes two');
SELECT is(pg_temp.muted('ana') || ' ' || pg_temp.muted('dora') || ' ' || pg_temp.muted('tomo') || ' ' || pg_temp.muted('vesna'),
  '{comment_posted,message_posted,questionnaire_opened} {deadline_reminder} {course_handover,slot_proposed} {}',
  'each account sees only its own');
SELECT is(pg_temp.mute('ana', $$'{}'$$), '{}', 'Ana mutes nothing again');
SELECT is(pg_temp.muted('ana'), '{}', 'her set is empty');
SELECT is((SELECT count(*)::int FROM institution.notification_muted_kinds WHERE user_id = pg_temp.id('ana')), 1, 'in the one row she has');
SELECT is((SELECT string_agg(kinds::text, ' ' ORDER BY occurred_at, id) FROM audit.notification_state_event
            WHERE action = 'mute' AND actor_id = pg_temp.id('ana')), '{comment_posted,message_posted,questionnaire_opened} {}',
  'the change to none is audited');
SELECT is(pg_temp.muted('dora') || ' ' || pg_temp.muted('tomo'), '{deadline_reminder} {course_handover,slot_proposed}',
  'the others are unchanged');
SELECT is((SELECT count(*)::int FROM institution.notification_muted_kinds), 3, 'three accounts have a row');
SELECT throws_ok($$ INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
  VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), '{message_posted,comment_posted}') $$, '23514', NULL,
  'the table itself refuses kinds out of order');
SELECT throws_ok($$ INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
  VALUES (pg_temp.id('vesna'), pg_temp.id('fak_b'), '{}') $$, '23503', NULL, 'and a user of another institution');

-- 8. The trail is append-only, even for its owner.
CREATE TEMP TABLE audit_rows AS SELECT count(*) AS n FROM audit.notification_state_event;
SELECT throws_ok($$ UPDATE audit.notification_state_event SET action = 'archive' $$, NULL, NULL, 'the trail refuses an update');
SELECT throws_ok($$ DELETE FROM audit.notification_state_event $$, NULL, NULL, 'the trail refuses a delete');
SELECT throws_ok($$ TRUNCATE audit.notification_state_event $$, NULL, NULL, 'the trail refuses a truncate');
SELECT is((SELECT count(*) FROM audit.notification_state_event), (SELECT n FROM audit_rows), 'every row is still there');
SELECT throws_ok($$ INSERT INTO audit.notification_state_event (institution_id, actor_id, action, notification_id, snoozed_until)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('ana'), 'snooze', pg_temp.id('na1'), NULL) $$, '23514', NULL, 'a snooze row needs a time');
SELECT throws_ok($$ INSERT INTO audit.notification_state_event (institution_id, actor_id, action, kinds)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('ana'), 'mute', '{nonsense}') $$, '23514', NULL, 'a mute row needs known kinds');

SELECT * FROM finish();
ROLLBACK;
