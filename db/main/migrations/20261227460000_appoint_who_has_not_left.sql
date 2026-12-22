-- migrate:up
-- Someone who left the institution is not appointed again by these two functions until they hold
-- a role again.
--
--   institution.has_left(user)                 in the caller's own institution, which comes from the
--                                              session and is never a parameter (test 033, check
--                                              18): an offboarding is recorded and since then there is
--                                              no role in force, no role request waiting, no
--                                              network engineer appointment and no open student
--                                              membership
--   institution.admin_appoint_admin(user)      refuses such a person with ZD403, the answer it
--                                              already gives for a person of another institution
--   identity.appoint_network_engineer(user)    the same, and it now takes the institution's lock
--
-- Only a recorded offboarding counts as leaving. A person whose appointment was revoked, or who
-- never held a role, is appointed as before (tests 133, 232 and 334 hold that).
--
-- app.offboard_person takes the same lock, and has_left runs in a statement after it, so of an
-- offboarding and an appointment made at the same time the second one sees the first. That needs
-- read committed, which both functions now check. The rest of both
-- bodies is that of their newest migrations (20261224320000 and 20261116140000).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.has_left(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH own AS MATERIALIZED (SELECT actor.institution_id FROM institution.require_actor() AS actor)
  SELECT EXISTS (
      SELECT 1 FROM institution.person_offboarding o
       WHERE o.institution_id = (SELECT own.institution_id FROM own) AND o.user_id = p_user_id)
    AND NOT EXISTS (
      SELECT 1 FROM institution.institution_role r
       WHERE r.institution_id = (SELECT own.institution_id FROM own) AND r.user_id = p_user_id
         AND (institution.role_in_force(r)
              OR (r.confirmed_at IS NULL AND r.revoked_at IS NULL)))
    AND NOT EXISTS (
      SELECT 1 FROM identity.network_engineer_appointment e
       WHERE e.institution_id = (SELECT own.institution_id FROM own) AND e.user_id = p_user_id AND e.revoked_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM institution.course_member m
       WHERE m.institution_id = (SELECT own.institution_id FROM own) AND m.user_id = p_user_id
         AND m.role = 'student' AND m.member_to IS NULL)
$$;
REVOKE ALL ON FUNCTION institution.has_left(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.admin_appoint_admin(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  v_written integer;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO actor FROM institution.require_actor();
  -- Only an administrator takes the institution's lock, so no other caller
  -- can hold up the operator; the office is read again under the lock.
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The operator procedure's lock first; the statements below then see every
  -- revocation committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || actor.institution_id::text, 0));
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND
     OR p_user_id IS NULL
     OR p_user_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
       WHERE u.id = p_user_id AND u.institution_id = actor.institution_id
       FOR SHARE
     )
     OR institution.has_left(p_user_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  UPDATE institution.institution_role r SET revoked_at = now()
   WHERE r.institution_id = actor.institution_id AND r.user_id = p_user_id AND r.role = 'admin'
     AND r.confirmed_at IS NULL AND r.revoked_at IS NULL
     AND (EXISTS (SELECT 1 FROM audit.teacher_role_event e WHERE e.role_id = r.id AND e.kind = 'confirmed')
          OR EXISTS (SELECT 1 FROM audit.institution_admin_event e WHERE e.role_id = r.id));
  WITH appointed AS (
    INSERT INTO institution.institution_role AS r (institution_id, user_id, role, confirmed_by, confirmed_at)
    VALUES (actor.institution_id, p_user_id, 'admin', actor.user_id, now())
    ON CONFLICT (institution_id, user_id, role) WHERE revoked_at IS NULL
    DO UPDATE SET confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at
    WHERE r.confirmed_at IS NULL
    RETURNING r.id, r.institution_id, r.user_id, r.role, r.confirmed_at
  )
  INSERT INTO audit.institution_admin_event (institution_id, role_id, admin_id, role, kind, actor_id, occurred_at)
  SELECT appointed.institution_id, appointed.id, appointed.user_id, appointed.role, 'appointed', actor.user_id,
         appointed.confirmed_at
  FROM appointed;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$function$;

CREATE OR REPLACE FUNCTION identity.appoint_network_engineer(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  v_written integer;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO actor FROM institution.require_actor();
  -- Only an administrator takes the institution's lock, so no other caller
  -- can hold up the operator; the office is read again under the lock.
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The operator procedure's lock first; the statements below then see every
  -- revocation committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || actor.institution_id::text, 0));
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND
     OR p_user_id IS NULL
     OR p_user_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
       WHERE u.id = p_user_id AND u.institution_id = actor.institution_id
       FOR SHARE
     )
     OR institution.has_left(p_user_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  WITH appointed AS (
    INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
    VALUES (actor.institution_id, p_user_id, actor.user_id)
    ON CONFLICT (user_id, institution_id) WHERE revoked_at IS NULL DO NOTHING
    RETURNING id, institution_id, user_id, appointed_at
  )
  INSERT INTO audit.network_engineer_event (institution_id, appointment_id, engineer_id, kind, actor_id, occurred_at)
  SELECT appointed.institution_id, appointed.id, appointed.user_id, 'appointed', actor.user_id, appointed.appointed_at
  FROM appointed;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$function$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, identity FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION institution.admin_appoint_admin(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  v_written integer;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO actor FROM institution.require_actor();
  -- Only an administrator takes the institution's lock, so no other caller
  -- can hold up the operator; the office is read again under the lock.
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The operator procedure's lock first; the statements below then see every
  -- revocation committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'institution.institution_admin:' || actor.institution_id::text, 0));
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = actor.institution_id AND r.user_id = actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND
     OR p_user_id IS NULL
     OR p_user_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
       WHERE u.id = p_user_id AND u.institution_id = actor.institution_id
       FOR SHARE
     ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  UPDATE institution.institution_role r SET revoked_at = now()
   WHERE r.institution_id = actor.institution_id AND r.user_id = p_user_id AND r.role = 'admin'
     AND r.confirmed_at IS NULL AND r.revoked_at IS NULL
     AND (EXISTS (SELECT 1 FROM audit.teacher_role_event e WHERE e.role_id = r.id AND e.kind = 'confirmed')
          OR EXISTS (SELECT 1 FROM audit.institution_admin_event e WHERE e.role_id = r.id));
  WITH appointed AS (
    INSERT INTO institution.institution_role AS r (institution_id, user_id, role, confirmed_by, confirmed_at)
    VALUES (actor.institution_id, p_user_id, 'admin', actor.user_id, now())
    ON CONFLICT (institution_id, user_id, role) WHERE revoked_at IS NULL
    DO UPDATE SET confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at
    WHERE r.confirmed_at IS NULL
    RETURNING r.id, r.institution_id, r.user_id, r.role, r.confirmed_at
  )
  INSERT INTO audit.institution_admin_event (institution_id, role_id, admin_id, role, kind, actor_id, occurred_at)
  SELECT appointed.institution_id, appointed.id, appointed.user_id, appointed.role, 'appointed', actor.user_id,
         appointed.confirmed_at
  FROM appointed;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$function$;

CREATE OR REPLACE FUNCTION identity.appoint_network_engineer(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  v_written integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin')
     OR p_user_id IS NULL
     OR p_user_id = actor.user_id
     OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
       WHERE u.id = p_user_id AND u.institution_id = actor.institution_id
     ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  WITH appointed AS (
    INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
    VALUES (actor.institution_id, p_user_id, actor.user_id)
    ON CONFLICT (user_id, institution_id) WHERE revoked_at IS NULL DO NOTHING
    RETURNING id, institution_id, user_id, appointed_at
  )
  INSERT INTO audit.network_engineer_event (institution_id, appointment_id, engineer_id, kind, actor_id, occurred_at)
  SELECT appointed.institution_id, appointed.id, appointed.user_id, 'appointed', actor.user_id, appointed.appointed_at
  FROM appointed;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  RETURN v_written > 0;
END
$function$;

DROP FUNCTION institution.has_left(uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, identity FROM ductus_identity;
