-- migrate:up
-- SRV-ME-PINS: a person's pinned places, up to five links to places inside the
-- application that the person keeps at hand. They belong to the account and
-- to nobody else: only the owner reads them and only the owner writes them.
-- No new personal data: a place is a path of the application and the name
-- the person gave it, never an identity, a work or anything AAI@EduHr sent.
--
--   identity.user_pins       one row per account; forced RLS, the policy is
--                            the owner of the session, for reads and writes
--   identity.is_pin_href     a place: a relative path inside the application
--   identity.is_pin_label    the name of a place: short plain text
--   identity.is_pin_list     the list: up to five {href, label}
--   identity.my_pins         the owner reads the list ([] when there is none)
--   identity.set_my_pins     the owner replaces the list; [] deletes the row
--
-- The guard is the row policy, not the functions: the policy compares the
-- row with the account and institution of the live session
-- (app.current_user_id() and app.current_institution_id(), each in its own
-- SELECT, an initplan, as the policies of 20261108140000), so even the owner role
-- that runs the functions sees, changes and adds only the rows of the session
-- (db/main/tests/*-me-pins.sql tries the others directly on the table).
-- ductus_app has no table privilege at all. Errors carry no input: ZD401 no
-- session, ZD422 invalid input.
--
-- href (the same rule as server/profile/pins.ts and the contract pattern): 1 to
-- 256 characters, starts with '/', no '//' anywhere, and only the characters
-- of a URL path, query and fragment (RFC 3986 unreserved, sub-delims, ':',
-- '@', '/', '?', '#') with '%' only before two hex digits. So no scheme, no
-- host, no backslash (a browser reads '/\x' as '//x'), no whitespace or
-- control character (a browser drops a tab or newline, so '/<tab>/x' would
-- become '//x').
--
-- label: 1 to 60 characters, at least one that is not white space, and no
-- control, line or paragraph separator or bidirectional control character.
-- Plain text: the server neither escapes nor strips it, it refuses it.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION identity.is_pin_href(p_href text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_href IS NOT NULL
     AND char_length(p_href) BETWEEN 1 AND 256
     AND p_href ~ '^/([A-Za-z0-9._~!$&''()*+,;=:@/?#-]|%[0-9A-Fa-f]{2})*$'
     AND strpos(p_href, '//') = 0
$$;

CREATE FUNCTION identity.is_pin_label(p_label text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_label IS NOT NULL
     AND char_length(p_label) BETWEEN 1 AND 60
     AND p_label !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]'
     AND p_label ~ '[^\u0009-\u000D \u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]'
$$;

-- An array of up to five objects with exactly href and label. Safe to call
-- with any jsonb: every check is its own step and the answer is never an error.
CREATE FUNCTION identity.is_pin_list(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  e jsonb;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_value) > 5 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
    IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN
      RETURN false;
    END IF;
    IF (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k)
       IS DISTINCT FROM ARRAY['href', 'label'] THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(e->'href') IS DISTINCT FROM 'string' OR jsonb_typeof(e->'label') IS DISTINCT FROM 'string' THEN
      RETURN false;
    END IF;
    IF NOT identity.is_pin_href(e->>'href') OR NOT identity.is_pin_label(e->>'label') THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

CREATE TABLE identity.user_pins (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- An empty list is deleted, never kept.
  pins jsonb NOT NULL CHECK (identity.is_pin_list(pins) AND pins <> '[]'::jsonb),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE identity.user_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.user_pins FORCE ROW LEVEL SECURITY;
-- Only the rows of the session's account, for every command of the owner role.
CREATE POLICY user_pins_session_owner ON identity.user_pins TO ductus_identity
  USING (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON identity.user_pins FROM PUBLIC, ductus_app;

-- The caller's pinned places in their order, [] when there are none. ZD401
-- without a live session.
CREATE FUNCTION identity.my_pins() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN coalesce((SELECT p.pins FROM identity.user_pins p WHERE p.user_id = v_user), '[]'::jsonb);
END
$$;

-- Replaces the caller's pinned places with the list given, in its order, and
-- answers the list as kept; [] deletes the row. ZD401 without a live session,
-- ZD422 for a list outside the shape.
--
-- Ordered against a logout of the same session as identity.set_interface_locale
-- (20261112184500, 20261221020000): the session row first, FOR SHARE, then the
-- actor in a new statement. Two calls of one person meet on the primary key
-- and the last to commit wins; the lists never mix.
CREATE FUNCTION identity.set_my_pins(p_pins jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_pins jsonb;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- Checked before the table constraint, whose error would quote the row.
  IF identity.is_pin_list(p_pins) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_pins = '[]'::jsonb THEN
    DELETE FROM identity.user_pins p WHERE p.user_id = v_user;
    RETURN '[]'::jsonb;
  END IF;
  INSERT INTO identity.user_pins AS p (user_id, institution_id, pins)
  VALUES (v_user, v_institution, p_pins)
  ON CONFLICT (user_id) DO UPDATE
    SET pins = EXCLUDED.pins, updated_at = pg_catalog.statement_timestamp()
  RETURNING p.pins INTO v_pins;
  RETURN v_pins;
END
$$;

REVOKE ALL ON FUNCTION
  identity.is_pin_href(text),
  identity.is_pin_label(text),
  identity.is_pin_list(jsonb),
  identity.my_pins(),
  identity.set_my_pins(jsonb)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.my_pins(), identity.set_my_pins(jsonb) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
-- The policy of identity.user_pins runs these two for the owner role. They
-- are invoker wrappers over app.current_actor(), which ductus_identity owns,
-- so they read nothing more than it already can.
GRANT EXECUTE ON FUNCTION app.current_user_id(), app.current_institution_id() TO ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
REVOKE EXECUTE ON FUNCTION app.current_user_id(), app.current_institution_id() FROM ductus_identity;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION identity.set_my_pins(jsonb);
DROP FUNCTION identity.my_pins();
DROP TABLE identity.user_pins;
DROP FUNCTION identity.is_pin_list(jsonb);
DROP FUNCTION identity.is_pin_label(text);
DROP FUNCTION identity.is_pin_href(text);

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
