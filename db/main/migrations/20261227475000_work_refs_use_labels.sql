-- migrate:up
-- Turns the opaque references on (S8c, 20261227420000). Every route that names a work, a student or a
-- submission to a teacher reads and writes them through the resolvers, so from here on a teacher gets
-- labels while names are hidden. Assignments without anonymous grading answer as before.
--
-- Replaces the body of one function, work_refs_use_labels(), whose only earlier version is the one in
-- 20261227420000. It must stay the last migration of the row: a route that does not resolve references
-- yet would answer not found to a label.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT true $$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT false $$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
