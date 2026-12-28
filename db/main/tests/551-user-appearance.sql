-- The caller owns a single backup. All test identities are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'identity.user_appearance'::regclass),
  'user_appearance has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','), ' | ')
   FROM pg_policy pol WHERE pol.polrelid = 'identity.user_appearance'::regclass),
  'user_appearance_session_owner * ductus_identity',
  'the only policy is the owner role''s, for every command'
);
SELECT ok(
  NOT has_table_privilege('ductus_app', 'identity.user_appearance', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  AND NOT has_any_column_privilege('ductus_app', 'identity.user_appearance', 'SELECT, INSERT, UPDATE, REFERENCES'),
  'the application cannot bypass the two session-scoped calls via direct table or column grants'
);

-- 2. The access matrix of the new table: role by operation, without a session.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM identity.user_appearance'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO identity.user_appearance (user_id, institution_id, revision, data) VALUES ({ana}, {fak_a}, 1, ''{}'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE identity.user_appearance SET data = ''{}'' RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM identity.user_appearance RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'anon', o.op), r.expect[o.n], format('%s: %s on user_appearance', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  -- The owner role itself, without a session: the policy leaves it nothing.
  ('ductus_identity', ARRAY['rows=0', 'policy refuses', 'rows=0', 'rows=0'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT ok(NOT has_function_privilege(r.role, f.fn, 'EXECUTE'), format('%s does not call %s', r.role, f.fn))
FROM unnest(ARRAY['ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger']) AS r (role)
CROSS JOIN unnest(ARRAY['identity.my_appearance()', 'identity.set_my_appearance(integer,text)']) AS f (fn);


SELECT is(pg_temp.ask('anon', 'SELECT revision FROM identity.my_appearance()'), 'ZD401: not authenticated', 'no anonymous read');
SELECT is(pg_temp.ask('anon', $$SELECT revision FROM identity.set_my_appearance(0, '{"version":1}')$$), 'ZD401: not authenticated', 'no anonymous write');
SELECT is(pg_temp.ask('ana', 'SELECT revision || data FROM identity.my_appearance()'), '0', 'starts empty');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(0, '{"version":1}')$$), '1', 'first write');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(0, '{"version":1}')$$), 'ZD409: revision conflict', 'no second create');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(1, '{"version":1,"light":{}}')$$), '2', 'next revision');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(1, '{"version":1}')$$), 'ZD409: revision conflict', 'stale update refused');
SELECT is(pg_temp.ask('dora', $$SELECT revision FROM identity.set_my_appearance(1, '{"version":1}')$$), 'ZD409: revision conflict', 'cannot create with stale revision');
SELECT is(pg_temp.ask('dora', 'SELECT revision FROM identity.my_appearance()'), '0', 'same institution, another account');
SELECT is(pg_temp.ask('tomo', 'SELECT revision FROM identity.my_appearance()'), '0', 'other institution');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(2, '{"version":2}')$$), 'ZD422: invalid input', 'unknown version');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(2, '[]')$$), 'ZD422: invalid input', 'arrays refused');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(2, 'broken')$$), 'ZD422: invalid input', 'broken JSON');
SELECT is(pg_temp.ask('ana', $$SELECT revision FROM identity.set_my_appearance(2, '{"version":1,"x":"' || repeat('č',262144) || '"}')$$), 'ZD422: invalid input', 'size measured in bytes');
SELECT is(pg_temp.ask('ana', 'SELECT data FROM identity.my_appearance()'), '{"version":1,"light":{}}', 'failed writes changed nothing');

-- 4. The policy is the guard: Dora, under the owner role itself, on Ana's row.
SELECT is(pg_temp.ask_as('ductus_identity', 'dora', 'SELECT ''rows='' || count(*) FROM identity.user_appearance'), 'rows=0',
  'the owner role with Dora''s session sees no row of another');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', 'SELECT ''rows='' || count(*) FROM identity.user_appearance'), 'rows=1',
  'the owner role with Ana''s session sees only Ana''s row');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (UPDATE identity.user_appearance SET data = ''{}'' WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora changes no row of Ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (DELETE FROM identity.user_appearance WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora deletes no row of Ana');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_appearance (user_id, institution_id, revision, data) VALUES ({nina}, {fak_a}, 1, ''{}'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora sets no state for another person');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_appearance (user_id, institution_id, revision, data) VALUES ({dora}, {fak_b}, 1, ''{}'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row under another institution');

SELECT * FROM finish();
ROLLBACK;
