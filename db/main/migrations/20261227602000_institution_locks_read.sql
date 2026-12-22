-- migrate:up
-- ARH-E5: a person sees that the institution locked one of the person's settings.
--
-- An institution may lock a personal key on the catalogue's default
-- (POST-SRV-USTANOVA-ZADANO, server/domain/settings/catalogue.ts checkPresetOf). settings.set_value
-- then removes the personal rows that break the lock and refuses new ones (ZD409), but
-- settings.personal.get always answered bound null, so an application learned of the lock only
-- from a refused write.
--
-- settings.read_institution_locks() gives the names of the keys the caller's own institution holds
-- under a lock, and nothing else: no value, no person, no time. It takes no parameter. The names
-- include keys of the institution alone; the server shows only the personal keys of the catalogue
-- (personalSettingsOf) and never sends the others.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION settings.read_institution_locks()
RETURNS SETOF text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
    SELECT v.key::text FROM settings.value v
     WHERE v.level = 'institution' AND v.institution_id = v_actor.institution_id
       AND v.bound = '{"locked": true}'::jsonb
     ORDER BY 1;
END
$$;
REVOKE ALL ON FUNCTION settings.read_institution_locks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION settings.read_institution_locks() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION settings.read_institution_locks();
SET LOCAL ROLE ductus_migrator;
