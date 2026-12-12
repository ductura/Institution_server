-- migrate:up
-- NF-O-USTANOVE-SRV (orchestrator 6. 12. 2026., Ductus#2071): the platform
-- operator brings a new institution in through /api/v1/ops (operator list and
-- a second factor, steps 3 and 8 of the pipeline) instead of a shell:
--
--   app.operator_create_institution(...)      the institution, its display
--                       name, its AAI home organisation (hrEduPersonHomeOrg)
--                       and its seats per role, through
--                       identity.provision_institution; the internal
--                       server-to-server route and the institutions file stay.
--   app.operator_appoint_first_admin(slug, hr_edu_person_unique_id, request)
--                       the first administrator, on the institution's written
--                       request (PRODUCT §6, D-262 Q04), through
--                       institution.appoint_institution_admin. Only the first:
--                       an institution that already has an administrator in
--                       office is ZD409, since its administrators appoint the
--                       others (D-297).
--   app.operator_put_institution_branding(slug, request, ...)
--                       the display mark of the chosen institution, through
--                       institution.operator_put_institution_branding.
--   app.operator_institutions(limit)          the institutions, by slug.
--   app.operator_institution_onboarding(limit) the operator's log, newest first.
--   app.my_institution_onboarding(limit)      a confirmed administrator reads
--                       the log of the own institution, without the operator.
--
--   audit.institution_onboarding_event  the operator's log of those actions:
--                       one row per change, with the operator's account and the
--                       reference of the request (a register number, never a
--                       name), append-only (audit.reject_change). Forced RLS,
--                       the owner's policy alone, no privilege for any other
--                       role: it is read and written only through the definer
--                       functions above, which take the caller from the session.
--
-- The administrator's row of the trail (audit.teacher_role_event) could come
-- until now only from a role the owner's policy does not bind (the superuser
-- operator in a shell, the first administrator's procedure of the operations
-- documents). A second policy, for INSERT only,
-- admits an administrator's 'confirmed' row from the owner when the same
-- transaction has already logged the operator's appointment of that person in
-- that institution under the same request: only app.operator_appoint_first_admin
-- writes such a log row, and only for an operator in force. The deferred
-- checks of 20261104130000 stay as they are.
--
-- The operator is an account with a row in identity.platform_operator in force
-- (identity.infrastructure_operator, 20261221910000). The operator names an
-- institution by its slug, never by an id (033, U1), and reaches no content:
-- no function here reads a work, a submission, evidence or a course.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator (not an
-- administrator for the own log), ZD404 unknown institution or no account of
-- that identifier in it, ZD409 a conflict (slug or home organisation taken,
-- an administrator already in office), ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- operator_id and user_id have no foreign key: a log row must never block the
-- deletion of an account. The institution is never deleted.
CREATE TABLE audit.institution_onboarding_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  kind text NOT NULL CHECK (kind IN ('created', 'admin_appointed', 'branding_set')),
  operator_id uuid NOT NULL,
  request_ref text NOT NULL
    CHECK (request_ref = btrim(request_ref) AND institution.is_plain_label(request_ref)),
  user_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'admin_appointed') = (user_id IS NOT NULL))
);
CREATE INDEX institution_onboarding_event_time_idx
  ON audit.institution_onboarding_event (occurred_at DESC, id);
CREATE INDEX institution_onboarding_event_institution_idx
  ON audit.institution_onboarding_event (institution_id, occurred_at DESC);
CREATE TRIGGER institution_onboarding_event_append_only
  BEFORE UPDATE OR DELETE ON audit.institution_onboarding_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER institution_onboarding_event_no_truncate
  BEFORE TRUNCATE ON audit.institution_onboarding_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.institution_onboarding_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.institution_onboarding_event FORCE ROW LEVEL SECURITY;
CREATE POLICY institution_onboarding_event_owner ON audit.institution_onboarding_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.institution_onboarding_event FROM PUBLIC, ductus_app;

-- The administrator's 'confirmed' row of the trail, from the owner, only
-- beside the operator's log row of this transaction (now() is the start of the
-- transaction, the time both rows carry). The owner's policy keeps admitting
-- teacher rows only for every other command.
CREATE POLICY teacher_role_event_operator_appointment ON audit.teacher_role_event
  FOR INSERT TO ductus_identity
  WITH CHECK (
    role = 'admin' AND kind = 'confirmed' AND actor_id IS NULL AND request_ref IS NOT NULL
    AND occurred_at = pg_catalog.now()
    AND EXISTS (SELECT 1 FROM audit.institution_onboarding_event o
                 WHERE o.kind = 'admin_appointed'
                   AND o.institution_id = teacher_role_event.institution_id
                   AND o.user_id = teacher_role_event.teacher_id
                   AND o.request_ref = teacher_role_event.request_ref
                   AND o.occurred_at = pg_catalog.now()));

-- A slug as the operator names it: the shape of identity.institution.slug.
CREATE FUNCTION identity.onboarding_institution(p_slug text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_slug IS NULL OR p_slug !~ ('^[a-z0-9-]{2,32}$' COLLATE "C") THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_id FROM identity.institution i WHERE i.slug = p_slug;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_id;
END
$$;

-- The reference of a written request: a plain label without surrounding
-- spaces, as institution.require_admin_request reads it.
CREATE FUNCTION identity.onboarding_request(p_request_ref text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_request_ref IS NULL OR p_request_ref <> pg_catalog.btrim(p_request_ref)
     OR NOT coalesce(institution.is_plain_label(p_request_ref), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN p_request_ref;
END
$$;

-- created: the rows of identity.provision_institution written now, logged;
-- existing: the same slug with exactly the same data, nothing written.
CREATE FUNCTION app.operator_create_institution(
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

-- appointed false: the person is already an administrator in office, nothing
-- is written. Another administrator in office is ZD409.
CREATE FUNCTION app.operator_appoint_first_admin(p_slug text, p_hr_edu_person_unique_id text,
                                                 p_request_ref text)
RETURNS TABLE (user_id uuid, appointed boolean, operator_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := identity.infrastructure_operator();
  v_request text := identity.onboarding_request(p_request_ref);
  v_institution uuid := identity.onboarding_institution(p_slug);
  v_user uuid;
BEGIN
  IF p_hr_edu_person_unique_id IS NULL
     OR char_length(p_hr_edu_person_unique_id) NOT BETWEEN 1 AND 255
     OR p_hr_edu_person_unique_id ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- An account of another institution with the same identifier is no account
  -- of this one: 404 either way.
  SELECT u.id INTO v_user FROM identity.user_account u
   WHERE u.institution_id = v_institution AND u.hr_edu_person_unique_id = p_hr_edu_person_unique_id;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The lock of institution.require_admin_request, taken first so the check of
  -- the administrators in office and the appointment see the same rows.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || v_institution::text, 0));
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.institution_id = v_institution AND r.user_id = v_user AND r.role = 'admin'
                AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
    RETURN QUERY SELECT v_user, false, v_operator, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM institution.institution_role r
              WHERE r.institution_id = v_institution AND r.role = 'admin'
                AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The log row first: the trail's policy admits the administrator's row
  -- only beside it.
  INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref, user_id)
  VALUES (v_institution, 'admin_appointed', v_operator, v_request, v_user);
  IF NOT institution.appoint_institution_admin(v_user, v_request) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY SELECT v_user, true, v_operator, pg_catalog.date_trunc('milliseconds', pg_catalog.now());
END
$$;

-- Every accepted write is logged, also one that changes nothing.
CREATE FUNCTION app.operator_put_institution_branding(
  p_slug text, p_request_ref text, p_short_label text, p_university_name_hr text,
  p_university_name_en text, p_logo bytea, p_logo_media_type text, p_logo_width integer,
  p_logo_height integer, p_source_url text, p_permission_note text)
RETURNS TABLE (operator_id uuid, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := identity.infrastructure_operator();
  v_request text := identity.onboarding_request(p_request_ref);
  v_institution uuid := identity.onboarding_institution(p_slug);
  v_written record;
BEGIN
  SELECT * INTO v_written
    FROM institution.operator_put_institution_branding(p_slug, v_request, p_short_label,
           p_university_name_hr, p_university_name_en, p_logo, p_logo_media_type, p_logo_width,
           p_logo_height, p_source_url, p_permission_note) b;
  INSERT INTO audit.institution_onboarding_event (institution_id, kind, operator_id, request_ref)
  VALUES (v_institution, 'branding_set', v_operator, v_request);
  RETURN QUERY SELECT v_operator, v_written.updated_at;
END
$$;

-- p_limit 1 to 1001, so a caller can ask one more than it shows and know more
-- exist. Only what the operator set: no person, no course, no work.
CREATE FUNCTION app.operator_institutions(p_limit integer)
RETURNS TABLE (slug text, display_name text, aai_home_org text, student_seats integer,
               teacher_seats integer, engineer_seats integer, admin_seats integer,
               administrators integer, branded boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT i.slug, s.display_name, i.aai_home_org,
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'student'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'teacher'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'network_engineer'), 0),
         coalesce((SELECT st.seats FROM identity.institution_seat st WHERE st.institution_id = i.id AND st.role = 'institution_admin'), 0),
         (SELECT count(*)::integer FROM institution.institution_role r
           WHERE r.institution_id = i.id AND r.role = 'admin'
             AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL),
         EXISTS (SELECT 1 FROM institution.branding b WHERE b.institution_id = i.id),
         pg_catalog.date_trunc('milliseconds', i.created_at)
    FROM identity.institution i
    LEFT JOIN institution.institution_settings s ON s.institution_id = i.id
   ORDER BY i.slug
   LIMIT p_limit;
END
$$;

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

-- The own institution only, from the session; the operator stays unnamed (the
-- operator is not a user of the institution).
CREATE FUNCTION app.my_institution_onboarding(p_limit integer)
RETURNS TABLE (event_id uuid, kind text, request_ref text, user_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT e.id, e.kind, e.request_ref, e.user_id, pg_catalog.date_trunc('milliseconds', e.occurred_at)
    FROM audit.institution_onboarding_event e
   WHERE e.institution_id = v_actor.institution_id
   ORDER BY e.occurred_at DESC, e.id
   LIMIT p_limit;
END
$$;

REVOKE ALL ON FUNCTION
  identity.onboarding_institution(text),
  identity.onboarding_request(text),
  app.operator_create_institution(text, text, text, text, integer, integer, integer, integer, text),
  app.operator_appoint_first_admin(text, text, text),
  app.operator_put_institution_branding(text, text, text, text, text, bytea, text, integer, integer, text, text),
  app.operator_institutions(integer),
  app.operator_institution_onboarding(integer),
  app.my_institution_onboarding(integer)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_create_institution(text, text, text, text, integer, integer, integer, integer, text),
  app.operator_appoint_first_admin(text, text, text),
  app.operator_put_institution_branding(text, text, text, text, text, bytea, text, integer, integer, text, text),
  app.operator_institutions(integer),
  app.operator_institution_onboarding(integer),
  app.my_institution_onboarding(integer)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_institution_onboarding(integer);
DROP FUNCTION app.operator_institution_onboarding(integer);
DROP FUNCTION app.operator_institutions(integer);
DROP FUNCTION app.operator_put_institution_branding(text, text, text, text, text, bytea, text, integer, integer, text, text);
DROP FUNCTION app.operator_appoint_first_admin(text, text, text);
DROP FUNCTION app.operator_create_institution(text, text, text, text, integer, integer, integer, integer, text);
DROP FUNCTION identity.onboarding_request(text);
DROP FUNCTION identity.onboarding_institution(text);
DROP POLICY teacher_role_event_operator_appointment ON audit.teacher_role_event;
DROP TABLE audit.institution_onboarding_event;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;
