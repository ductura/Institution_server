-- MI-ALATI-SRV (Ductus#2064; Daniel 10. 12. 2026.): the network engineer's
-- tools and their trail (20261221820000_network_tools.sql). Only an account
-- with a network engineer appointment in force in its own institution, or a
-- confirmed administrator of it (DOPUNA Ductus#2064 c.7569305021), starts,
-- finishes and reads runs; another institution's run reads as not found; a run
-- changes once, from unfinished to finished, and is never deleted. A row is the
-- run's id, the account's internal id, the tool, two times, the outcome and one
-- number, never a name or an e-mail. All people are invented
-- (fixtures/institution.inc).
-- OP-PRAVA-ALATI (20261222090000_network_tool_repair_admin.sql): a repair
-- (cache_clear) only for the administrator, the caller's role for the tools,
-- and a completed repair of an administrator in the action log.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue and table.
SELECT is(pg_get_function_result('app.network_tool_runs(integer)'::regprocedure),
  'TABLE(run_id uuid, user_id uuid, tool text, started_at timestamp with time zone,'
  ' finished_at timestamp with time zone, outcome text, result_count integer)',
  'a run has its id, the account id, the tool, two times, the outcome and a number, no name');
SELECT is(pg_get_function_result('app.network_tool_begin(text)'::regprocedure),
  'TABLE(run_id uuid, started_at timestamp with time zone, user_id uuid, institution_id uuid, actor_role text)',
  'a start gives the run, its time and the caller''s own account, institution and role');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on app or identity');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'network_tool_run has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.network_tool_run'::regclass;
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.network_tool_run', p.priv) $$,
  'no role but the owner holds a right on network_tool_run');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.network_tool_run $$),
  '42501: permission denied for table network_tool_run', 'the web role cannot read the table');

-- 2. Boris (fak-a) and Tomo (fak-b) become network engineers.
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true',
  'the administrator of fak-a appoints Boris');
SELECT is(pg_temp.ask('lea', 'SELECT identity.appoint_network_engineer({tomo})::text'), 'true',
  'the administrator of fak-b appoints Tomo');

-- 3. Who may start a run.
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*)::text FROM app.network_tool_begin('connection_check') $$), c.result,
  format('%s starts a connection check: %s', c.actor, c.result))
FROM (VALUES
  ('boris', '1'), ('tomo', '1'),
  ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('closed', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('boris', format($$ SELECT count(*)::text FROM app.network_tool_begin(%L) $$, c.tool)), c.result,
  format('a tool named %s: %s', coalesce(c.tool, 'NULL'), c.result))
FROM (VALUES
  ('cache_clear', 'ZD403: forbidden'), ('stuck_work_restart', 'ZD422: invalid input'), ('CONNECTION_CHECK', 'ZD422: invalid input'),
  ('', 'ZD422: invalid input'), (NULL, 'ZD422: invalid input')
) AS c (tool, result);
-- OP-PRAVA-ALATI: a repair is the administrator's; the engineers' refused
-- clears left no run, the administrator's clear is one.
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM app.network_tool_begin('cache_clear') $$),
  'ZD403: forbidden', 'the engineer of fak-b starts no cache clear either');
SELECT is((SELECT count(*)::int FROM identity.network_tool_run WHERE tool = 'cache_clear'), 0,
  'a refused repair records nothing');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.network_tool_begin('cache_clear') $$), '1',
  'the administrator of fak-a starts a cache clear');
SELECT is(pg_temp.ask(c.actor, 'SELECT actor_role FROM app.network_tool_caller()'), c.result,
  format('the tools role of %s: %s', c.actor, c.result))
FROM (VALUES
  ('boris', 'network_engineer'), ('tomo', 'network_engineer'), ('iva', 'institution_admin'),
  ('lea', 'institution_admin'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
-- Only the closed list reaches the table, for the owner too.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    INSERT INTO identity.network_tool_run (institution_id, user_id, tool)
                    VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'drop_everything') $$,
  '23514', NULL, 'a tool outside the list never reaches the table');
RESET ROLE;

-- 4. The trail: each institution reads its own runs only.
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.network_tool_runs(100)'), c.result,
  format('%s reads the runs of its institution: %s', c.actor, c.result))
FROM (VALUES
  ('boris', '2'), ('tomo', '1'), ('vesna', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('tomo', $$ SELECT string_agg(DISTINCT user_id::text, ',') FROM app.network_tool_runs(100) $$),
  pg_temp.id('tomo')::text, 'fak-b reads only its own engineer''s runs');
SELECT is(pg_temp.ask('boris', $$ SELECT string_agg(tool || ':' || coalesce(outcome, '-'), ',' ORDER BY tool)
                                    FROM app.network_tool_runs(100) $$),
  'cache_clear:-,connection_check:-', 'unfinished runs have no outcome');
SELECT is(pg_temp.ask('boris', format('SELECT count(*)::text FROM app.network_tool_runs(%s)', c.lim)), c.result,
  format('a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('1', '1'), ('101', '2'), ('0', 'ZD422: invalid input'), ('102', 'ZD422: invalid input'),
             ('NULL', 'ZD422: invalid input')) AS c (lim, result);

-- 5. Finishing a run: own and unfinished only, once.
CREATE TEMP TABLE run AS
  SELECT r.id, r.user_id, r.tool FROM identity.network_tool_run r;
GRANT SELECT ON run TO PUBLIC;
SELECT is(pg_temp.ask('tomo', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 3) $$,
                                     (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'))),
  'ZD404: not found', 'another institution''s run reads as not found');
SELECT is(pg_temp.ask('iva', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 3) $$,
                                    (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'))),
  'ZD404: not found', 'the administrator cannot finish the engineer''s run');
SELECT is(pg_temp.ask('boris', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, %L, %s) $$,
                                      (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'),
                                      c.outcome, c.n)), c.result,
  format('finish with %s, %s: %s', coalesce(c.outcome, 'NULL'), c.n, c.result))
FROM (VALUES
  ('done', '1', 'ZD422: invalid input'), (NULL, '1', 'ZD422: invalid input'), ('completed', '-1', 'ZD422: invalid input'),
  ('completed', '1000000001', 'ZD422: invalid input')
) AS c (outcome, n, result);
SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM app.network_tool_finish({nobody}, 'completed', 1) $$),
  'ZD404: not found', 'an unknown run reads as not found');
SELECT is(pg_temp.ask('boris', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 2) $$,
                                      (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'))),
  '1', 'Boris finishes his connection check');
SELECT is(pg_temp.ask('boris', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'failed', NULL) $$,
                                      (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'))),
  'ZD404: not found', 'a finished run is not finished again');
SELECT is(pg_temp.ask('boris', $$ SELECT string_agg(tool || ':' || coalesce(outcome, '-') || ':' || coalesce(result_count::text, '-'),
                                                    ',' ORDER BY tool)
                                    FROM app.network_tool_runs(100) WHERE finished_at >= started_at OR finished_at IS NULL $$),
  'cache_clear:-:-,connection_check:completed:2', 'the trail shows the outcome and the number');

-- 6. The row never changes otherwise and is never deleted, for the owner too.
SELECT throws_ok(format($$ SET LOCAL ROLE ductus_identity;
                           UPDATE identity.network_tool_run SET outcome = 'failed' WHERE id = %L $$,
                        (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check')),
  'ZD409', 'conflict', 'a finished run does not change');
RESET ROLE;
SELECT throws_ok(format($$ SET LOCAL ROLE ductus_identity;
                           UPDATE identity.network_tool_run SET tool = 'connection_check' WHERE id = %L $$,
                        (SELECT id FROM run WHERE user_id = pg_temp.id('iva') AND tool = 'cache_clear')),
  'ZD409', 'conflict', 'the tool of a run does not change');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; DELETE FROM identity.network_tool_run $$,
  'ZD409', 'conflict', 'no run is deleted');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; TRUNCATE identity.network_tool_run $$,
  'ZD409', 'conflict', 'nor emptied');
RESET ROLE;

-- 7. A revoked appointment closes the tools at once.
SELECT is(pg_temp.ask('iva', 'SELECT identity.revoke_network_engineer({boris})::text'), 'true',
  'the administrator revokes Boris');
SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM app.network_tool_begin('connection_check') $$),
  'ZD403: forbidden', 'a revoked engineer starts nothing');
SELECT is(pg_temp.ask('boris', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 0) $$,
                                      (SELECT id FROM run WHERE user_id = pg_temp.id('boris') AND tool = 'connection_check'))),
  'ZD403: forbidden', 'nor finishes a run');
SELECT is(pg_temp.ask('boris', 'SELECT actor_role FROM app.network_tool_caller()'),
  'ZD403: forbidden', 'nor has a tools role');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.network_tool_runs(100)'),
  'ZD403: forbidden', 'nor reads the trail');

-- 8. The administrator of the institution has every tool the engineer has
-- (DOPUNA c.7569305021), for its own institution only; the role of a start
-- says which of the two it was.
SELECT is(pg_temp.ask('iva', $$ SELECT actor_role FROM app.network_tool_begin('connection_check') $$),
  'institution_admin', 'the administrator of fak-a starts a connection check');
SELECT is(pg_temp.ask('lea', $$ SELECT actor_role FROM app.network_tool_begin('cache_clear') $$),
  'institution_admin', 'the administrator of fak-b starts a cache clear');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT user_id::text, ',' ORDER BY user_id::text) FROM app.network_tool_runs(100) $$),
  (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(ARRAY[pg_temp.id('boris'), pg_temp.id('iva')]) x),
  'the administrator of fak-a reads the runs of fak-a, the engineer''s too');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.network_tool_runs(100)'), '2',
  'the administrator of fak-b reads only the two runs of fak-b');
SELECT is(pg_temp.ask('iva', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 0) $$,
                                    (SELECT r.id FROM identity.network_tool_run r
                                      WHERE r.user_id = pg_temp.id('iva') AND r.tool = 'connection_check'))),
  '1', 'the administrator finishes its own run');
SELECT is(pg_temp.ask('lea', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 0) $$,
                                    (SELECT r.id FROM identity.network_tool_run r WHERE r.user_id = pg_temp.id('tomo')))),
  'ZD404: not found', 'nor the administrator of fak-b the run of fak-b''s engineer');
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({nina})::text'), 'true',
  'the administrator of fak-a appoints Nina');
SELECT is(pg_temp.ask('nina', $$ SELECT actor_role FROM app.network_tool_begin('connection_check') $$),
  'network_engineer', 'an engineer''s start says network_engineer');
SELECT is(pg_temp.ask('nina', $$ SELECT actor_role FROM app.network_tool_begin('cache_clear') $$),
  'ZD403: forbidden', 'an engineer''s repair is refused (OP-PRAVA-ALATI)');

-- 9. At most 20 runs a minute per account.
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM app.network_tool_begin('connection_check') $$), '1',
  format('Tomo''s run %s of 20 in a minute', n))
FROM generate_series(2, 20) n;
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*)::text FROM app.network_tool_begin('connection_check') $$),
  'ZD429: too many runs', 'the 21st run in a minute is refused');

-- 10. OP-PRAVA-ALATI: a completed repair of an administrator is an entry of
-- the action log ("Dnevnik radnji"); a diagnostic, an unfinished or failed
-- repair, an engineer's clear from before the change and another
-- institution's repair are none.
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log() WHERE action = 'tool_repair_completed' $$),
  '0', 'an unfinished repair is no entry');
SELECT is(pg_temp.ask('iva', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'completed', 7) $$,
                                    (SELECT id FROM run WHERE user_id = pg_temp.id('iva') AND tool = 'cache_clear'))),
  '1', 'the administrator finishes its cache clear');
SELECT is(pg_temp.ask('lea', format($$ SELECT count(*)::text FROM app.network_tool_finish(%L, 'failed', NULL) $$,
                                    (SELECT r.id FROM identity.network_tool_run r
                                      WHERE r.user_id = pg_temp.id('lea') AND r.tool = 'cache_clear'))),
  '1', 'the administrator of fak-b''s cache clear fails');
-- An engineer's clear from before 20261222090000, written as the owner.
SET LOCAL ROLE ductus_identity;
INSERT INTO identity.network_tool_run (institution_id, user_id, tool)
VALUES (pg_temp.id('fak_a'), pg_temp.id('nina'), 'cache_clear');
UPDATE identity.network_tool_run SET finished_at = clock_timestamp(), outcome = 'completed', result_count = 1
 WHERE user_id = pg_temp.id('nina') AND tool = 'cache_clear';
RESET ROLE;
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(actor_role || ':' || outcome || ':' || coalesce(subject_role, '-')
                                                  || ':' || coalesce(actor_name, '-'), ',')
                                  FROM app.admin_action_log() WHERE action = 'tool_repair_completed' $$),
  (SELECT 'institution_admin:completed:-:' || coalesce(n.given_name || ' ' || n.family_name, '-')
     FROM (SELECT 1) x LEFT JOIN identity.person_name n
       ON n.user_id = pg_temp.id('iva') AND n.institution_id = pg_temp.id('fak_a')),
  'fak-a''s log has the administrator''s completed clear alone, by the administrator, without a subject');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.admin_action_log() WHERE action = 'tool_repair_completed' $$),
  '0', 'a failed repair is no entry, nor another institution''s');
SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM app.admin_action_log() $$),
  'ZD403: forbidden', 'the engineer does not read the action log');

SELECT * FROM finish();
ROLLBACK;
