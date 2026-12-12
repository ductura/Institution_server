-- migrate:up
-- KONZ-UREDJAJ-TRAJNI-SRV (owner decision on Ductus#2071): the device label
-- of the action record stays the same across logins on one browser. Until now
-- it was derived from the session token, so every login was a new device.
--
--   identity.device  one row per device cookie the server issued: the SHA-256
--                   of a random 256-bit value (__Host-ductura-device), never
--                   the value, with the time it was issued and last seen at a
--                   login. No account and no session refer to it, so a row is
--                   removed without touching anything else; a login removes
--                   rows not seen for 400 days, the cookie's own lifetime.
--   identity.session.device_label  the label of the session, fixed when it
--                   opens: a version 8 UUID from the device hash and the
--                   account (owner decision: per account and device, so two
--                   accounts on one browser get different labels). It is
--                   one-way, holds no address or browser, and is NULL for a
--                   session opened before this migration or by an older form.
--   identity.open_session, thirteen arguments  the eleven-argument form, then
--                   the device. The server sends the hash of the cookie the
--                   browser presented (or NULL) and the hash of a fresh value.
--                   A presented hash is kept only if the server issued it and
--                   it was seen in the last 400 days; otherwise the fresh one
--                   is stored. The presented hash is never stored, so a client
--                   cannot choose its device. Returns which one is in force.
--   app.session_device_label  the label of the caller's session, by its key
--                   alone, also after it closed: a record written after the
--                   answer still finds it. Run only by ductus_app.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.device (
  hash bytea PRIMARY KEY CHECK (octet_length(hash) = 32),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX device_last_seen_at_idx ON identity.device (last_seen_at);

ALTER TABLE identity.device ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.device FORCE ROW LEVEL SECURITY;
CREATE POLICY device_owner ON identity.device TO ductus_identity
  USING (true) WITH CHECK (true);

ALTER TABLE identity.session ADD COLUMN device_label uuid;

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
  OUT expires timestamptz,
  OUT device_kept boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_device bytea;
  v_label bytea;
BEGIN
  -- Every refusal is the eleven-argument form's, before the device is read.
  expires := identity.open_session(
    p_issuer, p_subject, p_unique_id, p_home_org, p_token_hash, p_given_name, p_family_name, p_sid,
    p_affiliation_source, p_affiliation_scope, p_student_affiliated
  );

  SELECT u.id INTO STRICT v_user
  FROM identity.user_account u
  WHERE u.oidc_issuer = p_issuer AND u.hr_edu_person_unique_id = p_unique_id;

  UPDATE identity.device d SET last_seen_at = pg_catalog.statement_timestamp()
   WHERE d.hash = p_presented_device
     AND d.last_seen_at > pg_catalog.statement_timestamp() - interval '400 days'
  RETURNING d.hash INTO v_device;
  device_kept := v_device IS NOT NULL;
  IF NOT device_kept THEN
    -- Only the value the server drew is stored, never the presented one.
    INSERT INTO identity.device (hash) VALUES (p_new_device) RETURNING hash INTO v_device;
  END IF;
  DELETE FROM identity.device d
   WHERE d.last_seen_at <= pg_catalog.statement_timestamp() - interval '400 days';

  -- Label v2: SHA-256 of the label, the device hash and the account, the
  -- first 16 bytes with the version 8 and RFC 9562 variant bits, as the
  -- server's v1 (server/session/device-label.ts).
  v_label := pg_catalog.substr(pg_catalog.sha256(
    pg_catalog.convert_to('ductura-device-label-v2' || pg_catalog.chr(10), 'UTF8')
    || v_device || pg_catalog.uuid_send(v_user)), 1, 16);
  v_label := pg_catalog.set_byte(v_label, 6, (pg_catalog.get_byte(v_label, 6) & 15) | 128);
  v_label := pg_catalog.set_byte(v_label, 8, (pg_catalog.get_byte(v_label, 8) & 63) | 128);
  UPDATE identity.session s SET device_label = pg_catalog.encode(v_label, 'hex')::uuid
   WHERE s.token_hash = p_token_hash;
END
$$;

REVOKE ALL ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea) TO ductus_auth;

CREATE FUNCTION app.session_device_label() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.device_label FROM identity.session s WHERE s.token_hash = app.session_key()
$$;
REVOKE ALL ON FUNCTION app.session_device_label() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.session_device_label() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.session_device_label();
DROP FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean, bytea, bytea);
ALTER TABLE identity.session DROP COLUMN device_label;
DROP TABLE identity.device;
RESET ROLE;
