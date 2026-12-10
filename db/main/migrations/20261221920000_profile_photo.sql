-- migrate:up
-- SRV-SLIKA: a person's own profile photo, for every role. The face of the
-- avatar menu (WEB SideShellPerson.photo): without a photo WEB keeps the
-- initials. It belongs to the account and to nobody else: only the owner
-- reads it, replaces it and removes it.
--
--   identity.profile_photo            one row per account: PNG or JPEG
--                                     bytes, at most 2 MiB and 4096 pixels a
--                                     side, with their type, size and SHA-256;
--                                     forced RLS, the policy is the owner of
--                                     the session, for reads and writes
--   identity.my_profile_photo()       the owner: the row without the bytes,
--                                     no row when there is no photo
--   identity.my_profile_photo_bytes(sha256)
--                                     the owner: the bytes, only while the
--                                     hash is the current one
--   identity.set_my_profile_photo(...)
--                                     the owner replaces the photo and gets
--                                     the row without the bytes
--   identity.delete_my_profile_photo()
--                                     the owner removes the photo; true when
--                                     there was one
--
-- The guard is the row policy, as for identity.user_pins (20261221640000):
-- it compares the row with the account and institution of the live session,
-- so even the owner role that runs the functions sees, changes and removes
-- only the row of the session (db/main/tests/*-profile-photo.sql tries the
-- others directly on the table). No function takes an account: there is no
-- way to name another person. ductus_app has no table privilege at all.
--
-- The checks are on the table, as for institution.branding (20261221530000),
-- so a direct write by the owner cannot store what the functions refuse: the
-- media type is PNG or JPEG and the bytes start with its signature, the
-- stored SHA-256 is the one of the bytes. The width and height are the
-- server's reading of the image (server/http/profile-photo, which also drops
-- the location and other metadata before the bytes get here); the database
-- bounds them. Errors carry no input: ZD401 no live session, ZD422 invalid.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.profile_photo (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  photo bytea NOT NULL CHECK (octet_length(photo) BETWEEN 16 AND 2097152),
  media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg')),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 4096),
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (sha256 = sha256(photo)),
  -- The file signature: PNG 89 50 4E 47 0D 0A 1A 0A; JPEG FF D8 FF.
  CHECK ((media_type = 'image/png' AND substring(photo FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)
         OR (media_type = 'image/jpeg' AND substring(photo FROM 1 FOR 3) = '\xffd8ff'::bytea))
);

ALTER TABLE identity.profile_photo ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.profile_photo FORCE ROW LEVEL SECURITY;
-- Only the row of the session's account, for every command of the owner role.
CREATE POLICY profile_photo_session_owner ON identity.profile_photo TO ductus_identity
  USING (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON identity.profile_photo FROM PUBLIC, ductus_app;

-- The caller's photo without the bytes; no row when there is none. ZD401
-- without a live session.
CREATE FUNCTION identity.my_profile_photo()
RETURNS TABLE (media_type text, width integer, height integer, sha256 text, bytes integer,
               updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY
    SELECT p.media_type, p.width, p.height, pg_catalog.encode(p.sha256, 'hex'),
           pg_catalog.octet_length(p.photo), p.updated_at
      FROM identity.profile_photo p WHERE p.user_id = v_user;
END
$$;

-- The bytes only under the current hash: an old or unknown hash is no row,
-- so an immutable cache entry can never hold other bytes than its name.
CREATE FUNCTION identity.my_profile_photo_bytes(p_sha256 text)
RETURNS TABLE (media_type text, photo bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT p.media_type, p.photo FROM identity.profile_photo p
     WHERE p.user_id = v_user AND p.sha256 = pg_catalog.decode(p_sha256, 'hex');
END
$$;

-- Replaces the caller's photo and answers it as identity.my_profile_photo
-- does. ZD401 without a live session, ZD422 for bytes, a type or a size the
-- table refuses.
--
-- Ordered against a logout of the same session as identity.set_my_pins: the
-- session row first, FOR SHARE, then the actor in a new statement. Two calls
-- of one person meet on the primary key and the last to commit wins.
CREATE FUNCTION identity.set_my_profile_photo(
  p_photo bytea, p_media_type text, p_width integer, p_height integer)
RETURNS TABLE (media_type text, width integer, height integer, sha256 text, bytes integer,
               updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  BEGIN
    INSERT INTO identity.profile_photo AS p
      (user_id, institution_id, photo, media_type, width, height, sha256)
    VALUES (v_user, v_institution, p_photo, p_media_type, p_width, p_height,
            CASE WHEN p_photo IS NULL THEN NULL ELSE pg_catalog.sha256(p_photo) END)
    ON CONFLICT (user_id) DO UPDATE SET
      photo = EXCLUDED.photo, media_type = EXCLUDED.media_type, width = EXCLUDED.width,
      height = EXCLUDED.height, sha256 = EXCLUDED.sha256,
      updated_at = pg_catalog.statement_timestamp();
  EXCEPTION
    -- Checked here, before the error could quote the row.
    WHEN check_violation OR not_null_violation OR string_data_right_truncation THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  RETURN QUERY
    SELECT p.media_type, p.width, p.height, pg_catalog.encode(p.sha256, 'hex'),
           pg_catalog.octet_length(p.photo), p.updated_at
      FROM identity.profile_photo p WHERE p.user_id = v_user;
END
$$;

-- Removes the caller's photo; true when there was one, false when there was
-- none (removing twice is not an error). ZD401 without a live session.
CREATE FUNCTION identity.delete_my_profile_photo() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_removed integer;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  DELETE FROM identity.profile_photo p WHERE p.user_id = v_user;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed > 0;
END
$$;

REVOKE ALL ON FUNCTION
  identity.my_profile_photo(),
  identity.my_profile_photo_bytes(text),
  identity.set_my_profile_photo(bytea, text, integer, integer),
  identity.delete_my_profile_photo()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  identity.my_profile_photo(),
  identity.my_profile_photo_bytes(text),
  identity.set_my_profile_photo(bytea, text, integer, integer),
  identity.delete_my_profile_photo()
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION identity.delete_my_profile_photo();
DROP FUNCTION identity.set_my_profile_photo(bytea, text, integer, integer);
DROP FUNCTION identity.my_profile_photo_bytes(text);
DROP FUNCTION identity.my_profile_photo();
DROP TABLE identity.profile_photo;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
