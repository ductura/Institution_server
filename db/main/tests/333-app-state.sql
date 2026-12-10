-- SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064): the application switch
-- (20261221880000_app_state.sql). Anyone reads the state, no session needed;
-- only an operator (identity.platform_operator, Petra below) switches it,
-- always with a reason, and every switch is one row of the log that no role
-- changes or removes. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: what each function gives and who may call it.
SELECT is(pg_get_function_result('app.app_state()'::regprocedure),
  'TABLE(state text, message text, changed_at timestamp with time zone)',
  'the public read has the state, the message and the time, never the reason or who');
SELECT is(pg_get_function_result(f::regprocedure),
  'TABLE(change_id bigint, state text, message text, reason text, changed_at timestamp with time zone,'
  ' changed_by uuid, changed_by_institution uuid)',
  f || ': a row of the log has the state, the message, the reason, when and who')
FROM unnest(ARRAY['app.set_app_state(text,text,text)', 'app.app_state_changes()']) f;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.app_state()', 'app.set_app_state(text,text,text)', 'app.app_state_changes()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the switch');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.app_state_operator()', 'identity.refuse_app_state_change_rewrite()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the helpers of the switch are private to their owner');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on app or identity');

-- 2. The log: forced RLS, only its owner reads and appends, nobody rewrites.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'app_state_change has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.app_state_change'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ' ORDER BY policyname)
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'app_state_change'),
  'app_state_change_owner_append INSERT ductus_identity | app_state_change_owner_read SELECT ductus_identity',
  'the only policies let the owner read and append');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.app_state_change', p.priv)
                      AND NOT (r.rolname = 'ductus_identity' AND p.priv IN ('SELECT', 'INSERT')) $$,
  'no role but the owner holds a right on the log, and the owner only reads and appends');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.app_state_change $$),
  '42501: permission denied for table app_state_change', 'the web role cannot read the log directly');
SELECT is(pg_temp.ask('petra', $$ INSERT INTO identity.app_state_change (state, reason, changed_by, changed_by_institution)
                                  VALUES ('stopped', 'direct', {petra}, {fak_b}) RETURNING 'x' $$),
  '42501: permission denied for table app_state_change', 'nor write it, not even an operator''s session');

-- 3. Before the first switch the application runs, for anyone.
SELECT is(pg_temp.ask(c.actor, $$ SELECT state || ' ' || coalesce(message, '-') || ' ' || (changed_at IS NULL)::text
                                  FROM app.app_state() $$),
  'running - true', format('%s reads running before any switch', c.actor))
FROM (VALUES ('anon'), ('ana'), ('iva'), ('closed')) AS c (actor);

-- The superuser of this test, as the owner of the platform would, makes Petra
-- (a teacher of fak-b) an operator.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));

-- 4. Who may switch: only the operator; the administrator and every other account ZD403.
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.set_app_state('stopped', 'planned work', NULL) $$),
  c.result, format('%s stops the application: %s', c.actor, c.result))
FROM (VALUES
  ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('vesna', 'ZD403: forbidden'),
  ('marko', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
  ('nina', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.app_state_changes()'), c.result,
  format('%s reads the log of the switch: %s', c.actor, c.result))
FROM (VALUES
  ('petra', '0'), ('iva', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);

-- 5. The shape: a reason is required, 3 to 500 characters, no control
-- character and no space at either end; a message is null or 1 to 280.
SELECT is(pg_temp.ask('petra', format('SELECT count(*)::text FROM app.set_app_state(%L, %L, %L)', c.state, c.reason, c.message)),
  'ZD422: invalid input', format('the operator is refused %s', c.what))
FROM (VALUES
  ('paused', 'planned work', NULL, 'a state outside running and stopped'),
  (NULL, 'planned work', NULL, 'no state'),
  ('stopped', NULL, NULL, 'no reason'),
  ('stopped', 'ok', NULL, 'a reason of two characters'),
  ('stopped', repeat('r', 501), NULL, 'a reason of 501 characters'),
  ('stopped', ' planned work', NULL, 'a reason with a leading space'),
  ('stopped', 'planned work ', NULL, 'a reason with a trailing space'),
  ('stopped', E'planned\nwork', NULL, 'a reason with a line feed'),
  ('stopped', E'planned\u0085work', NULL, 'a reason with a C1 control character'),
  ('stopped', 'planned work', '', 'an empty message'),
  ('stopped', 'planned work', repeat('m', 281), 'a message of 281 characters'),
  ('stopped', 'planned work', E'back\tsoon', 'a message with a tab')
) AS c (state, reason, message, what);
SELECT is(pg_temp.ask('petra', $$ SELECT count(*)::text FROM app.set_app_state('running', 'planned work', NULL) $$),
  'ZD409: no change', 'switching to the state it already has changes nothing and logs nothing');
SELECT is((SELECT count(*)::int FROM identity.app_state_change), 0, 'no refused switch left a row');

-- 6. The operator stops the application: one row with the reason and who.
SELECT is(pg_temp.ask('petra', format($$ SELECT state || ' ' || coalesce(message, '-') || ' ' || reason || ' '
                                              || (changed_by = {petra})::text || ' ' || (changed_by_institution = {fak_b})::text
                                         FROM app.set_app_state('stopped', %L, %L) $$, 'database upgrade', 'Back at 18:00.')),
  'stopped Back at 18:00. database upgrade true true', 'Petra stops the application with a reason and a message');
SELECT is(pg_temp.ask(c.actor, $$ SELECT state || ' ' || coalesce(message, '-') || ' ' || (changed_at IS NOT NULL)::text
                                  FROM app.app_state() $$),
  'stopped Back at 18:00. true', format('%s reads stopped and the message, never the reason', c.actor))
FROM (VALUES ('anon'), ('ana'), ('iva')) AS c (actor);
SELECT is(pg_temp.ask('petra', $$ SELECT count(*)::text FROM app.set_app_state('stopped', 'again', 'Back at 18:00.') $$),
  'ZD409: no change', 'stopping it again with the same message is no change');
SELECT is(pg_temp.ask('petra', $$ SELECT state || ' ' || coalesce(message, '-') FROM app.set_app_state('stopped', 'later', 'Back at 19:00.') $$),
  'stopped Back at 19:00.', 'a new message while stopped is a change');
SELECT is(pg_temp.ask('petra', $$ SELECT state || ' ' || coalesce(message, '-') FROM app.set_app_state('running', 'upgrade done', NULL) $$),
  'running -', 'Petra starts it again without a message');
SELECT is(pg_temp.ask('anon', $$ SELECT state || ' ' || coalesce(message, '-') FROM app.app_state() $$),
  'running -', 'anyone reads running again');

-- 7. The log keeps every change, newest first, with its reason and who.
SELECT is(pg_temp.ask('petra', $$ SELECT string_agg(state || ':' || reason || ':' || (changed_by = {petra})::text, ' | ' ORDER BY change_id DESC)
                                    FROM app.app_state_changes() $$),
  'running:upgrade done:true | stopped:later:true | stopped:database upgrade:true',
  'the operator reads the three switches, newest first');
SELECT is(pg_temp.ask('petra', $$ SELECT string_agg(change_id::text, ',') FROM (SELECT change_id FROM app.app_state_changes()) c $$),
  (SELECT string_agg(id::text, ',' ORDER BY id DESC) FROM identity.app_state_change),
  'the log is read in the order of its ids, newest first');

-- 8. Nobody rewrites the log, its owner included; a revoked operator switches nothing.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; UPDATE identity.app_state_change SET reason = 'other' $$,
  '42501', NULL, 'the owner cannot change a row');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; DELETE FROM identity.app_state_change $$,
  '42501', NULL, 'nor remove one');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; TRUNCATE identity.app_state_change $$,
  '42501', NULL, 'nor empty the log');
RESET ROLE;
SELECT is((SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger
            WHERE tgrelid = 'identity.app_state_change'::regclass AND NOT tgisinternal),
  'app_state_change_refuse_row_rewrite,app_state_change_refuse_truncate',
  'the third layer: triggers refuse a rewrite to any role that is not a superuser');
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('petra');
SELECT is(pg_temp.ask('petra', $$ SELECT count(*)::text FROM app.set_app_state('stopped', 'after revocation', NULL) $$),
  'ZD403: forbidden', 'a revoked operator cannot switch');
SELECT is(pg_temp.ask('petra', 'SELECT count(*)::text FROM app.app_state_changes()'),
  'ZD403: forbidden', 'nor read the log');

SELECT * FROM finish();
ROLLBACK;
