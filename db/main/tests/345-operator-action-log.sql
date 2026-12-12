-- NF-O-DNEVNIK-SRV (Ductus#2071; orchestrator 6. 12. 2026.): the log of the
-- operator's actions across every institution
-- (20261223050000_operator_action_log.sql). Only the platform operator (a row
-- in identity.platform_operator in force; Lea below) records an action and
-- reads the whole log; a confirmed administrator reads the rows of its own
-- institution only, never another's and never one that concerns no
-- institution. Every row is append-only; an acknowledgment of an alarm adds
-- one row by itself. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: forced RLS, the owner's policy alone, no right for any other
-- role, definer functions with an empty search_path, no column naming a person.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'audit.operator_action_log has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'audit.operator_action_log'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'audit' AND tablename = 'operator_action_log'),
  'operator_action_log_owner ALL ductus_identity', 'the owner''s policy is the only one');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'audit.operator_action_log', p.priv) $$,
  'no role but the owner holds a right on the log');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.operator_action_log $$),
  '42501: permission denied for schema audit', 'the web role cannot read the log directly');
SELECT is(pg_temp.ask('lea', $$ INSERT INTO audit.operator_action_log (operator_id, action, outcome)
                                 VALUES ({lea}, 'sign_in', 'succeeded') RETURNING 'x' $$),
  '42501: permission denied for schema audit', 'nor write it directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'),
  'after the migration the owner keeps no CREATE on app, identity or audit');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_action_record(text,uuid,text)', 'app.operator_action_log(uuid,integer)',
        'app.institution_operator_action_log(integer)', 'identity.operator_action_from_journal()']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_action_record(text,uuid,text)', 'ductus_app app.operator_action_log(uuid,integer)',
        'ductus_app app.institution_operator_action_log(integer)',
        'ductus_identity app.operator_action_record(text,uuid,text)',
        'ductus_identity app.operator_action_log(uuid,integer)',
        'ductus_identity app.institution_operator_action_log(integer)',
        'ductus_identity identity.operator_action_from_journal()'],
  'the web role executes the three RPCs only; the trigger function is the owner''s alone');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('operator_action_record', 'operator_action_log', 'institution_operator_action_log')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the three RPCs are SECURITY DEFINER of the identity role with an empty search_path');
SELECT is_empty(
  $$ SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'audit' AND table_name = 'operator_action_log'
        AND column_name ~ '(user|student|teacher|work|submission|score|risk|percent|suspic|rank|content)' $$,
  'no column names a student, a work, a score or a ranking');

-- 2. Lea (administrator of fak-b) is the platform operator, made by the
-- superuser of this test as the owner of the platform would.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
CREATE FUNCTION pg_temp.rows() RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.operator_action_log $$;

-- 3. Who may record and read the whole log: the operator only; without a session nobody.
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD403: forbidden',
  format('%s: %s -> forbidden', a.actor, q.call))
FROM (VALUES ('vesna'), ('iva'), ('boris'), ('petra'), ('tomo'), ('ana')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_action_record(''sign_in'', NULL, ''succeeded'')'),
  ('app.operator_action_log(NULL, 10)')
) AS q (call);
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD401: not authenticated',
  format('%s: %s without a session', a.actor, q.call))
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_action_record(''sign_in'', NULL, ''succeeded'')'),
  ('app.operator_action_log(NULL, 10)'),
  ('app.institution_operator_action_log(10)')
) AS q (call);
SELECT is(pg_temp.rows(), 0::bigint, 'the refused calls left no row');
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_action_record('sign_in', NULL, 'succeeded') $$),
  'ZD403: forbidden', 'a revoked operator records nothing');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_action_log(NULL, 10)'),
  'ZD403: forbidden', 'nor reads the log');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');

-- 4. Recording: a closed set of actions and outcomes, an institution that exists.
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_action_record(%s, %s, %s)',
                                    c.action, c.institution, c.outcome)), c.result,
  format('record %s on %s with %s: %s', c.action, c.institution, c.outcome, c.result))
FROM (VALUES
  ('NULL', 'NULL', '''succeeded''', 'ZD422: invalid input'),
  ('''delete_everything''', 'NULL', '''succeeded''', 'ZD422: invalid input'),
  ('''SIGN_IN''', 'NULL', '''succeeded''', 'ZD422: invalid input'),
  ('''sign_in''', 'NULL', 'NULL', 'ZD422: invalid input'),
  ('''sign_in''', 'NULL', '''maybe''', 'ZD422: invalid input'),
  ('''institution_exit''', '{nobody}', '''succeeded''', 'ZD404: not found')
) AS c (action, institution, outcome, result);
SELECT is(pg_temp.rows(), 0::bigint, 'the invalid calls left no row');
SELECT is(pg_temp.ask('lea', $$ SELECT (r.operator_id = {lea}::uuid)::text || ' '
                                       || (r.occurred_at = date_trunc('milliseconds', r.occurred_at))::text
                                  FROM app.operator_action_record('institution_onboarding', {fak_a}, 'succeeded') r $$),
  'true true', 'the operator records the onboarding of fak-a as itself, at a time in milliseconds');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_action_record('first_admin', {fak_a}, 'refused') $$),
  '1', 'a refused first administrator of fak-a');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_action_record('support_access', {fak_b}, 'succeeded') $$),
  '1', 'a support access to fak-b');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_action_record('sign_in', NULL, 'failed') $$),
  '1', 'a sign-in that concerns no institution');
SELECT is(pg_temp.rows(), 4::bigint, 'four rows');
SELECT is((SELECT count(*) FROM audit.operator_action_log WHERE operator_id = pg_temp.id('lea')), 4::bigint,
  'each with the operator of the session');

-- 5. An acknowledged alarm is a row of its own, once.
INSERT INTO identity.ops_alarm (id, kind, category, first_raised_at, last_raised_at, raise_count) VALUES
  ('00000000-0000-4000-8000-00000000a1a1', 'ready_storage', 'operational', now(), now(), 1);
SELECT is(pg_temp.ask('lea', $$ SELECT k.changed::text FROM app.operator_ops_alarm_acknowledge('00000000-0000-4000-8000-00000000a1a1') k $$),
  'true', 'the operator acknowledges an alarm');
SELECT is(pg_temp.ask('lea', $$ SELECT k.changed::text FROM app.operator_ops_alarm_acknowledge('00000000-0000-4000-8000-00000000a1a1') k $$),
  'false', 'again: no change');
SELECT is((SELECT string_agg(l.action || ':' || l.outcome || ':' || coalesce(l.institution_id::text, '-')
                             || ':' || (l.operator_id = pg_temp.id('lea'))::text
                             || ':' || (l.occurred_at = j.occurred_at)::text, ',')
             FROM audit.operator_action_log l
             JOIN audit.ops_journal j ON j.kind = 'alarm_acknowledged'
            WHERE l.action = 'alarm'),
  'alarm:succeeded:-:true:true', 'one alarm row, no institution, with the journal''s operator and time');

-- 6. The operator reads every row, or one institution's; newest first.
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(l.action || ':' || coalesce(l.institution_id::text, '-'), ',')
                                  FROM app.operator_action_log(NULL, 10) l $$),
  'alarm:-,sign_in:-,support_access:' || pg_temp.id('fak_b') || ',first_admin:' || pg_temp.id('fak_a')
  || ',institution_onboarding:' || pg_temp.id('fak_a'),
  'the operator reads every row, newest first');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(l.action || ':' || l.outcome, ',') FROM app.operator_action_log({fak_a}, 10) l $$),
  'first_admin:refused,institution_onboarding:succeeded', 'the rows of fak-a only');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_action_log({nobody}, 10) $$),
  'ZD404: not found', 'an unknown institution: not found');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_action_log(NULL, %s)', c.lim)), c.result,
  format('the log with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '1'), ('1001', '5')) AS c (lim, result);

-- 7. A confirmed administrator reads its own institution's rows only.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(l.action || ':' || l.institution_id::text, ',')
                                  FROM app.institution_operator_action_log(10) l $$),
  'first_admin:' || pg_temp.id('fak_a') || ',institution_onboarding:' || pg_temp.id('fak_a'),
  'Iva (fak-a) reads the two rows of fak-a, newest first');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(l.action || ':' || l.institution_id::text, ',')
                                  FROM app.institution_operator_action_log(10) l $$),
  'support_access:' || pg_temp.id('fak_b'),
  'Lea (fak-b) reads only the row of fak-b: not fak-a''s, not the alarm nor the sign-in without an institution');
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.institution_operator_action_log(10)'), 'ZD403: forbidden',
  format('%s is no confirmed administrator: forbidden', a.actor))
FROM (VALUES ('vesna'), ('marko'), ('nina'), ('boris'), ('petra'), ('tomo'), ('ana')) AS a (actor);
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.institution_operator_action_log(%s)', c.lim)), c.result,
  format('the institution''s rows with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '1')) AS c (lim, result);

-- 8. Append-only, for the owner too.
SELECT is(left(pg_temp.ask_as('ductus_identity', 'lea', c.sql), 5), c.code, c.why)
FROM (VALUES
  ($$ UPDATE audit.operator_action_log SET outcome = 'failed' $$, 'ZD403', 'a row is never changed, for the owner too'),
  ($$ DELETE FROM audit.operator_action_log $$, 'ZD403', 'nor deleted'),
  ($$ TRUNCATE audit.operator_action_log $$, 'ZD403', 'nor truncated'),
  ($$ INSERT INTO audit.operator_action_log (operator_id, action, outcome)
      VALUES (gen_random_uuid(), 'reboot', 'succeeded') $$, '23514', 'an action outside the set is refused'),
  ($$ INSERT INTO audit.operator_action_log (operator_id, action, outcome)
      VALUES (gen_random_uuid(), 'sign_in', 'unknown') $$, '23514', 'so is an outcome outside the set')
) AS c (sql, code, why);
SELECT is(pg_temp.rows(), 5::bigint, 'the five rows stay');

SELECT * FROM finish();
ROLLBACK;
