-- migrate:up
-- LM-POPRAVI-SRV (Daniel 19. 12. 2026.): the per-faculty setting "Lekta's
-- repair in the editor". Only the application administrator turns it on or
-- off for a faculty, once the faculty has confirmed it; the institution
-- administrator of that faculty sees it but never changes it. Off by
-- default. Nothing counts or bills a repair: the setting is one switch.
--
--   institution.lekta_editor_repair      one row per faculty that was ever
--                                        switched: on or off and when it was
--                                        last changed; no row means off
--   institution.set_lekta_editor_repair  the application administrator turns
--                                        it on or off for one faculty
--   institution.lekta_editor_repairs()   the application administrator reads
--                                        every faculty with its setting
--   institution.my_lekta_editor_repair() any signed-in account reads the
--                                        setting of its own faculty (the
--                                        editor asks whether to offer the
--                                        repair; the institution
--                                        administrator sees it)
--
-- Not a value of settings.value: the institution level there is written by
-- the institution administrator (20261116130000), and this setting must not
-- be. The row keeps no account: who changed it is the application
-- administrator, one of a handful named outside the application
-- (20261223250000).
--
-- The account comes from the session, never from a parameter. Errors carry no
-- input: ZD401 no session, ZD403 not the application administrator (list,
-- change), ZD422 invalid input (a missing switch, or a slug of no faculty that
-- is set up).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.lekta_editor_repair (
  institution_id uuid PRIMARY KEY REFERENCES identity.institution (id),
  enabled boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE institution.lekta_editor_repair ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lekta_editor_repair FORCE ROW LEVEL SECURITY;
CREATE POLICY lekta_editor_repair_owner ON institution.lekta_editor_repair TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.lekta_editor_repair FROM PUBLIC, ductus_app;

-- Same switch again changes nothing, not even the time of the last change.
-- The faculty is named by its slug, the name the application administrator
-- sees in the list: it is the object of the change, never the caller's scope
-- (the caller's own institution plays no part; 033 U1).
CREATE FUNCTION institution.set_lekta_editor_repair(p_slug text, p_enabled boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_faculty uuid;
BEGIN
  PERFORM institution.require_actor();
  IF identity.app_admin_actor() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT i.id INTO v_faculty
    FROM identity.institution i
    JOIN institution.institution_settings s ON s.institution_id = i.id
   WHERE i.slug = p_slug;
  IF p_enabled IS NULL OR v_faculty IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.lekta_editor_repair AS r (institution_id, enabled)
  VALUES (v_faculty, p_enabled)
  ON CONFLICT (institution_id) DO UPDATE SET enabled = EXCLUDED.enabled, changed_at = pg_catalog.now()
   WHERE r.enabled IS DISTINCT FROM EXCLUDED.enabled;
END
$$;

-- Every faculty that is set up, by its name; a faculty never switched is off
-- with no time of change.
CREATE FUNCTION institution.lekta_editor_repairs()
RETURNS TABLE (slug text, display_name text, enabled boolean, changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  IF identity.app_admin_actor() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT i.slug, s.display_name, coalesce(r.enabled, false), r.changed_at
      FROM institution.institution_settings s
      JOIN identity.institution i ON i.id = s.institution_id
      LEFT JOIN institution.lekta_editor_repair r ON r.institution_id = s.institution_id
     ORDER BY pg_catalog.lower(s.display_name), i.slug
     LIMIT 1000;
END
$$;

CREATE FUNCTION institution.my_lekta_editor_repair()
RETURNS TABLE (enabled boolean, changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  RETURN QUERY
    SELECT coalesce(r.enabled, false), r.changed_at
      FROM (SELECT 1) one
      LEFT JOIN institution.lekta_editor_repair r ON r.institution_id = actor.institution_id;
END
$$;

REVOKE ALL ON FUNCTION institution.set_lekta_editor_repair(text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lekta_editor_repairs() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.my_lekta_editor_repair() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_lekta_editor_repair(text, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.lekta_editor_repairs() TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.my_lekta_editor_repair() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.my_lekta_editor_repair();
DROP FUNCTION institution.lekta_editor_repairs();
DROP FUNCTION institution.set_lekta_editor_repair(text, boolean);
DROP TABLE institution.lekta_editor_repair;
