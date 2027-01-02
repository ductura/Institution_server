-- migrate:up
-- FAK-14-SRV: a user name the home institution gives out again must not open
-- the account of its previous holder. AAI@EduHr names the person, not the
-- user name, in hrEduPersonPersistentID; its value is bound to the account.
--
--   identity.user_account.persistent_id_hash  SHA-256 of the issuer and the
--                                     identifier, or NULL while no login has
--                                     carried one. Only equality is ever
--                                     asked, so the value is not stored.
--   identity.open_session, fifteen arguments  the fourteen-argument form,
--                                     then the identifier:
--       account without a hash, login without the identifier  as before
--       account without a hash, login with it                 binds it
--       account with a hash, the same identifier              opens
--       account with a hash, another one or none              ZD403
--
-- "None" is refused too: the scopes of the request pass through the browser,
-- so a login could otherwise leave the identifier out. A refusal is raised in
-- the same statement, so nothing of the login stays: no session, name or
-- scope. Nothing here unbinds an account. No new table and no function for
-- ductus_app.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE identity.user_account ADD COLUMN persistent_id_hash bytea
  CHECK (octet_length(persistent_id_hash) = 32);

CREATE FUNCTION identity.open_session(
  p_issuer text,
  p_subject text,
  p_unique_id text,
  p_home_org text,
  p_token_hash bytea,
  p_given_name text,
  p_family_name text,
  p_sid text,
  p_affiliation_source text,
  p_affiliation_scope text,
  p_student_affiliated boolean,
  p_presented_device bytea,
  p_new_device bytea,
  p_home_scope text,
  p_persistent_id text,
  OUT expires timestamptz,
  OUT device_kept boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_hash bytea;
BEGIN
  IF p_persistent_id IS NOT NULL THEN
    IF pg_catalog.char_length(p_persistent_id) NOT BETWEEN 1 AND 255 THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    -- text holds no NUL, so the zero byte separates the two parts.
    v_hash := pg_catalog.sha256(
      pg_catalog.convert_to(p_issuer, 'UTF8') || '\x00'::bytea
      || pg_catalog.convert_to(p_persistent_id, 'UTF8'));
  END IF;

  -- Every earlier refusal is the fourteen-argument form's.
  SELECT o.expires, o.device_kept INTO STRICT expires, device_kept
  FROM identity.open_session(
    p_issuer, p_subject, p_unique_id, p_home_org, p_token_hash, p_given_name, p_family_name, p_sid,
    p_affiliation_source, p_affiliation_scope, p_student_affiliated, p_presented_device, p_new_device,
    p_home_scope
  ) o;

  -- The row is locked and read again here, so of two first logins with
  -- different identifiers only one binds and the other is refused.
  UPDATE identity.user_account u SET persistent_id_hash = v_hash
   WHERE u.oidc_issuer = p_issuer AND u.hr_edu_person_unique_id = p_unique_id
     AND (u.persistent_id_hash IS NULL OR u.persistent_id_hash = v_hash);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION identity.open_session(
  text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.open_session(
  text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text, text) TO ductus_auth;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION identity.open_session(
  text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text, text);
ALTER TABLE identity.user_account DROP COLUMN persistent_id_hash;
RESET ROLE;
