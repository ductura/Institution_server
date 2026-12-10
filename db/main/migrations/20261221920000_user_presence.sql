-- migrate:up
-- SRV-STANJE (srv-stanje): the presence of a person, one of online, busy or
-- away, shown as the small corner of the person in the shell. It belongs to
-- the account and to nobody else: only the owner reads it and only the owner
-- sets it. No row means the person never set a state; the interface draws no
-- corner then. No new personal data: three fixed words, never an identity.
--
--   identity.user_presence       one row per account; forced RLS, the policy
--                                is the owner of the session, reads and writes
--   identity.my_presence         the owner reads the state (NULL when none)
--   identity.set_my_presence     the owner sets the state; NULL deletes the row
--
-- The guard is the row policy, not the functions (as identity.user_pins,
-- 20261221640000): the policy compares the row with the account and
-- institution of the live session. ductus_app has no table privilege at all.
-- Errors carry no input: ZD401 no session, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.user_presence (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('online', 'busy', 'away')),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE identity.user_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.user_presence FORCE ROW LEVEL SECURITY;
-- Only the rows of the session's account, for every command of the owner role.
CREATE POLICY user_presence_session_owner ON identity.user_presence TO ductus_identity
  USING (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON identity.user_presence FROM PUBLIC, ductus_app;

-- The caller's state, NULL when none was set. ZD401 without a live session.
CREATE FUNCTION identity.my_presence() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN (SELECT p.status FROM identity.user_presence p WHERE p.user_id = v_user);
END
$$;

-- Sets the caller's state and answers it as kept; NULL deletes the row and
-- answers NULL. ZD401 without a live session, ZD422 for any other word.
-- Ordered against a logout of the same session as identity.set_my_pins: the
-- session row first, FOR SHARE, then the actor in a new statement.
CREATE FUNCTION identity.set_my_presence(p_status text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_status text;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('online', 'busy', 'away') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_status IS NULL THEN
    DELETE FROM identity.user_presence p WHERE p.user_id = v_user;
    RETURN NULL;
  END IF;
  INSERT INTO identity.user_presence AS p (user_id, institution_id, status)
  VALUES (v_user, v_institution, p_status)
  ON CONFLICT (user_id) DO UPDATE
    SET status = EXCLUDED.status, updated_at = pg_catalog.statement_timestamp()
  RETURNING p.status INTO v_status;
  RETURN v_status;
END
$$;

REVOKE ALL ON FUNCTION identity.my_presence(), identity.set_my_presence(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.my_presence(), identity.set_my_presence(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
GRANT CREATE ON SCHEMA identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION identity.set_my_presence(text);
DROP FUNCTION identity.my_presence();
DROP TABLE identity.user_presence;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
