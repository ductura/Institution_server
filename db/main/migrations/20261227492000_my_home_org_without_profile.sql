-- migrate:up
-- FAK-5-SRV, after the review (Ductus#2077 c.8030760157, points 2 and 3): the home organisation
-- names a faculty only where the institution has set no Lekta profile. With one set, a caller who
-- may not read it, or a profile without a package in the server's catalogue, would otherwise get
-- the faculty of the domain, which the administrator's choice may contradict.
--
--   app.my_home_org()   the domain; null when a profile is set, for an institution without a
--                       domain, and without a session
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.my_home_org() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT i.aai_home_org
    FROM app.current_actor() a
    JOIN identity.institution i ON i.id = a.institution_id
   WHERE NOT EXISTS (
     SELECT 1 FROM settings.value v
      WHERE v.level = 'institution' AND v.institution_id = i.id AND v.key = 'lekta.profile'
        AND v.value <> 'null'::jsonb
   )
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.my_home_org() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT i.aai_home_org
    FROM app.current_actor() a
    JOIN identity.institution i ON i.id = a.institution_id
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
