-- identity.user_account.persistent_id_hash and the fifteen-argument
-- open_session (FAK-14-SRV): the account opens for the person whose
-- identifier it is bound to, never for the same user name with another
-- identifier or with none.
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

CREATE FUNCTION pg_temp.th(p_token text) RETURNS bytea
LANGUAGE sql AS $$ SELECT sha256(convert_to(p_token, 'UTF8')) $$;

-- One login as ductus_auth through the fifteen-argument form; 'ok' or the
-- SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.login(p_who text, p_token text, p_pid text, p_given text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_org text;
  v_result text;
BEGIN
  SELECT faculty || '.example' INTO STRICT v_org FROM person WHERE name = p_who;
  SET LOCAL ROLE ductus_auth;
  BEGIN
    PERFORM identity.open_session('https://issuer.test', 'sub-' || p_who, p_who || '@' || v_org,
                                  v_org, pg_temp.th(p_token), p_given, p_given, NULL, NULL, NULL, true, NULL,
                                  sha256(convert_to('device-' || p_token, 'UTF8')), v_org, p_pid);
    v_result := 'ok';
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.sessions(p_token text) RETURNS integer
LANGUAGE sql AS $$ SELECT count(*)::integer FROM identity.session WHERE token_hash = pg_temp.th(p_token) $$;
CREATE FUNCTION pg_temp.bound(p_who text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(encode(u.persistent_id_hash, 'hex'), 'null')
    FROM identity.user_account u JOIN person p ON p.id = u.id WHERE p.name = p_who
$$;

-- 1. The catalogue.
SELECT col_type_is('identity', 'user_account', 'persistent_id_hash', 'bytea', 'the account keeps a hash');
SELECT col_is_null('identity', 'user_account', 'persistent_id_hash', 'an account without one is allowed');
SELECT throws_ok(
  format($$ UPDATE identity.user_account SET persistent_id_hash = 'pid'::bytea WHERE id = %L $$, pg_temp.id('boris')),
  '23514', NULL, 'the column refuses what is not a SHA-256');
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND pg_get_userbyid(p.proowner) = 'ductus_identity',
          'the fifteen-argument open_session is SECURITY DEFINER of ductus_identity with an empty search_path')
FROM pg_proc p WHERE p.oid = 'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text, text)'::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
                            WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                            UNION ALL SELECT 'public') AS r (rolname)
     WHERE has_function_privilege(r.rolname,
       'identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text, text)'::regprocedure,
       'EXECUTE') <> (r.rolname = 'ductus_auth') $$,
  'it runs only for ductus_auth, PUBLIC never');
SELECT is(pg_temp.ask('boris', $$ SELECT encode(persistent_id_hash, 'hex') FROM identity.user_account LIMIT 1 $$),
  '42501: permission denied for table user_account', 'the web process cannot read the hash');

-- 2. Without the identifier an unbound account opens as before.
SELECT is(pg_temp.login('marko', 'marko1', NULL), 'ok', 'a login without the identifier opens an unbound account');
SELECT is(pg_temp.bound('marko'), 'null', 'and binds nothing');

-- 3. The first login that carries it binds the account; the same one opens it again.
SELECT is(pg_temp.login('marko', 'marko2', 'pid-marko', 'Marko'), 'ok', 'the first login with it opens the account');
SELECT is(pg_temp.bound('marko'),
  encode(sha256(convert_to('https://issuer.test', 'UTF8') || '\x00'::bytea || convert_to('pid-marko', 'UTF8')), 'hex'),
  'the account is bound to the hash, never to the value');
SELECT is(pg_temp.login('marko', 'marko3', 'pid-marko', 'Marko'), 'ok', 'the same identifier opens the account again');
SELECT is(pg_temp.sessions('marko3'), 1, 'with its session');

-- 4. The same user name with another identifier, or with none, does not.
SELECT is(pg_temp.login('marko', 'marko4', 'pid-other', 'Drugi'), 'ZD403', 'another identifier does not open the account');
SELECT is(pg_temp.login('marko', 'marko5', NULL, 'Drugi'), 'ZD403', 'neither does a login that leaves it out');
SELECT is(pg_temp.login('marko', 'marko6', 'PID-MARKO', 'Drugi'), 'ZD403', 'nor one that differs only in case');
SELECT is(pg_temp.sessions('marko4') + pg_temp.sessions('marko5') + pg_temp.sessions('marko6'), 0,
  'no refused login leaves a session');
SELECT is((SELECT given_name FROM identity.person_name WHERE user_id = pg_temp.id('marko')), 'Marko',
  'nor changes the name of the account');
SELECT is(pg_temp.login('marko', 'marko7', 'pid-marko', 'Marko'), 'ok', 'the person still signs in afterwards');

-- 5. An identifier out of bounds is refused, and binds nothing.
SELECT is(pg_temp.login('nina', 'nina1', ''), 'ZD422', 'an empty identifier is refused');
SELECT is(pg_temp.login('nina', 'nina2', repeat('p', 256)), 'ZD422', 'so is one longer than 255 characters');
SELECT is(pg_temp.bound('nina'), 'null', 'and neither binds the account');

-- 6. One account's binding says nothing about another's.
SELECT is(pg_temp.login('boris', 'boris1', 'pid-boris'), 'ok', 'another person binds their own account');
SELECT isnt(pg_temp.bound('boris'), pg_temp.bound('marko'), 'with another hash');

SELECT * FROM finish();
ROLLBACK;
