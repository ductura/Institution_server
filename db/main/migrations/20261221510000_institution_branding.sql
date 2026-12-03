-- migrate:up
-- SRV-USTANOVA-ZNAK (Ductus#2063, Daniel 3 Dec 2026): the display mark of an
-- institution comes from the server, not from a list written into WEB.
--
--   institution.branding                one row per institution: a short
--                                       label of at most six characters, the
--                                       university name in hr and en, and an
--                                       optional logo (PNG or WebP bytes, at
--                                       most 256 KiB, never SVG) with its
--                                       size, SHA-256, source URL and a note
--                                       on the permission to use it
--   app.my_institution_branding()       everyone with a live session of the
--                                       institution: the row without bytes
--   app.my_institution_logo(sha256)     the same readers: the bytes, only
--                                       while the hash is the current one
--   app.put_institution_branding(...)   a confirmed administrator of the
--                                       caller's own institution
--   institution.operator_put_institution_branding(slug, request, ...)
--                                       the platform operator, as
--                                       institution.appoint_institution_admin:
--                                       SECURITY INVOKER and no grant, so only
--                                       the operator's own session runs it
--
-- The institution always comes from the session; no application RPC takes
-- one, and no function here takes an institution id (033, U1): the operator
-- names it by its slug, as the provisioning routes do. The checks are on the
-- table, so a direct write by the owner cannot store what the RPCs refuse: the media type is PNG or WebP and the bytes
-- start with its signature, the stored SHA-256 is the one of the bytes, the
-- logo fields are all present or all absent. The width and height are the
-- server's reading of the image (server/institution/branding); the database
-- bounds them. Errors carry no input: ZD401 no live session, ZD403 not an
-- administrator, ZD404 unknown institution (operator only), ZD422 invalid.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.branding (
  institution_id uuid PRIMARY KEY REFERENCES identity.institution (id),
  short_label text NOT NULL
    CHECK (institution.is_plain_label(short_label) AND char_length(short_label) <= 6
           AND short_label = btrim(short_label)),
  university_name_hr text
    CHECK (university_name_hr IS NULL OR (institution.is_plain_label(university_name_hr)
           AND university_name_hr = btrim(university_name_hr))),
  university_name_en text
    CHECK (university_name_en IS NULL OR (institution.is_plain_label(university_name_en)
           AND university_name_en = btrim(university_name_en))),
  logo bytea CHECK (logo IS NULL OR octet_length(logo) BETWEEN 16 AND 262144),
  logo_media_type text CHECK (logo_media_type IN ('image/png', 'image/webp')),
  logo_width integer CHECK (logo_width BETWEEN 1 AND 4096),
  logo_height integer CHECK (logo_height BETWEEN 1 AND 4096),
  logo_sha256 bytea CHECK (octet_length(logo_sha256) = 32),
  source_url text
    CHECK (source_url IS NULL OR (char_length(source_url) BETWEEN 9 AND 2000
           AND source_url ~ '^https://[^[:space:][:cntrl:]]+$')),
  permission_note text
    CHECK (permission_note IS NULL OR (char_length(permission_note) BETWEEN 1 AND 500
           AND permission_note ~ '\S' AND permission_note = btrim(permission_note)
           AND permission_note !~ '[\u0001-\u001F\u007F-\u009F​-‏‪-‮⁠-⁤⁦-⁩﻿]')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- The administrator who wrote the row; null when the operator did, who is
  -- not a user of the institution, and then the request reference names it.
  updated_by uuid,
  operator_request_ref text
    CHECK (operator_request_ref IS NULL OR (operator_request_ref = btrim(operator_request_ref)
           AND char_length(operator_request_ref) BETWEEN 1 AND 200 AND operator_request_ref !~ '[[:cntrl:]]')),
  FOREIGN KEY (updated_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK ((updated_by IS NULL) <> (operator_request_ref IS NULL)),
  CHECK ((logo IS NULL) = (logo_media_type IS NULL) AND (logo IS NULL) = (logo_width IS NULL)
         AND (logo IS NULL) = (logo_height IS NULL) AND (logo IS NULL) = (logo_sha256 IS NULL)),
  CHECK (logo IS NULL OR logo_sha256 = sha256(logo)),
  -- The file signature: PNG 89 50 4E 47 0D 0A 1A 0A; WebP RIFF ....WEBP.
  CHECK (logo IS NULL
         OR (logo_media_type = 'image/png' AND substring(logo FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)
         OR (logo_media_type = 'image/webp' AND substring(logo FROM 1 FOR 4) = '\x52494646'::bytea
             AND substring(logo FROM 9 FOR 4) = '\x57454250'::bytea))
);
CREATE INDEX branding_updated_by_idx ON institution.branding (updated_by, institution_id);

ALTER TABLE institution.branding ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.branding FORCE ROW LEVEL SECURITY;
CREATE POLICY branding_owner ON institution.branding TO ductus_identity USING (true) WITH CHECK (true);
-- Everyone with a live session of the institution reads its row (a student,
-- a teacher, an administrator alike); no session reads nothing.
CREATE POLICY branding_read ON institution.branding FOR SELECT TO ductus_app
  USING (institution_id = (SELECT app.current_institution_id()));
GRANT SELECT ON institution.branding TO ductus_app;

CREATE FUNCTION app.my_institution_branding()
RETURNS TABLE (short_label text, university_name_hr text, university_name_en text,
               logo_media_type text, logo_width integer, logo_height integer, logo_sha256 text,
               logo_bytes integer, source_url text, permission_note text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  RETURN QUERY
    SELECT b.short_label, b.university_name_hr, b.university_name_en, b.logo_media_type,
           b.logo_width, b.logo_height, pg_catalog.encode(b.logo_sha256, 'hex'),
           pg_catalog.octet_length(b.logo), b.source_url, b.permission_note, b.updated_at
      FROM institution.branding b WHERE b.institution_id = v_institution;
END
$$;

-- The bytes only under the current hash: an old or unknown hash is no row,
-- so an immutable cache entry can never hold other bytes than its name.
CREATE FUNCTION app.my_institution_logo(p_sha256 text)
RETURNS TABLE (media_type text, logo bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT b.logo_media_type, b.logo FROM institution.branding b
     WHERE b.institution_id = v_institution AND b.logo IS NOT NULL
       AND b.logo_sha256 = pg_catalog.decode(p_sha256, 'hex');
END
$$;

CREATE FUNCTION app.put_institution_branding(
  p_short_label text, p_university_name_hr text, p_university_name_en text, p_logo bytea,
  p_logo_media_type text, p_logo_width integer, p_logo_height integer, p_source_url text,
  p_permission_note text, OUT updated_at timestamptz, OUT logo_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_written record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  BEGIN
    INSERT INTO institution.branding AS b
      (institution_id, short_label, university_name_hr, university_name_en, logo, logo_media_type,
       logo_width, logo_height, logo_sha256, source_url, permission_note, updated_at, updated_by,
       operator_request_ref)
    VALUES (v_actor.institution_id, p_short_label, p_university_name_hr, p_university_name_en, p_logo,
            p_logo_media_type, p_logo_width, p_logo_height,
            CASE WHEN p_logo IS NULL THEN NULL ELSE pg_catalog.sha256(p_logo) END,
            p_source_url, p_permission_note, pg_catalog.clock_timestamp(), v_actor.user_id, NULL)
    ON CONFLICT (institution_id) DO UPDATE SET
      short_label = EXCLUDED.short_label, university_name_hr = EXCLUDED.university_name_hr,
      university_name_en = EXCLUDED.university_name_en, logo = EXCLUDED.logo,
      logo_media_type = EXCLUDED.logo_media_type, logo_width = EXCLUDED.logo_width,
      logo_height = EXCLUDED.logo_height, logo_sha256 = EXCLUDED.logo_sha256,
      source_url = EXCLUDED.source_url, permission_note = EXCLUDED.permission_note,
      updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by,
      operator_request_ref = EXCLUDED.operator_request_ref
    RETURNING b.updated_at, b.logo_sha256 INTO v_written;
  EXCEPTION
    WHEN check_violation OR not_null_violation OR string_data_right_truncation THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  updated_at := v_written.updated_at;
  logo_sha256 := pg_catalog.encode(v_written.logo_sha256, 'hex');
END
$$;

-- Operator only (see the header). The request reference names the order the
-- operator acted on; the row keeps it in place of an administrator.
CREATE FUNCTION institution.operator_put_institution_branding(
  p_slug text, p_request_ref text, p_short_label text, p_university_name_hr text,
  p_university_name_en text, p_logo bytea, p_logo_media_type text, p_logo_width integer,
  p_logo_height integer, p_source_url text, p_permission_note text,
  OUT updated_at timestamptz, OUT logo_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_target uuid;
  v_written record;
BEGIN
  IF p_request_ref IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_target FROM identity.institution i WHERE i.slug = p_slug;
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  BEGIN
    INSERT INTO institution.branding AS b
      (institution_id, short_label, university_name_hr, university_name_en, logo, logo_media_type,
       logo_width, logo_height, logo_sha256, source_url, permission_note, updated_at, updated_by,
       operator_request_ref)
    VALUES (v_target, p_short_label, p_university_name_hr, p_university_name_en, p_logo,
            p_logo_media_type, p_logo_width, p_logo_height,
            CASE WHEN p_logo IS NULL THEN NULL ELSE pg_catalog.sha256(p_logo) END,
            p_source_url, p_permission_note, pg_catalog.clock_timestamp(), NULL, p_request_ref)
    ON CONFLICT (institution_id) DO UPDATE SET
      short_label = EXCLUDED.short_label, university_name_hr = EXCLUDED.university_name_hr,
      university_name_en = EXCLUDED.university_name_en, logo = EXCLUDED.logo,
      logo_media_type = EXCLUDED.logo_media_type, logo_width = EXCLUDED.logo_width,
      logo_height = EXCLUDED.logo_height, logo_sha256 = EXCLUDED.logo_sha256,
      source_url = EXCLUDED.source_url, permission_note = EXCLUDED.permission_note,
      updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by,
      operator_request_ref = EXCLUDED.operator_request_ref
    RETURNING b.updated_at, b.logo_sha256 INTO v_written;
  EXCEPTION
    WHEN check_violation OR not_null_violation OR string_data_right_truncation THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  updated_at := v_written.updated_at;
  logo_sha256 := pg_catalog.encode(v_written.logo_sha256, 'hex');
END
$$;

REVOKE ALL ON FUNCTION
  institution.operator_put_institution_branding(text, text, text, text, text, bytea, text, integer, integer, text, text),
  app.my_institution_branding(),
  app.my_institution_logo(text),
  app.put_institution_branding(text, text, text, bytea, text, integer, integer, text, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.my_institution_branding(),
  app.my_institution_logo(text),
  app.put_institution_branding(text, text, text, bytea, text, integer, integer, text, text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION institution.operator_put_institution_branding(text, text, text, text, text, bytea, text, integer, integer, text, text);
DROP FUNCTION app.put_institution_branding(text, text, text, bytea, text, integer, integer, text, text);
DROP FUNCTION app.my_institution_logo(text);
DROP FUNCTION app.my_institution_branding();
DROP TABLE institution.branding;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
