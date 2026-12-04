-- SRV-OBAV-ARHIVA-MENTOR (Ductus#2063, Daniel 4. 12.): a notice that a mentorship opened is archived,
-- snoozed and restored like every other kind, by its recipient only (C-23). The mentor, an
-- administrator, another student, another institution, an unknown and a null id get the one ZD403,
-- change nothing and write no trail. institution.own_notification_for_update names the kinds that
-- may: exactly the kinds of the store, each of which has a list that gives the state; a kind added
-- later is refused until it gets one. Personas of institution.inc and mentorship.inc: Vesna teaches
-- K1 of fak-a, Iva administers fak-a, Ana and Dora study in K1, Tomo studies in K3 of fak-b. Every
-- person, work and identifier is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.row_state(p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT (n.archived_at IS NOT NULL)::text || ' ' || (n.snoozed_until IS NOT NULL)::text
    FROM institution.notification n WHERE n.id = pg_temp.id(p_name)
$f$;
CREATE FUNCTION pg_temp.archive(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.archive_notification(%s)::text',
    CASE WHEN p_name = 'NULL' THEN 'NULL' ELSE '{' || p_name || '}' END))
$f$;
CREATE FUNCTION pg_temp.snooze(p_actor text, p_name text, p_until text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.snooze_notification(%s, %s)::text',
    CASE WHEN p_name = 'NULL' THEN 'NULL' ELSE '{' || p_name || '}' END, p_until))
$f$;
CREATE FUNCTION pg_temp.restore(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.restore_notification(%s)::text',
    CASE WHEN p_name = 'NULL' THEN 'NULL' ELSE '{' || p_name || '}' END))
$f$;
-- The trail in order: action and author.
CREATE FUNCTION pg_temp.events() RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce(string_agg(e.action || ':' || p.name, ', ' ORDER BY e.occurred_at, e.id), '')
    FROM audit.notification_state_event e JOIN person p ON p.id = e.actor_id
$f$;

INSERT INTO ref VALUES
  ('t1', (now() + interval '1 day')::text), ('t2', (now() + interval '2 days')::text);

-- An assignment points to its current version, a deferred key: as in a real transaction.
SET CONSTRAINTS ALL DEFERRED;
-- Vesna opens a mentorship for Dora; Dora gets the notice (as notifications.mentorship-opened.list.get).
INSERT INTO ref SELECT 'mo', pg_temp.ask('vesna',
  $$ SELECT app.open_mentorship({dora}, 'master_thesis', 'Izmišljena tema o pčelama') $$);
INSERT INTO ref SELECT 'nm', n.id::text FROM institution.notification n
 WHERE n.kind = 'mentorship_opened' AND n.recipient_id = pg_temp.id('dora') AND n.target_id = pg_temp.id('mo');
SELECT is((SELECT count(*)::int FROM ref WHERE name = 'nm'), 1, 'Dora has the notice of the opened mentorship');
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(id::text, ',') FROM institution.list_mentorship_notifications(NULL) $$),
  (SELECT val FROM ref WHERE name = 'nm'), 'her mentorship list gives it');

-- 1. Catalogue: the helper keeps its owner, its empty search_path, its lock and its privileges.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef::text, pg_get_userbyid(p.proowner), ('search_path=""' = ANY (p.proconfig))::text,
                    pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid))
     FROM pg_proc p WHERE p.oid = 'institution.own_notification_for_update(uuid,uuid)'::regprocedure),
  'false ductus_identity true p_user uuid, p_id uuid TABLE(archived_at timestamp with time zone, snoozed_until timestamp with time zone)',
  'own_notification_for_update: not a definer, the identity owner, an empty search_path, the same signature');
SELECT ok(pg_get_functiondef('institution.own_notification_for_update(uuid,uuid)'::regprocedure) ~ 'FOR UPDATE'
      AND pg_get_functiondef('institution.own_notification_for_update(uuid,uuid)'::regprocedure) ~ 'ZD403',
  'it still locks the row and refuses with ZD403');
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth',
                                'ductus_test_stranger', 'ductus_migrator', 'public']) r
      WHERE has_function_privilege(r, 'institution.own_notification_for_update(uuid,uuid)', 'EXECUTE') $$,
  'no role besides its owner executes it');
SELECT is(
  (SELECT string_agg(r || ' ' || f, ', ' ORDER BY r, f)
     FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth', 'public']) r
     CROSS JOIN unnest(ARRAY['institution.archive_notification(uuid)', 'institution.snooze_notification(uuid,timestamptz)',
                             'institution.restore_notification(uuid)']) f
    WHERE has_function_privilege(r, f, 'EXECUTE')),
  'ductus_app institution.archive_notification(uuid), ductus_app institution.restore_notification(uuid), '
    || 'ductus_app institution.snooze_notification(uuid,timestamptz)',
  'the three changes stay executable by the web role only');

-- 2. Parity: the kinds that may be archived are the kinds of the store, in the fixed order of
-- notification_kind_order() (the muted kinds and the contract's NOTIFICATION_KINDS), and none else.
SELECT is(
  ARRAY(SELECT m[1] FROM regexp_matches(
          substring(pg_get_functiondef('institution.own_notification_for_update(uuid,uuid)'::regprocedure)
                    FROM 'n\.kind IN \(([^)]*)\)'), '''([a-z_]+)''', 'g') m),
  institution.notification_kind_order(),
  'the allowed list names every kind of notification_kind_order(), in its order');
SELECT is(
  ARRAY(SELECT m[1] FROM regexp_matches(
          (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
            WHERE c.conrelid = 'institution.notification'::regclass AND c.conname = 'notification_kind_check'),
          '''([a-z_]+)''::text', 'g') m),
  institution.notification_kind_order(),
  'and every kind the store accepts');
-- Each kind, one notification of Ana's, archived, snoozed and restored by her.
INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
SELECT p.institution_id, p.id, k.kind,
       k.kind || ':' || u.v || CASE k.kind WHEN 'assignment_version' THEN ':1'
                                           WHEN 'deadline_reminder' THEN ':' || lpad('1', 20, '0') ELSE '' END,
       u.v::uuid
  FROM person p, unnest(institution.notification_kind_order()) WITH ORDINALITY k (kind, n),
       LATERAL (SELECT '0b000000-0000-4000-8000-0000000000' || lpad(k.n::text, 2, '0') AS v) u
 WHERE p.name = 'ana';
INSERT INTO ref SELECT 'k_' || n.kind, n.id::text FROM institution.notification n
 WHERE n.recipient_id = pg_temp.id('ana') AND n.target_id::text LIKE '0b000000-%';
SELECT is(pg_temp.archive('ana', 'k_' || k.kind) || pg_temp.snooze('ana', 'k_' || k.kind, '{t1}::timestamptz')
            || pg_temp.row_state('k_' || k.kind) || pg_temp.restore('ana', 'k_' || k.kind) || pg_temp.row_state('k_' || k.kind),
          'true truefalse false', format('Ana archives, snoozes and restores her %s notification', k.kind))
  FROM unnest(institution.notification_kind_order()) k (kind);
SELECT is((SELECT count(*)::int FROM audit.notification_state_event e WHERE e.actor_id = pg_temp.id('ana')),
          3 * cardinality(institution.notification_kind_order()), 'each change of each kind is in the trail once');

-- 3. Every other actor on Dora's notice: the same ZD403 (ZD401 without a session), nothing changes.
SELECT is(substr(pg_temp.archive(c.actor, 'nm'), 1, 5) || ' ' || substr(pg_temp.snooze(c.actor, 'nm', '{t1}::timestamptz'), 1, 5)
            || ' ' || substr(pg_temp.restore(c.actor, 'nm'), 1, 5),
          c.result, format('%s archives, snoozes and restores the notice of Dora: %s', c.label, c.result))
FROM (VALUES ('vesna', 'the mentor Vesna', 'ZD403 ZD403 ZD403'), ('iva', 'the administrator Iva', 'ZD403 ZD403 ZD403'),
             ('ana', 'the other student Ana', 'ZD403 ZD403 ZD403'), ('tomo', 'Tomo of another institution', 'ZD403 ZD403 ZD403'),
             ('marko', 'another teacher Marko', 'ZD403 ZD403 ZD403'),
             ('anon', 'a request without a session', 'ZD401 ZD401 ZD401'),
             ('expired', 'an expired session', 'ZD401 ZD401 ZD401')) AS c (actor, label, result);
SELECT is(substr(pg_temp.archive('dora', c.id), 1, 5) || ' ' || substr(pg_temp.snooze('dora', c.id, '{t1}::timestamptz'), 1, 5)
            || ' ' || substr(pg_temp.restore('dora', c.id), 1, 5),
          'ZD403 ZD403 ZD403', format('Dora with %s: ZD403', c.label))
FROM (VALUES ('nobody', 'an unknown id'), ('NULL', 'a null id'), ('k_mentorship_opened', 'Ana''s notice')) AS c (id, label);
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.archive_notification({nm})::text $$), 'ZD403: forbidden',
  'the error carries no input');
SELECT is(pg_temp.row_state('nm'), 'false false', 'no refused call changed the notice');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event e WHERE e.actor_id <> pg_temp.id('ana')), 0,
  'no refused call wrote a trail row');

-- 4. Dora, the recipient: archive keeps the first time, snooze is in (now, now + 30 days], restore
-- clears both and leaves readAt alone; a change writes one row, a repeat none.
SELECT is(pg_temp.ask('dora', $$ SELECT institution.read_notification({nm})::text $$), 'true', 'Dora reads the notice');
INSERT INTO ref SELECT 'read_nm', read_at::text FROM institution.notification WHERE id = pg_temp.id('nm');
SELECT is(pg_temp.archive('dora', 'nm'), '', 'Dora archives her notice');
SELECT is(pg_temp.row_state('nm'), 'true false', 'it is archived');
INSERT INTO ref SELECT 'arch_nm', archived_at::text FROM institution.notification WHERE id = pg_temp.id('nm');
SELECT is(pg_temp.archive('dora', 'nm'), '', 'she archives it again');
SELECT is((SELECT archived_at = (SELECT val::timestamptz FROM ref WHERE name = 'arch_nm')
             FROM institution.notification WHERE id = pg_temp.id('nm')), true, 'the first time stays');
SELECT is(pg_temp.events() ~ 'archive:dora$' AND pg_temp.events() !~ 'archive:dora, archive:dora', true,
  'one archive row by Dora, none for the repeat');
SELECT is(substr(pg_temp.snooze('dora', 'nm', c.until), 1, 5), 'ZD422', format('Dora snoozes until %s: ZD422', c.label))
FROM (VALUES ('the past', $$now() - interval '1 hour'$$), ('now', 'now()'), ('null', 'NULL::timestamptz'),
             ('31 days ahead', $$now() + interval '31 days'$$)) AS c (label, until);
SELECT is(pg_temp.snooze('dora', 'nm', '{t1}::timestamptz'), '', 'Dora snoozes it until tomorrow');
SELECT is(pg_temp.snooze('dora', 'nm', '{t1}::timestamptz'), '', 'the same time again');
SELECT is(pg_temp.snooze('dora', 'nm', '{t2}::timestamptz'), '', 'another time');
SELECT is(pg_temp.ask('dora', $$ SELECT concat_ws(' ', s.archived_at IS NOT NULL, s.snoozed_until = {t2}::timestamptz)
                                  FROM institution.notification_states(ARRAY[{nm}]::uuid[]) s $$),
  't t', 'her states read archived and snoozed until the other time');
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM institution.notification_states(ARRAY[{nm}]::uuid[]) $$), '0',
  format('%s reads no state of it', c.actor))
FROM (VALUES ('vesna'), ('iva'), ('ana'), ('tomo')) AS c (actor);
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM institution.list_mentorship_notifications(NULL) $$), '1',
  'the mentorship list still gives the archived and snoozed notice');
SELECT is(pg_temp.restore('dora', 'nm'), '', 'Dora restores it');
SELECT is(pg_temp.row_state('nm'), 'false false', 'out of the archive and no longer snoozed');
SELECT is((SELECT read_at = (SELECT val::timestamptz FROM ref WHERE name = 'read_nm')
             FROM institution.notification WHERE id = pg_temp.id('nm')), true, 'restore leaves readAt alone');
SELECT is(pg_temp.restore('dora', 'nm'), '', 'restoring it again');
SELECT is((SELECT string_agg(e.action, ' ' ORDER BY e.occurred_at, e.id) FROM audit.notification_state_event e
            WHERE e.actor_id = pg_temp.id('dora')),
  'archive snooze snooze restore', 'Dora''s trail: one row per change, none for a repeat');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event e
            WHERE e.actor_id = pg_temp.id('dora')
              AND (e.notification_id <> pg_temp.id('nm') OR e.institution_id <> pg_temp.id('fak_a') OR e.kinds IS NOT NULL)), 0,
  'each row names the institution and the notice only');

-- 5. A kind added later is outside the list: refused with the same ZD403 until its list gives the state.
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
SELECT p.institution_id, p.id, 'future_kind', 'future_kind:0c000000-0000-4000-8000-000000000001',
       '0c000000-0000-4000-8000-000000000001'::uuid
  FROM person p WHERE p.name = 'dora';
INSERT INTO ref SELECT 'nf', id::text FROM institution.notification WHERE kind = 'future_kind';
SELECT is(substr(pg_temp.archive('dora', 'nf'), 1, 5) || ' ' || substr(pg_temp.snooze('dora', 'nf', '{t1}::timestamptz'), 1, 5)
            || ' ' || substr(pg_temp.restore('dora', 'nf'), 1, 5),
  'ZD403 ZD403 ZD403', 'Dora archives, snoozes and restores her notification of an unknown future kind: ZD403');
SELECT is(pg_temp.row_state('nf'), 'false false', 'it stays as it was');
SELECT is((SELECT count(*)::int FROM audit.notification_state_event WHERE notification_id = pg_temp.id('nf')), 0,
  'and no trail row names it');

SET CONSTRAINTS ALL IMMEDIATE;
SELECT * FROM finish();
ROLLBACK;
