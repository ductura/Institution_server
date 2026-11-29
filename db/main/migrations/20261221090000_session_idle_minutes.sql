-- MAIN-FIX-ISTEK (Ductus#2063 c.7256306678, proposal 1 of c.7256269258):
-- the idle limit of a session for every signed-in caller. The web process
-- applies network.session_idle_minutes to each session (server/identity,
-- createIdleTracker), but the value lives only at the network_security level
-- (institution, user and course NULL), which settings.read_values gives to a
-- network engineer alone, and ductus_app has no right on settings.value. This
-- function is the one read of that one key for any live session.
--
--   settings.session_idle_minutes()  ZD401 without a live session
--                   (app.current_actor() refuses a closed, expired or idle
--                   one). Otherwise the stored value when it is a JSON
--                   integer that fits an integer, else NULL (no row, a
--                   string, a fraction, a number too large). The bound, the
--                   time of the write and every other key stay out. The
--                   range 15 to 120 is the server's (idleLimitMinutes): a
--                   value outside it gives the default of 30 there.
--
-- STABLE, one statement, no lock. Only ductus_app executes it.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION settings.session_idle_minutes()
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_value jsonb;
  v_number numeric;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  SELECT v.value INTO v_value
    FROM settings.value v
   WHERE v.level = 'network_security' AND v.key = 'network.session_idle_minutes'
     AND v.institution_id IS NULL AND v.user_id IS NULL AND v.course_id IS NULL;
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'number' THEN
    RETURN NULL;
  END IF;
  v_number := v_value::numeric;
  IF v_number <> pg_catalog.trunc(v_number) OR v_number < -2147483648 OR v_number > 2147483647 THEN
    RETURN NULL;
  END IF;
  RETURN v_number::integer;
END
$$;

REVOKE ALL ON FUNCTION settings.session_idle_minutes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION settings.session_idle_minutes() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION settings.session_idle_minutes();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;
