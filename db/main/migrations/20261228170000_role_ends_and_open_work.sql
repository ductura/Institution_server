-- migrate:up
-- NAS-ROK-1-SRV: what an administrator of the institution reads about the end of a role.
--
--   app.role_expiry(user, role)      the end date and the reason of one role in force; no row when the
--                                    person holds no such role in force here
--   app.role_expiries(page, days)    the roles in force that end within so many days, the soonest first
--   app.work_without_role(page)      people without a teacher role in force who still hold open
--                                    mentorships, committee places or courses, with how many of each
--
-- 100 rows a page; the total is on every row, and a page without rows is one row with the total alone.
--
-- Who may (the institution and the caller from the session, never an argument): only an
-- administrator whose role is in force. Anyone else is ZD403, no session ZD401, an argument outside
-- the contract ZD422; a person of another institution reads as one without the role.
--
-- What is open is what app.mentorship_transfer_preview (20261223170000) lists for one person: a
-- mentorship that has not ended, a place in the committee in force of a work whose mentorship is open,
-- and a course the person holds or teaches. Here each table is read once for the whole institution.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.role_expiry(p_user_id uuid, p_role text)
RETURNS TABLE (expires_at timestamptz, reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM institution.require_transfer_admin() a;
  IF p_user_id IS NULL OR p_role IS NULL OR p_role NOT IN ('teacher', 'admin') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT r.expires_at, r.grant_reason FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = p_user_id AND r.role = p_role
     AND institution.role_in_force(r);
END
$$;
REVOKE ALL ON FUNCTION app.role_expiry(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.role_expiry(uuid, text) TO ductus_app;

CREATE FUNCTION app.role_expiries(p_page integer, p_days integer)
RETURNS TABLE (total integer, user_id uuid, given_name text, family_name text, role text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM institution.require_transfer_admin() a;
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 99999 OR p_days IS NULL OR p_days NOT BETWEEN 1 AND 366 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  WITH ending AS (
    SELECT r.id, r.user_id, r.role, r.expires_at FROM institution.institution_role r
     WHERE r.institution_id = v_actor.institution_id AND institution.role_in_force(r)
       AND r.expires_at <= pg_catalog.now() + pg_catalog.make_interval(days => p_days)
  ), page AS (
    SELECT e.* FROM ending e ORDER BY e.expires_at, e.id LIMIT 100 OFFSET (p_page - 1) * 100
  )
  SELECT c.n, g.user_id, n.given_name, n.family_name, g.role, g.expires_at
    FROM (SELECT count(*)::integer AS n FROM ending) c
    LEFT JOIN page g ON true
    LEFT JOIN identity.person_name n
      ON n.user_id = g.user_id AND n.institution_id = v_actor.institution_id
   ORDER BY g.expires_at, g.id;
END
$$;
REVOKE ALL ON FUNCTION app.role_expiries(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.role_expiries(integer, integer) TO ductus_app;

CREATE FUNCTION app.work_without_role(p_page integer)
RETURNS TABLE (total integer, user_id uuid, given_name text, family_name text,
               mentorships integer, committees integer, courses integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM institution.require_transfer_admin() a;
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 99999 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  WITH committee AS (
    SELECT DISTINCT ON (x.document_id) x.document_id, x.id
      FROM institution.work_thesis_committee_change x
     WHERE x.institution_id = v_actor.institution_id
     ORDER BY x.document_id, x.seq DESC
  ), held AS (
    SELECT m.mentor_id AS user_id, 'mentorship' AS kind, m.id::text AS subject
      FROM institution.mentorship m
     WHERE m.institution_id = v_actor.institution_id AND m.ended_at IS NULL
    UNION ALL
    SELECT m.user_id, 'committee', c.document_id
      FROM committee c
      JOIN institution.work_thesis_committee_member m
        ON m.change_id = c.id AND m.institution_id = v_actor.institution_id
      CROSS JOIN LATERAL collaboration.document_scope(c.document_id) s
      JOIN institution.assignment w ON w.id = s.assignment_id AND w.institution_id = v_actor.institution_id
      JOIN institution.mentorship ms
        ON ms.id = w.mentorship_id AND ms.institution_id = v_actor.institution_id AND ms.ended_at IS NULL
    UNION ALL
    SELECT m.user_id, 'course', m.course_id::text
      FROM institution.course_member m
     WHERE m.institution_id = v_actor.institution_id AND m.role = 'teacher' AND m.member_to IS NULL
    UNION ALL
    SELECT h.user_id, 'course', h.course_id::text
      FROM institution.course_holder h
     WHERE h.institution_id = v_actor.institution_id
       AND (h.valid_to IS NULL OR h.valid_to > pg_catalog.statement_timestamp())
  ), person AS (
    -- One person both holds and teaches a course: it counts once.
    SELECT h.user_id AS id,
           (count(DISTINCT h.subject) FILTER (WHERE h.kind = 'mentorship'))::integer AS mentorships,
           (count(DISTINCT h.subject) FILTER (WHERE h.kind = 'committee'))::integer AS committees,
           (count(DISTINCT h.subject) FILTER (WHERE h.kind = 'course'))::integer AS courses
      FROM held h
     WHERE h.user_id NOT IN (
             SELECT r.user_id FROM institution.institution_role r
              WHERE r.institution_id = v_actor.institution_id AND r.role = 'teacher'
                AND institution.role_in_force(r))
     GROUP BY h.user_id
  ), named AS (
    SELECT p.*, n.given_name, n.family_name FROM person p
      LEFT JOIN identity.person_name n ON n.user_id = p.id AND n.institution_id = v_actor.institution_id
  ), page AS (
    SELECT n.* FROM named n
     ORDER BY n.family_name COLLATE "hr-x-icu" NULLS LAST, n.given_name COLLATE "hr-x-icu" NULLS LAST, n.id
     LIMIT 100 OFFSET (p_page - 1) * 100
  )
  SELECT c.n, g.id, g.given_name, g.family_name, g.mentorships, g.committees, g.courses
    FROM (SELECT count(*)::integer AS n FROM named) c
    LEFT JOIN page g ON true
   ORDER BY g.family_name COLLATE "hr-x-icu" NULLS LAST, g.given_name COLLATE "hr-x-icu" NULLS LAST, g.id;
END
$$;
REVOKE ALL ON FUNCTION app.work_without_role(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_without_role(integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_without_role(integer);
DROP FUNCTION app.role_expiries(integer, integer);
DROP FUNCTION app.role_expiry(uuid, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
