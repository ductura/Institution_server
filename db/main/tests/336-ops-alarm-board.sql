-- NF-O-ALARMI-SRV (Ductus#2064; orchestrator 6. 12. 2026.): the operator's
-- board of alarms and incidents (20261221990000_ops_alarm_board.sql). Only the
-- platform operator (a row in identity.platform_operator in force; Lea below)
-- lists the alarms, acknowledges one, opens and updates incidents and reads
-- the journal; every acknowledgment, opening and update is one append-only
-- row of audit.ops_journal. Any account with a session reads the public
-- messages meant for its own institution or for all of them, never another
-- institution's and never a note. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: tables, owner, forced RLS, the owner's policy alone, no right
-- for any other role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.oid::regclass || ' has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid IN ('identity.ops_incident'::regclass, 'audit.ops_journal'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                             ORDER BY tablename)
             FROM pg_policies
            WHERE (schemaname, tablename) IN (('identity', 'ops_incident'), ('audit', 'ops_journal'))),
  'ops_incident ops_incident_owner ALL ductus_identity | ops_journal ops_journal_owner ALL ductus_identity',
  'the owner''s policy is the only one on each table');
SELECT is_empty($$ SELECT r.rolname || ' ' || t.tbl || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['identity.ops_incident', 'audit.ops_journal']) t (tbl)
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, t.tbl, p.priv) $$,
  'no role but the owner holds a right on either table');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.ops_incident $$),
  '42501: permission denied for table ops_incident', 'the web role cannot read the incidents');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO identity.ops_incident (state) VALUES ('investigating') RETURNING 'x' $$),
  '42501: permission denied for table ops_incident', 'nor write one');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.ops_journal $$),
  '42501: permission denied for schema audit', 'the web role cannot read the journal');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.ops_alarm $$),
  '42501: permission denied for table ops_alarm', 'nor the alarms themselves');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'),
  'after the migration the owner keeps no CREATE on app, identity or audit');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_ops_alarms(integer)', 'app.operator_ops_alarm_acknowledge(uuid)',
        'app.operator_ops_incident_open(uuid,uuid,text,text,text)', 'app.operator_ops_incident_update(uuid,text,text,text)',
        'app.operator_ops_incidents(integer)', 'app.operator_ops_journal(integer)', 'app.my_ops_notices()',
        'identity.ops_incident_guard()', 'identity.ops_text_valid(text,integer)']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_ops_alarms(integer)', 'ductus_app app.operator_ops_alarm_acknowledge(uuid)',
        'ductus_app app.operator_ops_incident_open(uuid,uuid,text,text,text)',
        'ductus_app app.operator_ops_incident_update(uuid,text,text,text)',
        'ductus_app app.operator_ops_incidents(integer)', 'ductus_app app.operator_ops_journal(integer)',
        'ductus_app app.my_ops_notices()',
        'ductus_identity app.operator_ops_alarms(integer)', 'ductus_identity app.operator_ops_alarm_acknowledge(uuid)',
        'ductus_identity app.operator_ops_incident_open(uuid,uuid,text,text,text)',
        'ductus_identity app.operator_ops_incident_update(uuid,text,text,text)',
        'ductus_identity app.operator_ops_incidents(integer)', 'ductus_identity app.operator_ops_journal(integer)',
        'ductus_identity app.my_ops_notices()', 'ductus_identity identity.ops_incident_guard()',
        'ductus_identity identity.ops_text_valid(text,integer)'],
  'the web role executes the seven RPCs only; the helpers are the owner''s alone');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('operator_ops_alarms', 'operator_ops_alarm_acknowledge', 'operator_ops_incident_open',
                          'operator_ops_incident_update', 'operator_ops_incidents', 'operator_ops_journal',
                          'my_ops_notices')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the seven RPCs are SECURITY DEFINER of the identity role with an empty search_path');
-- Alarms stay kinds of the system: no column of either table names a person,
-- a work or a submission (PRODUCT §5 and §3).
SELECT is_empty(
  $$ SELECT table_schema || '.' || table_name || '.' || column_name FROM information_schema.columns
      WHERE (table_schema, table_name) IN (('identity', 'ops_incident'), ('audit', 'ops_journal'))
        AND column_name ~ '(user|student|teacher|work|submission|score|risk|percent|suspic|rank)' $$,
  'no column names a person, a work, a score or a ranking');

-- 2. Lea (administrator of fak-b) is the platform operator, made by the
-- superuser of this test as the owner of the platform would. Two alarms of the
-- system: the storage one open, the database one closed.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
INSERT INTO identity.ops_alarm (id, kind, category, first_raised_at, last_raised_at, raise_count, resolved_at) VALUES
  ('00000000-0000-4000-8000-00000000a1a1', 'ready_storage', 'operational', now() - interval '10 minutes',
   now() - interval '5 minutes', 2, NULL),
  ('00000000-0000-4000-8000-00000000a1a2', 'ready_database', 'operational', now() - interval '2 hours',
   now() - interval '2 hours', 1, now() - interval '1 hour');
INSERT INTO ref VALUES ('alarm_open', '00000000-0000-4000-8000-00000000a1a1'),
                       ('alarm_closed', '00000000-0000-4000-8000-00000000a1a2');
CREATE FUNCTION pg_temp.journal(p_kind text DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.ops_journal WHERE p_kind IS NULL OR kind = p_kind $$;

-- 3. Who may call the operator RPCs: the operator only; without a session nobody.
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD403: forbidden',
  format('%s: %s -> forbidden', a.actor, q.call))
FROM (VALUES ('vesna'), ('iva'), ('boris'), ('petra'), ('tomo'), ('ana')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_ops_alarms(10)'),
  ('app.operator_ops_alarm_acknowledge({alarm_open})'),
  ('app.operator_ops_incident_open(NULL, NULL, ''investigating'', ''n'', NULL)'),
  ('app.operator_ops_incident_update({nobody}, ''monitoring'', ''n'', NULL)'),
  ('app.operator_ops_incidents(10)'),
  ('app.operator_ops_journal(10)')
) AS q (call);
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD401: not authenticated',
  format('%s: %s without a session', a.actor, q.call))
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_ops_alarms(10)'), ('app.operator_ops_alarm_acknowledge({alarm_open})'),
  ('app.operator_ops_incident_open(NULL, NULL, ''investigating'', ''n'', NULL)'),
  ('app.operator_ops_incident_update({nobody}, ''monitoring'', ''n'', NULL)'),
  ('app.operator_ops_incidents(10)'), ('app.operator_ops_journal(10)'), ('app.my_ops_notices()')
) AS q (call);
SELECT is(pg_temp.journal(), 0::bigint, 'the refused calls left no journal row');
SELECT is((SELECT count(*) FROM identity.ops_incident), 0::bigint, 'nor an incident');
-- A revoked operator is no operator.
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_alarms(10)'),
  'ZD403: forbidden', 'a revoked operator reads no alarm');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_alarm_acknowledge({alarm_open})'),
  'ZD403: forbidden', 'nor acknowledges one');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');

-- 4. The alarms: the open one first, each with no acknowledgment yet.
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(a.kind || ':' || (a.resolved_at IS NULL)::text || ':'
                                                  || coalesce(a.acknowledged_by::text, '-'), ',')
                                  FROM app.operator_ops_alarms(10) a $$),
  'ready_storage:true:-,ready_database:false:-', 'the open alarm first, then the closed one, none acknowledged');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_ops_alarms(%s)', c.lim)), c.result,
  format('alarms with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '1'), ('1001', '2')) AS c (lim, result);

-- 5. Acknowledgment: once per alarm, in the journal with the operator.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_alarm_acknowledge(NULL)'),
  'ZD422: invalid input', 'acknowledging NULL: invalid input');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_alarm_acknowledge({nobody})'),
  'ZD404: not found', 'acknowledging an unknown alarm: not found');
SELECT is(pg_temp.ask('lea', $$ SELECT k.changed::text || ' ' || (k.acknowledged_by = {lea}::uuid)::text
                                       || ' ' || (k.operator_id = {lea}::uuid)::text
                                  FROM app.operator_ops_alarm_acknowledge({alarm_open}) k $$),
  'true true true', 'the operator acknowledges the open alarm');
SELECT is(pg_temp.ask('lea', $$ SELECT k.changed::text FROM app.operator_ops_alarm_acknowledge({alarm_open}) k $$),
  'false', 'again: no change');
SELECT is(pg_temp.journal('alarm_acknowledged'), 1::bigint, 'one acknowledgment in the journal');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(coalesce(a.acknowledged_by::text, '-'), ',')
                                  FROM app.operator_ops_alarms(10) a $$),
  pg_temp.id('lea')::text || ',-', 'the list shows who acknowledged the open alarm, the closed one stays without');
SELECT is(pg_temp.ask('lea', $$ SELECT k.changed::text FROM app.operator_ops_alarm_acknowledge({alarm_closed}) k $$),
  'true', 'a closed alarm can be acknowledged too');
SELECT is((SELECT raise_count || ' ' || (resolved_at IS NULL)::text FROM identity.ops_alarm WHERE kind = 'ready_storage'),
  '2 true', 'an acknowledgment changes nothing of the alarm itself');

-- 6. Opening incidents: input.
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_ops_incident_open(%s)', c.args)), c.result,
  format('open(%s): %s', c.args, c.result))
FROM (VALUES
  ('NULL, NULL, ''resolved'', ''n'', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''unknown'', ''n'', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, NULL, ''n'', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', NULL, NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', '''', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', '' n'', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', E''a\tb'', NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', repeat(''x'', 2001), NULL', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', ''n'', repeat(''x'', 501)', 'ZD422: invalid input'),
  ('NULL, NULL, ''investigating'', ''n'', ''''', 'ZD422: invalid input'),
  ('{nobody}, NULL, ''investigating'', ''n'', NULL', 'ZD404: not found'),
  ('NULL, {nobody}, ''investigating'', ''n'', NULL', 'ZD404: not found')
) AS c (args, result);
SELECT is((SELECT count(*) FROM identity.ops_incident), 0::bigint, 'the refused openings left no incident');

-- An incident of fak-a with a public message, one for every institution, one
-- of fak-b without a message.
SELECT is(pg_temp.ask('lea', $$ SELECT (i.institution_id = {fak_a}::uuid)::text || ' ' || i.state || ' '
                                       || (i.alarm_id = {alarm_open}::uuid)::text || ' ' || (i.resolved_at IS NULL)::text
                                  FROM app.operator_ops_incident_open({fak_a}, {alarm_open}, 'investigating',
                                         E'Spremište ne odgovara.\nProvjeravamo.', 'Predaja kasni za fak-a.') i $$),
  'true investigating true true', 'the operator opens an incident of fak-a on the open alarm');
SELECT is(pg_temp.ask('lea', $$ SELECT (i.institution_id IS NULL)::text FROM app.operator_ops_incident_open(
                                         NULL, NULL, 'identified', 'Održavanje mreže.', 'Kratki prekidi rada.') i $$),
  'true', 'an incident for every institution');
SELECT is(pg_temp.ask('lea', $$ SELECT i.state FROM app.operator_ops_incident_open(
                                         {fak_b}, NULL, 'monitoring', 'Interna provjera.', NULL) i $$),
  'monitoring', 'an incident of fak-b without a public message');
SELECT is(pg_temp.journal('incident_opened'), 3::bigint, 'three openings in the journal');
SELECT is((SELECT string_agg(j.note, '|' ORDER BY j.occurred_at) FROM audit.ops_journal j WHERE j.kind = 'incident_opened'),
  E'Spremište ne odgovara.\nProvjeravamo.|Održavanje mreže.|Interna provjera.', 'each with its note');
SELECT is((SELECT count(*) FROM audit.ops_journal j WHERE j.operator_id <> pg_temp.id('lea')), 0::bigint,
  'every journal row names the operator');

-- 7. Public messages: own institution and every institution, never another's.
INSERT INTO ref SELECT 'inc_a', id::text FROM identity.ops_incident WHERE institution_id = pg_temp.id('fak_a');
INSERT INTO ref SELECT 'inc_all', id::text FROM identity.ops_incident WHERE institution_id IS NULL;
INSERT INTO ref SELECT 'inc_b', id::text FROM identity.ops_incident WHERE institution_id = pg_temp.id('fak_b');
SELECT is(pg_temp.ask(c.actor, $$ SELECT string_agg(n.public_message || ':' || n.everyone::text, '|' ORDER BY n.everyone, n.public_message)
                                    FROM app.my_ops_notices() n $$), c.result,
  format('%s reads %s', c.actor, c.why))
FROM (VALUES
  ('iva', 'Predaja kasni za fak-a.:false|Kratki prekidi rada.:true', 'its own institution''s message and the common one'),
  ('ana', 'Predaja kasni za fak-a.:false|Kratki prekidi rada.:true', 'the same as a student'),
  ('lea', 'Kratki prekidi rada.:true', 'only the common one: fak-a''s is another institution''s, fak-b''s has no message'),
  ('tomo', 'Kratki prekidi rada.:true', 'only the common one')
) AS c (actor, result, why);
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM app.my_ops_notices() n WHERE n.incident_id = {inc_a}::uuid $$),
  '0', 'another institution''s incident is not there at all');

-- 8. Updates: a new state, note and message; resolved closes it for good.
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_ops_incident_update(%s)', c.args)), c.result,
  format('update(%s): %s', c.args, c.result))
FROM (VALUES
  ('NULL, ''monitoring'', ''n'', NULL', 'ZD422: invalid input'),
  ('{inc_a}, ''unknown'', ''n'', NULL', 'ZD422: invalid input'),
  ('{inc_a}, ''monitoring'', NULL, NULL', 'ZD422: invalid input'),
  ('{inc_a}, ''monitoring'', ''n '', NULL', 'ZD422: invalid input'),
  ('{nobody}, ''monitoring'', ''n'', NULL', 'ZD404: not found')
) AS c (args, result);
SELECT is(pg_temp.ask('lea', $$ SELECT i.state || ' ' || coalesce(i.public_message, '-') || ' ' || (i.resolved_at IS NULL)::text
                                  FROM app.operator_ops_incident_update({inc_a}, 'monitoring', 'Spremište se oporavlja.', NULL) i $$),
  'monitoring - true', 'the operator moves the incident on and takes the public message back');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.my_ops_notices() n WHERE n.incident_id = {inc_a}::uuid'),
  '0', 'without a message fak-a no longer sees it');
SELECT is(pg_temp.ask('lea', $$ SELECT i.state || ' ' || (i.resolved_at = i.updated_at)::text
                                  FROM app.operator_ops_incident_update({inc_a}, 'resolved', 'Riješeno.', 'Rad je ponovno uredan.') i $$),
  'resolved true', 'the operator resolves it, at the time of the update');
SELECT is(pg_temp.ask('iva', $$ SELECT n.state || ' ' || n.public_message FROM app.my_ops_notices() n WHERE n.incident_id = {inc_a}::uuid $$),
  'resolved Rad je ponovno uredan.', 'a resolved incident with a message stays visible to its institution');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_ops_incident_update({inc_a}, 'monitoring', 'Opet.', NULL) $$),
  'ZD409: conflict', 'a resolved incident is closed for good');
SELECT is(pg_temp.journal('incident_updated'), 2::bigint, 'two updates in the journal, the refused one left none');
SELECT is((SELECT string_agg(j.state || ':' || j.note, '|' ORDER BY j.occurred_at) FROM audit.ops_journal j
            WHERE j.incident_id = (SELECT val::uuid FROM ref WHERE name = 'inc_a')),
  E'investigating:Spremište ne odgovara.\nProvjeravamo.|monitoring:Spremište se oporavlja.|resolved:Riješeno.',
  'the journal holds every state and note of the incident in order');

-- A message resolved more than 7 days ago is no longer shown.
INSERT INTO identity.ops_incident (institution_id, state, public_message, opened_at, updated_at, resolved_at)
VALUES (NULL, 'resolved', 'Staro.', now() - interval '9 days', now() - interval '8 days', now() - interval '8 days');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.my_ops_notices() n WHERE n.public_message = 'Staro.' $$),
  '0', 'a message resolved 8 days ago is not shown');

-- 9. The operator's lists.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_incidents(10)'), '4', 'four incidents');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_ops_incidents(1)'), '1', 'a limit of 1 shows one');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(j.kind, ',') FROM app.operator_ops_journal(10) j $$),
  'incident_updated,incident_updated,incident_opened,incident_opened,incident_opened,alarm_acknowledged,alarm_acknowledged',
  'the journal, newest first');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_ops_%s(%s)', c.fn, c.lim)), 'ZD422: invalid input',
  format('%s with a limit of %s: invalid input', c.fn, c.lim))
FROM (VALUES ('incidents'), ('journal')) AS f (fn)
CROSS JOIN (VALUES ('0'), ('1002'), ('NULL')) AS l (lim)
CROSS JOIN LATERAL (SELECT f.fn, l.lim) AS c;

-- 10. Nothing is changed behind the RPCs: not by the owner either.
SELECT is(left(pg_temp.ask_as('ductus_identity', 'lea', c.sql), 5), c.code, c.why)
FROM (VALUES
  ($$ UPDATE identity.ops_incident SET state = 'monitoring' WHERE resolved_at IS NOT NULL $$, 'ZD409',
   'a resolved incident cannot be changed'),
  ($$ DELETE FROM identity.ops_incident $$, 'ZD409', 'nor deleted'),
  ($$ TRUNCATE identity.ops_incident $$, 'ZD409', 'nor truncated'),
  ($$ UPDATE identity.ops_incident SET institution_id = NULL WHERE resolved_at IS NULL AND institution_id IS NOT NULL $$,
   'ZD409', 'an open incident keeps its institution'),
  ($$ UPDATE audit.ops_journal SET note = 'x' $$, 'ZD403', 'the journal cannot be changed'),
  ($$ DELETE FROM audit.ops_journal $$, 'ZD403', 'nor emptied'),
  ($$ INSERT INTO audit.ops_journal (kind, alarm_id, note, operator_id)
      VALUES ('alarm_acknowledged', {alarm_closed}, 'x', gen_random_uuid()) $$, '23514', 'an acknowledgment carries no note'),
  ($$ INSERT INTO audit.ops_journal (kind, incident_id, state, operator_id)
      VALUES ('incident_updated', {inc_b}, 'monitoring', gen_random_uuid()) $$, '23514', 'an incident row carries its note')
) AS c (sql, code, why);
SELECT is(pg_temp.journal(), 7::bigint, 'the journal still holds its seven rows');

SELECT * FROM finish();
ROLLBACK;
