-- migrate:up
-- ARH-B5 (plan ARHITEKTURA-ULOGA, ductura/.github#232): one register of
-- institutions, this server its source of truth. The two ways an institution
-- was created become one:
--
--   identity.create_institution(operator, ..., request, source)
--                       the one domain function: the entry has checked the
--                       operator, the request reference is the operator
--                       log's (ZD422), the
--                       institution goes through identity.provision_institution
--                       and a created one writes one row to
--                       audit.institution_onboarding_event, with its source.
--                       No role holds it; only the two entries below call it.
--   app.operator_create_institution(...)  (ductus_app, unchanged signature)
--                       the operator in a session over /api/v1/ops, checked
--                       by identity.infrastructure_operator(); source 'ops'.
--   identity.aps_create_institution(operator_subject, ..., request)
--                       (ductus_auth) the internal server-to-server route,
--                       POST /internal/v1/institutions, on behalf of the
--                       operator Aplication_server names, checked by
--                       identity.institution_operator(); source 'aps'. The
--                       outcomes stay those of provision_institution, so the
--                       route keeps 201, 200 and both 409s; an invalid request
--                       reference is the outcome invalid_request.
--
-- ductus_auth loses EXECUTE on identity.provision_institution: an institution
-- is no longer created without an operator and a log row.
--
-- audit.institution_onboarding_event gains source ('ops' or 'aps'); every
-- earlier row came from /api/v1/ops. Only a creation can come from 'aps'.
-- On an 'aps' row the operator is the one Aplication_server named, not one this
-- server saw in a session. app.operator_institution_onboarding is unchanged and
-- does not return the source: the web client refuses a field it does not know.
--
-- A creation is repeatable by the slug and the data of the institution, not by
-- the request reference: the same data under another reference is 'existing'
-- and writes no second row.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No UPDATE runs: the default fills the existing rows as the column is added,
-- so the append-only trigger stays as it is. The table holds a few rows per
-- institution, so the scan for the checks below is short.
ALTER TABLE audit.institution_onboarding_event
  ADD COLUMN source text NOT NULL DEFAULT 'ops' CHECK (source IN ('ops', 'aps')),
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT institution_onboarding_event_aps_creates
    CHECK (source = 'ops' OR kind = 'created');

-- The operator Aplication_server names by an account id: ZD403 unless the
-- account exists (platform_operator has no foreign key, so its row outlives a
-- deleted account) and may sign in to Aplication_server now, by the same
-- predicate as the sign-in code (20261226400000): an operator in force who is
-- not an application administrator. The predicate reads only the account and
-- the institution of the session it is given; there is no session here, so
-- the row carries those two alone. DETAIL names the cause for this server's
-- own record of the refusal: no_account, not_operator or application_admin. The caller
-- is never told it.
CREATE FUNCTION identity.institution_operator(p_subject uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_account identity.session;
BEGIN
  SELECT u.id, u.institution_id INTO v_account.user_id, v_account.institution_id
    FROM identity.user_account u WHERE u.id = p_subject;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403', DETAIL = 'no_account';
  END IF;
  IF identity.operator_aps_allowed(v_account, pg_catalog.now()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403', DETAIL =
      CASE WHEN EXISTS (SELECT 1 FROM identity.platform_operator o
                         WHERE o.user_id = v_account.user_id
                           AND o.institution_id = v_account.institution_id
                           AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now())
           THEN 'application_admin' ELSE 'not_operator' END;
  END IF;
  RETURN p_subject;
END
$$;

CREATE FUNCTION identity.create_institution(
  p_operator uuid, p_slug text, p_display_name text, p_aai_home_org text, p_oidc_issuer text,
  p_student_seats integer, p_teacher_seats integer, p_engineer_seats integer,
  p_admin_seats integer, p_request_ref text, p_source text)
RETURNS TABLE (outcome text, institution_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_request text := identity.onboarding_request(p_request_ref);
  v_result record;
  v_at timestamptz;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('ops', 'aps') THEN
    RAISE EXCEPTION 'invalid source' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_result
    FROM identity.provision_institution(p_slug, p_display_name, p_aai_home_org, p_oidc_issuer,
                                        p_student_seats, p_teacher_seats, p_engineer_seats,
                                        p_admin_seats) p;
  IF v_result.outcome = 'created' THEN
    INSERT INTO audit.institution_onboarding_event
           (institution_id, kind, operator_id, request_ref, source)
    VALUES (v_result.institution_id, 'created', p_operator, v_request, p_source)
    RETURNING occurred_at INTO v_at;
  ELSIF v_result.outcome = 'existing' THEN
    SELECT i.created_at INTO v_at FROM identity.institution i WHERE i.id = v_result.institution_id;
  END IF;
  RETURN QUERY SELECT v_result.outcome, v_result.institution_id,
                      pg_catalog.date_trunc('milliseconds', v_at);
END
$$;

CREATE OR REPLACE FUNCTION app.operator_create_institution(
  p_slug text, p_display_name text, p_aai_home_org text, p_oidc_issuer text,
  p_student_seats integer, p_teacher_seats integer, p_engineer_seats integer,
  p_admin_seats integer, p_request_ref text)
RETURNS TABLE (outcome text, slug text, operator_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := identity.infrastructure_operator();
  v_result record;
BEGIN
  SELECT * INTO v_result
    FROM identity.create_institution(v_operator, p_slug, p_display_name, p_aai_home_org,
                                     p_oidc_issuer, p_student_seats, p_teacher_seats,
                                     p_engineer_seats, p_admin_seats, p_request_ref, 'ops') c;
  IF v_result.outcome IN ('slug_taken', 'domain_taken') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_result.outcome, p_slug, v_operator, v_result.created_at;
END
$$;

-- The internal route's entry. The operator comes first (ZD403), then the
-- request reference, which is an outcome so the route can name the field;
-- every other invalid input stays ZD422.
CREATE FUNCTION identity.aps_create_institution(
  p_operator_subject uuid, p_slug text, p_display_name text, p_aai_home_org text,
  p_oidc_issuer text, p_student_seats integer, p_teacher_seats integer,
  p_engineer_seats integer, p_admin_seats integer, p_request_ref text)
RETURNS TABLE (outcome text, institution_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_result record;
BEGIN
  PERFORM identity.institution_operator(p_operator_subject);
  BEGIN
    PERFORM identity.onboarding_request(p_request_ref);
  EXCEPTION WHEN SQLSTATE 'ZD422' THEN
    RETURN QUERY SELECT 'invalid_request'::text, NULL::uuid;
    RETURN;
  END;
  SELECT * INTO v_result
    FROM identity.create_institution(p_operator_subject, p_slug, p_display_name, p_aai_home_org,
                                     p_oidc_issuer, p_student_seats, p_teacher_seats,
                                     p_engineer_seats, p_admin_seats, p_request_ref, 'aps') c;
  RETURN QUERY SELECT v_result.outcome, v_result.institution_id;
END
$$;

REVOKE ALL ON FUNCTION
  identity.institution_operator(uuid),
  identity.create_institution(uuid, text, text, text, text, integer, integer, integer, integer, text, text),
  identity.aps_create_institution(uuid, text, text, text, text, integer, integer, integer, integer, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  identity.aps_create_institution(uuid, text, text, text, text, integer, integer, integer, integer, text)
TO ductus_auth;
REVOKE EXECUTE ON FUNCTION
  identity.provision_institution(text, text, text, text, integer, integer, integer, integer)
FROM ductus_auth;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

GRANT EXECUTE ON FUNCTION
  identity.provision_institution(text, text, text, text, integer, integer, integer, integer)
TO ductus_auth;
DROP FUNCTION identity.aps_create_institution(uuid, text, text, text, text, integer, integer, integer, integer, text);

CREATE OR REPLACE FUNCTION app.operator_create_institution(
  p_slug text, p_display_name text, p_aai_home_org text, p_oidc_issuer text,
  p_student_seats integer, p_teacher_seats integer, p_engineer_seats integer,
  p_admin_seats integer, p_request_ref text)
RETURNS TABLE (outcome text, slug text, operator_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := identity.infrastructure_operator();
  v_request text := identity.onboarding_request(p_request_ref);
  v_result record;
  v_at timestamptz;
BEGIN
  SELECT * INTO v_result
    FROM identity.provision_institution(p_slug, p_display_name, p_aai_home_org, p_oidc_issuer,
                                        p_student_seats, p_teacher_seats, p_engineer_seats,
                                        p_admin_seats) p;
  IF v_result.outcome IN ('slug_taken', 'domain_taken') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_result.outcome = 'created' THEN
    INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref)
    VALUES (v_result.institution_id, 'created', v_operator, v_request)
    RETURNING occurred_at INTO v_at;
  ELSE
    SELECT i.created_at INTO v_at FROM identity.institution i WHERE i.id = v_result.institution_id;
  END IF;
  RETURN QUERY SELECT v_result.outcome, p_slug, v_operator, pg_catalog.date_trunc('milliseconds', v_at);
END
$$;

DROP FUNCTION identity.create_institution(uuid, text, text, text, text, integer, integer, integer, integer, text, text);
DROP FUNCTION identity.institution_operator(uuid);
-- An 'aps' row cannot be told apart once the column is gone; the log keeps
-- the creation itself.
ALTER TABLE audit.institution_onboarding_event
  DROP CONSTRAINT institution_onboarding_event_aps_creates,
  DROP COLUMN source;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
