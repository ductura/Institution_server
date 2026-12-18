-- migrate:up
-- IDE-2FA-SRV-NASTAVNIK: an institution setting "teachers must use two-step
-- sign-in", OFF unless an administrator of the institution turns it on.
--
--   identity.teacher_second_factor_setting  one row per institution that has
--                                           ever written the setting; no row
--                                           reads as OFF (no default is stored).
--   identity.teacher_second_factor_event    append-only trail of every change:
--                                           the new value, the administrator
--                                           and the time.
--   app.teacher_second_factor_read()        the setting, for an administrator.
--   app.teacher_second_factor_put(boolean)  an administrator sets it; returns
--                                           whether anything changed. The same
--                                           value again changes and records
--                                           nothing.
--   app.my_second_factor()                  gains admin_required (the old
--                                           `required`: an administrator or an
--                                           operator) and teacher_required (a
--                                           confirmed teacher of an institution
--                                           with the setting ON); `required` is
--                                           now either of the two.
--
-- Who may (the role from the session, never an argument): only a confirmed,
-- unrevoked administrator of the institution. Writes of one institution run
-- one at a time under an advisory lock. The server gates the teachers' routes on
-- teacher_required (server/http/second-factor-gate.ts); nothing here enforces it.
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.teacher_second_factor_setting (
  institution_id uuid PRIMARY KEY REFERENCES identity.institution (id),
  required boolean NOT NULL,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (updated_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX teacher_second_factor_setting_updated_by_idx
  ON identity.teacher_second_factor_setting (updated_by, institution_id);
ALTER TABLE identity.teacher_second_factor_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.teacher_second_factor_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_second_factor_setting_owner ON identity.teacher_second_factor_setting
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.teacher_second_factor_setting FROM PUBLIC, ductus_app, ductus_auth;

CREATE TABLE identity.teacher_second_factor_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  required boolean NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX teacher_second_factor_event_institution_idx
  ON identity.teacher_second_factor_event (institution_id, occurred_at);
CREATE INDEX teacher_second_factor_event_actor_idx
  ON identity.teacher_second_factor_event (actor_id, institution_id);
CREATE TRIGGER teacher_second_factor_event_append_only
  BEFORE UPDATE OR DELETE ON identity.teacher_second_factor_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER teacher_second_factor_event_no_truncate
  BEFORE TRUNCATE ON identity.teacher_second_factor_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE identity.teacher_second_factor_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.teacher_second_factor_event FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_second_factor_event_owner ON identity.teacher_second_factor_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.teacher_second_factor_event FROM PUBLIC, ductus_app, ductus_auth;

-- The caller's institution when the caller is its confirmed, unrevoked
-- administrator; ZD401 or ZD403 otherwise. Read like app.my_second_factor()
-- reads it: the identity owner may read the role table, not lock its rows.
CREATE FUNCTION identity.teacher_second_factor_admin() RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_actor.institution_id;
END
$$;
REVOKE ALL ON FUNCTION identity.teacher_second_factor_admin() FROM PUBLIC;

-- Whether this account is a confirmed teacher of an institution with the setting ON.
CREATE FUNCTION identity.teacher_second_factor_required(p_user uuid, p_institution uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM identity.teacher_second_factor_setting s
                  WHERE s.institution_id = p_institution AND s.required)
     AND EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = p_user AND r.institution_id = p_institution
                    AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION identity.teacher_second_factor_required(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.teacher_second_factor_read() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid := identity.teacher_second_factor_admin();
BEGIN
  RETURN COALESCE((SELECT s.required FROM identity.teacher_second_factor_setting s
                    WHERE s.institution_id = v_institution), false);
END
$$;

CREATE FUNCTION app.teacher_second_factor_put(p_required boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid := identity.teacher_second_factor_admin();
  v_user uuid;
  v_current boolean;
BEGIN
  IF p_required IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'teacher_second_factor:' || v_institution::text, 0));
  v_current := COALESCE((SELECT s.required FROM identity.teacher_second_factor_setting s
                          WHERE s.institution_id = v_institution), false);
  IF v_current = p_required THEN
    RETURN false;
  END IF;
  INSERT INTO identity.teacher_second_factor_setting AS s (institution_id, required, updated_by)
  VALUES (v_institution, p_required, v_user)
  ON CONFLICT (institution_id) DO UPDATE
    SET required = EXCLUDED.required, updated_by = EXCLUDED.updated_by,
        updated_at = pg_catalog.clock_timestamp();
  INSERT INTO identity.teacher_second_factor_event (institution_id, required, actor_id)
  VALUES (v_institution, p_required, v_user);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.teacher_second_factor_read(), app.teacher_second_factor_put(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_second_factor_read(), app.teacher_second_factor_put(boolean)
  TO ductus_app;

-- 20261224100000's state with the two requirements apart; the same result
-- type, so CREATE OR REPLACE keeps the grant.
CREATE OR REPLACE FUNCTION app.my_second_factor() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session identity.session%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_totp identity.totp_credential%ROWTYPE;
  v_admin boolean;
  v_teacher boolean;
BEGIN
  SELECT s.* INTO v_session FROM identity.session s WHERE s.token_hash = app.session_key();
  IF v_session.id IS NULL OR v_session.closed_at IS NOT NULL
     OR v_session.expires_at <= v_now OR v_session.last_seen_at <= v_now - interval '2 hours' THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT t.* INTO v_totp FROM identity.totp_credential t
   WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
     AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL;
  v_admin := EXISTS (SELECT 1 FROM institution.institution_role r
                      WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                        AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
          OR EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                        AND o.revoked_at IS NULL AND o.created_at <= v_now);
  v_teacher := identity.teacher_second_factor_required(v_session.user_id, v_session.institution_id);
  RETURN pg_catalog.jsonb_build_object(
    'required', v_admin OR v_teacher,
    'admin_required', v_admin,
    'teacher_required', v_teacher,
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

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; deployed databases migrate forward.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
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
     AND t.confirmed_at IS NOT NULL AND t.revoked_at IS NULL;
  RETURN pg_catalog.jsonb_build_object(
    'required', EXISTS (SELECT 1 FROM institution.institution_role r
                         WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                           AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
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
DROP FUNCTION app.teacher_second_factor_put(boolean);
DROP FUNCTION app.teacher_second_factor_read();
DROP FUNCTION identity.teacher_second_factor_required(uuid, uuid);
DROP FUNCTION identity.teacher_second_factor_admin();
DROP TABLE identity.teacher_second_factor_event;
DROP TABLE identity.teacher_second_factor_setting;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
