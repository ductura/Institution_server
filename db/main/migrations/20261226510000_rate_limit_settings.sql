-- ARH-S5g (Ductus#2077 c.7929043084): the request limits stored at the
-- network_security level, for the server process itself. The rate limiter runs
-- before any session is known, so the read has no session; ductus_app has no
-- right on settings.value, and settings.read_values gives this level to a
-- signed-in administrator alone. This function is the one read of the seven
-- network.rate_limit_* keys.
--
--   settings.rate_limits()  (key, value) of each stored global row
--                   (institution, user and course NULL) of the seven keys
--                   that has a value; no row otherwise. The value comes as
--                   stored: the server ignores one below the catalogue's
--                   minimum or above 100000 and keeps its own limit
--                   (server/http/rate-limit). The bound, the time of the
--                   write and every other key stay out.
--
-- The rows name no person, institution or course. STABLE, one statement, no
-- lock, no parameter. Only ductus_app executes it.
--
-- Values of the seven keys saved before this migration had no effect. They are
-- removed, with a row each in settings.change, and the application
-- administrator saves new ones. The down section does not restore them.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION settings.rate_limits()
RETURNS TABLE (key text, value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT v.key, v.value
    FROM settings.value v
   WHERE v.level = 'network_security'
     AND v.institution_id IS NULL AND v.user_id IS NULL AND v.course_id IS NULL
     AND v.value IS NOT NULL
     AND v.key IN ('network.rate_limit_login_per_ip',
                   'network.rate_limit_enroll_per_ip', 'network.rate_limit_enroll_per_account',
                   'network.rate_limit_save_per_ip', 'network.rate_limit_save_per_account',
                   'network.rate_limit_default_per_ip', 'network.rate_limit_default_per_account')
$$;

REVOKE ALL ON FUNCTION settings.rate_limits() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION settings.rate_limits() TO ductus_app;

-- The whole row goes, its bound included. No person made the change, so
-- changed_by and its institution are the nil UUID. The locks are those of
-- settings.set_value, so each removal waits for a save already running.
DO $$
DECLARE
  k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['network.rate_limit_login_per_ip',
                   'network.rate_limit_enroll_per_ip', 'network.rate_limit_enroll_per_account',
                   'network.rate_limit_save_per_ip', 'network.rate_limit_save_per_account',
                   'network.rate_limit_default_per_ip', 'network.rate_limit_default_per_account'] LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('settings.value:' || k, 0));
    WITH removed AS (
      DELETE FROM settings.value v
       WHERE v.level = 'network_security' AND v.key = k
         AND v.institution_id IS NULL AND v.user_id IS NULL AND v.course_id IS NULL
      RETURNING v.level, v.key, v.value, v.bound
    )
    INSERT INTO settings.change (level, key, old_value, old_bound, cause, changed_by, changed_by_institution)
    SELECT r.level, r.key, r.value, r.bound, 'set',
           '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000'
      FROM removed r;
  END LOOP;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION settings.rate_limits();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;
