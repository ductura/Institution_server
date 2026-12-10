-- migrate:up
-- SRV-DOPUSTENJE-INFRA (Ductus#2064; Daniel 10. 12. 2026.: "Da, predloži
-- dopuštenje infrastruktura", "Sve funkcije sada"): the permission
-- "infrastructure" lets an account read the view of the platform's
-- infrastructure (SRV-INFRA-METRIKE). It is no new role and no account kind:
-- a separate grant on an existing account, given and taken back only by the
-- platform operator, every change recorded in an append-only log.
--
--   identity.infrastructure_permission  one grant: given, then possibly
--                       revoked once. At most one grant in force per account.
--                       Only the transition "in force -> revoked" exists;
--                       nothing is deleted, for the owner too. Forced RLS,
--                       the owner's policy alone, no privilege for any other role.
--   audit.infrastructure_permission_event  the log: one row per grant and one
--                       per revocation, with the operator's account, append-only
--                       (audit.reject_change).
--
--   app.operator_infrastructure_grant(user)    the operator grants the
--                       permission to an account; a grant in force stays as it
--                       is (changed false, no second log row).
--   app.operator_infrastructure_revoke(user)   the operator revokes the grant in
--                       force; none in force is no change (changed false).
--   app.operator_infrastructure_holders(limit) the grants in force, oldest first.
--   app.operator_infrastructure_events(limit)  the log, newest first.
--   app.my_infrastructure_permission()         the caller's own grant in force;
--                       ZD403 without one. identity.infrastructure_viewer() is
--                       the same check for the infrastructure routes.
--
-- Operator: an account with a row in identity.platform_operator that is not
-- revoked (the condition of identity.live_sessions_operator_scope,
-- 20261221460000), reached over /api/v1/ops behind steps 3 and 8 of the
-- pipeline. The operator names the account by its internal id; the
-- institution is the account's own, never taken from the caller (U1).
--
-- Who may hold it: an account with a network engineer appointment in force in
-- its institution, or a confirmed administrator of it (DOPUNA Ductus#2064
-- c.7569305021: the administrator has everything the network engineer has).
-- The same condition holds on every read of the view, so a grant whose
-- account lost both roles gives nothing until the role returns. The
-- permission reaches no content of a work (C-23): the view it opens names no
-- work, submission, evidence or person.
--
-- Errors carry no input: ZD401 no session, ZD403 not an operator (or, for
-- the holder's check, no grant in force), ZD404 no account of that id, ZD409
-- the account may not hold it (neither role in force, or the operator's own
-- account), ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No foreign key to identity.user_account: a grant must never block the
-- deletion of an account. The RPCs only write accounts that exist.
CREATE TABLE identity.infrastructure_permission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  revoked_at timestamptz,
  CHECK (revoked_at >= granted_at),
  UNIQUE (id, institution_id)
);
CREATE UNIQUE INDEX infrastructure_permission_in_force
  ON identity.infrastructure_permission (user_id) WHERE revoked_at IS NULL;
CREATE INDEX infrastructure_permission_user_idx
  ON identity.infrastructure_permission (user_id, institution_id);

-- A grant changes once, from in force to revoked, and nothing else of it
-- changes; nothing is deleted or truncated.
CREATE FUNCTION identity.infrastructure_permission_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW.institution_id = OLD.institution_id
     AND NEW.user_id = OLD.user_id AND NEW.granted_at = OLD.granted_at
     AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER infrastructure_permission_guard BEFORE UPDATE OR DELETE ON identity.infrastructure_permission
  FOR EACH ROW EXECUTE FUNCTION identity.infrastructure_permission_guard();
CREATE TRIGGER infrastructure_permission_no_truncate BEFORE TRUNCATE ON identity.infrastructure_permission
  FOR EACH STATEMENT EXECUTE FUNCTION identity.infrastructure_permission_guard();

ALTER TABLE identity.infrastructure_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.infrastructure_permission FORCE ROW LEVEL SECURITY;
CREATE POLICY infrastructure_permission_owner ON identity.infrastructure_permission
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.infrastructure_permission FROM PUBLIC, ductus_app;

-- operator_id has no foreign key either: the operator's account may belong to
-- another institution, and a log row must never block a deletion.
CREATE TABLE audit.infrastructure_permission_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permission_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('granted', 'revoked')),
  operator_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (permission_id, kind),
  FOREIGN KEY (permission_id, institution_id)
    REFERENCES identity.infrastructure_permission (id, institution_id)
);
CREATE INDEX infrastructure_permission_event_time_idx
  ON audit.infrastructure_permission_event (occurred_at DESC, id);
CREATE TRIGGER infrastructure_permission_event_append_only
  BEFORE UPDATE OR DELETE ON audit.infrastructure_permission_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER infrastructure_permission_event_no_truncate
  BEFORE TRUNCATE ON audit.infrastructure_permission_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.infrastructure_permission_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.infrastructure_permission_event FORCE ROW LEVEL SECURITY;
CREATE POLICY infrastructure_permission_event_owner ON audit.infrastructure_permission_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.infrastructure_permission_event FROM PUBLIC, ductus_app;

-- The operator's account: ZD401 without a session, ZD403 for an account
-- without a row in platform_operator that is in force.
CREATE FUNCTION identity.infrastructure_operator() RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_user AND o.institution_id = v_institution
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_user;
END
$$;

-- true when the account may hold the permission in its institution: a
-- network engineer appointment in force or a confirmed administrator role.
CREATE FUNCTION identity.infrastructure_eligible(p_user_id uuid, p_home uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                  WHERE n.user_id = p_user_id AND n.institution_id = p_home
                    AND n.revoked_at IS NULL AND n.appointed_at <= pg_catalog.now())
      OR EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = p_user_id AND r.institution_id = p_home
                    AND r.role = 'admin' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL)
$$;

-- The caller's grant in force, for the infrastructure routes: ZD401 without a
-- session, ZD403 without a grant in force or without either role.
CREATE FUNCTION identity.infrastructure_viewer(OUT user_id uuid, OUT institution_id uuid,
                                               OUT granted_at timestamptz)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM app.current_actor() a;
  IF user_id IS NULL OR institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT p.granted_at INTO granted_at FROM identity.infrastructure_permission p
   WHERE p.user_id = infrastructure_viewer.user_id
     AND p.institution_id = infrastructure_viewer.institution_id
     AND p.revoked_at IS NULL;
  IF granted_at IS NULL
     OR NOT identity.infrastructure_eligible(infrastructure_viewer.user_id,
                                             infrastructure_viewer.institution_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  granted_at := pg_catalog.date_trunc('milliseconds', granted_at);
END
$$;

CREATE FUNCTION app.operator_infrastructure_grant(p_user_id uuid)
RETURNS TABLE (permission_id uuid, user_id uuid, institution_id uuid, granted_at timestamptz,
               changed boolean, operator_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_institution uuid;
  v_grant identity.infrastructure_permission;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT u.institution_id INTO v_institution FROM identity.user_account u WHERE u.id = p_user_id;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_user_id = v_operator OR NOT identity.infrastructure_eligible(p_user_id, v_institution) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- Serialises grant and revocation per account, so two parallel calls give
  -- one grant and one log row.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('infrastructure_permission:' || p_user_id::text, 0));
  SELECT * INTO v_grant FROM identity.infrastructure_permission p
   WHERE p.user_id = p_user_id AND p.revoked_at IS NULL;
  IF v_grant.id IS NOT NULL THEN
    RETURN QUERY SELECT v_grant.id, v_grant.user_id, v_grant.institution_id,
                        pg_catalog.date_trunc('milliseconds', v_grant.granted_at), false, v_operator;
    RETURN;
  END IF;
  INSERT INTO identity.infrastructure_permission (institution_id, user_id)
  VALUES (v_institution, p_user_id)
  RETURNING * INTO v_grant;
  INSERT INTO audit.infrastructure_permission_event
    (permission_id, institution_id, user_id, kind, operator_id, occurred_at)
  VALUES (v_grant.id, v_grant.institution_id, v_grant.user_id, 'granted', v_operator, v_grant.granted_at);
  RETURN QUERY SELECT v_grant.id, v_grant.user_id, v_grant.institution_id,
                      pg_catalog.date_trunc('milliseconds', v_grant.granted_at), true, v_operator;
END
$$;

CREATE FUNCTION app.operator_infrastructure_revoke(p_user_id uuid)
RETURNS TABLE (permission_id uuid, user_id uuid, institution_id uuid, revoked_at timestamptz,
               changed boolean, operator_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid;
  v_institution uuid;
  v_grant identity.infrastructure_permission;
BEGIN
  v_operator := identity.infrastructure_operator();
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT u.institution_id INTO v_institution FROM identity.user_account u WHERE u.id = p_user_id;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('infrastructure_permission:' || p_user_id::text, 0));
  UPDATE identity.infrastructure_permission p
     SET revoked_at = greatest(pg_catalog.clock_timestamp(), p.granted_at)
   WHERE p.user_id = p_user_id AND p.revoked_at IS NULL
  RETURNING * INTO v_grant;
  IF v_grant.id IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, p_user_id, v_institution, NULL::timestamptz, false, v_operator;
    RETURN;
  END IF;
  INSERT INTO audit.infrastructure_permission_event
    (permission_id, institution_id, user_id, kind, operator_id, occurred_at)
  VALUES (v_grant.id, v_grant.institution_id, v_grant.user_id, 'revoked', v_operator, v_grant.revoked_at);
  RETURN QUERY SELECT v_grant.id, v_grant.user_id, v_grant.institution_id,
                      pg_catalog.date_trunc('milliseconds', v_grant.revoked_at), true, v_operator;
END
$$;

-- p_limit 1 to 1001, so a caller can ask one more than it shows and know more exist.
CREATE FUNCTION app.operator_infrastructure_holders(p_limit integer)
RETURNS TABLE (permission_id uuid, user_id uuid, institution_id uuid, granted_at timestamptz,
               in_force boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT p.id, p.user_id, p.institution_id, pg_catalog.date_trunc('milliseconds', p.granted_at),
         identity.infrastructure_eligible(p.user_id, p.institution_id)
    FROM identity.infrastructure_permission p
   WHERE p.revoked_at IS NULL
   ORDER BY p.granted_at, p.id
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.operator_infrastructure_events(p_limit integer)
RETURNS TABLE (event_id uuid, kind text, permission_id uuid, user_id uuid, institution_id uuid,
               operator_id uuid, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM identity.infrastructure_operator();
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1001 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT e.id, e.kind, e.permission_id, e.user_id, e.institution_id, e.operator_id,
         pg_catalog.date_trunc('milliseconds', e.occurred_at)
    FROM audit.infrastructure_permission_event e
   ORDER BY e.occurred_at DESC, e.id
   LIMIT p_limit;
END
$$;

CREATE FUNCTION app.my_infrastructure_permission()
RETURNS TABLE (granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY SELECT v.granted_at FROM identity.infrastructure_viewer() v;
END
$$;

REVOKE ALL ON FUNCTION
  identity.infrastructure_permission_guard(),
  identity.infrastructure_operator(),
  identity.infrastructure_eligible(uuid, uuid),
  identity.infrastructure_viewer(),
  app.operator_infrastructure_grant(uuid),
  app.operator_infrastructure_revoke(uuid),
  app.operator_infrastructure_holders(integer),
  app.operator_infrastructure_events(integer),
  app.my_infrastructure_permission()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.operator_infrastructure_grant(uuid),
  app.operator_infrastructure_revoke(uuid),
  app.operator_infrastructure_holders(integer),
  app.operator_infrastructure_events(integer),
  app.my_infrastructure_permission()
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_infrastructure_permission();
DROP FUNCTION app.operator_infrastructure_events(integer);
DROP FUNCTION app.operator_infrastructure_holders(integer);
DROP FUNCTION app.operator_infrastructure_revoke(uuid);
DROP FUNCTION app.operator_infrastructure_grant(uuid);
DROP FUNCTION identity.infrastructure_viewer();
DROP FUNCTION identity.infrastructure_eligible(uuid, uuid);
DROP FUNCTION identity.infrastructure_operator();
DROP TABLE audit.infrastructure_permission_event;
DROP TABLE identity.infrastructure_permission;
DROP FUNCTION identity.infrastructure_permission_guard();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, audit, app FROM ductus_identity;
