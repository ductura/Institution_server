-- migrate:up
-- D1 (institution.users-search.get): an administrator of the institution finds people of their
-- institution by a part of the name, in one answer instead of reading every page of the list.
--
--   app.search_institution_users(name, role, state, appointable)
--                    at most 101 people; the 101st says only that there are more
--
-- Who may, whose people, which roles and which state: exactly as app.institution_users
-- (20261227344000), whose header explains them; test 444 holds the two together. That function is
-- not changed.
--
-- The name: every word of the search, in any order, is a literal part of the given and family name.
-- Case and diacritics do not count (institution.folded_name). A search has at least 2 characters
-- besides spaces and marks, at most 100 in all, and no control character; anything else is ZD422.
-- A person without a released name is never found.
--
-- appointable leaves out who the appointment of an administrator or a network engineer refuses in
-- any case: someone who left (institution.has_left) and the administrator who asks. A person whose
-- role was only revoked or ran out stays, although their state is also left.
--
-- same_name and same_name_and_roles: another person found by the same search, with the same filters
-- and beyond the 100 too, has the same folded name, or the same folded name and the same roles.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The letters that have no decomposition are named: Đđ, Ðð, Łł, Øø. The same rule as the name search
-- of the administrator's action log (server/database/admin-action-log).
CREATE FUNCTION institution.folded_name(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.translate(
           pg_catalog.regexp_replace(normalize(p_value, NFKD), '[\u0300-\u036F]', '', 'g'),
           U&'\0110\0111\00D0\00F0\0141\0142\00D8\00F8', 'DdDdLlOo') COLLATE "und-x-icu"), '\s+', ' ', 'g'))
$$;
REVOKE ALL ON FUNCTION institution.folded_name(text) FROM PUBLIC;

CREATE FUNCTION app.search_institution_users(p_name text, p_role text, p_state text, p_appointable boolean)
RETURNS TABLE (user_id uuid, given_name text, family_name text, roles text[], state text,
               same_name boolean, same_name_and_roles boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_words text[];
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
  IF p_name IS NULL OR length(p_name) > 100 OR p_name ~ '[\u0001-\u001F\u007F-\u009F]'
     OR length(replace(institution.folded_name(p_name), ' ', '')) < 2
     OR p_role NOT IN ('admin', 'network_engineer', 'teacher', 'student')
     OR p_state NOT IN ('active', 'pending', 'left')
     OR p_appointable IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_words := string_to_array(institution.folded_name(p_name), ' ');

  RETURN QUERY
  WITH fact AS (
    -- As in app.institution_users: every table is read once and nothing is joined.
    SELECT u.id AS user_id, 'account' AS kind, NULL::text AS given_name, NULL::text AS family_name
      FROM identity.user_account u WHERE u.institution_id = v_actor.institution_id
    UNION ALL
    SELECT n.user_id, 'name', n.given_name, n.family_name
      FROM identity.person_name n WHERE n.institution_id = v_actor.institution_id
    UNION ALL
    SELECT r.user_id,
           CASE WHEN institution.role_in_force(r) THEN r.role
                WHEN r.confirmed_at IS NOT NULL THEN 'ended'
                WHEN r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > pg_catalog.now()) THEN 'waiting'
           END, NULL, NULL
      FROM institution.institution_role r WHERE r.institution_id = v_actor.institution_id
    UNION ALL
    SELECT e.user_id, CASE WHEN e.revoked_at IS NULL THEN 'network_engineer' ELSE 'ended' END, NULL, NULL
      FROM identity.network_engineer_appointment e WHERE e.institution_id = v_actor.institution_id
    UNION ALL
    SELECT m.user_id, CASE WHEN m.member_to IS NULL THEN 'student' ELSE 'ended' END, NULL, NULL
      FROM institution.course_member m WHERE m.institution_id = v_actor.institution_id AND m.role = 'student'
    UNION ALL
    SELECT o.user_id, 'offboarded', NULL, NULL
      FROM institution.person_offboarding o WHERE o.institution_id = v_actor.institution_id
    UNION ALL
    SELECT x.user_id, 'app_admin', NULL, NULL
      FROM identity.app_admin x WHERE x.institution_id = v_actor.institution_id AND x.revoked_at IS NULL
  ), held AS (
    -- person_name has one row a person, so max() is that name.
    SELECT f.user_id AS id, max(f.given_name) AS given_name, max(f.family_name) AS family_name,
           array_remove(ARRAY[
             CASE WHEN bool_or(f.kind = 'admin') THEN 'admin' END,
             CASE WHEN bool_or(f.kind = 'network_engineer') THEN 'network_engineer' END,
             CASE WHEN bool_or(f.kind = 'teacher') THEN 'teacher' END,
             CASE WHEN bool_or(f.kind = 'student') THEN 'student' END
           ], NULL) AS roles,
           bool_or(f.kind = 'waiting') AS waiting, bool_or(f.kind IN ('ended', 'offboarded')) AS ended,
           bool_or(f.kind = 'offboarded') AS offboarded,
           bool_or(f.kind = 'app_admin') AS app_admin
      FROM fact f
     GROUP BY f.user_id
    HAVING bool_or(f.kind = 'account')
  ), person AS (
    SELECT h.id, h.given_name, h.family_name, h.roles, h.offboarded,
           CASE WHEN cardinality(h.roles) > 0 THEN 'active'
                WHEN h.waiting THEN 'pending'
                WHEN h.ended THEN 'left'
                ELSE 'pending' END AS state
      FROM held h
     WHERE cardinality(h.roles) > 0 OR NOT h.app_admin
  ), named AS MATERIALIZED (
    -- Materialized, so that a name is folded once and not once for each word.
    SELECT p.*, institution.folded_name(p.given_name || ' ' || p.family_name) AS folded
      FROM person p
     WHERE (p_role IS NULL OR p_role = ANY (p.roles)) AND (p_state IS NULL OR p.state = p_state)
  ), matching AS (
    SELECT n.* FROM named n
     WHERE n.folded IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM unnest(v_words) AS w (word) WHERE strpos(n.folded, w.word) = 0)
       -- Asked only about a person in the state left with a recorded departure; nobody else can have left.
       AND NOT (p_appointable AND (n.id = v_actor.user_id
                OR (n.state = 'left' AND n.offboarded AND institution.has_left(v_actor.institution_id, n.id))))
  )
  SELECT m.id, m.given_name, m.family_name, m.roles, m.state,
         count(*) OVER (PARTITION BY m.folded) > 1,
         count(*) OVER (PARTITION BY m.folded, m.roles) > 1
    FROM matching m
   ORDER BY m.family_name COLLATE "hr-x-icu", m.given_name COLLATE "hr-x-icu", m.id
   LIMIT 101;
END
$$;

REVOKE ALL ON FUNCTION app.search_institution_users(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_institution_users(text, text, text, boolean) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.search_institution_users(text, text, text, boolean);
DROP FUNCTION institution.folded_name(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
