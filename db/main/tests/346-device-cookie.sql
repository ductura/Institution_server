-- identity.device, identity.session.device_label, the thirteen-argument
-- open_session and app.session_device_label (KONZ-UREDJAJ-TRAJNI-SRV): the
-- device label stays the same across logins of one account on one browser,
-- differs between accounts, and only a value the server issued is kept.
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

-- A synthetic device hash and session token of a name.
CREATE FUNCTION pg_temp.h(p_name text) RETURNS bytea
LANGUAGE sql AS $$ SELECT sha256(convert_to('device-' || p_name, 'UTF8')) $$;
CREATE FUNCTION pg_temp.t(p_name text) RETURNS text
LANGUAGE sql AS $$ SELECT rpad(p_name, 43, 'x') $$;

-- One login as ductus_auth through the thirteen-argument form with the
-- session token t(p_token); 'kept', 'new' or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.login(p_who text, p_token text, p_presented bytea, p_new bytea, p_org text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_org text;
  v_kept boolean;
  v_result text;
BEGIN
  SELECT faculty || '.example' INTO STRICT v_org FROM person WHERE name = p_who;
  SET LOCAL ROLE ductus_auth;
  BEGIN
    SELECT o.device_kept INTO v_kept
    FROM identity.open_session('https://issuer.test', 'sub-' || p_who, p_who || '@' || v_org,
                               coalesce(p_org, v_org), sha256(convert_to(pg_temp.t(p_token), 'UTF8')),
                               NULL, NULL, NULL, NULL, NULL, true, p_presented, p_new) o;
    v_result := CASE WHEN v_kept THEN 'kept' ELSE 'new' END;
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
-- The label stored on the session of t(p_token).
CREATE FUNCTION pg_temp.label(p_token text) RETURNS uuid
LANGUAGE sql AS $$
  SELECT device_label FROM identity.session WHERE token_hash = sha256(convert_to(pg_temp.t(p_token), 'UTF8'))
$$;
-- The label the web process reads for the session of t(p_token).
CREATE FUNCTION pg_temp.read(p_token text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  SET LOCAL ROLE ductus_app;
  PERFORM set_config('app.session_token', pg_temp.t(p_token), true);
  BEGIN
    v_result := coalesce(app.session_device_label()::text, 'null');
  EXCEPTION WHEN OTHERS THEN
    v_result := SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM set_config('app.session_token', '', true);
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.stored(p_hash bytea) RETURNS boolean
LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM identity.device WHERE hash = p_hash) $$;

-- 1. The catalogue: a forced-RLS table of ductus_identity with the owner
-- policy alone, the hash and two times, nothing of an account or session.
SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) = 'ductus_identity'
   FROM pg_class c WHERE c.oid = 'identity.device'::regclass),
  'device has ENABLE and FORCE ROW LEVEL SECURITY and belongs to ductus_identity'
);
SELECT bag_eq(
  $$ SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
     WHERE schemaname = 'identity' AND tablename = 'device' $$,
  ARRAY['device_owner ALL to ductus_identity'],
  'the only policy on device is the owner policy'
);
SELECT columns_are('identity', 'device', ARRAY['hash', 'created_at', 'last_seen_at'],
  'device keeps the hash and its times, never an account or a session');
SELECT col_is_pk('identity', 'device', 'hash', 'one row per issued value');
SELECT is_empty(
  $$ SELECT conname FROM pg_constraint WHERE contype = 'f'
       AND (conrelid = 'identity.device'::regclass OR confrelid = 'identity.device'::regclass) $$,
  'no foreign key from or to device, so a row is removed alone'
);
SELECT col_type_is('identity', 'session', 'device_label', 'uuid', 'a session keeps its device as a label only');
SELECT t FROM (VALUES
  ('identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea)'),
  ('app.session_device_label()')) AS x (f)
JOIN pg_proc p ON p.oid = x.f::regprocedure
CROSS JOIN LATERAL (VALUES
  (ok(p.prosecdef, x.f || ' is SECURITY DEFINER')),
  (is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', x.f || ' belongs to ductus_identity')),
  (is(p.proconfig, ARRAY['search_path=""'], x.f || ' runs with an empty search_path'))
) AS v (t);
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || f.fn FROM (SELECT rolname::text FROM pg_roles
                            WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
                            UNION ALL SELECT 'public') AS r (rolname)
     CROSS JOIN (VALUES
       ('identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea)', 'ductus_auth'),
       ('app.session_device_label()', 'ductus_app')) AS f (fn, allowed)
     WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') <> (r.rolname = f.allowed) $$,
  'the login runs only for ductus_auth and the label read only for ductus_app, PUBLIC never'
);

-- 2. Nobody reads or writes the table directly.
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || c FROM (SELECT rolname::text FROM pg_roles
                                        WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                                        UNION ALL SELECT 'public') AS r (rolname)
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS c
     WHERE has_table_privilege(r.rolname, 'identity.device', c) $$,
  'no role but the owner, nor PUBLIC, holds any privilege on device'
);
SELECT is(pg_temp.ask('boris', 'SELECT count(*)::text FROM identity.device'),
  '42501: permission denied for table device', 'the web process cannot read it');

-- 3. A first login stores the value the server drew and labels the session.
SELECT is(pg_temp.login('marko', 'marko1', NULL, pg_temp.h('one')), 'new', 'without a cookie the fresh value is stored');
SELECT ok(pg_temp.stored(pg_temp.h('one')), 'its hash is in device');
SELECT matches(pg_temp.label('marko1')::text, '^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  'the session holds a label of version 8 and the RFC 9562 variant');

-- 4. The same browser again: the issued value is kept, the fresh one is not
-- stored, and the label is the same.
SELECT is(pg_temp.login('marko', 'marko2', pg_temp.h('one'), pg_temp.h('two')), 'kept', 'an issued value is kept');
SELECT ok(NOT pg_temp.stored(pg_temp.h('two')), 'and the fresh value is not stored');
SELECT is(pg_temp.label('marko2'), pg_temp.label('marko1'), 'the second session has the label of the first');

-- 5. A value the server never issued is not stored and gives a new device.
SELECT is(pg_temp.login('marko', 'marko3', pg_temp.h('chosen'), pg_temp.h('three')), 'new',
  'a value the client chose is not kept');
SELECT ok(NOT pg_temp.stored(pg_temp.h('chosen')), 'and never stored');
SELECT ok(pg_temp.stored(pg_temp.h('three')), 'the fresh value is stored instead');
SELECT isnt(pg_temp.label('marko3'), pg_temp.label('marko1'), 'so the label is a new one');

-- 6. Another account on the same browser keeps the device, not the label.
SELECT is(pg_temp.login('boris', 'boris1', pg_temp.h('one'), pg_temp.h('four')), 'kept', 'Boris presents the same cookie');
SELECT isnt(pg_temp.label('boris1'), pg_temp.label('marko1'), 'and gets a label of his own');

-- 7. A value not seen for 400 days is not kept and is removed.
UPDATE identity.device SET last_seen_at = now() - interval '401 days' WHERE hash = pg_temp.h('three');
SELECT is(pg_temp.login('nina', 'nina1', pg_temp.h('three'), pg_temp.h('five')), 'new', 'a stale value is not kept');
SELECT ok(NOT pg_temp.stored(pg_temp.h('three')), 'and the stale row is gone');

-- 8. A refused login stores nothing.
SELECT matches(pg_temp.login('dora', 'dora1', NULL, pg_temp.h('six'), 'nowhere.example'), '^ZD',
  'a login of the wrong home organisation is refused');
SELECT ok(NOT pg_temp.stored(pg_temp.h('six')), 'and its fresh value is not stored');

-- 9. The web process reads the label of its own session, also after the
-- session closed; a session without a device and an unknown token read null.
SELECT is(pg_temp.read('marko1'), pg_temp.label('marko1')::text, 'the web process reads the label of the session');
UPDATE identity.session SET closed_at = now(), close_reason = 'logout'
 WHERE token_hash = sha256(convert_to(pg_temp.t('marko1'), 'UTF8'));
SELECT is(pg_temp.read('marko1'), pg_temp.label('marko1')::text, 'and still after the session closed');
SELECT is(pg_temp.read('nobody'), 'null', 'an unknown token reads null');
SELECT is(pg_temp.ask('boris', 'SELECT coalesce(app.session_device_label()::text, ''null'')'), 'null',
  'a session opened by an older form reads null');

SELECT * FROM finish();
ROLLBACK;
