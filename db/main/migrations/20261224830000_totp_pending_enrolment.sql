-- migrate:up
-- IDE-2FA-SRV, private finding 112 (raised on #1721): a pending TOTP enrolment
-- started while the account had no factor could later confirm a session on
-- its own, after the account had gained another factor (a security key, or a
-- TOTP of its own). The confirmation of a pending credential now asks again
-- what identity.begin_totp_enrolment asks at the start: once another factor
-- is active, this session must have confirmed one (ZD403 otherwise). A
-- pending enrolment also lasts fifteen minutes from its start: after that
-- neither its secret is read nor its confirmation accepted, and the status
-- no longer reports it as pending.
--
-- Redeclared from 20261224510000, their only definition; input, return, the
-- other answers and the privileges stay (CREATE OR REPLACE keeps the grants).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION identity.totp_secret_for_session(p_session_hash bytea, p_pending boolean)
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

CREATE OR REPLACE FUNCTION identity.confirm_totp_session(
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

CREATE OR REPLACE FUNCTION app.my_second_factor() RETURNS jsonb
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- The bodies of 20261224510000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION identity.totp_secret_for_session(p_session_hash bytea, p_pending boolean)
RETURNS TABLE (credential uuid, ciphertext bytea, nonce bytea, last_step bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE := identity.totp_session(p_session_hash);
  v_credential identity.totp_credential%ROWTYPE;
BEGIN
  SELECT t.* INTO v_credential FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.revoked_at IS NULL AND (t.confirmed_at IS NULL) = (p_pending IS TRUE);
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

CREATE OR REPLACE FUNCTION identity.confirm_totp_session(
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

CREATE OR REPLACE FUNCTION app.my_second_factor() RETURNS jsonb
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
                                 AND t.confirmed_at IS NULL AND t.revoked_at IS NULL) THEN 'pending'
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
