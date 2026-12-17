-- migrate:up
-- IDE-F1-SRV-AAI-SCOPE (Daniel 17. 12. 2026., Ductus#2074 c.7807481355): the
-- scope of the home institution, read at login from the AAI@EduHr attribute
-- eduPersonScopedAffiliation (`<value>@<scope>`, alongside
-- hrEduPersonAffiliation), is kept with the session and the person as an
-- opaque institution tag. schacHomeOrganization is not released, so it is
-- not used. The server reads it from the verified claims alone, never from
-- the person's input (server/identity/session/home-scope.ts).
--
--   identity.session.home_scope       the scope of the login that opened the
--                                     session, or NULL.
--   identity.user_account.home_scope  the scope of the account's latest
--                                     login, or NULL: a login without one
--                                     removes it, as a login without both
--                                     names removes the name.
--   identity.open_session, fourteen arguments  the thirteen-argument form,
--                                     then the scope. A scope that is not a
--                                     lower-case DNS name is stored as NULL
--                                     and never refuses the login: an unknown
--                                     or empty scope stays NULL.
--
-- Only the login writes the two columns. Nothing reads them yet; the
-- faculty context of the application (Ductus#2074 c.7807481355, step 1)
-- comes in its own task. No new table and no function for ductus_app.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The shape of identity.institution.aai_home_org (20261010210000).
ALTER TABLE identity.session ADD COLUMN home_scope text CHECK (
  char_length(home_scope) <= 253
  AND home_scope ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
);
ALTER TABLE identity.user_account ADD COLUMN home_scope text CHECK (
  char_length(home_scope) <= 253
  AND home_scope ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
);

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
  OUT expires timestamptz,
  OUT device_kept boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope text;
BEGIN
  -- Every refusal is the thirteen-argument form's, before the scope is read.
  SELECT o.expires, o.device_kept INTO STRICT expires, device_kept
  FROM identity.open_session(
    p_issuer, p_subject, p_unique_id, p_home_org, p_token_hash, p_given_name, p_family_name, p_sid,
    p_affiliation_source, p_affiliation_scope, p_student_affiliated, p_presented_device, p_new_device
  ) o;

  -- Checked again here, as the column checks it: anything else is NULL.
  IF p_home_scope IS NOT NULL
     AND pg_catalog.char_length(p_home_scope) <= 253
     AND p_home_scope ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
    v_scope := p_home_scope;
  END IF;

  UPDATE identity.session s SET home_scope = v_scope WHERE s.token_hash = p_token_hash;
  UPDATE identity.user_account u SET home_scope = v_scope
   WHERE u.oidc_issuer = p_issuer AND u.hr_edu_person_unique_id = p_unique_id;
END
$$;

REVOKE ALL ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text) TO ductus_auth;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea, text);
ALTER TABLE identity.user_account DROP COLUMN home_scope;
ALTER TABLE identity.session DROP COLUMN home_scope;
RESET ROLE;
