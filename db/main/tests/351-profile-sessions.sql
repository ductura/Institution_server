-- POST-SRV-MOJE-SESIJE (owner 12. 12. 2026., Ductus#2071): a person sees and
-- closes the own sessions (20261223320000_profile_sessions.sql). Only the
-- caller's own live sessions, never another's: another's session is the same
-- as none (ZD404); the calling session closes by logout (ZD409); a closed
-- session is at once not signed in (ZD401). The device is two codes of closed
-- lists, never the User-Agent. All people are invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Ana gets two more live sessions (three in all, under the limit of five).
INSERT INTO tok VALUES ('ana2', repeat('a', 43)), ('ana3', repeat('b', 43)), ('ana4', repeat('c', 43));
INSERT INTO identity.session (token_hash, user_id, institution_id, created_at, expires_at, last_seen_at)
SELECT sha256(convert_to(t.token, 'UTF8')), pg_temp.id('ana'), pg_temp.id('fak_a'), now() - interval '1 hour',
       now() + interval '1 hour', now() - v.idle
  FROM tok t JOIN (VALUES ('ana2', interval '10 minutes'), ('ana3', interval '20 minutes')) AS v (name, idle)
    ON v.name = t.name;
INSERT INTO ref SELECT 's_' || t.name, s.id::text
  FROM tok t JOIN identity.session s ON s.token_hash = sha256(convert_to(t.token, 'UTF8'))
 WHERE t.name IN ('ana', 'ana2', 'ana3', 'dora', 'tomo', 'closed', 'expired');

CREATE FUNCTION pg_temp.state(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(s.close_reason, 'open') FROM identity.session s WHERE s.id = pg_temp.id('s_' || p_name)
$$;

-- 1. Catalogue.
SELECT is(pg_get_function_result('app.my_sessions()'::regprocedure),
  'TABLE(session_id uuid, issued_at timestamp with time zone, last_seen_at timestamp with time zone,'
  ' browser text, platform text, is_current boolean)',
  'my_sessions: the id, two times, two device codes and the current mark; no token, hash or address');
SELECT is(pg_get_function_result('app.close_my_other_sessions()'::regprocedure), 'TABLE(session_id uuid)',
  'close_my_other_sessions answers the ids it closed');
SELECT is(
  (SELECT string_agg(f || ' ' || p.prosecdef || ' ' || pg_get_userbyid(p.proowner) || ' ' || array_to_string(p.proconfig, ','), ' | ' ORDER BY f)
     FROM unnest(ARRAY['app.my_sessions()', 'app.note_my_session_device(text,text)', 'app.my_session_actor()',
                       'app.close_my_session(uuid)', 'app.close_my_other_sessions()']) f
     JOIN pg_proc p ON p.oid = f::regprocedure),
  'app.close_my_other_sessions() true ductus_identity search_path="" | app.close_my_session(uuid) true ductus_identity search_path=""'
  ' | app.my_session_actor() true ductus_identity search_path="" | app.my_sessions() true ductus_identity search_path=""'
  ' | app.note_my_session_device(text,text) true ductus_identity search_path=""',
  'the five RPCs are SECURITY DEFINER, owned by ductus_identity, with an empty search_path');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['app.my_sessions()', 'app.note_my_session_device(text,text)', 'app.my_session_actor()',
                              'app.close_my_session(uuid)', 'app.close_my_other_sessions()']) f
      WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only ductus_app and the owner execute the five RPCs');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['identity.my_live_session()', 'identity.my_session_row()',
                              'identity.require_live_session(uuid)', 'identity.forget_session_device()']) f
      WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the helpers are private to their owner');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on app or identity');

-- 1b. identity.session_device: forced RLS, only its owner, no right for anyone else.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'session_device has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.session_device'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'session_device'),
  'session_device_owner ALL ductus_identity', 'the only policy is the owner''s');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.session_device', p.priv) $$,
  'no role but the owner holds a right on session_device');
SELECT columns_are('identity', 'session_device', ARRAY['session_id', 'institution_id', 'browser', 'platform', 'noted_at'],
  'a device row is the session, its institution, two codes and a time: no User-Agent, address or fingerprint');
SELECT is_empty($$ SELECT conname FROM pg_constraint WHERE confrelid = 'identity.session'::regclass
                     OR conrelid = 'identity.session_device'::regclass AND contype = 'f' $$,
  'no foreign key: the device row goes with its session by the trigger');
SELECT columns_are('identity', 'session',
  ARRAY['id', 'token_hash', 'user_id', 'institution_id', 'created_at', 'expires_at', 'closed_at', 'close_reason', 'last_seen_at', 'oidc_sid_hash', 'device_label', 'home_scope'],
  'identity.session itself gets no browser or system column (its device only as the one-way label of 346; the home scope of 384 is an institution tag)');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.session_device'),
  '42501: permission denied for table session_device', 'the web role does not read the table');

-- 2. Without a live session every RPC is ZD401.
SELECT is(pg_temp.ask(t.name, f.sql), 'ZD401: not authenticated', t.name || ': ' || f.sql)
  FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name)
 CROSS JOIN (VALUES ('SELECT count(*)::text FROM app.my_sessions()'),
                    ('SELECT app.note_my_session_device(''chrome'', ''windows'')::text'),
                    ('SELECT user_id::text FROM app.my_session_actor()'),
                    ('SELECT app.close_my_session({s_dora})::text'),
                    ('SELECT count(*)::text FROM app.close_my_other_sessions()')) AS f (sql);

-- 3. The own live sessions, the calling one first, then by last activity.
SELECT is(pg_temp.ask('ana2', $$ SELECT string_agg(r.name || ':' || s.is_current, ',' ORDER BY ord)
                                  FROM app.my_sessions() WITH ORDINALITY s (session_id, issued_at, last_seen_at, browser, platform, is_current, ord)
                                  JOIN ref r ON r.val = s.session_id::text $$),
  's_ana2:true,s_ana:false,s_ana3:false',
  'Ana from her second session: that one first and marked, then the others by last activity; no expired or closed one');
SELECT is(pg_temp.ask('tomo', $$ SELECT string_agg(s.session_id::text || ':' || s.is_current, ',') FROM app.my_sessions() s $$),
  pg_temp.id('s_tomo')::text || ':true', 'Tomo of fak-b sees his one session');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.my_sessions() s WHERE s.session_id::text IN ({s_ana}, {s_ana2}, {s_ana3}) $$),
  '0', 'Dora sees nothing of Ana''s');
SELECT is(pg_temp.ask('ana', $$ SELECT bool_and(s.issued_at = date_trunc('milliseconds', s.issued_at)
                                            AND s.last_seen_at = date_trunc('milliseconds', s.last_seen_at))::text
                                  FROM app.my_sessions() s $$),
  'true', 'the times are cut to milliseconds');

-- 4. The device: two codes, the first note stays.
SELECT is(pg_temp.ask('ana', $$ SELECT app.note_my_session_device('firefox', 'linux')::text $$), 'true', 'Ana notes her device');
SELECT is((SELECT d.institution_id FROM identity.session_device d WHERE d.session_id = pg_temp.id('s_ana')), pg_temp.id('fak_a'),
  'with the institution of her session');
SELECT is(pg_temp.ask('ana', $$ SELECT app.note_my_session_device('chrome', 'windows')::text $$), 'false',
  'a second note changes nothing');
SELECT is(pg_temp.ask(v.actor, format('SELECT app.note_my_session_device(%L, %L)::text', v.browser, v.platform)),
  'ZD422: invalid input', format('%s, %s is refused', coalesce(v.browser, 'NULL'), coalesce(v.platform, 'NULL')))
  FROM (VALUES ('dora', 'Mozilla/5.0', 'linux'), ('dora', 'chrome', 'Windows NT 10.0'), ('dora', NULL, 'linux'),
               ('dora', 'chrome', NULL), ('dora', '', 'linux'), ('dora', 'CHROME', 'windows')) AS v (actor, browser, platform);
SELECT is(pg_temp.ask('ana2', $$ SELECT string_agg(r.name || ' ' || coalesce(s.browser, '-') || ' ' || coalesce(s.platform, '-'), ',' ORDER BY r.name)
                                  FROM app.my_sessions() s JOIN ref r ON r.val = s.session_id::text $$),
  's_ana firefox linux,s_ana2 - -,s_ana3 - -', 'the device of the noted session only; the others have none yet');
SELECT is((SELECT count(*)::int FROM identity.session_device d WHERE d.session_id = pg_temp.id('s_dora')), 0,
  'a refused note writes nothing');

-- 5. The role of the action record.
SELECT is(pg_temp.ask(a.name, 'SELECT coalesce(role, ''-'') FROM app.my_session_actor()'), a.role,
  a.name || ' acts as ' || a.role)
  FROM (VALUES ('iva', 'institution_admin'), ('vesna', 'teacher'), ('marko', 'teacher'), ('ana', 'student'),
               ('tomo', 'student'), ('lea', 'institution_admin')) AS a (name, role);
SELECT is(pg_temp.ask('ana2', 'SELECT (user_id::text = {ana} AND session_id::text = {s_ana2})::text FROM app.my_session_actor()'),
  'true', 'the account and the calling session come from the session only');

-- 6. Closing one other session.
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_dora})::text'), 'ZD404: not found',
  'Dora''s session is the same as none for Ana');
SELECT is(pg_temp.state('dora'), 'open', 'and stays open');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_tomo})::text'), 'ZD404: not found',
  'a session of another institution too');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({nobody})::text'), 'ZD404: not found', 'an unknown id');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session(NULL)::text'), 'ZD404: not found', 'no id');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_closed})::text'), 'ZD404: not found',
  'Ana''s own session that is already closed');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_expired})::text'), 'ZD404: not found',
  'Ana''s own expired session');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_ana})::text'), 'ZD409: the calling session closes by logout',
  'the calling session is not closed here');
SELECT is(pg_temp.state('ana'), 'open', 'and stays open');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_ana2})::text'), '', 'Ana closes her second session');
SELECT is(pg_temp.state('ana2'), 'logout', 'as a logout closes it');
SELECT is(pg_temp.ask('ana2', 'SELECT count(*)::text FROM app.my_sessions()'), 'ZD401: not authenticated',
  'the closed session is at once not signed in');
SELECT is(pg_temp.ask('ana2', 'SELECT coalesce(user_id::text, ''-'') FROM app.current_actor()'), '-',
  'current_actor no longer knows it');
SELECT is(pg_temp.ask('ana2', 'SELECT app.close_my_session({s_ana3})::text'), 'ZD401: not authenticated',
  'and it closes nothing more');
SELECT is(pg_temp.state('ana3'), 'open', 'Ana''s third session stays open');
SELECT is(pg_temp.ask('ana', 'SELECT app.close_my_session({s_ana2})::text'), 'ZD404: not found', 'a second close is ZD404');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(r.name, ',' ORDER BY r.name) FROM app.my_sessions() s JOIN ref r ON r.val = s.session_id::text $$),
  's_ana,s_ana3', 'the list no longer has it');

-- 7. Closing every other session: never the calling one, never another's.
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
VALUES (sha256(convert_to(repeat('c', 43), 'UTF8')), pg_temp.id('ana'), pg_temp.id('fak_a'), now() + interval '1 hour');
INSERT INTO ref SELECT 's_ana4', s.id::text FROM identity.session s WHERE s.token_hash = sha256(convert_to(repeat('c', 43), 'UTF8'));
SELECT is(pg_temp.ask('ana3', $$ SELECT string_agg(r.name, ',' ORDER BY r.name) FROM app.close_my_other_sessions() c JOIN ref r ON r.val = c.session_id::text $$),
  's_ana,s_ana4', 'Ana from her third session closes the other two live ones');
SELECT is(pg_temp.state('ana') || ',' || pg_temp.state('ana4') || ',' || pg_temp.state('ana3') || ',' || pg_temp.state('dora') || ',' || pg_temp.state('closed'),
  'logout_all,logout_all,open,open,logout', 'as logout-all closes them; the calling one, Dora''s and the old one are untouched');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.my_sessions()'), 'ZD401: not authenticated',
  'a session closed this way is at once not signed in');
SELECT is(pg_temp.ask('ana3', 'SELECT count(*)::text FROM app.close_my_other_sessions()'), '0', 'a repeat closes nothing');
SELECT is(pg_temp.ask('ana3', 'SELECT string_agg(s.is_current::text, '','') FROM app.my_sessions() s'), 'true',
  'only the calling session is left');

-- 8. A device row goes with its session: the purge of ended sessions, as
-- its owner, 31 days after Ana's first session was closed above.
UPDATE identity.session SET created_at = now() - interval '32 days', last_seen_at = now() - interval '32 days',
       expires_at = now() - interval '31 days', closed_at = now() - interval '31 days 12 hours'
 WHERE id = pg_temp.id('s_ana');
SELECT ok((SELECT count(*) FROM identity.session_device d WHERE d.session_id = pg_temp.id('s_ana')) = 1,
  'the device of the closed session is still there');
SET LOCAL ROLE ductus_retention;
SELECT app.purge_ended_sessions(now() - interval '30 days');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM identity.session WHERE id = pg_temp.id('s_ana')), 0, 'the purge removed the session');
SELECT is((SELECT count(*)::int FROM identity.session_device d WHERE d.session_id = pg_temp.id('s_ana')), 0,
  'and its device with it');

SELECT * FROM finish();
ROLLBACK;
