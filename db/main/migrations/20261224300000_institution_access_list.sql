-- migrate:up
-- PRISTUP-POPIS-SRV (PRODUCT §3, §6): the monthly review of who holds which
-- access role in the institution, for its confirmed administrator. One row
-- per person and role held now: the institution roles (administrator,
-- teacher; institution.institution_role, confirmed and not revoked) and the
-- network engineer appointment (identity.network_engineer_appointment, not
-- revoked). Each row says since when (confirmation or appointment) and by
-- whom (the person who confirmed or appointed, none for the first
-- administrator of an institution, who is provisioned by the operator).
--
-- Not in the list, on purpose: the app administrator (identity.app_admin has
-- no institution, so there is no "own institution" to show it in), a pending
-- or revoked role, any e-mail address, OIB or AAI identifier, and the time of
-- the last login (decided on DAN-581, c.6674436818: no login time is read or
-- shown; no new activity tracking is added here).
--
-- app.institution_access_list(): no argument; the institution and the caller
-- come only from the session (rule U1). ZD401 without a session, ZD403 for
-- anybody but a confirmed, unrevoked administrator of the session's
-- institution. It writes nothing: the read is recorded by the server as
-- log_read on the institution in the action record, as
-- institution.action-log.get.
--
-- Owned by the identity role, which owns the tables it reads. In the app
-- schema: no runtime role has USAGE on audit or identity.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.institution_access_list()
RETURNS TABLE (
  person_id uuid, given_name text, family_name text, role text, granted_at timestamptz,
  granted_by uuid, granted_by_given_name text, granted_by_family_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH held AS (
    SELECT r.user_id AS who, r.role::text AS what, r.confirmed_at AS since, r.confirmed_by AS by_whom
      FROM institution.institution_role r
     WHERE r.institution_id = v_actor.institution_id
       AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
    UNION ALL
    SELECT e.user_id, 'network_engineer', e.appointed_at, e.appointed_by
      FROM identity.network_engineer_appointment e
     WHERE e.institution_id = v_actor.institution_id AND e.revoked_at IS NULL
  )
  SELECT h.who, n.given_name, n.family_name, h.what, h.since, h.by_whom, g.given_name, g.family_name
    FROM held h
    LEFT JOIN identity.person_name n ON n.user_id = h.who AND n.institution_id = v_actor.institution_id
    LEFT JOIN identity.person_name g ON g.user_id = h.by_whom AND g.institution_id = v_actor.institution_id
   ORDER BY CASE h.what WHEN 'admin' THEN 0 WHEN 'network_engineer' THEN 1 ELSE 2 END, h.who;
END
$$;
REVOKE ALL ON FUNCTION app.institution_access_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_access_list() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_access_list();
