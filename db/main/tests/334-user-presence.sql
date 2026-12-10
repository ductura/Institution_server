-- SRV-STANJE: the presence of a person (online, busy, away). Only the owner
-- reads and sets it, and the row policy is what guards it: the owner role that
-- runs the calls sees, changes and adds only the rows of the session's
-- account. Personas of institution.inc; every person is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The table, the calls and the owner.
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END,
                     ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'identity.user_presence'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'user_id uuid not null, institution_id uuid not null, status text not null, updated_at timestamp with time zone not null',
  'user_presence holds the state and nothing else'
);
SELECT ok(
  (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
   FROM pg_class c WHERE c.oid = 'identity.user_presence'::regclass),
  'user_presence has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','), ' | ')
   FROM pg_policy pol WHERE pol.polrelid = 'identity.user_presence'::regclass),
  'user_presence_session_owner * ductus_identity',
  'the only policy is the owner role''s, for every command'
);
SELECT is(
  (SELECT string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
          || ' ' || p.provolatile::text || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ',')
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('public', p.oid, 'EXECUTE') THEN ' public' ELSE '' END, ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'identity'::regnamespace AND p.proname ~ '_my_presence$|^my_presence$|^set_my_presence$'),
  'my_presence() text s definer search_path="" app | set_my_presence(p_status text) text v definer search_path="" app',
  'two calls for ductus_app, with no argument for a user or an institution, and PUBLIC calls none'
);
SELECT is(
  (SELECT string_agg(t.tgname, ',') FROM pg_trigger t WHERE t.tgrelid = 'identity.user_presence'::regclass AND NOT t.tgisinternal),
  NULL,
  'no trigger on user_presence'
);

-- 2. The access matrix of the new table: role by operation, without a session.
CREATE FUNCTION pg_temp.probe(p_role text, p_actor text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, p_actor, CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM identity.user_presence'
    WHEN 'INSERT' THEN 'WITH x AS (INSERT INTO identity.user_presence (user_id, institution_id, status) VALUES ({ana}, {fak_a}, ''online'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'UPDATE' THEN 'WITH x AS (UPDATE identity.user_presence SET status = ''away'' RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    WHEN 'DELETE' THEN 'WITH x AS (DELETE FROM identity.user_presence RETURNING 1) SELECT ''rows='' || count(*) FROM x'
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'anon', o.op), r.expect[o.n], format('%s: %s on user_presence', r.role, o.op))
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
CROSS JOIN unnest(ARRAY['identity.my_presence()', 'identity.set_my_presence(text)']) AS f (fn);

-- 3. Each person their own: Ana and Dora (fak-a), Tomo (fak-b).
SELECT is(pg_temp.ask('ana', 'SELECT coalesce(identity.my_presence(), ''none'')'), 'none', 'no state set yet: none');
SELECT is(pg_temp.ask('ana', $$SELECT identity.set_my_presence('busy')$$), 'busy', 'Ana sets busy and reads it as kept');
SELECT is(pg_temp.ask('tomo', $$SELECT identity.set_my_presence('away')$$), 'away', 'Tomo sets away');
SELECT is(pg_temp.ask('ana', 'SELECT identity.my_presence()'), 'busy', 'Ana reads her own');
SELECT is(pg_temp.ask('dora', 'SELECT coalesce(identity.my_presence(), ''none'')'), 'none',
  'Dora, same institution, does not read Ana''s');
SELECT is(pg_temp.ask('tomo', 'SELECT identity.my_presence()'), 'away', 'Tomo, another institution, reads only his');
SELECT is(pg_temp.ask('ana', $$SELECT identity.set_my_presence('online')$$), 'online', 'a new state replaces the old one');
SELECT is(
  (SELECT string_agg(p.name || ' ' || (u.institution_id = p.institution_id)::text || ' ' || u.status, ' | ' ORDER BY p.name)
     FROM identity.user_presence u JOIN person p ON p.id = u.user_id),
  'ana true online | tomo true away',
  'one row per person, with the session''s institution; a write replaces the row'
);

-- 4. The policy is the guard: Dora, under the owner role itself, on Ana's row.
SELECT is(pg_temp.ask_as('ductus_identity', 'dora', 'SELECT ''rows='' || count(*) FROM identity.user_presence'), 'rows=0',
  'the owner role with Dora''s session sees no row of another');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', 'SELECT ''rows='' || count(*) FROM identity.user_presence'), 'rows=1',
  'the owner role with Ana''s session sees only Ana''s row');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (UPDATE identity.user_presence SET status = ''away'' WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora changes no row of Ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (DELETE FROM identity.user_presence WHERE user_id = {ana} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  'rows=0', 'Dora deletes no row of Ana');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_presence (user_id, institution_id, status) VALUES ({nina}, {fak_a}, ''busy'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora sets no state for another person');
SELECT alike(pg_temp.ask_as('ductus_identity', 'dora',
  'WITH x AS (INSERT INTO identity.user_presence (user_id, institution_id, status) VALUES ({dora}, {fak_b}, ''busy'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Dora adds no row under another institution');
SELECT alike(pg_temp.ask_as('ductus_identity', 'tomo',
  'WITH x AS (UPDATE identity.user_presence SET user_id = {ana}, institution_id = {fak_a} RETURNING 1) SELECT ''rows='' || count(*) FROM x'),
  '42501: new row violates row-level security policy%', 'Tomo moves no row of his to another person');
SELECT is(
  (SELECT string_agg(p.name || ' ' || u.status, ' | ' ORDER BY p.name) FROM identity.user_presence u JOIN person p ON p.id = u.user_id),
  'ana online | tomo away',
  'nothing of another was read, changed, moved or added'
);

-- 5. Outside the words: ZD422, nothing written or changed.
SELECT is(pg_temp.ask('dora', format('SELECT identity.set_my_presence(%L)', v.word)), 'ZD422: invalid input',
  format('ZD422: %s', v.what))
FROM (VALUES
  ('another word', 'offline'),
  ('upper case', 'ONLINE'),
  ('with a space', 'online '),
  ('empty', ''),
  ('Croatian', 'zauzet')
) AS v (what, word);
SELECT is(
  (SELECT string_agg(p.name || ' ' || u.status, ' | ' ORDER BY p.name) FROM identity.user_presence u JOIN person p ON p.id = u.user_id),
  'ana online | tomo away',
  'no refused call wrote or changed a row'
);
SELECT is(pg_temp.ask('ana', 'SELECT coalesce(identity.set_my_presence(NULL), ''null'')'), 'null', 'NULL clears Ana''s state');
SELECT is(pg_temp.ask('ana', 'SELECT coalesce(identity.my_presence(), ''none'')'), 'none', 'and Ana reads none, no row is kept');

-- 6. No live session: ZD401 on both calls, nothing written.
SELECT is(pg_temp.ask(t.name, f.sql), 'ZD401: not authenticated', format('ZD401 for %s: %s', t.name, f.sql))
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) AS t (name)
CROSS JOIN unnest(ARRAY[$$SELECT identity.set_my_presence('busy')$$, 'SELECT identity.my_presence()']) AS f (sql);
SELECT is((SELECT count(*)::text FROM identity.user_presence), '1', 'no call without a session wrote a row');

-- 7. The application role has no privilege on the table.
SELECT ok(NOT has_table_privilege('ductus_app', 'identity.user_presence', 'SELECT, INSERT, UPDATE, DELETE'),
  'ductus_app has no privilege on identity.user_presence');

SELECT * FROM finish();
ROLLBACK;
