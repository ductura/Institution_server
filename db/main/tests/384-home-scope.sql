-- identity.session.home_scope, identity.user_account.home_scope and the
-- fourteen-argument open_session (IDE-F1-SRV-AAI-SCOPE): the scope of the
-- home institution from eduPersonScopedAffiliation is kept with the session
-- and the person as an opaque tag; an unknown or empty scope is NULL and
-- never refuses the login, and a refused login stores nothing.
-- Synthetic fixtures only: every person, name and organisation is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT no_plan();

UPDATE identity.institution SET aai_home_org = 'fak-a.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'fak-b.example' WHERE id = pg_temp.id('fak_b');
INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES
  (pg_temp.id('fak_a'), 'https://issuer.test'),
  (pg_temp.id('fak_b'), 'https://issuer.test');

CREATE FUNCTION pg_temp.t(p_name text) RETURNS text
LANGUAGE sql AS $$ SELECT rpad(p_name, 43, 'x') $$;
CREATE FUNCTION pg_temp.th(p_token text) RETURNS bytea
LANGUAGE sql AS $$ SELECT sha256(convert_to(pg_temp.t(p_token), 'UTF8')) $$;

-- One login as ductus_auth through the fourteen-argument form with the
-- session token t(p_token); 'ok' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.login(p_who text, p_token text, p_scope text, p_org text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_org text;
  v_result text;
BEGIN
  SELECT faculty || '.example' INTO STRICT v_org FROM person WHERE name = p_who;
  SET LOCAL ROLE ductus_auth;
  BEGIN
    PERFORM identity.open_session('https://issuer.test', 'sub-' || p_who, p_who || '@' || v_org,
                                  coalesce(p_org, v_org), pg_temp.th(p_token),
                                  NULL, NULL, NULL, NULL, NULL, true, NULL,
                                  sha256(convert_to('device-' || p_token, 'UTF8')), p_scope);
    v_result := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.session_scope(p_token text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(home_scope, 'null') FROM identity.session WHERE token_hash = pg_temp.th(p_token)
$$;
CREATE FUNCTION pg_temp.account_scope(p_who text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(u.home_scope, 'null') FROM identity.user_account u JOIN person p ON p.id = u.id
   WHERE p.name = p_who
$$;

-- 1. The catalogue: two nullable text columns, a SECURITY DEFINER function of
-- ductus_identity with an empty search_path, run only by ductus_auth.
SELECT col_type_is('identity', 'session', 'home_scope', 'text', 'a session keeps the scope as text');
SELECT col_is_null('identity', 'session', 'home_scope', 'a session without a scope is allowed');
SELECT col_type_is('identity', 'user_account', 'home_scope', 'text', 'an account keeps the scope as text');
SELECT col_is_null('identity', 'user_account', 'home_scope', 'an account without a scope is allowed');
SELECT ok(p.prosecdef, 'the fourteen-argument open_session is SECURITY DEFINER')
FROM pg_proc p WHERE p.oid = 'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text)'::regprocedure;
SELECT is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', 'and belongs to ductus_identity')
FROM pg_proc p WHERE p.oid = 'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text)'::regprocedure;
SELECT is(p.proconfig, ARRAY['search_path=""'], 'and runs with an empty search_path')
FROM pg_proc p WHERE p.oid = 'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text)'::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
                            WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                            UNION ALL SELECT 'public') AS r (rolname)
     WHERE has_function_privilege(r.rolname,
       'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text)'::regprocedure,
       'EXECUTE') <> (r.rolname = 'ductus_auth') $$,
  'the fourteen-argument login runs only for ductus_auth, PUBLIC never'
);
SELECT is(pg_temp.ask('boris', $$ SELECT identity.open_session('https://issuer.test', 'sub-boris',
            'boris@fak-a.example', 'fak-a.example', sha256('x'), NULL, NULL, NULL, NULL, NULL, true,
            NULL, sha256('y'), 'fak-a.example')::text $$),
  '42501: permission denied for function open_session', 'the web process cannot open a session or set a scope');

-- 2. The columns take only a lower-case DNS name.
SELECT throws_ok(
  format($$ INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at, home_scope)
            VALUES (%L, %L, %L, now() + interval '1 hour', 'not a scope') $$,
         pg_temp.th('direct'), pg_temp.id('boris'), pg_temp.id('fak_a')),
  '23514', NULL, 'the session column refuses a value that is not a DNS name'
);
SELECT throws_ok(
  format($$ UPDATE identity.user_account SET home_scope = 'FAK-A.example' WHERE id = %L $$, pg_temp.id('boris')),
  '23514', NULL, 'the account column refuses upper case'
);

-- 3. A login with a scope keeps it with the session and the person.
SELECT is(pg_temp.login('marko', 'marko1', 'fak-a.example'), 'ok', 'a login with a scope opens a session');
SELECT is(pg_temp.session_scope('marko1'), 'fak-a.example', 'the session keeps the scope');
SELECT is(pg_temp.account_scope('marko'), 'fak-a.example', 'and so does the person');

-- 4. The scope is an opaque tag: another scope than the home organisation is
-- kept as it is, never compared or mapped.
SELECT is(pg_temp.login('marko', 'marko2', 'sastavnica.fak-a.example'), 'ok', 'a login with another scope');
SELECT is(pg_temp.session_scope('marko2'), 'sastavnica.fak-a.example', 'is kept on its own session');
SELECT is(pg_temp.session_scope('marko1'), 'fak-a.example', 'the earlier session keeps its own');
SELECT is(pg_temp.account_scope('marko'), 'sastavnica.fak-a.example', 'the person holds the latest');

-- 5. An unknown or empty scope is NULL and never refuses the login.
SELECT is(pg_temp.login('marko', 'marko3', NULL), 'ok', 'a login without a scope opens a session');
SELECT is(pg_temp.session_scope('marko3'), 'null', 'its session has none');
SELECT is(pg_temp.account_scope('marko'), 'null', 'and the person loses the earlier one');
SELECT t FROM (VALUES ('nina', 'nina1', ''), ('nina', 'nina2', 'FAK-A.example'), ('nina', 'nina3', 'fak-a'),
                      ('nina', 'nina4', 'fak_a.example'), ('nina', 'nina5', 'fak-a.example.'),
                      ('nina', 'nina6', repeat('a', 250) || '.example')) AS x (who, token, scope)
CROSS JOIN LATERAL (VALUES
  (is(pg_temp.login(x.who, x.token, x.scope), 'ok', format('a login with the scope %L stands', left(x.scope, 20)))),
  (is(pg_temp.session_scope(x.token), 'null', format('and keeps %L as null', left(x.scope, 20))))
) AS v (t);
SELECT is(pg_temp.account_scope('nina'), 'null', 'the person keeps no unknown scope');

-- 6. A refused login stores nothing.
SELECT matches(pg_temp.login('dora', 'dora1', 'fak-a.example', 'nowhere.example'), '^ZD',
  'a login of the wrong home organisation is refused');
SELECT is((SELECT count(*)::integer FROM identity.session WHERE token_hash = pg_temp.th('dora1')), 0,
  'and opens no session');
SELECT is(pg_temp.account_scope('dora'), 'null', 'and the person gets no scope');

-- 7. Another person's login does not touch this one's scope.
SELECT is(pg_temp.login('boris', 'boris1', 'fak-a.example'), 'ok', 'Boris logs in with a scope');
SELECT is(pg_temp.login('tomo', 'tomo1', 'fak-b.example'), 'ok', 'Tomo logs in at the other institution');
SELECT is(pg_temp.account_scope('boris'), 'fak-a.example', 'Boris keeps his');
SELECT is(pg_temp.account_scope('tomo'), 'fak-b.example', 'Tomo keeps his');
SELECT is(pg_temp.account_scope('marko'), 'null', 'Marko keeps his own');

SELECT * FROM finish();
ROLLBACK;
