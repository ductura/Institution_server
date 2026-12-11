-- SRV-DOPUSTENJE-INFRA (Ductus#2064; Daniel 10. 12. 2026.): the permission
-- "infrastructure" (20261221910000_infrastructure_permission.sql). Only the
-- platform operator (a row in identity.platform_operator in force; Lea below)
-- grants and revokes it, to an account with a network engineer appointment in
-- force or a confirmed administrator role in its own institution; every
-- change is one append-only row of audit.infrastructure_permission_event.
-- The holder reads its own grant; the same two roles are checked again on
-- every read. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();
-- SEED-DEMO-OPERATER-SRV: the local seed (db/main/local/seed.sql) holds one
-- grant and its log row, and this file counts every row of both tables, so it
-- starts from none. Only inside this file's transaction, which is rolled back;
-- the append-only triggers are off for these two statements alone.
SET LOCAL session_replication_role = replica;
DELETE FROM audit.infrastructure_permission_event;
DELETE FROM identity.infrastructure_permission;
SET LOCAL session_replication_role = origin;

-- 1. Catalogue: tables, owner, forced RLS, the owner's policy alone, no right
-- for any other role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.oid::regclass || ' has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid IN ('identity.infrastructure_permission'::regclass,
                                  'audit.infrastructure_permission_event'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                             ORDER BY tablename)
             FROM pg_policies
            WHERE (schemaname, tablename) IN (('identity', 'infrastructure_permission'),
                                              ('audit', 'infrastructure_permission_event'))),
  'infrastructure_permission infrastructure_permission_owner ALL ductus_identity'
  || ' | infrastructure_permission_event infrastructure_permission_event_owner ALL ductus_identity',
  'the owner''s policy is the only one on each table');
SELECT is_empty($$ SELECT r.rolname || ' ' || t.tbl || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['identity.infrastructure_permission', 'audit.infrastructure_permission_event']) t (tbl)
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, t.tbl, p.priv) $$,
  'no role but the owner holds a right on either table');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.infrastructure_permission $$),
  '42501: permission denied for table infrastructure_permission', 'the web role cannot read the grants');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO identity.infrastructure_permission (institution_id, user_id)
                                VALUES ({fak_a}, {iva}) RETURNING 'x' $$),
  '42501: permission denied for table infrastructure_permission', 'nor write a grant');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.infrastructure_permission_event $$),
  '42501: permission denied for schema audit', 'the web role cannot read the log');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO audit.infrastructure_permission_event
                                  (permission_id, institution_id, user_id, kind, operator_id, occurred_at)
                                VALUES ({nobody}, {fak_a}, {iva}, 'granted', {iva}, now()) RETURNING 'x' $$),
  '42501: permission denied for schema audit', 'nor write to it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'),
  'after the migration the owner keeps no CREATE on app, identity or audit');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_infrastructure_grant(uuid)', 'app.operator_infrastructure_revoke(uuid)',
        'app.operator_infrastructure_holders(integer)', 'app.operator_infrastructure_events(integer)',
        'app.my_infrastructure_permission()', 'identity.infrastructure_operator()',
        'identity.infrastructure_eligible(uuid,uuid)', 'identity.infrastructure_viewer()',
        'identity.infrastructure_permission_guard()']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_infrastructure_grant(uuid)', 'ductus_app app.operator_infrastructure_revoke(uuid)',
        'ductus_app app.operator_infrastructure_holders(integer)', 'ductus_app app.operator_infrastructure_events(integer)',
        'ductus_app app.my_infrastructure_permission()',
        'ductus_identity app.operator_infrastructure_grant(uuid)', 'ductus_identity app.operator_infrastructure_revoke(uuid)',
        'ductus_identity app.operator_infrastructure_holders(integer)', 'ductus_identity app.operator_infrastructure_events(integer)',
        'ductus_identity app.my_infrastructure_permission()', 'ductus_identity identity.infrastructure_operator()',
        'ductus_identity identity.infrastructure_eligible(uuid,uuid)', 'ductus_identity identity.infrastructure_viewer()',
        'ductus_identity identity.infrastructure_permission_guard()'],
  'the web role executes the five RPCs only; the helpers are the owner''s alone');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace IN ('app'::regnamespace, 'identity'::regnamespace)
        AND p.proname IN ('operator_infrastructure_grant', 'operator_infrastructure_revoke', 'operator_infrastructure_holders',
                          'operator_infrastructure_events', 'my_infrastructure_permission')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the five RPCs are SECURITY DEFINER of the identity role with an empty search_path');

-- 2. Roles. Lea (administrator of fak-b) is the platform operator, made by the
-- superuser of this test as the owner of the platform would; Iva (fak-a) is a
-- confirmed administrator, Boris becomes a network engineer, Vesna is a
-- teacher, Tomo a student of fak-b.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true',
  'Iva appoints Boris network engineer');
CREATE FUNCTION pg_temp.events(p_kind text DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM audit.infrastructure_permission_event WHERE p_kind IS NULL OR kind = p_kind
$$;
CREATE FUNCTION pg_temp.in_force(p_user uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM identity.infrastructure_permission WHERE user_id = p_user AND revoked_at IS NULL
$$;

-- 3. Nothing is granted yet; the operator sees empty lists.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_holders(10)'), '0', 'no holder yet');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_events(10)'), '0', 'and an empty log');

-- 4. Who may call the operator RPCs: the operator only.
SELECT is(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM %s', c.call)), c.result,
  format('%s: %s -> %s', c.actor, c.call, c.result))
FROM (VALUES ('vesna'), ('iva'), ('boris'), ('petra'), ('tomo')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_infrastructure_grant({boris})', 'ZD403: forbidden'),
  ('app.operator_infrastructure_revoke({boris})', 'ZD403: forbidden'),
  ('app.operator_infrastructure_holders(10)', 'ZD403: forbidden'),
  ('app.operator_infrastructure_events(10)', 'ZD403: forbidden')
) AS q (call, result)
CROSS JOIN LATERAL (SELECT a.actor, q.call, q.result) AS c;
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD401: not authenticated',
  format('%s: %s without a session', a.actor, q.call))
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_infrastructure_grant({boris})'), ('app.operator_infrastructure_revoke({boris})'),
  ('app.operator_infrastructure_holders(10)'), ('app.operator_infrastructure_events(10)'),
  ('app.my_infrastructure_permission()')
) AS q (call);
SELECT is(pg_temp.events(), 0::bigint, 'the refused calls left no log row');
SELECT is((SELECT count(*) FROM identity.infrastructure_permission), 0::bigint, 'nor a grant');

-- A revoked operator is no operator.
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_grant({boris})'),
  'ZD403: forbidden', 'a revoked operator grants nothing');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_holders(10)'),
  'ZD403: forbidden', 'nor reads the holders');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');

-- 5. Input and who may hold it.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_grant(NULL)'),
  'ZD422: invalid input', 'grant to NULL: invalid input');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_revoke(NULL)'),
  'ZD422: invalid input', 'revoke of NULL: invalid input');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_grant({nobody})'),
  'ZD404: not found', 'grant to an unknown account: not found');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_revoke({nobody})'),
  'ZD404: not found', 'revoke of an unknown account: not found');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_infrastructure_holders(%s)', c.lim)), c.result,
  format('holders with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '0'), ('1001', '0')) AS c (lim, result);
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_infrastructure_events(%s)', c.lim)), c.result,
  format('events with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '0'), ('1001', '0')) AS c (lim, result);
-- Neither role: a teacher, a student, an unconfirmed teacher role, an
-- unappointed student of the other institution, the operator itself
-- (Lea is a confirmed administrator, so only the rule of its own account stops it).
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_infrastructure_grant({%s})', c.person)), 'ZD409: conflict',
  format('grant to %s: conflict (%s)', c.person, c.why))
FROM (VALUES ('vesna', 'a teacher'), ('ana', 'a student'), ('nina', 'an unconfirmed teacher role'),
             ('tomo', 'a student of the operator''s institution'), ('petra', 'a teacher'),
             ('lea', 'the operator''s own account, though an administrator')) AS c (person, why);
SELECT is(pg_temp.events(), 0::bigint, 'the refused grants left no log row');
SELECT is((SELECT count(*) FROM identity.infrastructure_permission), 0::bigint, 'nor a grant');

-- 6. A grant to the network engineer of another institution than the operator's.
SELECT is(pg_temp.ask('lea', $$ SELECT g.changed::text || ' ' || (g.user_id = {boris}::uuid)::text
                                       || ' ' || (g.institution_id = {fak_a}::uuid)::text
                                       || ' ' || (g.operator_id = {lea}::uuid)::text
                                  FROM app.operator_infrastructure_grant({boris}) g $$),
  'true true true true', 'the operator grants Boris, in Boris''s own institution, and is named as the operator');
SELECT is(pg_temp.in_force(pg_temp.id('boris')), 1::bigint, 'one grant in force');
SELECT is(pg_temp.events('granted'), 1::bigint, 'and one granted row in the log');
SELECT is((SELECT e.user_id::text || ' ' || e.institution_id::text || ' ' || e.operator_id::text || ' ' || (e.occurred_at = p.granted_at)::text
             FROM audit.infrastructure_permission_event e JOIN identity.infrastructure_permission p ON p.id = e.permission_id),
  pg_temp.id('boris')::text || ' ' || pg_temp.id('fak_a')::text || ' ' || pg_temp.id('lea')::text || ' true',
  'the row names the account, its institution and the operator, at the time of the grant');
-- Again: no change, no second row.
SELECT is(pg_temp.ask('lea', $$ SELECT g.changed::text FROM app.operator_infrastructure_grant({boris}) g $$), 'false',
  'a grant in force stays as it is: changed false');
SELECT is(pg_temp.ask('lea', $$ SELECT g.permission_id::text FROM app.operator_infrastructure_grant({boris}) g $$),
  (SELECT id::text FROM identity.infrastructure_permission WHERE user_id = pg_temp.id('boris')),
  'and it names the grant that is in force');
SELECT is(pg_temp.events(), 1::bigint, 'no second log row');
SELECT is(pg_temp.in_force(pg_temp.id('boris')), 1::bigint, 'nor a second grant');

-- 7. The holder reads its own grant; nobody else's.
SELECT is(pg_temp.ask('boris', $$ SELECT to_char(granted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS') FROM app.my_infrastructure_permission() $$),
  (SELECT to_char(granted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS') FROM identity.infrastructure_permission
    WHERE user_id = pg_temp.id('boris')), 'Boris reads when his grant was given');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), '1', 'one row, no more');
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), 'ZD403: forbidden',
  format('%s holds no grant: forbidden', c.actor))
FROM (VALUES ('vesna'), ('iva'), ('lea'), ('petra'), ('tomo'), ('ana')) AS c (actor);
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.operator_infrastructure_holders(10)'),
  'ZD403: forbidden', 'the holder is no operator: holders');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.operator_infrastructure_grant({iva})'),
  'ZD403: forbidden', 'the holder is no operator: grant');

-- 8. A confirmed administrator may hold it too (DOPUNA c.7569305021).
SELECT is(pg_temp.ask('lea', $$ SELECT g.changed::text FROM app.operator_infrastructure_grant({iva}) g $$), 'true',
  'the operator grants a confirmed administrator');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), '1',
  'the administrator reads its grant');
SELECT is(pg_temp.events('granted'), 2::bigint, 'two granted rows in the log');

-- 9. Holders and events, for the operator only.
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(h.user_id::text || ':' || h.in_force, ',' ORDER BY h.granted_at, h.permission_id)
                                  FROM app.operator_infrastructure_holders(10) h $$),
  pg_temp.id('boris')::text || ':true,' || pg_temp.id('iva')::text || ':true', 'two holders, oldest first, both in force');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_holders(1)'), '1', 'a limit of 1 shows one');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(e.kind || ':' || e.user_id, ',' ORDER BY e.occurred_at DESC, e.event_id)
                                  FROM app.operator_infrastructure_events(10) e $$),
  'granted:' || pg_temp.id('iva')::text || ',granted:' || pg_temp.id('boris')::text, 'the log, newest first');

-- 10. The roles lapse: the grant stays but gives nothing; holders show it.
SELECT is(pg_temp.ask('iva', 'SELECT identity.revoke_network_engineer({boris})::text'), 'true',
  'Iva revokes Boris''s appointment');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), 'ZD403: forbidden',
  'a holder whose appointment was revoked reads nothing');
SELECT is(pg_temp.in_force(pg_temp.id('boris')), 1::bigint, 'though the grant itself is still in force');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(h.user_id::text || ':' || h.in_force, ',' ORDER BY h.granted_at, h.permission_id)
                                  FROM app.operator_infrastructure_holders(10) h $$),
  pg_temp.id('boris')::text || ':false,' || pg_temp.id('iva')::text || ':true',
  'holders shows Boris with in_force false, Iva with true');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_grant({boris})'), 'ZD409: conflict',
  'a new grant to the lapsed role is refused too, though one is in force');
SELECT is(pg_temp.events(), 2::bigint, 'and wrote no row');
-- The role returns, the grant works again.
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true', 'Iva appoints Boris again');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), '1',
  'and the grant in force gives the permission again');
SELECT is(pg_temp.ask('lea', 'SELECT g.changed::text FROM app.operator_infrastructure_grant({boris}) g'), 'false',
  'a lapsed-then-returned grant is still the one in force');

-- 11. Revocation.
SELECT is(pg_temp.ask('lea', $$ SELECT r.changed::text || ' ' || (r.user_id = {boris}::uuid)::text
                                       || ' ' || (r.operator_id = {lea}::uuid)::text
                                       || ' ' || (r.revoked_at IS NOT NULL)::text
                                  FROM app.operator_infrastructure_revoke({boris}) r $$),
  'true true true true', 'the operator revokes Boris''s grant');
SELECT is(pg_temp.events('revoked'), 1::bigint, 'one revoked row in the log');
SELECT is((SELECT e.user_id::text || ' ' || e.operator_id::text || ' ' || (e.occurred_at = p.revoked_at)::text
             FROM audit.infrastructure_permission_event e JOIN identity.infrastructure_permission p ON p.id = e.permission_id
            WHERE e.kind = 'revoked'),
  pg_temp.id('boris')::text || ' ' || pg_temp.id('lea')::text || ' true', 'it names the account and the operator, at the time of revocation');
SELECT is(pg_temp.in_force(pg_temp.id('boris')), 0::bigint, 'no grant of Boris is in force');
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM app.my_infrastructure_permission()'), 'ZD403: forbidden',
  'after revocation Boris reads nothing');
SELECT is(pg_temp.ask('lea', $$ SELECT (r.changed::text || ' ' || coalesce(r.permission_id::text, '-') || ' ' || coalesce(r.revoked_at::text, '-')) 
                                  FROM app.operator_infrastructure_revoke({boris}) r $$),
  'false - -', 'revoking again: changed false, nothing named');
SELECT is(pg_temp.events(), 3::bigint, 'and no new row in the log');
SELECT is(pg_temp.events('revoked'), 1::bigint, 'still one revoked row');
SELECT is(pg_temp.ask('lea', $$ SELECT r.changed::text FROM app.operator_infrastructure_revoke({vesna}) r $$), 'false',
  'revoking from an account that never held it: changed false');
SELECT is(pg_temp.events(), 3::bigint, 'no row for it either');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_infrastructure_holders(10)'), '1', 'only Iva is a holder now');
-- A revocation does not need the roles: a lapsed account can be revoked too.
SELECT is(pg_temp.ask('lea', $$ SELECT g.changed::text FROM app.operator_infrastructure_grant({boris}) g $$), 'true',
  'Boris is granted again after the revocation: a new grant');
SELECT is(pg_temp.ask('iva', 'SELECT identity.revoke_network_engineer({boris})::text'), 'true', 'his appointment lapses');
SELECT is(pg_temp.ask('lea', $$ SELECT r.changed::text FROM app.operator_infrastructure_revoke({boris}) r $$), 'true',
  'the operator revokes the lapsed account''s grant');
SELECT is(pg_temp.events(), 5::bigint, 'granted, granted, revoked, granted, revoked');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(e.kind, ',' ORDER BY e.occurred_at, e.event_id)
                                  FROM app.operator_infrastructure_events(10) e $$),
  'granted,granted,revoked,granted,revoked', 'the log reads in order');
SELECT is((SELECT count(*) FROM audit.infrastructure_permission_event e
            WHERE e.operator_id <> pg_temp.id('lea')), 0::bigint, 'every row names the operator');

-- 12. The log is append-only, for the owner too.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; UPDATE audit.infrastructure_permission_event SET kind = 'granted' $$,
  'ZD403', 'append-only row', 'the log does not change');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; DELETE FROM audit.infrastructure_permission_event $$,
  'ZD403', 'append-only row', 'nothing is deleted from the log');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; TRUNCATE audit.infrastructure_permission_event $$,
  'ZD403', 'append-only row', 'nor is it emptied');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    INSERT INTO audit.infrastructure_permission_event
                      (permission_id, institution_id, user_id, kind, operator_id, occurred_at)
                    SELECT permission_id, institution_id, user_id, kind, operator_id, occurred_at
                      FROM audit.infrastructure_permission_event LIMIT 1 $$,
  '23505', NULL, 'one grant has at most one row of each kind');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    INSERT INTO audit.infrastructure_permission_event
                      (permission_id, institution_id, user_id, kind, operator_id, occurred_at)
                    SELECT permission_id, institution_id, user_id, 'extended', operator_id, now()
                      FROM audit.infrastructure_permission_event LIMIT 1 $$,
  '23514', NULL, 'a kind outside granted and revoked never reaches the log');
RESET ROLE;

-- 13. A grant changes once, from in force to revoked, and is never deleted.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; DELETE FROM identity.infrastructure_permission $$,
  'ZD409', 'conflict', 'no grant is deleted');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity; TRUNCATE identity.infrastructure_permission CASCADE $$,
  'ZD409', 'conflict', 'nor emptied');
RESET ROLE;
SELECT throws_ok(format($$ SET LOCAL ROLE ductus_identity;
                           UPDATE identity.infrastructure_permission SET revoked_at = NULL WHERE id = %L $$,
                        (SELECT id FROM identity.infrastructure_permission WHERE revoked_at IS NOT NULL LIMIT 1)),
  'ZD409', 'conflict', 'a revoked grant is not reopened');
RESET ROLE;
SELECT throws_ok(format($$ SET LOCAL ROLE ductus_identity;
                           UPDATE identity.infrastructure_permission SET revoked_at = now() WHERE id = %L $$,
                        (SELECT id FROM identity.infrastructure_permission WHERE revoked_at IS NOT NULL LIMIT 1)),
  'ZD409', 'conflict', 'nor revoked again at another time');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    UPDATE identity.infrastructure_permission SET granted_at = granted_at - interval '1 day' $$,
  'ZD409', 'conflict', 'the time of a grant does not change');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    UPDATE identity.infrastructure_permission SET user_id = gen_random_uuid() $$,
  'ZD409', 'conflict', 'nor its account');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    UPDATE identity.infrastructure_permission SET institution_id = gen_random_uuid() $$,
  'ZD409', 'conflict', 'nor its institution');
RESET ROLE;
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    UPDATE identity.infrastructure_permission SET id = gen_random_uuid() $$,
  'ZD409', 'conflict', 'nor its id');
RESET ROLE;
SELECT throws_ok(format($$ SET LOCAL ROLE ductus_identity;
                           UPDATE identity.infrastructure_permission SET revoked_at = granted_at - interval '1 second' WHERE id = %L $$,
                        (SELECT id FROM identity.infrastructure_permission WHERE revoked_at IS NULL LIMIT 1)),
  '23514', NULL, 'a revocation before the grant is refused');
RESET ROLE;
-- At most one grant in force per account, though the owner writes.
SELECT throws_ok($$ SET LOCAL ROLE ductus_identity;
                    INSERT INTO identity.infrastructure_permission (institution_id, user_id)
                    SELECT institution_id, user_id FROM identity.infrastructure_permission WHERE revoked_at IS NULL LIMIT 1 $$,
  '23505', NULL, 'the owner cannot make a second grant in force either');
RESET ROLE;

-- 14. The institution of a grant is the account's own, never the caller's.
SELECT is((SELECT count(*) FROM identity.infrastructure_permission p
            JOIN identity.user_account u ON u.id = p.user_id
           WHERE p.institution_id <> u.institution_id), 0::bigint, 'every grant carries the account''s own institution');
SELECT is(pg_temp.in_force(pg_temp.id('iva')), 1::bigint, 'Iva''s grant is still in force at the end');

SELECT * FROM finish();
ROLLBACK;
