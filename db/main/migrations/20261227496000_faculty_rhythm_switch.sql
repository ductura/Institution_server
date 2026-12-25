-- RITAM-ROK-SRV, part B1 (Ductus#2077, owner decision D-338 of 24. 12. 2026.): a faculty may switch
-- the recording of the rhythm of typing off. An administrator sets it per faculty (unit,
-- "sastavnica") of the institution.
--
--   institution.input_rhythm_unit_setting   one row per unit; unit_id NULL holds for the courses the
--                                           university runs itself and for those whose faculty is not
--                                           known, and for a mentorship at a university of several
--   audit.input_rhythm_unit_event           who switched it and when; never changed or deleted
--   institution.admin_rhythm_units()        the units of the caller's institution with their switch
--   institution.admin_switch_rhythm_unit    switches one. ZD422 not a unit of this institution, or
--                                           NULL where the institution is one faculty
--   app.input_rhythm_record                 takes a lock that switching waits for: once a switch-off
--                                           is confirmed, no burst enters, also one already on its way
--
-- Off holds above the switch of the course and of the assignment (source 'faculty'): nothing is
-- recorded and nothing is read, for the student and the teacher alike. On changes nothing below it:
-- the course and the assignment decide as before (20261214120000), so a teacher can still switch it
-- off. No burst is deleted; those recorded before are read again once the faculty switches it on.
-- The state says when, and not which administrator.
--
-- Both: ZD401 without a session, ZD403 for anyone who is not a confirmed administrator. No route
-- calls them yet (part B2), so until then the answer never has the source 'faculty'.
-- app.institution_exit_sources() gains the two tables.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.input_rhythm_unit_setting (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  unit_id text REFERENCES institution.faculty_unit (id),
  enabled boolean NOT NULL,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (institution_id, unit_id),
  FOREIGN KEY (changed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX input_rhythm_unit_setting_by_idx ON institution.input_rhythm_unit_setting (changed_by, institution_id);
ALTER TABLE institution.input_rhythm_unit_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.input_rhythm_unit_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY input_rhythm_unit_setting_owner ON institution.input_rhythm_unit_setting
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.input_rhythm_unit_setting FROM PUBLIC, ductus_app;

CREATE TABLE audit.input_rhythm_unit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  unit_id text REFERENCES institution.faculty_unit (id),
  enabled boolean NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX input_rhythm_unit_event_institution_idx ON audit.input_rhythm_unit_event (institution_id, occurred_at);
CREATE INDEX input_rhythm_unit_event_actor_idx ON audit.input_rhythm_unit_event (actor_id, institution_id);
CREATE TRIGGER input_rhythm_unit_event_append_only BEFORE UPDATE OR DELETE ON audit.input_rhythm_unit_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER input_rhythm_unit_event_no_truncate BEFORE TRUNCATE ON audit.input_rhythm_unit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.input_rhythm_unit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.input_rhythm_unit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY input_rhythm_unit_event_owner ON audit.input_rhythm_unit_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.input_rhythm_unit_event FROM PUBLIC, ductus_app;

-- When the faculty that runs the course switched the recording off; no row while it holds on. NULL,
-- a mentorship, belongs to the institution's one faculty, or to none of several.
CREATE FUNCTION institution.rhythm_off_by_unit(p_course_id uuid) RETURNS TABLE (changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.changed_at
    FROM app.current_actor() a
    JOIN institution.input_rhythm_unit_setting s ON s.institution_id = a.institution_id AND NOT s.enabled
   WHERE s.unit_id IS NOT DISTINCT FROM CASE
     WHEN p_course_id IS NOT NULL THEN (
       SELECT c.unit_id FROM institution.course c WHERE c.id = p_course_id AND c.institution_id = a.institution_id)
     ELSE (
       SELECT u.id FROM identity.institution i
         JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
        WHERE i.id = a.institution_id)
     END
$$;

-- 20261214120000 with the faculty above both switches.
CREATE OR REPLACE FUNCTION app.input_rhythm_setting_view(p_assignment_id uuid)
RETURNS TABLE (enabled boolean, source text, changed_by_role text, changed_by_name text, changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH level AS (
    SELECT false AS enabled, 'faculty'::text AS source, NULL::uuid AS changed_by, NULL::text AS changed_by_role,
           f.changed_at, 0 AS rank
      FROM app.current_actor() a
      JOIN institution.assignment x ON x.id = p_assignment_id AND x.institution_id = a.institution_id
      CROSS JOIN LATERAL institution.rhythm_off_by_unit(x.course_id) f
    UNION ALL
    SELECT r.enabled, 'assignment', r.changed_by, r.changed_by_role, r.changed_at, 1
      FROM app.input_rhythm_assignment_row(p_assignment_id) r
    UNION ALL
    SELECT c.enabled, 'course', c.changed_by, 'teacher', c.changed_at, 2
      FROM app.current_actor() a
      JOIN institution.assignment x ON x.id = p_assignment_id AND x.institution_id = a.institution_id
      CROSS JOIN LATERAL app.input_rhythm_course_row(x.course_id) c
    UNION ALL
    SELECT true, 'default', NULL, NULL, NULL, 3
  )
  SELECT l.enabled, l.source, l.changed_by_role,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, l.changed_at
    FROM (SELECT * FROM level ORDER BY rank LIMIT 1) l
    LEFT JOIN app.current_actor() a ON true
    LEFT JOIN identity.person_name n ON n.user_id = l.changed_by AND n.institution_id = a.institution_id
$$;

CREATE OR REPLACE FUNCTION app.input_rhythm_course_view(p_course_id uuid)
RETURNS TABLE (enabled boolean, source text, changed_by_role text, changed_by_name text, changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH level AS (
    SELECT false AS enabled, 'faculty'::text AS source, NULL::uuid AS changed_by, NULL::text AS changed_by_role,
           f.changed_at, 0 AS rank
      FROM institution.rhythm_off_by_unit(p_course_id) f
    UNION ALL
    SELECT r.enabled, 'course', r.changed_by, 'teacher', r.changed_at, 1 FROM app.input_rhythm_course_row(p_course_id) r
    UNION ALL
    SELECT true, 'default', NULL, NULL, NULL, 2
  )
  SELECT l.enabled, l.source, l.changed_by_role,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, l.changed_at
    FROM (SELECT * FROM level ORDER BY rank LIMIT 1) l
    JOIN app.current_actor() a ON true
    LEFT JOIN identity.person_name n ON n.user_id = l.changed_by AND n.institution_id = a.institution_id
$$;

CREATE FUNCTION institution.admin_rhythm_units()
RETURNS TABLE (unit_id text, unit_name text, enabled boolean, changed_by_name text, changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH unit AS (
    SELECT u.id, u.name, u.shares_home_org
      FROM identity.institution i JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org
     WHERE i.id = actor.institution_id
  ), row_of AS (
    SELECT u.id, u.name FROM unit u
    UNION ALL
    -- The rest of the courses; an institution that is one faculty has none.
    SELECT NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM unit u WHERE NOT u.shares_home_org)
  )
  SELECT r.id, r.name, coalesce(s.enabled, true),
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, s.changed_at
    FROM row_of r
    LEFT JOIN institution.input_rhythm_unit_setting s
      ON s.institution_id = actor.institution_id AND s.unit_id IS NOT DISTINCT FROM r.id
    LEFT JOIN identity.person_name n ON n.user_id = s.changed_by AND n.institution_id = actor.institution_id
   ORDER BY r.name COLLATE pg_catalog."hr-x-icu" NULLS LAST, r.id;
END
$$;

CREATE FUNCTION institution.admin_switch_rhythm_unit(p_unit_id text, p_enabled boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF p_enabled IS NULL
     OR NOT EXISTS (SELECT 1 FROM institution.admin_rhythm_units() r WHERE r.unit_id IS NOT DISTINCT FROM p_unit_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Waits for the bursts being recorded in the institution; those after it read the new state.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('input_rhythm_unit:' || actor.institution_id::text, 0));
  -- The same state again is no change and leaves no trace; without a row it is on.
  IF p_enabled = coalesce((SELECT s.enabled FROM institution.input_rhythm_unit_setting s
                            WHERE s.institution_id = actor.institution_id
                              AND s.unit_id IS NOT DISTINCT FROM p_unit_id), true) THEN
    RETURN;
  END IF;
  INSERT INTO institution.input_rhythm_unit_setting (institution_id, unit_id, enabled, changed_by)
  VALUES (actor.institution_id, p_unit_id, p_enabled, actor.user_id)
  ON CONFLICT (institution_id, unit_id)
    DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = now();
  INSERT INTO audit.input_rhythm_unit_event (institution_id, unit_id, enabled, actor_id)
  VALUES (actor.institution_id, p_unit_id, p_enabled, actor.user_id);
END
$$;

CREATE OR REPLACE FUNCTION app.input_rhythm_record(p_document_id text, p_gaps_ms integer[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF p_gaps_ms IS NULL OR array_ndims(p_gaps_ms) IS DISTINCT FROM 1 OR cardinality(p_gaps_ms) < 1
     OR cardinality(p_gaps_ms) > 5000 OR EXISTS (
       SELECT 1 FROM unnest(p_gaps_ms) g WHERE g IS NULL OR g < 0 OR g > 3600000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  -- institution.admin_switch_rhythm_unit waits for this burst, or this burst for it; the state is
  -- read in the next statement, after the lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('input_rhythm_unit:' || v_institution::text, 0));
  IF NOT app.input_rhythm_on(v_access.assignment_id) THEN
    RETURN false;
  END IF;
  RETURN app.input_rhythm_add(v_access.assignment_id, v_access.student_id, p_gaps_ms);
END
$$;

REVOKE ALL ON FUNCTION institution.rhythm_off_by_unit(uuid), institution.admin_rhythm_units(),
  institution.admin_switch_rhythm_unit(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_rhythm_units(), institution.admin_switch_rhythm_unit(text, boolean)
  TO ductus_app;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('    (''audit.input_rhythm_switch_event'', 26, ''{}''::text[]),' || E'\n',
     '    (''audit.input_rhythm_unit_event'', 26, ''{}''::text[]),' || E'\n'),
    ('    (''institution.faculty_work_rule'', 10, ''{}''::text[]),' || E'\n',
     '    (''institution.input_rhythm_unit_setting'', 10, ''{}''::text[]),' || E'\n')
  ) AS t (line, new)
  LOOP
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.line, '')) <> pg_catalog.length(v.line) THEN
      RAISE EXCEPTION 'RITAM-ROK-SRV: institution_exit_sources does not contain the expected line once: %', v.line;
    END IF;
    v_def := pg_catalog.replace(v_def, v.line, v.line || v.new);
  END LOOP;
  EXECUTE v_def;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, audit, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.input_rhythm_setting_view(p_assignment_id uuid)
 RETURNS TABLE(enabled boolean, source text, changed_by_role text, changed_by_name text, changed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  WITH level AS (
    SELECT r.enabled, 'assignment'::text AS source, r.changed_by, r.changed_by_role, r.changed_at, 1 AS rank
      FROM app.input_rhythm_assignment_row(p_assignment_id) r
    UNION ALL
    SELECT c.enabled, 'course', c.changed_by, 'teacher', c.changed_at, 2
      FROM app.current_actor() a
      JOIN institution.assignment x ON x.id = p_assignment_id AND x.institution_id = a.institution_id
      CROSS JOIN LATERAL app.input_rhythm_course_row(x.course_id) c
    UNION ALL
    SELECT true, 'default', NULL, NULL, NULL, 3
  )
  SELECT l.enabled, l.source, l.changed_by_role,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, l.changed_at
    FROM (SELECT * FROM level ORDER BY rank LIMIT 1) l
    LEFT JOIN app.current_actor() a ON true
    LEFT JOIN identity.person_name n ON n.user_id = l.changed_by AND n.institution_id = a.institution_id
$$;
CREATE OR REPLACE FUNCTION app.input_rhythm_course_view(p_course_id uuid)
 RETURNS TABLE(enabled boolean, source text, changed_by_role text, changed_by_name text, changed_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  SELECT coalesce(r.enabled, true), CASE WHEN r.enabled IS NULL THEN 'default' ELSE 'course' END,
         CASE WHEN r.enabled IS NOT NULL THEN 'teacher' END,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, r.changed_at
    FROM app.current_actor() a
    LEFT JOIN app.input_rhythm_course_row(p_course_id) r ON true
    LEFT JOIN identity.person_name n ON n.user_id = r.changed_by AND n.institution_id = a.institution_id
$$;
CREATE OR REPLACE FUNCTION app.input_rhythm_record(p_document_id text, p_gaps_ms integer[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_gaps_ms IS NULL OR array_ndims(p_gaps_ms) IS DISTINCT FROM 1 OR cardinality(p_gaps_ms) < 1
     OR cardinality(p_gaps_ms) > 5000 OR EXISTS (
       SELECT 1 FROM unnest(p_gaps_ms) g WHERE g IS NULL OR g < 0 OR g > 3600000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  IF NOT app.input_rhythm_on(v_access.assignment_id) THEN
    RETURN false;
  END IF;
  RETURN app.input_rhythm_add(v_access.assignment_id, v_access.student_id, p_gaps_ms);
END
$$;
DROP FUNCTION institution.admin_switch_rhythm_unit(text, boolean);
DROP FUNCTION institution.admin_rhythm_units();
DROP FUNCTION institution.rhythm_off_by_unit(uuid);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(
    pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''audit.input_rhythm_unit_event'', 26, ''{}''::text[]),' || E'\n', ''),
    '    (''institution.input_rhythm_unit_setting'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP TABLE audit.input_rhythm_unit_event;
DROP TABLE institution.input_rhythm_unit_setting;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
