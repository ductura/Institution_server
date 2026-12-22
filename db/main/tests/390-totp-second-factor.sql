-- IDE-2FA-SRV: TOTP as a second factor. The tables are reached only through
-- definer functions; the auth role is the trusted server that checks codes
-- and calls them with the session hash. Recovery codes are in 391, the
-- WebAuthn registration and the operator reader in 392.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- The auth server with the session of p_actor: {h} is that session's hash.
CREATE FUNCTION pg_temp.auth(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon',
    replace(p_sql, '{h}', format('%L::bytea', sha256(convert_to(t.token, 'UTF8')))))
    FROM tok t WHERE t.name = p_actor
$$;
CREATE FUNCTION pg_temp.hashes(p_prefix text, p_count integer) RETURNS text
LANGUAGE sql AS $$
  SELECT format('ARRAY(SELECT sha256(convert_to(%L || i, ''UTF8'')) FROM generate_series(1, %s) i)', p_prefix, p_count)
$$;
CREATE FUNCTION pg_temp.state(p_actor text, p_key text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, format('SELECT app.my_second_factor()->>%L', p_key)) $$;
INSERT INTO ref VALUES ('c1', '00000000-0000-4000-8000-0000000000f1'), ('c2', '00000000-0000-4000-8000-0000000000f2');

SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.relname || ' has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid IN ('identity.totp_credential'::regclass, 'identity.totp_recovery_code'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                     ORDER BY tablename) FROM pg_policies
             WHERE schemaname = 'identity' AND tablename IN ('totp_credential', 'totp_recovery_code')),
  'totp_credential totp_credential_owner ALL ductus_identity | totp_recovery_code totp_recovery_code_owner ALL ductus_identity',
  'only the owner has a policy');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv || ' ' || t.tab
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    CROSS JOIN unnest(ARRAY['identity.totp_credential', 'identity.totp_recovery_code']) t (tab)
                    WHERE has_table_privilege(r.rolname, t.tab, p.priv) AND r.rolname <> 'ductus_identity' $$,
  'no application or authentication role reads or writes the TOTP tables');
SELECT is_empty($$ SELECT r.rolname || ' ' || f.sig FROM pg_roles r
                    CROSS JOIN unnest(ARRAY['identity.begin_totp_enrolment(bytea,uuid,bytea,bytea)',
                      'identity.totp_secret_for_session(bytea,boolean)', 'identity.confirm_totp_session(bytea,uuid,bigint,bytea[])',
                      'identity.record_totp_failure(bytea,uuid)', 'identity.use_totp_recovery_code(bytea,bytea)',
                      'identity.replace_totp_recovery_codes(bytea,bytea[])']) f (sig)
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, f.sig, 'EXECUTE')
                      AND NOT pg_has_role(r.oid, 'ductus_auth', 'USAGE') $$,
  'only auth and the definer owner execute the TOTP functions');
SELECT is_empty($$ SELECT r.rolname || ' ' || f.sig FROM pg_roles r
                    CROSS JOIN unnest(ARRAY['identity.totp_session(bytea)',
                      'identity.second_factor_confirmed(identity.session,timestamp with time zone)',
                      'identity.totp_recovery_hashes_valid(bytea[])',
                      'identity.confirm_totp_proof(identity.session,uuid,timestamp with time zone)',
                      'identity.count_totp_failure(uuid,timestamp with time zone)']) f (sig)
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, f.sig, 'EXECUTE') $$,
  'the helpers are private to the identity owner');
SELECT ok(has_function_privilege('ductus_app', 'app.my_second_factor()', 'EXECUTE')
          AND NOT has_function_privilege('ductus_auth', 'app.my_second_factor()', 'EXECUTE')
          AND NOT has_function_privilege('public', 'app.my_second_factor()', 'EXECUTE'),
  'the status reader belongs to the application');
SELECT is(left(pg_temp.ask('vesna', $$ SELECT identity.begin_totp_enrolment(sha256('x'), {c1}::uuid, '\x00', '\x00')::text $$), 5),
  '42501', 'an application SQL caller cannot start an enrolment');

-- Who may enrol.
SELECT is(left(pg_temp.auth(a.name, format($$ SELECT identity.begin_totp_enrolment({h}, {c1}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 5), a.code, a.label)
FROM (VALUES ('ana', 'ZD403', 'a student cannot enrol'), ('nina', 'ZD403', 'an unconfirmed teacher cannot enrol'),
             ('unknown', 'ZD401', 'an unknown session cannot enrol'), ('closed', 'ZD401', 'a closed session cannot enrol'),
             ('expired', 'ZD401', 'an expired session cannot enrol')) a (name, code, label);
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.begin_totp_enrolment({h}, {c1}::uuid, '\x0102', '\x00')::text $$), 5),
  'ZD422', 'a malformed sealed secret is refused');
SELECT is(pg_temp.state('vesna', 'totp'), 'none', 'nothing is stored after the refusals');
SELECT is(pg_temp.auth('vesna', format($$ SELECT identity.begin_totp_enrolment({h}, {c1}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 'true', 'a confirmed teacher starts an enrolment');
SELECT is(pg_temp.state('vesna', 'totp'), 'pending', 'the status shows a pending enrolment');
SELECT is(pg_temp.state('vesna', 'confirmed'), 'false', 'a pending enrolment confirms nothing');
SELECT is(pg_temp.auth('vesna', $$ SELECT credential::text FROM identity.totp_secret_for_session({h}, true) $$),
  '00000000-0000-4000-8000-0000000000f1', 'the server reads the pending sealed secret');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT credential::text FROM identity.totp_secret_for_session({h}, false) $$), 5),
  'ZD403', 'there is no active credential yet');
SELECT is(left(pg_temp.auth('marko', $$ SELECT credential::text FROM identity.totp_secret_for_session({h}, true) $$), 5),
  'ZD403', 'another teacher does not see the pending secret');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, $$ || pg_temp.hashes('r', 10) || $$) $$), 5),
  'ZD403', 'another account cannot confirm the credential');

-- Confirmation.
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, NULL) $$), 5),
  'ZD422', 'a pending credential needs recovery hashes');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, $$ || pg_temp.hashes('r', 9) || $$) $$), 5),
  'ZD422', 'nine recovery hashes are refused');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10,
    ARRAY(SELECT sha256('same') FROM generate_series(1, 10))) $$), 5), 'ZD422', 'repeated recovery hashes are refused');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, $$ || pg_temp.hashes('r', 10) || $$) $$),
  'enrolled', 'the first matching code activates the credential');
SELECT is(pg_temp.state('vesna', 'totp') || ' ' || pg_temp.state('vesna', 'confirmed') || ' ' || pg_temp.state('vesna', 'recovery_codes_left'),
  'active true 10', 'the status shows an active credential, a confirmed session and ten codes');
SELECT ok((SELECT f.factor_kind = 'totp' AND f.expires_at = s.expires_at
             FROM identity.session_webauthn_confirmation f JOIN identity.session s ON s.id = f.session_id
            WHERE s.user_id = pg_temp.id('vesna')),
  'the TOTP proof lasts until the session ends');
SELECT is(pg_temp.state('marko', 'confirmed'), 'false', 'another account gains nothing');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, NULL) $$), 5),
  'ZD409', 'the same time step is refused');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 9, NULL) $$), 5),
  'ZD409', 'an earlier time step is refused');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 11, $$ || pg_temp.hashes('x', 10) || $$) $$), 5),
  'ZD422', 'an active credential takes no new hashes on verification');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 11, NULL) $$),
  'verified', 'a later step verifies the session');

-- A second enrolment requires a confirmed factor in this session.
DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
 WHERE s.id = f.session_id AND s.user_id = pg_temp.id('vesna');
SELECT is(pg_temp.state('vesna', 'confirmed'), 'false', 'without the proof the session is unconfirmed');
SELECT is(left(pg_temp.auth('vesna', format($$ SELECT identity.begin_totp_enrolment({h}, {c2}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 5), 'ZD403',
  'a new enrolment requires a confirmed factor once one exists');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 12, NULL) $$),
  'verified', 'the active credential confirms the session again');
SELECT is(pg_temp.auth('vesna', format($$ SELECT identity.begin_totp_enrolment({h}, {c2}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 'true', 'a confirmed session may enrol a replacement');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c2}::uuid, 13, $$ || pg_temp.hashes('n', 10) || $$) $$),
  'enrolled', 'the replacement becomes active');
SELECT ok((SELECT revoked_at IS NOT NULL FROM identity.totp_credential WHERE id = pg_temp.id('c1')),
  'the previous credential is revoked');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 20, NULL) $$), 5),
  'ZD403', 'a revoked credential cannot confirm');

-- Lockout: the fifth failure locks the credential for fifteen minutes; the
-- count goes on past the lock, so a wait buys no new guesses.
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'false', 'failure ' || n)
FROM generate_series(1, 4) n;
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'true', 'the fifth failure locks');
SELECT ok((SELECT locked_until BETWEEN clock_timestamp() + interval '14 minutes' AND clock_timestamp() + interval '15 minutes'
                  AND failed_attempts = 5 FROM identity.totp_credential WHERE id = pg_temp.id('c2')),
  'the lock lasts fifteen minutes and the counter does not start again');
SELECT is(pg_temp.state('vesna', 'locked'), 'true', 'the status shows the lock');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT credential::text FROM identity.totp_secret_for_session({h}, false) $$), 5),
  'ZD429', 'a locked credential gives no secret');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c2}::uuid, 30, NULL) $$), 5),
  'ZD429', 'a locked credential cannot confirm');
-- After a lock runs out, failures go on from the count, and every fifth locks
-- for twice as long as the one before.
UPDATE identity.totp_credential SET locked_until = clock_timestamp() - interval '1 second'
 WHERE id = pg_temp.id('c2');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'false', 'failure ' || n)
FROM generate_series(6, 9) n;
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'true',
  'the tenth failure in a row locks again');
SELECT ok((SELECT locked_until BETWEEN clock_timestamp() + interval '29 minutes' AND clock_timestamp() + interval '30 minutes'
                  AND failed_attempts = 10 FROM identity.totp_credential WHERE id = pg_temp.id('c2')),
  'the second lock lasts thirty minutes');
UPDATE identity.totp_credential SET locked_until = clock_timestamp() - interval '1 second', failed_attempts = 44
 WHERE id = pg_temp.id('c2');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'true',
  'the forty-fifth failure in a row locks');
SELECT ok((SELECT locked_until BETWEEN clock_timestamp() + interval '23 hours 59 minutes' AND clock_timestamp() + interval '24 hours'
                  FROM identity.totp_credential WHERE id = pg_temp.id('c2')),
  'a lock lasts at most twenty-four hours');
UPDATE identity.totp_credential SET locked_until = clock_timestamp() - interval '1 second', failed_attempts = 99
 WHERE id = pg_temp.id('c2');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 'true',
  'the hundredth failure in a row locks');
SELECT ok((SELECT locked_until = 'infinity'::timestamptz AND failed_attempts = 100
             FROM identity.totp_credential WHERE id = pg_temp.id('c2')),
  'the hundredth failure locks the credential for good');
SELECT is(left(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c2}::uuid, 30, NULL) $$), 5),
  'ZD429', 'a credential locked for good cannot confirm');
UPDATE identity.totp_credential SET locked_until = clock_timestamp() - interval '1 second', failed_attempts = 3
 WHERE id = pg_temp.id('c2');
SELECT is(pg_temp.auth('vesna', $$ SELECT identity.confirm_totp_session({h}, {c2}::uuid, 30, NULL) $$),
  'verified', 'after the lock a matching code verifies');
SELECT is((SELECT failed_attempts FROM identity.totp_credential WHERE id = pg_temp.id('c2')), 0,
  'a verification resets the failures');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.record_totp_failure({h}, {c2}::uuid)::text $$), 5),
  'ZD403', 'another account cannot count failures against a credential');

-- A pending enrolment confirms nothing once another factor exists, unless the
-- session confirmed one (sigurnosni-nalazi#112), and lasts fifteen minutes.
INSERT INTO ref VALUES ('c3', '00000000-0000-4000-8000-0000000000f3'), ('c4', '00000000-0000-4000-8000-0000000000f4');
SELECT is(pg_temp.auth('marko', format($$ SELECT identity.begin_totp_enrolment({h}, {c3}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 'true', 'Marko starts an enrolment with no factor yet');
INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
VALUES (pg_temp.id('marko'), pg_temp.id('fak_a'), '\x0390', '\x0390');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.confirm_totp_session({h}, {c3}::uuid, 40, $$ || pg_temp.hashes('m', 10) || $$) $$), 5),
  'ZD403', 'after a security key is registered, the earlier pending enrolment no longer confirms an unconfirmed session');
SELECT is(pg_temp.state('marko', 'totp') || ' ' || pg_temp.state('marko', 'confirmed'), 'pending false',
  'nothing became active and the session is still unconfirmed');
INSERT INTO identity.session_webauthn_confirmation (session_id, institution_id, credential_id, factor_kind, confirmed_at, expires_at)
SELECT s.id, s.institution_id, c.id, 'webauthn', clock_timestamp(), clock_timestamp() + interval '10 minutes'
  FROM identity.session s JOIN identity.webauthn_credential c ON c.user_id = s.user_id
 WHERE s.user_id = pg_temp.id('marko') AND s.closed_at IS NULL;
SELECT is(pg_temp.auth('marko', $$ SELECT identity.confirm_totp_session({h}, {c3}::uuid, 40, $$ || pg_temp.hashes('m', 10) || $$) $$),
  'enrolled', 'with the key confirmed in the session, the same enrolment is accepted');
UPDATE identity.webauthn_credential SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('marko');
UPDATE identity.totp_credential SET revoked_at = clock_timestamp() WHERE user_id = pg_temp.id('marko');
DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
 WHERE s.id = f.session_id AND s.user_id = pg_temp.id('marko');
SELECT is(pg_temp.auth('marko', format($$ SELECT identity.begin_totp_enrolment({h}, {c4}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 'true', 'Marko, with no factor left, starts another');
UPDATE identity.totp_credential SET created_at = clock_timestamp() - interval '15 minutes 1 second' WHERE id = pg_temp.id('c4');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.confirm_totp_session({h}, {c4}::uuid, 50, $$ || pg_temp.hashes('p', 10) || $$) $$), 5),
  'ZD403', 'a pending enrolment older than fifteen minutes is not confirmed');
SELECT is(left(pg_temp.auth('marko', $$ SELECT credential::text FROM identity.totp_secret_for_session({h}, true) $$), 5),
  'ZD403', 'nor is its secret read');
SELECT is(pg_temp.state('marko', 'totp'), 'none', 'and the status shows no pending enrolment');

SELECT is(left(pg_temp.ask(a.name, 'SELECT app.my_second_factor()::text'), 5), 'ZD401', a.name || ' has no status')
FROM (VALUES ('anon'), ('unknown'), ('closed'), ('expired')) a (name);
SELECT is(pg_temp.state('iva', 'required') || ' ' || pg_temp.state('vesna', 'required'), 'true false',
  'a factor is reported as required for an administrator, not for a teacher');
SELECT is(pg_temp.state('tomo', 'totp') || ' ' || pg_temp.state('tomo', 'required'), 'none false',
  'a student of the other institution has no factor and none is required');

SELECT * FROM finish();
ROLLBACK;
