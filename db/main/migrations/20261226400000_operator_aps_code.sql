-- migrate:up
-- ARH-S7c (plan ARHITEKTURA-ULOGA, ductura/.github#232; owner 21. 12. 2026):
-- the platform operator signs in to the provisioning application (APS)
-- through SRV. SRV issues a one-time code to a confirmed operator session and
-- APS exchanges it server to server for the operator's identity.
--
--   identity.operator_aps_code  one row per issued code. Only the SHA-256 of
--                       the code and of the APS state is stored, never the
--                       values. A code lives at most 60 seconds and never
--                       beyond the session's WebAuthn confirmation; it is
--                       used once. Forced RLS, the owner's policy alone.
--
--   app.operator_aps_code_issue(code_hash, state_hash)  the application, in
--                       the caller's session: a live session (ZD401), a
--                       listed operator of that account and institution,
--                       never an application administrator (ZD403), and a
--                       WebAuthn confirmation of this exact session in force
--                       (ZD403). Returns the code's expiry and records one
--                       operator action (sign_in, succeeded).
--   identity.operator_aps_code_redeem(code_hash, state_hash)  the
--                       authentication pool, for the server-to-server
--                       exchange. One statement marks the code used; the
--                       code is then checked against the state, its expiry,
--                       the operator listing, the session and the WebAuthn
--                       confirmation, all as they are now. A refused
--                       exchange returns no row and never raises, so the
--                       code stays spent and the refusal stays in the log.
--                       A known code records one operator action (sign_in,
--                       succeeded or refused); an unknown code records
--                       nothing, there is no operator to name.
--
-- Log rows concern no institution (NULL): APS is above every institution,
-- and an institution's administrator never reads the operator's sign-ins.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign keys, as session_webauthn_confirmation: a code never blocks the
-- retention of a session or an account; an issued code is removed a day after
-- it ended, by the next issue.
CREATE TABLE identity.operator_aps_code (
  code_hash bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32),
  state_hash bytea NOT NULL CHECK (octet_length(state_hash) = 32),
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  session_id uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '60 seconds')
);
CREATE INDEX operator_aps_code_expiry_idx ON identity.operator_aps_code (expires_at);
ALTER TABLE identity.operator_aps_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.operator_aps_code FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_aps_code_owner ON identity.operator_aps_code
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.operator_aps_code FROM PUBLIC, ductus_app, ductus_auth;

-- The confirmation in force for a session, as app.operator_session_state()
-- reads it: this session, its institution, the account's own unrevoked key.
-- Only a security key counts, and only for 15 minutes after it was used,
-- whatever expiry the row carries.
CREATE FUNCTION identity.operator_aps_confirmation(p_session identity.session, p_now timestamptz)
RETURNS TABLE (confirmed_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT f.confirmed_at, f.expires_at
    FROM identity.session_webauthn_confirmation f
    JOIN identity.webauthn_credential c ON c.id = f.credential_id
   WHERE f.session_id = p_session.id AND f.factor_kind = 'webauthn'
     AND f.confirmed_at <= p_now AND f.confirmed_at > p_now - interval '15 minutes'
     AND f.expires_at > p_now
     AND f.institution_id = p_session.institution_id
     AND c.user_id = p_session.user_id AND c.institution_id = p_session.institution_id
     AND c.revoked_at IS NULL
$$;

-- A listed operator and not an application administrator, as of p_now.
CREATE FUNCTION identity.operator_aps_allowed(p_session identity.session, p_now timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = p_session.user_id
                    AND o.institution_id = p_session.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= p_now)
     AND NOT EXISTS (SELECT 1 FROM identity.app_admin x
                      WHERE x.user_id = p_session.user_id
                        AND x.institution_id = p_session.institution_id
                        AND x.revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION identity.operator_aps_confirmation(identity.session, timestamptz),
  identity.operator_aps_allowed(identity.session, timestamptz) FROM PUBLIC;

CREATE FUNCTION app.operator_aps_code_issue(p_code_hash bytea, p_state_hash bytea)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_confirmation_expires timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_expires timestamptz;
BEGIN
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT identity.operator_aps_allowed(v_session, v_now) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  SELECT f.expires_at INTO v_confirmation_expires
    FROM identity.operator_aps_confirmation(v_session, v_now) f;
  IF v_confirmation_expires IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF p_code_hash IS NULL OR pg_catalog.octet_length(p_code_hash) <> 32
     OR p_state_hash IS NULL OR pg_catalog.octet_length(p_state_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  DELETE FROM identity.operator_aps_code c WHERE c.expires_at < v_now - interval '1 day';
  v_expires := LEAST(v_now + interval '60 seconds', v_confirmation_expires);
  INSERT INTO identity.operator_aps_code
    (code_hash, state_hash, user_id, institution_id, session_id, issued_at, expires_at)
  VALUES (p_code_hash, p_state_hash, v_session.user_id, v_session.institution_id, v_session.id,
          v_now, v_expires);
  INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome)
  VALUES (v_session.user_id, 'sign_in', NULL, 'succeeded');
  RETURN pg_catalog.date_trunc('milliseconds', v_expires);
END
$$;
REVOKE ALL ON FUNCTION app.operator_aps_code_issue(bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_aps_code_issue(bytea, bytea) TO ductus_app;

CREATE FUNCTION identity.operator_aps_code_redeem(p_code_hash bytea, p_state_hash bytea)
RETURNS TABLE (subject uuid, confirmed_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_code identity.operator_aps_code%ROWTYPE;
  v_session identity.session%ROWTYPE;
  v_confirmed timestamptz;
  v_confirmation_expires timestamptz;
  v_now timestamptz;
BEGIN
  IF p_code_hash IS NULL OR pg_catalog.octet_length(p_code_hash) <> 32
     OR p_state_hash IS NULL OR pg_catalog.octet_length(p_state_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  UPDATE identity.operator_aps_code c SET redeemed_at = v_now
   WHERE c.code_hash = p_code_hash AND c.redeemed_at IS NULL
  RETURNING c.* INTO v_code;
  IF v_code.code_hash IS NULL THEN
    -- Spent: the operator is known, the refusal is recorded. Unknown: nothing.
    INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome)
    SELECT c.user_id, 'sign_in', NULL, 'refused'
      FROM identity.operator_aps_code c WHERE c.code_hash = p_code_hash;
    RETURN;
  END IF;
  v_now := pg_catalog.clock_timestamp();
  SELECT s.* INTO v_session FROM identity.session s WHERE s.id = v_code.session_id;
  SELECT f.confirmed_at, f.expires_at INTO v_confirmed, v_confirmation_expires
    FROM identity.operator_aps_confirmation(v_session, v_now) f;
  IF v_code.state_hash <> p_state_hash OR v_code.expires_at <= v_now
     OR v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.user_id <> v_code.user_id OR v_session.institution_id <> v_code.institution_id
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours'
     OR NOT identity.operator_aps_allowed(v_session, v_now)
     OR v_confirmation_expires IS NULL THEN
    INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome)
    VALUES (v_code.user_id, 'sign_in', NULL, 'refused');
    RETURN;
  END IF;
  INSERT INTO audit.operator_action_log (operator_id, action, institution_id, outcome)
  VALUES (v_code.user_id, 'sign_in', NULL, 'succeeded');
  RETURN QUERY SELECT v_code.user_id, pg_catalog.date_trunc('milliseconds', v_confirmed),
                      pg_catalog.date_trunc('milliseconds', v_confirmation_expires);
END
$$;
REVOKE ALL ON FUNCTION identity.operator_aps_code_redeem(bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.operator_aps_code_redeem(bytea, bytea) TO ductus_auth;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases migrate forward.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION identity.operator_aps_code_redeem(bytea, bytea);
DROP FUNCTION app.operator_aps_code_issue(bytea, bytea);
DROP FUNCTION identity.operator_aps_allowed(identity.session, timestamptz);
DROP FUNCTION identity.operator_aps_confirmation(identity.session, timestamptz);
DROP TABLE identity.operator_aps_code;
