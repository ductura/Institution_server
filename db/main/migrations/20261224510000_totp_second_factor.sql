-- migrate:up
-- IDE-2FA-SRV part A: a time-based one-time password (RFC 6238) as a second
-- factor after the AAI session, never a way to sign in (D-09). The server
-- holds the key (DUCTURA_TOTP_KEY) and checks codes; the database holds only
-- ciphertext and decides who may enrol, the replay guard and the lockout.
-- Only ductus_auth reaches a secret, through the functions below; the
-- application reads the state of its own session and nothing else.
-- The per-session proof of 20261223820000 now carries its kind, so a TOTP
-- proof never replaces or stands in for the operator's WebAuthn proof. A
-- TOTP proof lasts as long as its session; the WebAuthn proof keeps its
-- 15 minutes. Freshness for sensitive actions is a later step-up task.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- At most one active and one pending credential per account. The secret is
-- AES-256-GCM ciphertext with its tag, bound to the row id by the server.
CREATE TABLE identity.totp_credential (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  secret_ciphertext bytea NOT NULL CHECK (octet_length(secret_ciphertext) BETWEEN 17 AND 64),
  secret_nonce bytea NOT NULL CHECK (octet_length(secret_nonce) = 12),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz,
  last_step bigint CHECK (last_step >= 0),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 100),
  locked_until timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  UNIQUE (id, institution_id),
  CHECK (confirmed_at IS NOT NULL OR last_step IS NULL)
);
CREATE INDEX totp_credential_account_idx ON identity.totp_credential (user_id, institution_id);
CREATE UNIQUE INDEX totp_credential_one_active ON identity.totp_credential (user_id)
  WHERE confirmed_at IS NOT NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX totp_credential_one_pending ON identity.totp_credential (user_id)
  WHERE confirmed_at IS NULL AND revoked_at IS NULL;

-- SHA-256 of a recovery code of 80 random bits; each is used once.
CREATE TABLE identity.totp_recovery_code (
  credential_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  used_at timestamptz,
  PRIMARY KEY (credential_id, code_hash),
  FOREIGN KEY (credential_id, institution_id) REFERENCES identity.totp_credential (id, institution_id)
);

ALTER TABLE identity.totp_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.totp_credential FORCE ROW LEVEL SECURITY;
CREATE POLICY totp_credential_owner ON identity.totp_credential
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.totp_credential FROM PUBLIC, ductus_app, ductus_auth;
ALTER TABLE identity.totp_recovery_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.totp_recovery_code FORCE ROW LEVEL SECURITY;
CREATE POLICY totp_recovery_code_owner ON identity.totp_recovery_code
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.totp_recovery_code FROM PUBLIC, ductus_app, ductus_auth;

-- The proof is keyed on (session, kind). Existing rows are WebAuthn proofs,
-- which the constant default fills; every writer below still names its kind.
-- The table is small and short-lived (one row per confirmed session).
ALTER TABLE identity.session_webauthn_confirmation
  ADD COLUMN factor_kind text NOT NULL DEFAULT 'webauthn'
    CHECK (factor_kind IN ('webauthn', 'totp'));
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX session_webauthn_confirmation_kind_key
  ON identity.session_webauthn_confirmation (session_id, factor_kind);
-- squawk-ignore ban-drop-constraint
ALTER TABLE identity.session_webauthn_confirmation DROP CONSTRAINT session_webauthn_confirmation_pkey;
ALTER TABLE identity.session_webauthn_confirmation
  ADD CONSTRAINT session_webauthn_confirmation_pkey PRIMARY KEY USING INDEX session_webauthn_confirmation_kind_key;
-- squawk-ignore ban-drop-constraint
ALTER TABLE identity.session_webauthn_confirmation DROP CONSTRAINT session_webauthn_confirmation_check;
ALTER TABLE identity.session_webauthn_confirmation
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT session_webauthn_confirmation_check CHECK (
    expires_at > confirmed_at
    AND (factor_kind = 'totp' OR expires_at <= confirmed_at + interval '15 minutes'));

-- The live session of a hash, locked; ZD401 otherwise (the bounds of 20261223820000).
CREATE FUNCTION identity.totp_session(p_session_hash bytea) RETURNS identity.session
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_session_hash IS NULL OR pg_catalog.octet_length(p_session_hash) <> 32 THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT s.* INTO v_session FROM identity.session s
   WHERE s.token_hash = p_session_hash FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN v_session;
END
$$;
REVOKE ALL ON FUNCTION identity.totp_session(bytea) FROM PUBLIC;

-- A live proof of either kind for this session, whose credential is still
-- active. Registration and enrolment require it once a factor exists.
CREATE FUNCTION identity.second_factor_confirmed(p_session identity.session, p_now timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM identity.session_webauthn_confirmation f
     WHERE f.session_id = p_session.id AND f.institution_id = p_session.institution_id
       AND f.confirmed_at <= p_now AND f.expires_at > p_now
       AND CASE f.factor_kind
             WHEN 'webauthn' THEN EXISTS (
               SELECT 1 FROM identity.webauthn_credential c
                WHERE c.id = f.credential_id AND c.user_id = p_session.user_id
                  AND c.institution_id = p_session.institution_id AND c.revoked_at IS NULL)
             WHEN 'totp' THEN EXISTS (
               SELECT 1 FROM identity.totp_credential t
                WHERE t.id = f.credential_id AND t.user_id = p_session.user_id
                  AND t.institution_id = p_session.institution_id
                  AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL)
             ELSE false
           END)
$$;
REVOKE ALL ON FUNCTION identity.second_factor_confirmed(identity.session, timestamptz) FROM PUBLIC;

-- Ten distinct SHA-256 hashes.
CREATE FUNCTION identity.totp_recovery_hashes_valid(p_hashes bytea[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_hashes IS NOT NULL AND pg_catalog.cardinality(p_hashes) = 10
     AND (SELECT pg_catalog.count(DISTINCT h) = 10
                 AND pg_catalog.bool_and(h IS NOT NULL AND pg_catalog.octet_length(h) = 32)
            FROM pg_catalog.unnest(p_hashes) h)
$$;
REVOKE ALL ON FUNCTION identity.totp_recovery_hashes_valid(bytea[]) FROM PUBLIC;

-- The session's TOTP proof, until the session itself expires.
CREATE FUNCTION identity.confirm_totp_proof(p_session identity.session, p_credential uuid, p_now timestamptz)
RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  INSERT INTO identity.session_webauthn_confirmation
    (session_id, factor_kind, institution_id, credential_id, confirmed_at, expires_at)
  VALUES (p_session.id, 'totp', p_session.institution_id, p_credential, p_now, p_session.expires_at)
  ON CONFLICT (session_id, factor_kind) DO UPDATE
     SET institution_id = EXCLUDED.institution_id, credential_id = EXCLUDED.credential_id,
         confirmed_at = EXCLUDED.confirmed_at, expires_at = EXCLUDED.expires_at
$$;
REVOKE ALL ON FUNCTION identity.confirm_totp_proof(identity.session, uuid, timestamptz) FROM PUBLIC;

-- A failed code or recovery code. The count runs until a success resets it,
-- never at a lock, so waiting out a lock buys no new guesses: every fifth
-- failure in a row locks the credential, for 15 minutes the first time and
-- twice as long each time after, at most 24 hours; the hundredth in a row
-- locks it for good (NIST SP 800-63B 5.2.2). Returns whether it is locked now.
CREATE FUNCTION identity.count_totp_failure(p_credential uuid, p_now timestamptz) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  UPDATE identity.totp_credential
     SET failed_attempts = LEAST(failed_attempts + 1, 100),
         locked_until = CASE
           WHEN failed_attempts + 1 >= 100 THEN 'infinity'::timestamptz
           WHEN (failed_attempts + 1) % 5 = 0
             THEN p_now + LEAST(interval '15 minutes' * pg_catalog.power(2, (failed_attempts + 1) / 5 - 1),
                                interval '24 hours')
           ELSE locked_until END
   WHERE id = p_credential
  RETURNING locked_until IS NOT NULL AND locked_until > p_now
$$;
REVOKE ALL ON FUNCTION identity.count_totp_failure(uuid, timestamptz) FROM PUBLIC;

-- Enrolment starts for a confirmed teacher or administrator of the session's
-- institution. Once any factor is active, a new one requires a confirmed
-- factor in this session. A pending enrolment is replaced, never stacked.
CREATE FUNCTION identity.begin_totp_enrolment(
  p_session_hash bytea, p_credential uuid, p_ciphertext bytea, p_nonce bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
BEGIN
  PERFORM 1 FROM identity.user_account u
   WHERE u.id = v_session.user_id AND u.institution_id = v_session.institution_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                    AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF (EXISTS (SELECT 1 FROM identity.totp_credential t
               WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
                 AND t.revoked_at IS NULL AND t.confirmed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM identity.webauthn_credential c
                  WHERE c.user_id = v_session.user_id AND c.institution_id = v_session.institution_id
                    AND c.revoked_at IS NULL))
     AND NOT identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.confirmed_at IS NULL AND t.revoked_at IS NULL;
  BEGIN
    INSERT INTO identity.totp_credential (id, user_id, institution_id, secret_ciphertext, secret_nonce)
    VALUES (p_credential, v_session.user_id, v_session.institution_id, p_ciphertext, p_nonce);
  EXCEPTION
    WHEN check_violation OR not_null_violation THEN
      RAISE EXCEPTION 'invalid secret' USING ERRCODE = 'ZD422';
  END;
  RETURN true;
END
$$;

-- The sealed secret of the session's pending (p_pending) or active
-- credential, for the server to check one code. ZD403 when there is none,
-- ZD429 while it is locked.
CREATE FUNCTION identity.totp_secret_for_session(p_session_hash bytea, p_pending boolean)
RETURNS TABLE (credential uuid, ciphertext bytea, nonce bytea, last_step bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
  v_credential identity.totp_credential%ROWTYPE;
BEGIN
  SELECT t.* INTO v_credential FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.revoked_at IS NULL AND (t.confirmed_at IS NULL) = (p_pending IS TRUE)
     AND (t.confirmed_at IS NOT NULL OR t.created_at > pg_catalog.clock_timestamp() - interval '15 minutes');
  IF v_credential.id IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF v_credential.locked_until > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'locked' USING ERRCODE = 'ZD429';
  END IF;
  RETURN QUERY SELECT v_credential.id, v_credential.secret_ciphertext, v_credential.secret_nonce,
                      v_credential.last_step;
END
$$;

-- The server matched a code at p_step. The step must be above the last one
-- accepted (ZD409, replay). A pending credential becomes active with its ten
-- recovery hashes and replaces the previous active one; an active credential
-- takes no hashes. Either way the session gets a TOTP proof until it ends.
-- Returns 'enrolled' or 'verified'.
CREATE FUNCTION identity.confirm_totp_session(
  p_session_hash bytea, p_credential uuid, p_step bigint, p_recovery_hashes bytea[])
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
  v_credential identity.totp_credential%ROWTYPE;
  v_now timestamptz;
BEGIN
  SELECT t.* INTO v_credential FROM identity.totp_credential t
   WHERE t.id = p_credential AND t.user_id = v_session.user_id
     AND t.institution_id = v_session.institution_id AND t.revoked_at IS NULL FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_credential.id IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF v_credential.locked_until > v_now THEN
    RAISE EXCEPTION 'locked' USING ERRCODE = 'ZD429';
  END IF;
  -- A pending enrolment lasts fifteen minutes, and its confirmation asks again
  -- what begin_totp_enrolment asked: once another factor is active, this
  -- session must have confirmed one. A pending row started before a factor
  -- existed thus confirms nothing on its own.
  IF v_credential.confirmed_at IS NULL
     AND (v_credential.created_at <= v_now - interval '15 minutes'
          OR ((EXISTS (SELECT 1 FROM identity.totp_credential t
                        WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
                          AND t.revoked_at IS NULL AND t.confirmed_at IS NOT NULL)
               OR EXISTS (SELECT 1 FROM identity.webauthn_credential c
                           WHERE c.user_id = v_session.user_id AND c.institution_id = v_session.institution_id
                             AND c.revoked_at IS NULL))
              AND NOT identity.second_factor_confirmed(v_session, v_now))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF p_step IS NULL OR p_step < 0
     OR (v_credential.confirmed_at IS NULL) <> (p_recovery_hashes IS NOT NULL)
     OR (p_recovery_hashes IS NOT NULL AND NOT identity.totp_recovery_hashes_valid(p_recovery_hashes)) THEN
    RAISE EXCEPTION 'invalid confirmation' USING ERRCODE = 'ZD422';
  END IF;
  IF p_step <= v_credential.last_step THEN
    RAISE EXCEPTION 'code already used' USING ERRCODE = 'ZD409';
  END IF;
  IF v_credential.confirmed_at IS NULL THEN
    UPDATE identity.totp_credential t SET revoked_at = v_now
     WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
       AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL;
    INSERT INTO identity.totp_recovery_code (credential_id, institution_id, code_hash)
    SELECT v_credential.id, v_credential.institution_id, h FROM pg_catalog.unnest(p_recovery_hashes) h;
  END IF;
  UPDATE identity.totp_credential
     SET confirmed_at = COALESCE(confirmed_at, v_now), last_step = p_step,
         failed_attempts = 0, locked_until = NULL
   WHERE id = v_credential.id;
  PERFORM identity.confirm_totp_proof(v_session, v_credential.id, v_now);
  RETURN CASE WHEN v_credential.confirmed_at IS NULL THEN 'enrolled' ELSE 'verified' END;
END
$$;

-- The server found no match for a code of this credential. Returns whether
-- the credential is locked now.
CREATE FUNCTION identity.record_totp_failure(p_session_hash bytea, p_credential uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
BEGIN
  PERFORM 1 FROM identity.totp_credential t
   WHERE t.id = p_credential AND t.user_id = v_session.user_id
     AND t.institution_id = v_session.institution_id AND t.revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  RETURN identity.count_totp_failure(p_credential, pg_catalog.clock_timestamp());
END
$$;

-- One unused recovery code of the active credential confirms the session
-- and is spent. A wrong code counts as a failure. Returns 'confirmed',
-- 'refused' or 'locked' (the failure just locked it); ZD429 while locked.
CREATE FUNCTION identity.use_totp_recovery_code(p_session_hash bytea, p_code_hash bytea)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
  v_credential identity.totp_credential%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_code_hash IS NULL OR pg_catalog.octet_length(p_code_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid code' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.* INTO v_credential FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_credential.id IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF v_credential.locked_until > v_now THEN
    RAISE EXCEPTION 'locked' USING ERRCODE = 'ZD429';
  END IF;
  UPDATE identity.totp_recovery_code r SET used_at = v_now
   WHERE r.credential_id = v_credential.id AND r.code_hash = p_code_hash AND r.used_at IS NULL;
  IF NOT FOUND THEN
    RETURN CASE WHEN identity.count_totp_failure(v_credential.id, v_now) THEN 'locked' ELSE 'refused' END;
  END IF;
  UPDATE identity.totp_credential SET failed_attempts = 0, locked_until = NULL
   WHERE id = v_credential.id;
  PERFORM identity.confirm_totp_proof(v_session, v_credential.id, v_now);
  RETURN 'confirmed';
END
$$;

-- A new set of ten replaces every earlier code, used or not. It requires a
-- confirmed factor in this session.
CREATE FUNCTION identity.replace_totp_recovery_codes(p_session_hash bytea, p_hashes bytea[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
  v_credential uuid;
BEGIN
  IF NOT identity.totp_recovery_hashes_valid(p_hashes) THEN
    RAISE EXCEPTION 'invalid codes' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.id INTO v_credential FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL FOR UPDATE;
  IF v_credential IS NULL
     OR NOT identity.second_factor_confirmed(v_session, pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM identity.totp_recovery_code r WHERE r.credential_id = v_credential;
  INSERT INTO identity.totp_recovery_code (credential_id, institution_id, code_hash)
  SELECT v_credential, v_session.institution_id, h FROM pg_catalog.unnest(p_hashes) h;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION identity.begin_totp_enrolment(bytea, uuid, bytea, bytea),
  identity.totp_secret_for_session(bytea, boolean),
  identity.confirm_totp_session(bytea, uuid, bigint, bytea[]),
  identity.record_totp_failure(bytea, uuid),
  identity.use_totp_recovery_code(bytea, bytea),
  identity.replace_totp_recovery_codes(bytea, bytea[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.begin_totp_enrolment(bytea, uuid, bytea, bytea),
  identity.totp_secret_for_session(bytea, boolean),
  identity.confirm_totp_session(bytea, uuid, bigint, bytea[]),
  identity.record_totp_failure(bytea, uuid),
  identity.use_totp_recovery_code(bytea, bytea),
  identity.replace_totp_recovery_codes(bytea, bytea[]) TO ductus_auth;

-- The state of the caller's own session, for the status route. `required`
-- is true for a confirmed institution administrator or a listed operator;
-- nothing in this migration enforces it.
CREATE FUNCTION app.my_second_factor() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_totp identity.totp_credential%ROWTYPE;
BEGIN
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT t.* INTO v_totp FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.revoked_at IS NULL AND t.confirmed_at IS NOT NULL;
  RETURN pg_catalog.jsonb_build_object(
    'required', EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                           AND r.role = 'admin' AND institution.role_in_force(r))
             OR EXISTS (SELECT 1 FROM identity.platform_operator o
                         WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                           AND o.revoked_at IS NULL AND o.created_at <= v_now),
    'totp', CASE WHEN v_totp.id IS NOT NULL THEN 'active'
                 WHEN EXISTS (SELECT 1 FROM identity.totp_credential t
                               WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
                                 AND t.confirmed_at IS NULL AND t.revoked_at IS NULL
                                 AND t.created_at > v_now - interval '15 minutes') THEN 'pending'
                 ELSE 'none' END,
    'webauthn', EXISTS (SELECT 1 FROM identity.webauthn_credential c
                         WHERE c.user_id = v_session.user_id AND c.institution_id = v_session.institution_id
                           AND c.revoked_at IS NULL),
    'confirmed', identity.second_factor_confirmed(v_session, v_now),
    'recovery_codes_left', (SELECT pg_catalog.count(*)::integer FROM identity.totp_recovery_code r
                             WHERE r.credential_id = v_totp.id AND r.used_at IS NULL),
    'locked', COALESCE(v_totp.locked_until > v_now, false));
END
$$;
REVOKE ALL ON FUNCTION app.my_second_factor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_second_factor() TO ductus_app;

-- 20261223820000 with the kind in its conflict target: the operator's
-- confirmation writes and replaces only its WebAuthn proof.
CREATE OR REPLACE FUNCTION identity.confirm_webauthn_session(
  p_session_hash bytea, p_credential_id bytea, p_sign_count bigint)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_credential identity.webauthn_credential%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_session_hash IS NULL OR pg_catalog.octet_length(p_session_hash) <> 32
     OR p_credential_id IS NULL OR pg_catalog.octet_length(p_credential_id) NOT BETWEEN 1 AND 1023
     OR p_sign_count IS NULL OR p_sign_count NOT BETWEEN 0 AND 4294967295 THEN
    RAISE EXCEPTION 'invalid confirmation' USING ERRCODE = 'ZD422';
  END IF;
  SELECT s.* INTO v_session FROM identity.session s
   WHERE s.token_hash = p_session_hash FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT c.* INTO v_credential FROM identity.webauthn_credential c
   WHERE c.credential_id = p_credential_id AND c.user_id = v_session.user_id
     AND c.institution_id = v_session.institution_id FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF v_credential.id IS NULL OR v_credential.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT (p_sign_count > v_credential.sign_count
          OR (p_sign_count = 0 AND v_credential.sign_count = 0)) THEN
    RAISE EXCEPTION 'signature counter did not increase' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE identity.webauthn_credential
     SET sign_count = p_sign_count, last_used_at = GREATEST(v_now, created_at)
   WHERE id = v_credential.id;
  INSERT INTO identity.session_webauthn_confirmation
    (session_id, factor_kind, institution_id, credential_id, confirmed_at, expires_at)
  VALUES (v_session.id, 'webauthn', v_session.institution_id, v_credential.id, v_now,
          LEAST(v_now + interval '15 minutes', v_session.expires_at))
  ON CONFLICT (session_id, factor_kind) DO UPDATE
     SET institution_id = EXCLUDED.institution_id, credential_id = EXCLUDED.credential_id,
         confirmed_at = EXCLUDED.confirmed_at,
         expires_at = EXCLUDED.expires_at;
  RETURN true;
END
$$;

-- 20261223820000 reading only the WebAuthn proof: operator access is
-- unchanged and a TOTP proof never counts for it.
CREATE OR REPLACE FUNCTION app.operator_session_state() RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= v_now) THEN
    RETURN 'not_listed';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.session_webauthn_confirmation f
               JOIN identity.webauthn_credential c ON c.id = f.credential_id
              WHERE f.session_id = v_session.id AND f.factor_kind = 'webauthn'
                AND f.confirmed_at <= v_now AND f.expires_at > v_now
                AND f.institution_id = v_session.institution_id
                AND c.user_id = v_session.user_id AND c.institution_id = v_session.institution_id
                AND c.revoked_at IS NULL) THEN
    RETURN 'confirmed';
  END IF;
  RETURN 'unconfirmed';
END
$$;

-- 20261223830000 with one more refusal.
CREATE OR REPLACE FUNCTION identity.add_webauthn_credential(p_credential_id bytea, p_public_key bytea, p_sign_count bigint)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
  v_constraint text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock below orders two registrations only if the check after it takes
  -- a fresh snapshot; under REPEATABLE READ both could miss each other.
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  -- No row is no error here: a missing account answers through 23503 below.
  PERFORM 1 FROM identity.user_account u
   WHERE u.id = v_user AND u.institution_id = v_institution FOR NO KEY UPDATE;
  -- Operator enrollment must finish before appointment. Revoking the last
  -- key does not reopen self-service enrollment for an appointed operator.
  IF EXISTS (SELECT 1 FROM identity.platform_operator o
              WHERE o.user_id = v_user AND o.institution_id = v_institution
                AND o.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.webauthn_credential c
              WHERE c.user_id = v_user AND c.institution_id = v_institution AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;
  -- Registration requires a confirmed factor in this session once one exists.
  IF EXISTS (SELECT 1 FROM identity.totp_credential t
              WHERE t.user_id = v_user AND t.institution_id = v_institution
                AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL)
     AND NOT identity.second_factor_confirmed(
       (SELECT s FROM identity.session s WHERE s.token_hash = app.session_key()),
       pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;

  BEGIN
    INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key, sign_count)
    VALUES (v_user, v_institution, p_credential_id, p_public_key, p_sign_count)
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation OR foreign_key_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'webauthn_credential_credential_id_key' THEN
        RAISE EXCEPTION 'credential already registered' USING ERRCODE = 'ZD409';
      ELSIF v_constraint = 'webauthn_credential_user_id_institution_id_fkey' THEN
        RAISE EXCEPTION 'account not found' USING ERRCODE = 'ZD403';
      END IF;
      RAISE;
    WHEN check_violation OR not_null_violation THEN
      RAISE EXCEPTION 'invalid credential' USING ERRCODE = 'ZD422';
  END;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION identity.add_webauthn_credential(bytea, bytea, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.add_webauthn_credential(bytea, bytea, bigint) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases migrate forward.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_second_factor();
DROP FUNCTION identity.replace_totp_recovery_codes(bytea, bytea[]);
DROP FUNCTION identity.use_totp_recovery_code(bytea, bytea);
DROP FUNCTION identity.record_totp_failure(bytea, uuid);
DROP FUNCTION identity.confirm_totp_session(bytea, uuid, bigint, bytea[]);
DROP FUNCTION identity.totp_secret_for_session(bytea, boolean);
DROP FUNCTION identity.begin_totp_enrolment(bytea, uuid, bytea, bytea);
DROP FUNCTION identity.count_totp_failure(uuid, timestamptz);
DROP FUNCTION identity.confirm_totp_proof(identity.session, uuid, timestamptz);
DROP FUNCTION identity.totp_recovery_hashes_valid(bytea[]);
DELETE FROM identity.session_webauthn_confirmation WHERE factor_kind <> 'webauthn';
DROP FUNCTION identity.second_factor_confirmed(identity.session, timestamptz);
DROP FUNCTION identity.totp_session(bytea);
ALTER TABLE identity.session_webauthn_confirmation
  DROP CONSTRAINT session_webauthn_confirmation_pkey,
  ADD PRIMARY KEY (session_id),
  DROP CONSTRAINT session_webauthn_confirmation_check,
  ADD CONSTRAINT session_webauthn_confirmation_check
    CHECK (expires_at > confirmed_at AND expires_at <= confirmed_at + interval '15 minutes'),
  DROP COLUMN factor_kind;
CREATE OR REPLACE FUNCTION identity.confirm_webauthn_session(
  p_session_hash bytea, p_credential_id bytea, p_sign_count bigint)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_credential identity.webauthn_credential%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_session_hash IS NULL OR pg_catalog.octet_length(p_session_hash) <> 32
     OR p_credential_id IS NULL OR pg_catalog.octet_length(p_credential_id) NOT BETWEEN 1 AND 1023
     OR p_sign_count IS NULL OR p_sign_count NOT BETWEEN 0 AND 4294967295 THEN
    RAISE EXCEPTION 'invalid confirmation' USING ERRCODE = 'ZD422';
  END IF;
  SELECT s.* INTO v_session FROM identity.session s
   WHERE s.token_hash = p_session_hash FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT c.* INTO v_credential FROM identity.webauthn_credential c
   WHERE c.credential_id = p_credential_id AND c.user_id = v_session.user_id
     AND c.institution_id = v_session.institution_id FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF v_credential.id IS NULL OR v_credential.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT (p_sign_count > v_credential.sign_count
          OR (p_sign_count = 0 AND v_credential.sign_count = 0)) THEN
    RAISE EXCEPTION 'signature counter did not increase' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE identity.webauthn_credential
     SET sign_count = p_sign_count, last_used_at = GREATEST(v_now, created_at)
   WHERE id = v_credential.id;
  INSERT INTO identity.session_webauthn_confirmation
    (session_id, institution_id, credential_id, confirmed_at, expires_at)
  VALUES (v_session.id, v_session.institution_id, v_credential.id, v_now,
          LEAST(v_now + interval '15 minutes', v_session.expires_at))
  ON CONFLICT (session_id) DO UPDATE
     SET institution_id = EXCLUDED.institution_id, credential_id = EXCLUDED.credential_id,
         confirmed_at = EXCLUDED.confirmed_at,
         expires_at = EXCLUDED.expires_at;
  RETURN true;
END
$$;
CREATE OR REPLACE FUNCTION app.operator_session_state() RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= v_now) THEN
    RETURN 'not_listed';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.session_webauthn_confirmation f
               JOIN identity.webauthn_credential c ON c.id = f.credential_id
              WHERE f.session_id = v_session.id AND f.confirmed_at <= v_now AND f.expires_at > v_now
                AND f.institution_id = v_session.institution_id
                AND c.user_id = v_session.user_id AND c.institution_id = v_session.institution_id
                AND c.revoked_at IS NULL) THEN
    RETURN 'confirmed';
  END IF;
  RETURN 'unconfirmed';
END
$$;
CREATE OR REPLACE FUNCTION identity.add_webauthn_credential(p_credential_id bytea, p_public_key bytea, p_sign_count bigint)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
  v_constraint text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The lock below orders two registrations only if the check after it takes
  -- a fresh snapshot; under REPEATABLE READ both could miss each other.
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  -- No row is no error here: a missing account answers through 23503 below.
  PERFORM 1 FROM identity.user_account u
   WHERE u.id = v_user AND u.institution_id = v_institution FOR NO KEY UPDATE;
  -- Operator enrollment must finish before appointment. Revoking the last
  -- key does not reopen self-service enrollment for an appointed operator.
  IF EXISTS (SELECT 1 FROM identity.platform_operator o
              WHERE o.user_id = v_user AND o.institution_id = v_institution
                AND o.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;
  IF EXISTS (SELECT 1 FROM identity.webauthn_credential c
              WHERE c.user_id = v_user AND c.institution_id = v_institution AND c.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'second factor required' USING ERRCODE = 'ZD403';
  END IF;

  BEGIN
    INSERT INTO identity.webauthn_credential (user_id, institution_id, credential_id, public_key, sign_count)
    VALUES (v_user, v_institution, p_credential_id, p_public_key, p_sign_count)
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation OR foreign_key_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'webauthn_credential_credential_id_key' THEN
        RAISE EXCEPTION 'credential already registered' USING ERRCODE = 'ZD409';
      ELSIF v_constraint = 'webauthn_credential_user_id_institution_id_fkey' THEN
        RAISE EXCEPTION 'account not found' USING ERRCODE = 'ZD403';
      END IF;
      RAISE;
    WHEN check_violation OR not_null_violation THEN
      RAISE EXCEPTION 'invalid credential' USING ERRCODE = 'ZD422';
  END;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION identity.add_webauthn_credential(bytea, bytea, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.add_webauthn_credential(bytea, bytea, bigint) TO ductus_app;
DROP TABLE identity.totp_recovery_code;
DROP TABLE identity.totp_credential;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
