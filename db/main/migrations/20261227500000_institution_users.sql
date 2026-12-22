-- migrate:up
-- ADM-KOR-1-SRV (institution.users.get): an administrator of the institution reads one page of the
-- people of their institution: who each one is, in which roles, and in what state. A new right to
-- read accounts, so it waits for the decision of the owner before it is merged.
--
--   app.institution_users(page, role, state)   100 people a page; the total is on every row, and a
--                                              page without people is one row with the total alone
--
-- Who may (the institution and the caller from the session, never an argument): only an
-- administrator whose role is in force (institution.role_in_force). Anyone else is ZD403, no session
-- ZD401, an argument outside the contract ZD422. The second factor is asked by the server's gate
-- for every route of an institution administrator, as for institution.access-list.get.
--
-- Roles held now: administrator and teacher from institution.institution_role in force, network
-- engineer from an open appointment, student from an open enrolment in a course. The teacher side of
-- a course membership is not a role: offboarding takes the office away and leaves that row.
--
-- State, the first that holds:
--   active    a role above;
--   pending   a role row still waits for confirmation (offboarding revokes those, so an open one is
--             always newer than it);
--   left      offboarded, or held a role or an enrolment that has ended;
--   pending   the rest: signed in and holds nothing yet, a teacher candidate among them.
--
-- Left out on purpose: the issuer, the subject and the AAI identifier of the account, any time of a
-- login (DAN-581), the study status, courses, and a candidate from a teacher import who never signed
-- in (no account, so no person to name).
--
-- The application administrator is an account of an institution named in identity.app_admin
-- (20261223250000), so it is left out here by that row while the row is in force. If the same person
-- also holds a role of this institution, they are listed with that role alone, as in
-- app.institution_access_list; nothing in the answer says that they administer the application.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.institution_users(p_page integer, p_role text, p_state text)
RETURNS TABLE (total integer, user_id uuid, given_name text, family_name text, roles text[], state text)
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
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 99999
     OR p_role NOT IN ('admin', 'network_engineer', 'teacher', 'student')
     OR p_state NOT IN ('active', 'pending', 'left') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  RETURN QUERY
  WITH held AS (
    SELECT u.id,
           array_remove(ARRAY[
             CASE WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                                WHERE r.institution_id = u.institution_id AND r.user_id = u.id
                                  AND r.role = 'admin' AND institution.role_in_force(r))
                  THEN 'admin' END,
             CASE WHEN EXISTS (SELECT 1 FROM identity.network_engineer_appointment e
                                WHERE e.institution_id = u.institution_id AND e.user_id = u.id
                                  AND e.revoked_at IS NULL)
                  THEN 'network_engineer' END,
             CASE WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                                WHERE r.institution_id = u.institution_id AND r.user_id = u.id
                                  AND r.role = 'teacher' AND institution.role_in_force(r))
                  THEN 'teacher' END,
             CASE WHEN EXISTS (SELECT 1 FROM institution.course_member m
                                WHERE m.institution_id = u.institution_id AND m.user_id = u.id
                                  AND m.role = 'student' AND m.member_to IS NULL)
                  THEN 'student' END
           ], NULL) AS roles
      FROM identity.user_account u
     WHERE u.institution_id = v_actor.institution_id
  ), person AS (
    SELECT h.id, n.given_name, n.family_name, h.roles,
           CASE
             WHEN cardinality(h.roles) > 0 THEN 'active'
             WHEN EXISTS (SELECT 1 FROM institution.institution_role r
                           WHERE r.institution_id = v_actor.institution_id AND r.user_id = h.id
                             AND r.confirmed_at IS NULL AND r.revoked_at IS NULL
                             AND (r.expires_at IS NULL OR r.expires_at > pg_catalog.now()))
               THEN 'pending'
             WHEN EXISTS (SELECT 1 FROM institution.person_offboarding o
                           WHERE o.institution_id = v_actor.institution_id AND o.user_id = h.id)
               OR EXISTS (SELECT 1 FROM institution.institution_role r
                           WHERE r.institution_id = v_actor.institution_id AND r.user_id = h.id
                             AND r.confirmed_at IS NOT NULL)
               OR EXISTS (SELECT 1 FROM identity.network_engineer_appointment e
                           WHERE e.institution_id = v_actor.institution_id AND e.user_id = h.id)
               OR EXISTS (SELECT 1 FROM institution.course_member m
                           WHERE m.institution_id = v_actor.institution_id AND m.user_id = h.id
                             AND m.role = 'student')
               THEN 'left'
             ELSE 'pending'
           END AS state
      FROM held h
      LEFT JOIN identity.person_name n ON n.user_id = h.id AND n.institution_id = v_actor.institution_id
     WHERE cardinality(h.roles) > 0
        OR NOT EXISTS (SELECT 1 FROM identity.app_admin x
                        WHERE x.user_id = h.id AND x.institution_id = v_actor.institution_id
                          AND x.revoked_at IS NULL)
  ), matching AS (
    SELECT p.* FROM person p
     WHERE (p_role IS NULL OR p_role = ANY (p.roles)) AND (p_state IS NULL OR p.state = p_state)
  ), page AS (
    SELECT m.* FROM matching m
     ORDER BY m.family_name COLLATE "hr-x-icu" NULLS LAST, m.given_name COLLATE "hr-x-icu" NULLS LAST, m.id
     LIMIT 100 OFFSET (p_page - 1) * 100
  )
  SELECT c.n, g.id, g.given_name, g.family_name, g.roles, g.state
    FROM (SELECT count(*)::integer AS n FROM matching) c
    LEFT JOIN page g ON true
   ORDER BY g.family_name COLLATE "hr-x-icu" NULLS LAST, g.given_name COLLATE "hr-x-icu" NULLS LAST, g.id;
END
$$;

REVOKE ALL ON FUNCTION app.institution_users(integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_users(integer, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_users(integer, text, text);
