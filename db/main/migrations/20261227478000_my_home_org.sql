-- migrate:up
-- FAK-5-SRV: the AAI@EduHr home organisation of the session's institution, from which the server
-- finds the faculty in its directory (server/domain/faculty-directory) when no administrator has
-- set a Lekta profile. Unlike settings.read_institution_values it answers every live session,
-- whatever the role: it says only what the person's own login has already said.
--
--   app.my_home_org()   the domain; null for an institution without one, and without a session
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_home_org() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT i.aai_home_org
    FROM app.current_actor() a
    JOIN identity.institution i ON i.id = a.institution_id
$$;

REVOKE ALL ON FUNCTION app.my_home_org() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_home_org() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_home_org();
