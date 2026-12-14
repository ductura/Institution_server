-- migrate:up
-- Operator access: the existing AAI session, a listed platform operator and
-- a verified WebAuthn assertion for this exact session. D-262 Q06, D-305 and
-- DAN-1092-1; owner authorised production wiring on 14 December 2026.
-- Freshness is an explicit implementation bound: 15 minutes, capped by the
-- session's absolute expiry. A key's last_used_at is never a session proof.
-- Only ductus_auth may confirm, after the server verifies the signature.
-- The ductus_app counter-only RPC cannot mint a confirmation.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.session_webauthn_confirmation (
  session_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > confirmed_at AND expires_at <= confirmed_at + interval '15 minutes')
);
CREATE INDEX session_webauthn_confirmation_credential_idx
  ON identity.session_webauthn_confirmation (credential_id);
ALTER TABLE identity.session_webauthn_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.session_webauthn_confirmation FORCE ROW LEVEL SECURITY;
CREATE POLICY session_webauthn_confirmation_owner ON identity.session_webauthn_confirmation
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.session_webauthn_confirmation FROM PUBLIC, ductus_app, ductus_auth;

-- As session_device, this carries the session's institution but no FK to
-- the short-lived session. Its owner removes the proof when retention
-- removes that session; no application FK cascades (024, 033, 181, 351).
-- A removed credential immediately invalidates the proof through the reader's
-- join, and the proof is physically removed with its session, not the key.
CREATE FUNCTION identity.forget_session_webauthn_confirmation() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  DELETE FROM identity.session_webauthn_confirmation f WHERE f.session_id = OLD.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION identity.forget_session_webauthn_confirmation() FROM PUBLIC;
CREATE TRIGGER forget_session_webauthn_confirmation AFTER DELETE ON identity.session
  FOR EACH ROW EXECUTE FUNCTION identity.forget_session_webauthn_confirmation();

-- One statement consumes the verified counter and confirms the session. The
-- session lock precedes the credential lock; logout either precedes this
-- statement (401) or follows it and immediately makes the proof unusable.
-- The wall clock is checked after both waits, not at transaction start.
CREATE FUNCTION identity.confirm_webauthn_session(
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
REVOKE ALL ON FUNCTION identity.confirm_webauthn_session(bytea,bytea,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.confirm_webauthn_session(bytea,bytea,bigint) TO ductus_auth;

-- The server's two policy reads use the same source, without a cache. Each
-- read rechecks the live session and membership, so revocation between them
-- cannot reuse a previously confirmed actor. No identity is a parameter.
CREATE FUNCTION app.operator_session_state() RETURNS text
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
REVOKE ALL ON FUNCTION app.operator_session_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_session_state() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases migrate forward.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.operator_session_state();
DROP FUNCTION identity.confirm_webauthn_session(bytea,bytea,bigint);
DROP TRIGGER forget_session_webauthn_confirmation ON identity.session;
DROP FUNCTION identity.forget_session_webauthn_confirmation();
DROP TABLE identity.session_webauthn_confirmation;
