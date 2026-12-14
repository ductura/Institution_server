-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only. Restore the original enrollment policy.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
