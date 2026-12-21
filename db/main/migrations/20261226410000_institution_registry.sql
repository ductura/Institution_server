-- migrate:up
-- ARH-B5 (plan ARHITEKTURA-ULOGA, ductura/.github#232): one register of
-- institutions, this server its source of truth. The two ways an institution
-- was created become one:
--
--   identity.create_institution(operator, ..., request, source)
--                       the one domain function: the operator must hold a
--                       platform_operator row in force (ZD403), the request
--                       reference is the operator log's (ZD422), the
--                       institution goes through identity.provision_institution
--                       and a created one writes one row to
--                       audit.institution_onboarding_event, with its source.
--                       No role holds it; only the two entries below call it.
--   app.operator_create_institution(...)  (ductus_app, unchanged signature)
--                       the operator in a session over /api/v1/ops; source
--                       'ops'.
--   identity.aps_create_institution(operator_subject, ..., request)
--                       (ductus_auth) the internal server-to-server route,
--                       POST /internal/v1/institutions, on behalf of the
--                       operator Aplication_server names; source 'aps'. The
--                       outcomes stay those of provision_institution, so the
--                       route keeps 201, 200 and both 409s; an invalid request
--                       reference is the outcome invalid_request.
--
-- ductus_auth loses EXECUTE on identity.provision_institution: an institution
-- is no longer created without an operator and a log row.
--
-- audit.institution_onboarding_event gains source ('ops' or 'aps'); every
-- earlier row came from /api/v1/ops. Only a creation can come from 'aps'.
-- app.operator_institution_onboarding returns it: on an 'aps' row the operator
-- is the one Aplication_server named, not one this server saw in a session.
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

-- The operator named by an account id: ZD403 unless a platform_operator row of
-- that account is in force and the account still exists (platform_operator has
-- no foreign key, so its row outlives a deleted account).
CREATE FUNCTION identity.institution_operator(p_subject uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF p_subject IS NULL OR NOT EXISTS (
       SELECT 1 FROM identity.platform_operator o
         JOIN identity.user_account u ON u.id = o.user_id AND u.institution_id = o.institution_id
        WHERE o.user_id = p_subject
          AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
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
  v_operator uuid := identity.institution_operator(p_operator);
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
    VALUES (v_result.institution_id, 'created', v_operator, v_request, p_source)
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

-- The operator's log with the source of each row, last in the row. A new return
-- type needs a new function.
-- squawk-ignore ban-drop-function
DROP FUNCTION app.operator_institution_onboarding(integer);
CREATE FUNCTION app.operator_institution_onboarding(p_limit integer)
RETURNS TABLE (event_id uuid, kind text, slug text, operator_id uuid, request_ref text,
               user_id uuid, occurred_at timestamptz, source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT e.id, e.kind, i.slug, e.operator_id, e.request_ref, e.user_id,
         pg_catalog.date_trunc('milliseconds', e.occurred_at), e.source
    FROM audit.institution_onboarding_event e
    JOIN identity.institution i ON i.id = e.institution_id
   ORDER BY e.occurred_at DESC, e.id
   LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION app.operator_institution_onboarding(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_institution_onboarding(integer) TO ductus_app;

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

DROP FUNCTION app.operator_institution_onboarding(integer);
CREATE FUNCTION app.operator_institution_onboarding(p_limit integer)
RETURNS TABLE (event_id uuid, kind text, slug text, operator_id uuid, request_ref text,
               user_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT e.id, e.kind, i.slug, e.operator_id, e.request_ref, e.user_id,
         pg_catalog.date_trunc('milliseconds', e.occurred_at)
    FROM audit.institution_onboarding_event e
    JOIN identity.institution i ON i.id = e.institution_id
   ORDER BY e.occurred_at DESC, e.id
   LIMIT p_limit;
END
$$;
REVOKE ALL ON FUNCTION app.operator_institution_onboarding(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.operator_institution_onboarding(integer) TO ductus_app;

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
