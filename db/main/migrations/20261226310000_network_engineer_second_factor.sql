-- migrate:up
-- ARH-S2 (docs/plan/ARHITEKTURA-ULOGA.md, ductura/.github): app.my_second_factor()
-- counts the network engineer in force in admin_required, as the institution
-- administrator, the operator and the application administrator already are.
-- The second-factor gate (server/http/second-factor-gate.ts) then asks a
-- network engineer for a confirmed factor on the routes it covers for
-- administrators (SIGNED_IN_ADMIN_ROUTE_IDS: the network tools, the
-- infrastructure views, the settings). Only the admin_required test changes.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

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
     AND t.revoked_at IS NULL AND t.confirmed_at IS NOT NULL;
  v_admin := EXISTS (SELECT 1 FROM institution.institution_role r
                      WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                        AND r.role = 'admin' AND institution.role_in_force(r))
          OR EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                        AND o.revoked_at IS NULL AND o.created_at <= v_now)
          -- LM-POPRAVI-SRV (private finding 137): the application administrator too.
          OR EXISTS (SELECT 1 FROM identity.app_admin x
                      WHERE x.user_id = v_session.user_id AND x.institution_id = v_session.institution_id
                        AND x.revoked_at IS NULL AND x.created_at <= v_now)
          -- ARH-S2: the network engineer in force too (PRODUCT §3: AAI@EduHr and a second factor).
          OR EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                      WHERE n.user_id = v_session.user_id AND n.institution_id = v_session.institution_id
                        AND n.revoked_at IS NULL AND n.appointed_at <= v_now);
  v_teacher := EXISTS (SELECT 1 FROM identity.teacher_second_factor_setting s
                        WHERE s.institution_id = v_session.institution_id AND s.required)
           AND EXISTS (SELECT 1 FROM institution.institution_role r
                        WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                          AND r.role = 'teacher' AND institution.role_in_force(r));
  RETURN pg_catalog.jsonb_build_object(
    'required', v_admin OR v_teacher,
    'admin_required', v_admin,
    'teacher_required', v_teacher,
    'totp', CASE WHEN v_totp.id IS NOT NULL THEN 'active'
                 WHEN EXISTS (SELECT 1 FROM identity.totp_credential t
                               WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
                                 AND t.confirmed_at IS NULL AND t.revoked_at IS NULL
                                 AND t.created_at > v_now - interval '15 minutes') THEN 'pending'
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The body of 20261225550000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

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
     AND t.revoked_at IS NULL AND t.confirmed_at IS NOT NULL;
  v_admin := EXISTS (SELECT 1 FROM institution.institution_role r
                      WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                        AND r.role = 'admin' AND institution.role_in_force(r))
          OR EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = v_session.user_id AND o.institution_id = v_session.institution_id
                        AND o.revoked_at IS NULL AND o.created_at <= v_now)
          -- LM-POPRAVI-SRV (private finding 137): the application administrator too.
          OR EXISTS (SELECT 1 FROM identity.app_admin x
                      WHERE x.user_id = v_session.user_id AND x.institution_id = v_session.institution_id
                        AND x.revoked_at IS NULL AND x.created_at <= v_now);
  v_teacher := EXISTS (SELECT 1 FROM identity.teacher_second_factor_setting s
                        WHERE s.institution_id = v_session.institution_id AND s.required)
           AND EXISTS (SELECT 1 FROM institution.institution_role r
                        WHERE r.user_id = v_session.user_id AND r.institution_id = v_session.institution_id
                          AND r.role = 'teacher' AND institution.role_in_force(r));
  RETURN pg_catalog.jsonb_build_object(
    'required', v_admin OR v_teacher,
    'admin_required', v_admin,
    'teacher_required', v_teacher,
    'totp', CASE WHEN v_totp.id IS NOT NULL THEN 'active'
                 WHEN EXISTS (SELECT 1 FROM identity.totp_credential t
                               WHERE t.user_id = v_session.user_id AND t.institution_id = v_session.institution_id
                                 AND t.confirmed_at IS NULL AND t.revoked_at IS NULL
                                 AND t.created_at > v_now - interval '15 minutes') THEN 'pending'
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
