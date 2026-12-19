-- IDE-2FA-SRV: TOTP recovery codes. The server sends only SHA-256 hashes;
-- a code is spent once, a wrong one counts as a failure, and a new set needs
-- a confirmed session and replaces every earlier code.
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
CREATE FUNCTION pg_temp.hashes(p_prefix text) RETURNS text
LANGUAGE sql AS $$
  SELECT format('ARRAY(SELECT sha256(convert_to(%L || i, ''UTF8'')) FROM generate_series(1, 10) i)', p_prefix)
$$;
CREATE FUNCTION pg_temp.recover(p_actor text, p_code text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.auth(p_actor, format('SELECT identity.use_totp_recovery_code({h}, %L::bytea)',
    sha256(convert_to(p_code, 'UTF8'))))
$$;
CREATE FUNCTION pg_temp.left_codes(p_actor text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, $q$ SELECT app.my_second_factor()->>'recovery_codes_left' $q$) $$;
INSERT INTO ref VALUES ('c1', '00000000-0000-4000-8000-0000000000f1');

SELECT is(left(pg_temp.recover('marko', 'r1'), 5), 'ZD403', 'without an active credential no code is accepted');
SELECT is(pg_temp.auth('marko', format($$ SELECT identity.begin_totp_enrolment({h}, {c1}::uuid, %L::bytea, %L::bytea)::text $$,
    decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'))), 'true', 'the teacher starts an enrolment');
SELECT is(left(pg_temp.recover('marko', 'r1'), 5), 'ZD403', 'a pending credential accepts no recovery code');
SELECT is(pg_temp.auth('marko', $$ SELECT identity.confirm_totp_session({h}, {c1}::uuid, 10, $$ || pg_temp.hashes('r') || $$) $$),
  'enrolled', 'the enrolment stores ten hashes');
SELECT is((SELECT count(*)::integer FROM identity.totp_recovery_code WHERE credential_id = pg_temp.id('c1')), 10,
  'ten hashes are stored');

DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
 WHERE s.id = f.session_id AND s.user_id = pg_temp.id('marko');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.use_totp_recovery_code({h}, '\x0102') $$), 5),
  'ZD422', 'a value that is not a SHA-256 hash is refused');
SELECT is(pg_temp.recover('marko', 'r1'), 'confirmed', 'an unused code confirms the session');
SELECT is(pg_temp.ask('marko', $$ SELECT app.my_second_factor()->>'confirmed' $$), 'true', 'the session is confirmed');
SELECT ok((SELECT f.factor_kind = 'totp' AND f.expires_at = s.expires_at
             FROM identity.session_webauthn_confirmation f JOIN identity.session s ON s.id = f.session_id
            WHERE s.user_id = pg_temp.id('marko')), 'a recovery code gives the same session-long proof');
SELECT is(pg_temp.left_codes('marko'), '9', 'nine codes are left');
SELECT is(pg_temp.recover('marko', 'r1'), 'refused', 'a spent code is refused');
SELECT is((SELECT failed_attempts FROM identity.totp_credential WHERE id = pg_temp.id('c1')), 1,
  'the refused code counts as a failure');
SELECT is(left(pg_temp.recover('vesna', 'r2'), 5), 'ZD403', 'another account cannot use the codes');
SELECT is(pg_temp.left_codes('marko'), '9', 'the other account spent nothing');

-- A new set requires a confirmed session.
DELETE FROM identity.session_webauthn_confirmation f USING identity.session s
 WHERE s.id = f.session_id AND s.user_id = pg_temp.id('marko');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.replace_totp_recovery_codes({h}, $$ || pg_temp.hashes('s') || $$)::text $$), 5),
  'ZD403', 'an unconfirmed session cannot replace the codes');
SELECT is(pg_temp.recover('marko', 'r2'), 'confirmed', 'another code confirms the session');
SELECT is((SELECT failed_attempts FROM identity.totp_credential WHERE id = pg_temp.id('c1')), 0,
  'a confirmation resets the failures');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.replace_totp_recovery_codes({h},
    ARRAY(SELECT sha256(convert_to('s' || i, 'UTF8')) FROM generate_series(1, 9) i))::text $$), 5),
  'ZD422', 'nine codes are refused');
SELECT is(left(pg_temp.auth('marko', $$ SELECT identity.replace_totp_recovery_codes({h},
    ARRAY(SELECT sha256('same') FROM generate_series(1, 10)))::text $$), 5),
  'ZD422', 'repeated codes are refused');
SELECT is(pg_temp.auth('marko', $$ SELECT identity.replace_totp_recovery_codes({h}, $$ || pg_temp.hashes('s') || $$)::text $$),
  'true', 'a confirmed session replaces the codes');
SELECT is(pg_temp.left_codes('marko'), '10', 'ten new codes are available');
SELECT is(pg_temp.recover('marko', 'r3'), 'refused', 'an earlier unused code no longer works');
SELECT is(pg_temp.recover('marko', 's1'), 'confirmed', 'a new code works');
SELECT is(left(pg_temp.auth('ana', $$ SELECT identity.replace_totp_recovery_codes({h}, $$ || pg_temp.hashes('a') || $$)::text $$), 5),
  'ZD403', 'an account without a credential cannot store codes');

-- Five wrong codes lock the credential.
SELECT is(pg_temp.recover('marko', 'wrong' || n), 'refused', 'wrong code ' || n) FROM generate_series(1, 4) n;
SELECT is(pg_temp.recover('marko', 'wrong5'), 'locked', 'the fifth wrong code locks');
SELECT is(left(pg_temp.recover('marko', 's2'), 5), 'ZD429', 'a valid code waits for the lock to end');
SELECT is(pg_temp.left_codes('marko'), '9', 'the locked attempt spent nothing');

SELECT * FROM finish();
ROLLBACK;
