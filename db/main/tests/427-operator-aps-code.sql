-- ARH-S7c (plan ARHITEKTURA-ULOGA, ductura/.github#232, migration
-- 20261226400000): the one-time code that signs the platform operator in to
-- the provisioning application. The application issues it in the operator's
-- confirmed session; the authentication pool redeems it server to server.
-- Every person is invented (fixtures/institution.inc). The HTTP routes, the
-- network list and the bearer token are tested in the server suites.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. The table: forced RLS, the owner alone, no role besides the owner.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'operator_aps_code has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.operator_aps_code'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'operator_aps_code'),
  'operator_aps_code_owner ALL ductus_identity', 'only the owner has a policy');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.operator_aps_code', p.priv)
                      AND r.rolname <> 'ductus_identity' $$,
  'no application or authentication role reads or writes the code table');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'the owner keeps no CREATE privilege after migration');
SELECT is_empty($$ SELECT r.rolname || ' ' || f.fn FROM pg_roles r
                    CROSS JOIN (VALUES ('app.operator_aps_code_issue(bytea,bytea)', 'ductus_app'),
                                       ('identity.operator_aps_code_redeem(bytea,bytea)', 'ductus_auth'),
                                       ('identity.operator_aps_allowed(identity.session,timestamptz)', NULL),
                                       ('identity.operator_aps_confirmation(identity.session,timestamptz)', NULL)) f (fn, caller)
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, f.fn, 'EXECUTE')
                      AND NOT (f.caller IS NOT NULL AND pg_has_role(r.oid, f.caller, 'USAGE')) $$,
  'issue belongs to the application, redemption to auth, the helpers to the owner');
SELECT ok(NOT has_function_privilege('public', f, 'EXECUTE'), 'public cannot execute ' || f)
FROM unnest(ARRAY['app.operator_aps_code_issue(bytea,bytea)', 'identity.operator_aps_code_redeem(bytea,bytea)',
                  'identity.operator_aps_allowed(identity.session,timestamptz)',
                  'identity.operator_aps_confirmation(identity.session,timestamptz)']) f;

-- Helpers: the code and the state are short words here; the server sends
-- the SHA-256 of 32 random bytes and of the APS state.
CREATE FUNCTION pg_temp.issue(p_actor text, p_code text, p_state text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.operator_aps_code_issue(%L::bytea, %L::bytea)::text',
    sha256(convert_to(p_code, 'UTF8')), sha256(convert_to(p_state, 'UTF8'))))
$$;
CREATE FUNCTION pg_temp.redeem(p_code text, p_state text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon', format(
    'SELECT coalesce((SELECT subject::text FROM identity.operator_aps_code_redeem(%L::bytea, %L::bytea)), ''none'')',
    sha256(convert_to(p_code, 'UTF8')), sha256(convert_to(p_state, 'UTF8'))))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_credential bytea, p_count bigint) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon', format(
    'SELECT identity.confirm_webauthn_session(%L::bytea, %L::bytea, %s)::text',
    sha256(convert_to(t.token, 'UTF8')), p_credential, p_count)) FROM tok t WHERE t.name = p_actor
$$;
CREATE FUNCTION pg_temp.signins(p_actor text, p_outcome text) RETURNS integer
LANGUAGE sql AS $$
  SELECT count(*)::integer FROM audit.operator_action_log l
   WHERE l.operator_id = pg_temp.id(p_actor) AND l.action = 'sign_in'
     AND l.institution_id IS NULL AND l.outcome::text = p_outcome
$$;

-- 2. Refusals before any confirmation. Ana is the operator of fak-a.
INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), '\x01', '\x0102'),
       (pg_temp.id('tomo'), pg_temp.id('fak_b'), '\x02', '\x0304');
INSERT INTO identity.platform_operator (user_id, institution_id)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a')), (pg_temp.id('tomo'), pg_temp.id('fak_b'));
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed',
  'an operator without a WebAuthn confirmation of this session gets no code');
SELECT is(pg_temp.issue(p.name, 'c0', 's0'), 'ZD403: not allowed', p.name || ' is no operator and gets no code')
FROM person p WHERE p.name NOT IN ('ana', 'tomo');
SELECT is(pg_temp.issue(a.name, 'c0', 's0'), 'ZD401: not authenticated', a.name || ' has no live session')
FROM (VALUES ('anon'), ('unknown'), ('closed'), ('expired')) a (name);
SELECT is(pg_temp.confirm(a.name, a.credential, 1), 'true', a.name || ' confirms the session with the own key')
FROM (VALUES ('ana', '\x01'::bytea), ('tomo', '\x02'::bytea)) a (name, credential);
SELECT is(pg_temp.issue(p.name, 'c0', 's0'), 'ZD403: not allowed', p.name || ' still gets no code')
FROM person p WHERE p.name NOT IN ('ana', 'tomo');

-- 3. The application administrator is refused, alone or as an operator.
INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT is(pg_temp.issue('nina', 'c0', 's0'), 'ZD403: not allowed', 'the application administrator gets no code');

-- 4. Input and callers.
SELECT is(pg_temp.ask('ana', $$ SELECT app.operator_aps_code_issue('\x01', '\x02')::text $$),
  'ZD422: invalid input', 'a hash of the wrong length is refused');
SELECT is(left(pg_temp.ask('ana', format('SELECT subject::text FROM identity.operator_aps_code_redeem(%L, %L)',
  sha256('\x00'::bytea), sha256('\x00'::bytea))), 5), '42501', 'an application SQL caller cannot redeem');
SELECT is(left(pg_temp.ask_as('ductus_auth', 'ana', format('SELECT app.operator_aps_code_issue(%L, %L)::text',
  sha256('\x00'::bytea), sha256('\x00'::bytea))), 5), '42501', 'the authentication pool cannot issue');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', $$ SELECT count(*)::text FROM identity.operator_aps_code_redeem('\x01', '\x02') $$),
  'ZD422: invalid input', 'redemption refuses a hash of the wrong length');

-- 5. Issue and redeem once.
SELECT ok(pg_temp.issue('ana', 'c1', 's1') ~ '^[0-9]{4}-', 'the confirmed operator gets a code');
SELECT ok(c.expires_at <= c.issued_at + interval '60 seconds' AND c.expires_at <= f.expires_at
          AND c.redeemed_at IS NULL AND c.user_id = pg_temp.id('ana'),
  'the code lives at most 60 seconds and never beyond the confirmation')
  FROM identity.operator_aps_code c JOIN identity.session_webauthn_confirmation f ON f.session_id = c.session_id
 WHERE c.code_hash = sha256(convert_to('c1', 'UTF8'));
SELECT is((SELECT count(*)::integer FROM identity.operator_aps_code
            WHERE code_hash = convert_to('c1', 'UTF8') OR state_hash = convert_to('s1', 'UTF8')), 0,
  'neither the code nor the state is stored as given');
SELECT is(pg_temp.ask_as('ductus_auth', 'anon', format(
  'SELECT r.subject::text || '' '' || (r.confirmed_at = %L::timestamptz)::text || '' '' || (r.expires_at = %L::timestamptz)::text
     FROM identity.operator_aps_code_redeem(%L, %L) r',
  date_trunc('milliseconds', f.confirmed_at), date_trunc('milliseconds', f.expires_at),
  sha256(convert_to('c1', 'UTF8')), sha256(convert_to('s1', 'UTF8')))),
  pg_temp.id('ana')::text || ' true true', 'the exchange returns the account and the confirmation''s times')
  FROM identity.session_webauthn_confirmation f JOIN identity.webauthn_credential k ON k.id = f.credential_id
 WHERE k.credential_id = '\x01';
SELECT is(pg_temp.redeem('c1', 's1'), 'none', 'a spent code is refused');
SELECT is(pg_temp.redeem('unknown', 's1'), 'none', 'an unknown code is refused');

-- 6. Another state burns the code.
SELECT ok(pg_temp.issue('ana', 'c2', 's2') ~ '^[0-9]{4}-', 'a second code');
SELECT is(pg_temp.redeem('c2', 's3'), 'none', 'another state is refused');
SELECT is(pg_temp.redeem('c2', 's2'), 'none', 'the code stays spent after another state');

-- 7. An expired code.
SELECT ok(pg_temp.issue('ana', 'c3', 's3') ~ '^[0-9]{4}-', 'a third code');
UPDATE identity.operator_aps_code SET issued_at = clock_timestamp() - interval '2 minutes',
  expires_at = clock_timestamp() - interval '61 seconds' WHERE code_hash = sha256(convert_to('c3', 'UTF8'));
SELECT is(pg_temp.redeem('c3', 's3'), 'none', 'an expired code is refused');

-- 8. A confirmation that ends before the exchange.
SELECT ok(pg_temp.issue('ana', 'c4', 's4') ~ '^[0-9]{4}-', 'a fourth code');
UPDATE identity.session_webauthn_confirmation SET confirmed_at = clock_timestamp() - interval '16 minutes',
  expires_at = clock_timestamp() - interval '2 minutes'
 WHERE session_id = (SELECT session_id FROM identity.operator_aps_code WHERE code_hash = sha256(convert_to('c4', 'UTF8')));
SELECT is(pg_temp.redeem('c4', 's4'), 'none', 'a code whose confirmation ended is refused');
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'no code without a confirmation in force');
SELECT is(pg_temp.confirm('ana', '\x01', 2), 'true', 'Ana confirms again');

-- 8b. Only a security key counts, and only for 15 minutes after it was used.
-- A fresh TOTP row of the same session, with a later expiry, does not stand in.
SELECT ok(pg_temp.issue('ana', 'c9', 's9') ~ '^[0-9]{4}-', 'a code while the key confirmation is fresh');
CREATE TEMP TABLE ana_session AS
  SELECT session_id FROM identity.operator_aps_code WHERE code_hash = sha256(convert_to('c9', 'UTF8'));
UPDATE identity.session_webauthn_confirmation SET confirmed_at = clock_timestamp() - interval '16 minutes',
  expires_at = clock_timestamp() - interval '2 minutes'
 WHERE session_id = (SELECT session_id FROM ana_session) AND factor_kind = 'webauthn';
INSERT INTO identity.session_webauthn_confirmation (session_id, institution_id, credential_id, factor_kind, confirmed_at, expires_at)
SELECT a.session_id, pg_temp.id('fak_a'), c.id, 'totp', clock_timestamp() - interval '1 minute', clock_timestamp() + interval '1 hour'
  FROM ana_session a, identity.webauthn_credential c WHERE c.credential_id = '\x01';
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'a TOTP confirmation issues no code');
SELECT is(pg_temp.redeem('c9', 's9'), 'none', 'nor does it keep a code alive after the key confirmation ended');
DELETE FROM identity.session_webauthn_confirmation
 WHERE session_id = (SELECT session_id FROM ana_session) AND factor_kind = 'totp';
-- The 15 minutes hold on their own, not only through the row's expiry: the
-- table's check is lifted inside this transaction to set a later expiry.
SELECT is(pg_temp.confirm('ana', '\x01', 3), 'true', 'Ana confirms with the key once more');
SELECT ok(pg_temp.issue('ana', 'c10', 's10') ~ '^[0-9]{4}-', 'a code from the fresh key confirmation');
ALTER TABLE identity.session_webauthn_confirmation DROP CONSTRAINT session_webauthn_confirmation_check;
UPDATE identity.session_webauthn_confirmation SET confirmed_at = clock_timestamp() - interval '16 minutes',
  expires_at = clock_timestamp() + interval '5 minutes'
 WHERE session_id = (SELECT session_id FROM ana_session) AND factor_kind = 'webauthn';
SELECT is(pg_temp.redeem('c10', 's10'), 'none', 'a code is refused once the key confirmation is older than 15 minutes');
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'no code from a key confirmation older than 15 minutes');
UPDATE identity.session_webauthn_confirmation SET confirmed_at = clock_timestamp() - interval '14 minutes',
  expires_at = clock_timestamp() + interval '50 seconds'
 WHERE session_id = (SELECT session_id FROM ana_session) AND factor_kind = 'webauthn';
SELECT ok(pg_temp.issue('ana', 'c11', 's11') ~ '^[0-9]{4}-', 'a key confirmation of 14 minutes still issues a code');
SELECT ok(c.expires_at = f.expires_at AND c.expires_at < c.issued_at + interval '60 seconds',
  'a code issued in the last minute of the confirmation ends with it')
  FROM identity.operator_aps_code c JOIN identity.session_webauthn_confirmation f ON f.session_id = c.session_id
 WHERE c.code_hash = sha256(convert_to('c11', 'UTF8'));
SELECT is(pg_temp.redeem('c11', 's11'), pg_temp.id('ana')::text, 'and the code is redeemed');
ALTER TABLE identity.session_webauthn_confirmation ADD CONSTRAINT session_webauthn_confirmation_check CHECK (
  expires_at > confirmed_at AND (factor_kind = 'totp' OR expires_at <= confirmed_at + interval '15 minutes'));

-- 8c. A security key revoked after the confirmation.
SELECT ok(pg_temp.issue('ana', 'c12', 's12') ~ '^[0-9]{4}-', 'a code before the key is revoked');
UPDATE identity.webauthn_credential SET revoked_at = clock_timestamp() WHERE credential_id = '\x01';
SELECT is(pg_temp.redeem('c12', 's12'), 'none', 'the code of a revoked key is refused');
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'a revoked key issues no code');
UPDATE identity.webauthn_credential SET revoked_at = NULL WHERE credential_id = '\x01';

-- 8d. A session that goes idle or expires between issue and redemption.
CREATE TEMP TABLE ana_times AS
  SELECT s.id, s.created_at, s.last_seen_at, s.expires_at FROM identity.session s JOIN ana_session a ON a.session_id = s.id;
SELECT ok(pg_temp.issue('ana', 'c13', 's13') ~ '^[0-9]{4}-', 'a code before the session goes idle');
UPDATE identity.session SET created_at = clock_timestamp() - interval '3 hours', last_seen_at = clock_timestamp() - interval '2 hours'
 WHERE id = (SELECT id FROM ana_times);
SELECT is(pg_temp.redeem('c13', 's13'), 'none', 'the code of an idle session is refused');
UPDATE identity.session s SET created_at = t.created_at, last_seen_at = t.last_seen_at FROM ana_times t WHERE s.id = t.id;
SELECT ok(pg_temp.issue('ana', 'c14', 's14') ~ '^[0-9]{4}-', 'a code before the session expires');
UPDATE identity.session SET expires_at = clock_timestamp() WHERE id = (SELECT id FROM ana_times);
SELECT is(pg_temp.redeem('c14', 's14'), 'none', 'the code of an expired session is refused');
UPDATE identity.session s SET expires_at = t.expires_at FROM ana_times t WHERE s.id = t.id;

-- 9. A revoked operator.
SELECT ok(pg_temp.issue('ana', 'c5', 's5') ~ '^[0-9]{4}-', 'a fifth code');
UPDATE identity.platform_operator SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('ana');
SELECT is(pg_temp.redeem('c5', 's5'), 'none', 'the code of a revoked operator is refused');
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'a revoked operator gets no code');
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'));

-- 10. An operator who becomes an application administrator.
SELECT ok(pg_temp.issue('ana', 'c6', 's6') ~ '^[0-9]{4}-', 'a sixth code');
INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'));
SELECT is(pg_temp.redeem('c6', 's6'), 'none', 'the code of an application administrator is refused');
SELECT is(pg_temp.issue('ana', 'c0', 's0'), 'ZD403: not allowed', 'an operator who is an application administrator gets no code');
UPDATE identity.app_admin SET revoked_at = now() WHERE user_id = pg_temp.id('ana');

-- 11. Logout ends the code with the session.
SELECT ok(pg_temp.issue('ana', 'c7', 's7') ~ '^[0-9]{4}-', 'a seventh code');
SELECT is(pg_temp.ask('ana', 'SELECT identity.close_current_session()::text'), 'true', 'Ana logs out');
SELECT is(pg_temp.redeem('c7', 's7'), 'none', 'the code of a closed session is refused');

-- 12. Another institution's operator, and the trail.
SELECT ok(pg_temp.issue('tomo', 'c8', 's8') ~ '^[0-9]{4}-', 'the operator of fak-b gets a code');
SELECT is(pg_temp.redeem('c8', 's8'), pg_temp.id('tomo')::text, 'and redeems it');
SELECT is(pg_temp.signins('ana', 'succeeded'), 2, 'Ana: two redemptions succeeded, an issued code alone is no sign-in');
SELECT is(pg_temp.signins('ana', 'refused'), 13, 'Ana''s refused redemptions: spent twice, state, expiry, confirmation, TOTP, 15 minutes, revoked key, idle and expired session, revoked operator, administrator, logout');
SELECT is(pg_temp.signins('tomo', 'succeeded'), 1, 'Tomo: one redemption');
SELECT is((SELECT count(*)::integer FROM audit.operator_action_log
            WHERE action = 'sign_in' AND institution_id IS NULL AND operator_id NOT IN (pg_temp.id('ana'), pg_temp.id('tomo'))), 0,
  'refused issues and unknown codes leave no row');

SELECT * FROM finish();
ROLLBACK;
