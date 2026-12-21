-- IDE-2FA-SRV: registration requires a confirmed factor in the session once
-- an active TOTP credential exists, and the operator reader still accepts
-- only a WebAuthn proof. The proof table keeps one proof per session and kind.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.auth(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon',
    replace(p_sql, '{h}', format('%L::bytea', sha256(convert_to(t.token, 'UTF8')))))
    FROM tok t WHERE t.name = p_actor
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_credential bytea, p_count bigint) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_auth', 'anon', format(
    'SELECT identity.confirm_webauthn_session(%L::bytea, %L::bytea, %s)::text',
    sha256(convert_to(t.token, 'UTF8')), p_credential, p_count))
    FROM tok t WHERE t.name = p_actor
$$;
INSERT INTO ref VALUES ('c1', '00000000-0000-4000-8000-0000000000f1'), ('c2', '00000000-0000-4000-8000-0000000000f2'),
  ('c3', '00000000-0000-4000-8000-0000000000f3');
-- Owner-written credentials: Boris has an active one, Dora only a pending
-- one, Ana (listed operator) an active one beside her WebAuthn key.
INSERT INTO identity.totp_credential (id, user_id, institution_id, secret_ciphertext, secret_nonce, confirmed_at, last_step)
VALUES (pg_temp.id('c1'), pg_temp.id('boris'), pg_temp.id('fak_a'), decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'), now(), 1),
       (pg_temp.id('c3'), pg_temp.id('ana'), pg_temp.id('fak_a'), decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'), now(), 1);
INSERT INTO identity.totp_credential (id, user_id, institution_id, secret_ciphertext, secret_nonce)
VALUES (pg_temp.id('c2'), pg_temp.id('dora'), pg_temp.id('fak_a'), decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'));

SELECT is(left(pg_temp.ask('boris', $$ SELECT identity.add_webauthn_credential('\x0a', '\x0102', 0)::text $$), 5),
  'ZD403', 'registration requires a confirmed factor once a TOTP credential is active');
SELECT is((SELECT count(*)::integer FROM identity.webauthn_credential WHERE user_id = pg_temp.id('boris')), 0,
  'nothing was registered');
SELECT is(pg_temp.auth('boris', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 2, NULL) $$), 'verified',
  'the TOTP credential confirms the session');
SELECT is(length(pg_temp.ask('boris', $$ SELECT identity.add_webauthn_credential('\x0a', '\x0102', 0)::text $$)), 36,
  'a confirmed session registers a key');
SELECT is(length(pg_temp.ask('dora', $$ SELECT identity.add_webauthn_credential('\x0b', '\x0102', 0)::text $$)), 36,
  'a pending TOTP enrolment does not hold back registration');
UPDATE identity.totp_credential SET revoked_at = now() WHERE id = pg_temp.id('c1');
SELECT is(pg_temp.ask('boris', $$ SELECT app.my_second_factor()->>'confirmed' $$), 'false',
  'a proof of a revoked TOTP credential confirms nothing');

-- The operator reader stays WebAuthn-only.
INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), '\x01', '\x0102');
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'));
SELECT is(pg_temp.auth('ana', $$ SELECT identity.confirm_totp_session({h}, {c3}::uuid, 2, NULL) $$), 'verified',
  'the operator confirms the session with TOTP');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_second_factor()->>'confirmed' $$), 'true', 'the session has a factor');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_second_factor()->>'required' $$), 'true', 'a listed operator needs a factor');
SELECT is(pg_temp.ask('ana', 'SELECT app.operator_session_state()'), 'unconfirmed',
  'a TOTP proof gives no operator authority');
SELECT is(pg_temp.confirm('ana', '\x01', 1), 'true', 'the WebAuthn key confirms the same session');
SELECT is(pg_temp.ask('ana', 'SELECT app.operator_session_state()'), 'confirmed', 'the operator passes with WebAuthn');
SELECT is((SELECT string_agg(f.factor_kind, ',' ORDER BY f.factor_kind) FROM identity.session_webauthn_confirmation f
             JOIN identity.session s ON s.id = f.session_id WHERE s.user_id = pg_temp.id('ana')),
  'totp,webauthn', 'each kind keeps its own proof');
SELECT ok((SELECT f.expires_at = f.confirmed_at + interval '15 minutes' FROM identity.session_webauthn_confirmation f
             JOIN identity.session s ON s.id = f.session_id
            WHERE s.user_id = pg_temp.id('ana') AND f.factor_kind = 'webauthn'),
  'the WebAuthn proof keeps its 15 minute bound');
SELECT is(pg_temp.auth('ana', $$ SELECT identity.confirm_totp_session({h}, {c3}::uuid, 3, NULL) $$), 'verified',
  'a later TOTP code refreshes only its own proof');
SELECT is(pg_temp.ask('ana', 'SELECT app.operator_session_state()'), 'confirmed',
  'the TOTP refresh left the WebAuthn proof in place');
UPDATE identity.session_webauthn_confirmation SET confirmed_at = clock_timestamp() - interval '16 minutes',
  expires_at = clock_timestamp() - interval '2 minutes'
 WHERE factor_kind = 'webauthn' AND session_id = (SELECT id FROM identity.session s WHERE s.user_id = pg_temp.id('ana') AND s.closed_at IS NULL
                                                    AND s.expires_at > now());
SELECT is(pg_temp.ask('ana', 'SELECT app.operator_session_state()'), 'unconfirmed',
  'an expired WebAuthn proof is not replaced by a live TOTP proof');
SELECT throws_ok($$ INSERT INTO identity.session_webauthn_confirmation
                      (session_id, factor_kind, institution_id, credential_id, confirmed_at, expires_at)
                    SELECT s.id, 'webauthn', s.institution_id, gen_random_uuid(), now(), now() + interval '1 hour'
                      FROM identity.session s WHERE s.user_id = pg_temp.id('vesna') $$,
  '23514', NULL, 'a WebAuthn proof cannot last beyond 15 minutes');
SELECT throws_ok($$ INSERT INTO identity.session_webauthn_confirmation
                      (session_id, factor_kind, institution_id, credential_id, confirmed_at, expires_at)
                    SELECT s.id, 'sms', s.institution_id, gen_random_uuid(), now(), now() + interval '1 minute'
                      FROM identity.session s WHERE s.user_id = pg_temp.id('vesna') $$,
  '23514', NULL, 'only the two known kinds are stored');

-- ARH-S2: a network engineer in force needs a factor, as an administrator does (PRODUCT §3).
SELECT is(pg_temp.ask('dora', $$ SELECT app.my_second_factor()->>'admin_required' $$), 'false',
  'before the appointment Dora needs no administrator factor');
INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('iva'));
SELECT is(pg_temp.ask('dora', $$ SELECT (app.my_second_factor()->>'admin_required') || '|' || (app.my_second_factor()->>'required') $$),
  'true|true', 'a network engineer in force needs a factor');
UPDATE identity.network_engineer_appointment SET revoked_at = now()
 WHERE user_id = pg_temp.id('dora') AND institution_id = pg_temp.id('fak_a');
SELECT is(pg_temp.ask('dora', $$ SELECT app.my_second_factor()->>'admin_required' $$), 'false',
  'a revoked appointment needs none');
SELECT is(pg_temp.ask('lea', $$ SELECT app.my_second_factor()->>'admin_required' $$), 'true',
  'the administrator of another institution is unchanged');

SELECT * FROM finish();
ROLLBACK;
