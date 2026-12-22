-- ARH-S9d: the reads of the operator's actions also give the rows the other
-- operator actions leave in trails of their own
-- (20261227360000_operator_action_sources.sql). An administrator reads the
-- rows of its own institution, and the switch of the application since its
-- institution exists. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: who may execute, and how the reads run.
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_action_log(uuid,integer,text[])',
        'app.institution_operator_action_log(integer,text[])', 'identity.operator_action_rows(text[])']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_action_log(uuid,integer,text[])',
        'ductus_app app.institution_operator_action_log(integer,text[])',
        'ductus_identity app.operator_action_log(uuid,integer,text[])',
        'ductus_identity app.institution_operator_action_log(integer,text[])',
        'ductus_identity identity.operator_action_rows(text[])'],
  'the web role executes the two reads; the rows of every institution are the owner''s alone');
SELECT ok(NOT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""'],
  'the shared rows run with the rights of the read that asks, with an empty search_path')
  FROM pg_proc p WHERE p.oid = 'identity.operator_action_rows(text[])'::regprocedure;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on app or identity');
SELECT is(pg_get_function_result(f::regprocedure),
  'TABLE(entry_id uuid, operator_id uuid, action text, institution_id uuid, outcome text, occurred_at timestamp with time zone)',
  format('%s gives no person, reference, reason or message', f))
  FROM unnest(ARRAY['app.operator_action_log(uuid,integer,text[])',
                    'app.institution_operator_action_log(integer,text[])']) AS f;

-- 2. Lea (administrator of fak-b) is the platform operator. The reads below
-- ask for every action there is.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
CREATE FUNCTION pg_temp.actions() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'ARRAY[''institution_onboarding'',''first_admin'',''institution_branding'',''infrastructure_permission'','
         '''app_state'',''institution_key'',''alarm'',''sign_in'',''support_access'',''institution_exit'']' $$;
-- The operator's read: each action with how many rows it has.
CREATE FUNCTION pg_temp.whole(p_concerned text DEFAULT 'NULL') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('lea', format($q$ SELECT coalesce(string_agg(s.t, ', ' ORDER BY s.t), '-') FROM (
    SELECT l.action || ' ' || l.outcome || ' ' || count(*) || CASE WHEN l.institution_id IS NULL THEN ' none' ELSE '' END AS t
      FROM app.operator_action_log(%s, 1001, %s) l WHERE l.operator_id = {lea}
     GROUP BY l.action, l.outcome, l.institution_id) s $q$, p_concerned, pg_temp.actions())) $$;
-- An administrator's read, the same way; a row of another institution would show.
CREATE FUNCTION pg_temp.own(p_actor text, p_institution text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(s.t, ', ' ORDER BY s.t), '-') FROM (
    SELECT l.action || ' ' || l.outcome || ' ' || count(*)
           || CASE WHEN l.institution_id IS DISTINCT FROM {%s} THEN ' FOREIGN' ELSE '' END AS t
      FROM app.institution_operator_action_log(1001, %s) l
     GROUP BY l.action, l.outcome, l.institution_id) s $q$, p_institution, pg_temp.actions())) $$;

SELECT is(pg_temp.whole(), '-', 'no action yet');

-- 3. Every action through its own function leaves a row the reads give, in
-- the same transaction.
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-nova', 'Demo nova ustanova',
                                 'demo-nova.invalid', 'https://idp.demo-nova.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-1') c $$),
  'created', 'the operator creates demo-nova');
SELECT is(pg_temp.whole(), 'institution_onboarding succeeded 1', 'the creation is in the log');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_put_institution_branding('demo-nova', 'DEMO-ZAHTJEV-2',
                                 'DEMO', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$),
  '1', 'the operator changes its display mark');
SELECT is(pg_temp.whole(), 'institution_branding succeeded 1, institution_onboarding succeeded 1',
  'the display mark is in the log');
SELECT is(pg_temp.ask('lea', 'SELECT g.changed::text FROM app.operator_infrastructure_grant({iva}) g'), 'true',
  'the operator grants Iva the infrastructure');
SELECT is(pg_temp.ask('lea', 'SELECT g.changed::text FROM app.operator_infrastructure_revoke({iva}) g'), 'true',
  'and revokes it');
SELECT is(pg_temp.own('iva', 'fak_a'), 'infrastructure_permission succeeded 2',
  'fak-a sees the grant and the revocation, and nothing of demo-nova');
SELECT is(pg_temp.own('lea', 'fak_b'), '-', 'fak-b sees none of them');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.set_app_state('stopped', 'planned work', NULL) $$), '1',
  'the operator stops the application');
SELECT is(pg_temp.whole(), 'app_state succeeded 1 none, infrastructure_permission succeeded 2, '
  'institution_branding succeeded 1, institution_onboarding succeeded 1',
  'the switch is in the log once, without an institution');
SELECT is(pg_temp.own('iva', 'fak_a'), 'app_state succeeded 1, infrastructure_permission succeeded 2',
  'fak-a sees the switch as its own');
SELECT is(pg_temp.own('lea', 'fak_b'), 'app_state succeeded 1', 'and so does fak-b');

-- 4. A refused action leaves no row: its trail holds only what happened.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_grant({ana})'), 'ZD409: conflict',
  'a grant to a student is refused');
SELECT is(pg_temp.own('iva', 'fak_a'), 'app_state succeeded 1, infrastructure_permission succeeded 2', 'no new row');

-- 5. Without the row there is no action: the trail refuses, the action too.
CREATE FUNCTION pg_temp.refuse_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'no row' USING ERRCODE = 'ZD503'; END $$;
GRANT EXECUTE ON FUNCTION pg_temp.refuse_row() TO PUBLIC;
CREATE TRIGGER s9d_refuse BEFORE INSERT ON audit.infrastructure_permission_event
  FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_row();
CREATE TRIGGER s9d_refuse BEFORE INSERT ON audit.institution_onboarding_event
  FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_row();
SELECT is(pg_temp.ask('lea', 'SELECT g.changed::text FROM app.operator_infrastructure_grant({iva}) g'), 'ZD503: no row',
  'a grant without its row fails');
SELECT is((SELECT count(*) FROM identity.infrastructure_permission p
            WHERE p.user_id = pg_temp.id('iva') AND p.revoked_at IS NULL), 0::bigint, 'and grants nothing');
SELECT is(pg_temp.ask('lea', $$ SELECT c.outcome FROM app.operator_create_institution('demo-treca', 'Demo treća ustanova',
                                 'demo-treca.invalid', 'https://idp.demo-treca.invalid', 5, 5, 1, 2, 'DEMO-ZAHTJEV-3') c $$),
  'ZD503: no row', 'a creation without its row fails');
SELECT is((SELECT count(*) FROM identity.institution WHERE slug = 'demo-treca'), 0::bigint, 'and creates nothing');
DROP TRIGGER s9d_refuse ON audit.infrastructure_permission_event;
DROP TRIGGER s9d_refuse ON audit.institution_onboarding_event;

-- 6. The first administrator (Boris of fak-a stands for the person) and the
-- order: the newest first, the filter before the limit.
INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id, occurred_at)
VALUES (pg_temp.id('fak_a'), 'admin_appointed', pg_temp.id('lea'), 'DEMO-ZAHTJEV-4', pg_temp.id('boris'), now() - interval '1 day'),
       (pg_temp.id('fak_a'), 'created', pg_temp.id('lea'), 'DEMO-ZAHTJEV-4', NULL, now() - interval '2 days');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(l.action, ' ' ORDER BY l.n) FROM
    (SELECT action, row_number() OVER () AS n FROM app.institution_operator_action_log(2,
       ARRAY['first_admin', 'institution_onboarding'])) l $$),
  'first_admin institution_onboarding', 'the two older rows fill a limit of two: other actions do not count');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(l.action, ' ') FROM app.institution_operator_action_log(1,
       ARRAY['first_admin', 'institution_onboarding']) l $$), 'first_admin', 'the newest comes first');
SELECT is(pg_temp.whole('{fak_a}'),
  'first_admin succeeded 1, infrastructure_permission succeeded 2, institution_onboarding succeeded 1',
  'the operator''s read of fak-a has its rows only, without the switch');

-- 7. The switch counts for an institution from the time it exists.
INSERT INTO identity.app_state_change (state, message, reason, changed_by, changed_by_institution, changed_at)
SELECT 'running', NULL, 'before fak-b', pg_temp.id('lea'), pg_temp.id('fak_b'), i.created_at - interval '1 second'
  FROM identity.institution i WHERE i.id = pg_temp.id('fak_b');
SELECT is(pg_temp.own('lea', 'fak_b'), 'app_state succeeded 1', 'a switch from before fak-b is not shown to it');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text || ' ' || count(DISTINCT entry_id)
                                  FROM app.operator_action_log(NULL, 1001, ARRAY['app_state']) $$),
  '2 2', 'the operator sees both, each with its own id');
SELECT is(
  pg_temp.ask('lea', $$ SELECT string_agg(entry_id::text, ' ' ORDER BY entry_id) FROM app.operator_action_log(NULL, 9, ARRAY['app_state']) $$),
  pg_temp.ask('lea', $$ SELECT string_agg(entry_id::text, ' ' ORDER BY entry_id) FROM app.operator_action_log(NULL, 1001, ARRAY['app_state']) $$),
  'the same id on every read');

-- 8. The reads without the list keep to the actions an older server knows.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(action, ' ' ORDER BY action) FROM app.institution_operator_action_log(1001) $$),
  'first_admin institution_onboarding', 'the administrator''s old read');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(action, ' ' ORDER BY action) FROM app.operator_action_log(NULL, 1001) $$),
  'first_admin institution_onboarding institution_onboarding', 'the operator''s old read');

-- 9. Refusals.
SELECT is(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM %s', c.call)), c.result,
  format('%s: %s -> %s', c.actor, c.call, c.result))
FROM (VALUES
  ('iva', 'app.operator_action_log(NULL, 10, ARRAY[''alarm''])', 'ZD403: forbidden'),
  ('ana', 'app.operator_action_log(NULL, 10, ARRAY[''alarm''])', 'ZD403: forbidden'),
  ('anon', 'app.operator_action_log(NULL, 10, ARRAY[''alarm''])', 'ZD401: not authenticated'),
  ('expired', 'app.operator_action_log(NULL, 10, ARRAY[''alarm''])', 'ZD401: not authenticated'),
  ('lea', 'app.operator_action_log({nobody}, 10, ARRAY[''alarm''])', 'ZD404: not found'),
  ('lea', 'app.operator_action_log(NULL, 10, NULL)', 'ZD422: invalid input'),
  ('lea', 'app.operator_action_log(NULL, 0, ARRAY[''alarm''])', 'ZD422: invalid input'),
  ('lea', 'app.operator_action_log(NULL, 1002, ARRAY[''alarm''])', 'ZD422: invalid input'),
  ('lea', 'app.operator_action_log(NULL, 10, ARRAY[]::text[])', '0'),
  ('vesna', 'app.institution_operator_action_log(10, ARRAY[''alarm''])', 'ZD403: forbidden'),
  ('boris', 'app.institution_operator_action_log(10, ARRAY[''alarm''])', 'ZD403: forbidden'),
  ('ana', 'app.institution_operator_action_log(10, ARRAY[''alarm''])', 'ZD403: forbidden'),
  ('anon', 'app.institution_operator_action_log(10, ARRAY[''alarm''])', 'ZD401: not authenticated'),
  ('closed', 'app.institution_operator_action_log(10, ARRAY[''alarm''])', 'ZD401: not authenticated'),
  ('iva', 'app.institution_operator_action_log(10, NULL)', 'ZD422: invalid input'),
  ('iva', 'app.institution_operator_action_log(NULL, ARRAY[''alarm''])', 'ZD422: invalid input'),
  ('iva', 'app.institution_operator_action_log(1002, ARRAY[''alarm''])', 'ZD422: invalid input'),
  ('iva', 'identity.operator_action_rows(ARRAY[''alarm''])', '42501: permission denied for function operator_action_rows')
) AS c (actor, call, result);

-- 10. An institution's exit: the request, each start and each failed run leave
-- a row; a package that is ready ends the run its start recorded.
CREATE FUNCTION pg_temp.exits() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('lea', $q$ SELECT coalesce(string_agg(s.t, ', ' ORDER BY s.t), '-') FROM (
    SELECT l.outcome || ' ' || count(*) AS t FROM app.operator_action_log({fak_b}, 1001, ARRAY['institution_exit']) l
     WHERE l.operator_id = {lea} GROUP BY l.outcome) s $q$) $$;
CREATE FUNCTION pg_temp.finish_exit(p_sha text, p_code text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('lea', format('SELECT state FROM app.operator_institution_exit_finish(%L, %L, %L, %L)',
    e.id, e.started_at, p_sha, p_code)) FROM identity.institution_exit e WHERE e.institution_id = pg_temp.id('fak_b') $$;
CREATE FUNCTION pg_temp.start_exit() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('lea', format('SELECT state FROM app.operator_institution_exit_start(%L)', e.id))
    FROM identity.institution_exit e WHERE e.institution_id = pg_temp.id('fak_b') $$;
SELECT is(pg_temp.exits(), '-', 'no exit yet');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({fak_b}, 'DEMO-ZAHTJEV-5', 'Demo primatelj') $$),
  'requested', 'the operator records the written request');
SELECT is(pg_temp.exits(), 'succeeded 1', 'the request is in the log');
SELECT is(pg_temp.start_exit(), 'running', 'the operator starts a run');
SELECT is(pg_temp.exits(), 'succeeded 2', 'the start is in the log');
SELECT is(left(pg_temp.start_exit(), 5), 'ZD409', 'a second start while it runs is refused');
SELECT is(pg_temp.exits(), 'succeeded 2', 'and leaves no row');
SELECT is(pg_temp.finish_exit(NULL, 'read_failed'), 'failed', 'the run fails');
SELECT is(pg_temp.exits(), 'failed 1, succeeded 2', 'the failure is in the log');
SELECT is(pg_temp.start_exit(), 'running', 'a new run');
SET LOCAL session_replication_role = replica;
UPDATE identity.institution_exit SET started_at = started_at - interval '7 hours', requested_at = requested_at - interval '7 hours'
 WHERE institution_id = pg_temp.id('fak_b');
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.start_exit(), 'running', 'a run left for hours is taken over');
SELECT is(pg_temp.finish_exit(repeat('ab', 32), NULL), 'ready', 'and gives the package');
SELECT is(pg_temp.own('lea', 'fak_b') ~ 'institution_exit failed 1, institution_exit succeeded [0-9]+$', true,
  'the institution''s administrator sees its exit');
SELECT is(pg_temp.own('iva', 'fak_a') ~ 'institution_exit', false, 'fak-a sees none of it');
CREATE TRIGGER s9d_refuse BEFORE INSERT ON audit.operator_action_log
  FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_row();
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({fak_a}, 'DEMO-ZAHTJEV-6', 'Demo primatelj') $$),
  'ZD503: no row', 'a request without its row fails');
SELECT is((SELECT count(*) FROM identity.institution_exit WHERE institution_id = pg_temp.id('fak_a')), 0::bigint,
  'and records nothing');

SELECT * FROM finish();
ROLLBACK;
