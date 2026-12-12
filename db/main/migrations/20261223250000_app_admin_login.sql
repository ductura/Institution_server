-- migrate:up
-- APP-ADMIN-PRIJAVA (Ductus#2071; Daniel 10. 12. 2026.: an administrator of
-- the whole application for himself; 12. 12.: choose the login, explain it,
-- no new secrets and no external services). D-297 left open how the
-- application administrator signs in (plan question 8) and whether that
-- person is a user of an institution (D-16); this step decides both, the
-- same way as identity.platform_operator (20261221460000, DAN-1092-1):
--
--   The application administrator is an existing account of an institution
--   that signs in through AAI@EduHr, exactly like every other user (D-09,
--   D-16), with the same session and cookie. No second login, no password,
--   no new key or secret, no external service. What makes the account an
--   application administrator is a row in identity.app_admin naming it,
--   written only by the owner of the platform outside the application, as
--   a superuser (owner action V-7); the three layers of 20261116120000 stay.
--
--   identity.app_admin  gains user_id and institution_id, the account the
--       row names. No foreign key to identity.user_account (a key check
--       would lock the account FOR KEY SHARE, a write right the owner gave
--       up, so deleting any account would fail); the refusal trigger checks
--       the account on each write instead. A row in force (revoked_at null)
--       must name an account that exists; a row written before this step
--       names none and matches no session, and may still be revoked. At most
--       one row in force per account.
--   identity.app_admin_actor()  the time the caller's row in force was
--       made, or null: no session, no row, a revoked row, or a row of
--       another account. The one place that decides "is the caller an
--       application administrator"; private to its owner.
--   app.my_app_admin()  the caller's own check, for the route GET
--       /api/v1/app-admin: ZD401 without a session, ZD403 for any account
--       that is not an application administrator.
--   settings.set_value, settings.read_values  rights of permissions table
--       v2 (server/roles/permissions.ts): change_system_settings all and
--       change_network_security_settings all. The system level had no writer
--       until now (ELSE false); the application administrator writes and
--       reads it. network_security keeps the institution administrator as
--       writer and the network engineer as reader, and adds the application
--       administrator to both. Apart from those branches the definitions are
--       those of 20261222080000: same signatures, owner (ductus_identity),
--       SECURITY DEFINER, volatility, search_path and grants (CREATE OR
--       REPLACE keeps the grants).
--
-- No content of a work is reached (C-23, D-297): the role opens settings
-- only. Every other right of the application administrator in table v2
-- (courses of every institution, logs, metrics, IP rules, backup, legal
-- texts) is not built here; db/main/tests/135-account-kinds-matrix.sql says
-- so row by row.

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The table is written only by a superuser outside the application and holds
-- a handful of rows at most, so the scan and the lock below are short.
ALTER TABLE identity.app_admin
  ADD COLUMN user_id uuid,
  ADD COLUMN institution_id uuid,
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT app_admin_account_pair CHECK ((user_id IS NULL) = (institution_id IS NULL));
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX app_admin_active_account
  ON identity.app_admin (user_id, institution_id) WHERE revoked_at IS NULL AND user_id IS NOT NULL;

-- SECURITY INVOKER, so current_user is the role that writes, not the owner.
CREATE OR REPLACE FUNCTION identity.refuse_app_admin_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RAISE EXCEPTION 'app_admin is written only outside the application' USING ERRCODE = 'ZD409';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RETURN NULL;
  END IF;
  -- APP-ADMIN-PRIJAVA: a row in force names an account that exists.
  IF NEW.revoked_at IS NULL AND (NEW.user_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM identity.user_account u WHERE u.id = NEW.user_id AND u.institution_id = NEW.institution_id)) THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION identity.app_admin_actor() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT x.created_at
    FROM app.current_actor() a
    JOIN identity.app_admin x ON x.user_id = a.user_id AND x.institution_id = a.institution_id
   WHERE x.revoked_at IS NULL AND x.created_at <= pg_catalog.now()
$$;

CREATE FUNCTION app.my_app_admin()
RETURNS TABLE (since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (SELECT a.user_id FROM app.current_actor() a) IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  since := identity.app_admin_actor();
  IF since IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION identity.app_admin_actor(), app.my_app_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_app_admin() TO ductus_app;

CREATE OR REPLACE FUNCTION settings.set_value(
  p_level text, p_course uuid, p_key text, p_value jsonb, p_bound jsonb DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_actor_institution uuid;
  v_institution uuid;
  v_allowed boolean;
  v_old settings.value;
  v_low settings.value;
  v_change bigint;
BEGIN
  -- The advisory lock below orders writes of a key only if every statement
  -- takes a fresh snapshot; under REPEATABLE READ a bound and a lower write
  -- could miss each other.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_actor_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  IF p_level IS NULL OR p_level NOT IN ('personal', 'course', 'institution', 'system', 'network_security')
     OR (p_level = 'course') <> (p_course IS NOT NULL)
     OR (p_level = 'network_security' AND p_key NOT LIKE 'network.%')
     OR p_key IS NULL OR length(p_key) > 64 OR p_key !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'
     OR octet_length(p_value::text) > 8192
     OR (p_bound IS NOT NULL AND (p_level NOT IN ('institution', 'system', 'network_security')
                                  OR NOT settings.is_bound(p_bound)))
     OR NOT (coalesce(p_bound ? 'locked', false) OR settings.fits(p_value, p_bound)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    -- OP-PRAVA-POSTAVKE: the institution administrator, no longer the network engineer;
    -- APP-ADMIN-PRIJAVA: and the application administrator (D-297, table v2).
    WHEN 'network_security' THEN institution.actor_has_role('admin') OR identity.app_admin_actor() IS NOT NULL
    -- APP-ADMIN-PRIJAVA: the system level has a writer, the application administrator.
    WHEN 'system' THEN identity.app_admin_actor() IS NOT NULL
    ELSE false
  END;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  v_institution := CASE WHEN p_level IN ('personal', 'course', 'institution') THEN v_actor_institution END;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('settings.value:' || p_key, 0));

  -- Removing is always allowed; setting must stay inside every higher bound.
  IF (p_value IS NOT NULL OR p_bound IS NOT NULL) AND EXISTS (
    SELECT 1 FROM settings.value h
     WHERE h.key = p_key AND h.bound IS NOT NULL
       AND ((h.level IN ('system', 'network_security') AND p_level IN ('personal', 'course', 'institution'))
            OR (h.level = 'institution' AND p_level IN ('personal', 'course') AND h.institution_id = v_institution))
       AND NOT (settings.fits(p_value, h.bound) AND settings.bound_within(p_bound, h.bound))) THEN
    RAISE EXCEPTION 'crosses a higher bound' USING ERRCODE = 'ZD409';
  END IF;

  SELECT * INTO v_old FROM settings.value v
   WHERE v.level = p_level AND v.key = p_key
     AND v.user_id IS NOT DISTINCT FROM CASE WHEN p_level = 'personal' THEN v_user END
     AND v.course_id IS NOT DISTINCT FROM p_course
     AND v.institution_id IS NOT DISTINCT FROM v_institution
     FOR UPDATE;
  IF v_old.value IS NOT DISTINCT FROM p_value AND v_old.bound IS NOT DISTINCT FROM p_bound THEN
    RETURN NULL;
  END IF;

  IF p_value IS NULL AND p_bound IS NULL THEN
    DELETE FROM settings.value v WHERE v.id = v_old.id;
  ELSIF v_old.id IS NULL THEN
    INSERT INTO settings.value (level, institution_id, user_id, course_id, key, value, bound)
    VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key, p_value, p_bound);
  ELSE
    UPDATE settings.value v SET value = p_value, bound = p_bound, updated_at = pg_catalog.statement_timestamp()
     WHERE v.id = v_old.id;
  END IF;
  INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, new_value,
                               old_bound, new_bound, cause, changed_by, changed_by_institution)
  VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key,
          v_old.value, p_value, v_old.bound, p_bound, 'set', v_user, v_actor_institution)
  RETURNING id INTO v_change;

  -- A new or narrower bound deletes the lower rows in its scope that break it.
  IF p_bound IS NOT NULL THEN
    FOR v_low IN
      DELETE FROM settings.value l
       WHERE l.key = p_key
         AND ((p_level IN ('system', 'network_security') AND l.level IN ('personal', 'course', 'institution'))
              OR (p_level = 'institution' AND l.level IN ('personal', 'course') AND l.institution_id = v_institution))
         AND NOT (settings.fits(l.value, p_bound) AND settings.bound_within(l.bound, p_bound))
      RETURNING l.*
    LOOP
      INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, old_bound,
                                   cause, changed_by, changed_by_institution)
      VALUES (v_low.level, v_low.institution_id, v_low.user_id, v_low.course_id, v_low.key, v_low.value,
              v_low.bound, 'bound', v_user, v_actor_institution);
    END LOOP;
  END IF;
  RETURN v_change;
END
$$;

CREATE OR REPLACE FUNCTION settings.read_values(p_level text, p_course uuid)
RETURNS TABLE (key text, value jsonb, bound jsonb, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_actor_institution uuid;
  v_allowed boolean;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_actor_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  IF p_level IS NULL OR p_level NOT IN ('personal', 'course', 'institution', 'system', 'network_security')
     OR (p_level = 'course') <> (p_course IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The writer rule of settings.set_value, and the network engineer's read.
  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    -- OP-PRAVA-POSTAVKE: the writer (the institution administrator) and, to
    -- read only, a network engineer with an open appointment that has started.
    WHEN 'network_security' THEN institution.actor_has_role('admin') OR EXISTS (
      SELECT 1 FROM identity.network_engineer_appointment n
       WHERE n.user_id = v_user AND n.institution_id = v_actor_institution AND n.revoked_at IS NULL
         AND n.appointed_at <= pg_catalog.now())
      -- APP-ADMIN-PRIJAVA: the application administrator reads where it writes.
      OR identity.app_admin_actor() IS NOT NULL
    WHEN 'system' THEN identity.app_admin_actor() IS NOT NULL
    ELSE false
  END;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
  SELECT v.key, v.value, v.bound, v.updated_at
    FROM settings.value v
   WHERE v.level = p_level
     AND CASE p_level
       WHEN 'personal' THEN v.user_id = v_user AND v.institution_id = v_actor_institution
       WHEN 'course' THEN v.course_id = p_course
       WHEN 'institution' THEN v.institution_id = v_actor_institution
       ELSE v.institution_id IS NULL AND v.user_id IS NULL AND v.course_id IS NULL
     END
   ORDER BY v.key;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app, settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The definitions of 20261222080000 (set_value, read_values) and
-- 20261116120000 (the refusal trigger) again.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app, settings TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION settings.set_value(
  p_level text, p_course uuid, p_key text, p_value jsonb, p_bound jsonb DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_actor_institution uuid;
  v_institution uuid;
  v_allowed boolean;
  v_old settings.value;
  v_low settings.value;
  v_change bigint;
BEGIN
  -- The advisory lock below orders writes of a key only if every statement
  -- takes a fresh snapshot; under REPEATABLE READ a bound and a lower write
  -- could miss each other.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_actor_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  IF p_level IS NULL OR p_level NOT IN ('personal', 'course', 'institution', 'system', 'network_security')
     OR (p_level = 'course') <> (p_course IS NOT NULL)
     OR (p_level = 'network_security' AND p_key NOT LIKE 'network.%')
     OR p_key IS NULL OR length(p_key) > 64 OR p_key !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'
     OR octet_length(p_value::text) > 8192
     OR (p_bound IS NOT NULL AND (p_level NOT IN ('institution', 'system', 'network_security')
                                  OR NOT settings.is_bound(p_bound)))
     OR NOT (coalesce(p_bound ? 'locked', false) OR settings.fits(p_value, p_bound)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    -- OP-PRAVA-POSTAVKE: the institution administrator, no longer the network engineer.
    WHEN 'network_security' THEN institution.actor_has_role('admin')
    ELSE false
  END;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;
  v_institution := CASE WHEN p_level IN ('personal', 'course', 'institution') THEN v_actor_institution END;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('settings.value:' || p_key, 0));

  -- Removing is always allowed; setting must stay inside every higher bound.
  IF (p_value IS NOT NULL OR p_bound IS NOT NULL) AND EXISTS (
    SELECT 1 FROM settings.value h
     WHERE h.key = p_key AND h.bound IS NOT NULL
       AND ((h.level IN ('system', 'network_security') AND p_level IN ('personal', 'course', 'institution'))
            OR (h.level = 'institution' AND p_level IN ('personal', 'course') AND h.institution_id = v_institution))
       AND NOT (settings.fits(p_value, h.bound) AND settings.bound_within(p_bound, h.bound))) THEN
    RAISE EXCEPTION 'crosses a higher bound' USING ERRCODE = 'ZD409';
  END IF;

  SELECT * INTO v_old FROM settings.value v
   WHERE v.level = p_level AND v.key = p_key
     AND v.user_id IS NOT DISTINCT FROM CASE WHEN p_level = 'personal' THEN v_user END
     AND v.course_id IS NOT DISTINCT FROM p_course
     AND v.institution_id IS NOT DISTINCT FROM v_institution
     FOR UPDATE;
  IF v_old.value IS NOT DISTINCT FROM p_value AND v_old.bound IS NOT DISTINCT FROM p_bound THEN
    RETURN NULL;
  END IF;

  IF p_value IS NULL AND p_bound IS NULL THEN
    DELETE FROM settings.value v WHERE v.id = v_old.id;
  ELSIF v_old.id IS NULL THEN
    INSERT INTO settings.value (level, institution_id, user_id, course_id, key, value, bound)
    VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key, p_value, p_bound);
  ELSE
    UPDATE settings.value v SET value = p_value, bound = p_bound, updated_at = pg_catalog.statement_timestamp()
     WHERE v.id = v_old.id;
  END IF;
  INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, new_value,
                               old_bound, new_bound, cause, changed_by, changed_by_institution)
  VALUES (p_level, v_institution, CASE WHEN p_level = 'personal' THEN v_user END, p_course, p_key,
          v_old.value, p_value, v_old.bound, p_bound, 'set', v_user, v_actor_institution)
  RETURNING id INTO v_change;

  -- A new or narrower bound deletes the lower rows in its scope that break it.
  IF p_bound IS NOT NULL THEN
    FOR v_low IN
      DELETE FROM settings.value l
       WHERE l.key = p_key
         AND ((p_level IN ('system', 'network_security') AND l.level IN ('personal', 'course', 'institution'))
              OR (p_level = 'institution' AND l.level IN ('personal', 'course') AND l.institution_id = v_institution))
         AND NOT (settings.fits(l.value, p_bound) AND settings.bound_within(l.bound, p_bound))
      RETURNING l.*
    LOOP
      INSERT INTO settings.change (level, institution_id, user_id, course_id, key, old_value, old_bound,
                                   cause, changed_by, changed_by_institution)
      VALUES (v_low.level, v_low.institution_id, v_low.user_id, v_low.course_id, v_low.key, v_low.value,
              v_low.bound, 'bound', v_user, v_actor_institution);
    END LOOP;
  END IF;
  RETURN v_change;
END
$$;

CREATE OR REPLACE FUNCTION settings.read_values(p_level text, p_course uuid)
RETURNS TABLE (key text, value jsonb, bound jsonb, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_actor_institution uuid;
  v_allowed boolean;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_actor_institution FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;

  IF p_level IS NULL OR p_level NOT IN ('personal', 'course', 'institution', 'system', 'network_security')
     OR (p_level = 'course') <> (p_course IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- The writer rule of settings.set_value, and the network engineer's read.
  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    -- OP-PRAVA-POSTAVKE: the writer (the institution administrator) and, to
    -- read only, a network engineer with an open appointment that has started.
    WHEN 'network_security' THEN institution.actor_has_role('admin') OR EXISTS (
      SELECT 1 FROM identity.network_engineer_appointment n
       WHERE n.user_id = v_user AND n.institution_id = v_actor_institution AND n.revoked_at IS NULL
         AND n.appointed_at <= pg_catalog.now())
    ELSE false
  END;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
  SELECT v.key, v.value, v.bound, v.updated_at
    FROM settings.value v
   WHERE v.level = p_level
     AND CASE p_level
       WHEN 'personal' THEN v.user_id = v_user AND v.institution_id = v_actor_institution
       WHEN 'course' THEN v.course_id = p_course
       WHEN 'institution' THEN v.institution_id = v_actor_institution
       ELSE v.institution_id IS NULL AND v.user_id IS NULL AND v.course_id IS NULL
     END
   ORDER BY v.key;
END
$$;

DROP FUNCTION app.my_app_admin();
DROP FUNCTION identity.app_admin_actor();

CREATE OR REPLACE FUNCTION identity.refuse_app_admin_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user), false) THEN
    RAISE EXCEPTION 'app_admin is written only outside the application' USING ERRCODE = 'ZD409';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;

DROP INDEX identity.app_admin_active_account;
ALTER TABLE identity.app_admin
  DROP CONSTRAINT app_admin_account_pair,
  DROP COLUMN institution_id,
  DROP COLUMN user_id;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app, settings FROM ductus_identity;
