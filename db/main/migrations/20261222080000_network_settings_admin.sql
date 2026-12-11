-- OP-PRAVA-POSTAVKE (Design Studio 11. 12. 2026., plan ductura/.github#176
-- docs/plan/OPERATER-EKRANI.md "Odluka o ovlastima", confirmed by the owner
-- to the orchestrator, Ductus#2064 c.7605638760): the network engineer
-- (operator) only reads the network and security settings; the institution
-- administrator reads and writes them. Least privilege and separation of
-- duties: whoever watches the system does not change it.
--
-- settings.set_value: the network_security level is written by a confirmed
-- administrator (institution.actor_has_role('admin'), the writer of the
-- institution level), no longer by a network engineer. settings.read_values:
-- network_security is read by that administrator and, as before, by a network
-- engineer with an open appointment that has started; every other level keeps
-- reading exactly where it writes. The level stays application-wide (its rows
-- have no institution, user or course), as it was for the network engineer,
-- whose appointment is also of one institution.
--
-- Apart from that one branch the definitions are those of 20261221020000
-- (set_value) and 20261117120000 (read_values): same signatures, owner
-- (ductus_identity), SECURITY DEFINER, volatility, search_path and grants
-- (CREATE OR REPLACE keeps the grants).
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA settings TO ductus_identity;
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


RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The definitions of 20261221020000 (set_value) and 20261117120000
-- (read_values) again: the network engineer writes and reads network_security.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA settings TO ductus_identity;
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
    WHEN 'network_security' THEN EXISTS (
      SELECT 1 FROM identity.network_engineer_appointment n
       WHERE n.user_id = v_user AND n.institution_id = v_actor_institution AND n.revoked_at IS NULL
         AND n.appointed_at <= pg_catalog.now())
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

  -- The writer rule of settings.set_value, unchanged.
  v_allowed := CASE p_level
    WHEN 'personal' THEN true
    WHEN 'course' THEN institution.actor_course_role(p_course) IS NOT DISTINCT FROM 'teacher'
      OR (institution.actor_has_role('admin')
          AND EXISTS (SELECT 1 FROM institution.course c
                      WHERE c.id = p_course AND c.institution_id = v_actor_institution))
    WHEN 'institution' THEN institution.actor_has_role('admin')
    WHEN 'network_security' THEN EXISTS (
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


RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA settings FROM ductus_identity;
