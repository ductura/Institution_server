-- RITAM-ROK-SRV, part C1 (attack plan Ductus#2084, owner decision D-338 of 24. 12. 2026.): how long
-- a faculty keeps the works of its students. An administrator copies it from the faculty's own list
-- of records ("popis dokumentarnog gradiva s rokovima čuvanja", NN 105/2020 čl. 7 and 9), per
-- faculty (unit) and type of work. The faculties differ, so Ductura proposes no value: without a row
-- the rule is "not set", which is an unfinished state and no rule.
--
--   institution.retention_rule              one row per unit and type of work; unit_id NULL as in
--                                           institution.input_rhythm_unit_setting
--   audit.retention_rule_event              the rule before and after, who and when; never changed
--   institution.admin_retention_rules()     every unit of the caller's institution with every type of
--                                           work; kind NULL where nothing is set
--   institution.admin_set_retention_rule    writes one. ZD422 not a rule, not a type of work or not a
--                                           unit of this institution
--   institution.admin_clear_retention_rule  takes a mistaken one out
--
-- A rule is a number of years with what they run from: 'created' (N, the year the record was made),
-- 'closed' (Z, the year its file was closed) or 'not_stated' (the list does not say; the
-- administrator chose that). 'permanent', 'until_graduation' and 'until_academic_year_end' have
-- neither. The most, 100 years, is a technical bound and not from a regulation.
--
-- Nothing is deleted by a rule and no date is computed from one: app.work_retention_days() stays
-- empty. Destroying records needs the approval of the archive (NN 105/2020).
--
-- All: ZD401 without a session, ZD403 for anyone who is not a confirmed administrator. No route
-- calls them yet and no work is bound to a rule yet (the next parts).
-- app.institution_exit_sources() gains the two tables.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The types of institution.is_assignment_content, in the order they are shown.
CREATE FUNCTION institution.retention_work_types() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['short_paper', 'essay', 'seminar_paper', 'bachelor_thesis', 'master_thesis', 'specialist_thesis',
               'doctoral_thesis']
$$;

CREATE FUNCTION institution.is_retention_rule(
  p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT coalesce(
    CASE WHEN p_kind = 'years' THEN p_years BETWEEN 1 AND 100 AND p_starts IN ('created', 'closed', 'not_stated')
         ELSE p_kind IN ('permanent', 'until_graduation', 'until_academic_year_end')
              AND p_years IS NULL AND p_starts IS NULL END
    AND institution.is_plain_label(p_list_name) AND p_list_name !~ '[<>]' AND p_list_name = btrim(p_list_name)
    AND (p_list_mark IS NULL OR (institution.is_plain_label(p_list_mark) AND length(p_list_mark) <= 50
                                 AND p_list_mark !~ '[<>]' AND p_list_mark = btrim(p_list_mark))), false)
$$;

CREATE TABLE institution.retention_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  unit_id text REFERENCES institution.faculty_unit (id),
  work_type text NOT NULL CHECK (work_type = ANY (institution.retention_work_types())),
  kind text NOT NULL,
  years integer,
  starts text,
  -- The faculty's list and the mark of the row in it, e.g. "8.1.3.3"; not every list has marks.
  list_name text NOT NULL,
  list_mark text,
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL,
  CHECK (institution.is_retention_rule(kind, years, starts, list_name, list_mark)),
  UNIQUE NULLS NOT DISTINCT (institution_id, unit_id, work_type),
  FOREIGN KEY (changed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX retention_rule_by_idx ON institution.retention_rule (changed_by, institution_id);
ALTER TABLE institution.retention_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.retention_rule FORCE ROW LEVEL SECURITY;
CREATE POLICY retention_rule_owner ON institution.retention_rule
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.retention_rule FROM PUBLIC, ductus_app;

CREATE TABLE audit.retention_rule_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  unit_id text REFERENCES institution.faculty_unit (id),
  work_type text NOT NULL,
  -- kind, years, starts, list_name and list_mark; NULL where nothing was or is set.
  from_rule jsonb,
  to_rule jsonb,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  CHECK (from_rule IS DISTINCT FROM to_rule),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX retention_rule_event_institution_idx ON audit.retention_rule_event (institution_id, occurred_at);
CREATE INDEX retention_rule_event_actor_idx ON audit.retention_rule_event (actor_id, institution_id);
CREATE TRIGGER retention_rule_event_append_only BEFORE UPDATE OR DELETE ON audit.retention_rule_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER retention_rule_event_no_truncate BEFORE TRUNCATE ON audit.retention_rule_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.retention_rule_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.retention_rule_event FORCE ROW LEVEL SECURITY;
CREATE POLICY retention_rule_event_owner ON audit.retention_rule_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.retention_rule_event FROM PUBLIC, ductus_app;

-- The units, their order and the refusals are those of institution.admin_rhythm_units().
CREATE FUNCTION institution.admin_retention_rules()
RETURNS TABLE (unit_id text, unit_name text, work_type text, kind text, years integer, starts text, list_name text,
               list_mark text, changed_by_name text, changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.unit_id, u.unit_name, t.work_type, r.kind, r.years, r.starts, r.list_name, r.list_mark,
         CASE WHEN n.user_id IS NOT NULL THEN n.given_name || ' ' || n.family_name END, r.changed_at
    FROM institution.admin_rhythm_units() WITH ORDINALITY u (unit_id, unit_name, enabled, by_name, at, place)
    CROSS JOIN unnest(institution.retention_work_types()) WITH ORDINALITY t (work_type, place)
    CROSS JOIN app.current_actor() a
    LEFT JOIN institution.retention_rule r
      ON r.institution_id = a.institution_id AND r.unit_id IS NOT DISTINCT FROM u.unit_id AND r.work_type = t.work_type
    LEFT JOIN identity.person_name n ON n.user_id = r.changed_by AND n.institution_id = a.institution_id
   ORDER BY u.place, t.place
$$;

-- p_rule: the five fields of a rule, or NULL to take it out. Only the two functions below call it.
CREATE FUNCTION institution.write_retention_rule(p_unit_id text, p_work_type text, p_rule jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  v_old jsonb;
  v_now timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF NOT EXISTS (SELECT 1 FROM institution.admin_retention_rules() r
                  WHERE r.unit_id IS NOT DISTINCT FROM p_unit_id AND r.work_type = p_work_type) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One change at a time in the institution. The time is read after the wait, so the trail has the
  -- changes in the order in which they took effect.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('retention_rule:' || actor.institution_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  SELECT jsonb_build_object('kind', r.kind, 'years', r.years, 'starts', r.starts, 'list_name', r.list_name,
                            'list_mark', r.list_mark)
    INTO v_old
    FROM institution.retention_rule r
   WHERE r.institution_id = actor.institution_id AND r.unit_id IS NOT DISTINCT FROM p_unit_id
     AND r.work_type = p_work_type;
  -- The same rule again is no change and leaves no trace.
  IF v_old IS NOT DISTINCT FROM p_rule THEN
    RETURN;
  END IF;
  IF p_rule IS NULL THEN
    DELETE FROM institution.retention_rule r
     WHERE r.institution_id = actor.institution_id AND r.unit_id IS NOT DISTINCT FROM p_unit_id
       AND r.work_type = p_work_type;
  ELSE
    INSERT INTO institution.retention_rule (institution_id, unit_id, work_type, kind, years, starts, list_name, list_mark,
                                            changed_by, changed_at)
    VALUES (actor.institution_id, p_unit_id, p_work_type, p_rule ->> 'kind', (p_rule ->> 'years')::integer,
            p_rule ->> 'starts', p_rule ->> 'list_name', p_rule ->> 'list_mark', actor.user_id, v_now)
    ON CONFLICT (institution_id, unit_id, work_type)
      DO UPDATE SET kind = excluded.kind, years = excluded.years, starts = excluded.starts,
                    list_name = excluded.list_name, list_mark = excluded.list_mark,
                    changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  END IF;
  INSERT INTO audit.retention_rule_event (institution_id, unit_id, work_type, from_rule, to_rule, actor_id, occurred_at)
  VALUES (actor.institution_id, p_unit_id, p_work_type, v_old, p_rule, actor.user_id, v_now);
END
$$;

CREATE FUNCTION institution.admin_set_retention_rule(
  p_unit_id text, p_work_type text, p_kind text, p_years integer, p_starts text, p_list_name text, p_list_mark text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.require_actor();
  PERFORM institution.lock_admin_role();
  IF NOT institution.is_retention_rule(p_kind, p_years, p_starts, p_list_name, p_list_mark) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.write_retention_rule(p_unit_id, p_work_type, jsonb_build_object(
    'kind', p_kind, 'years', p_years, 'starts', p_starts, 'list_name', p_list_name, 'list_mark', p_list_mark));
END
$$;

CREATE FUNCTION institution.admin_clear_retention_rule(p_unit_id text, p_work_type text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM institution.write_retention_rule(p_unit_id, p_work_type, NULL);
END
$$;

REVOKE ALL ON FUNCTION institution.retention_work_types(),
  institution.is_retention_rule(text, integer, text, text, text), institution.admin_retention_rules(),
  institution.write_retention_rule(text, text, jsonb),
  institution.admin_set_retention_rule(text, text, text, integer, text, text, text),
  institution.admin_clear_retention_rule(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.admin_retention_rules(),
  institution.admin_set_retention_rule(text, text, text, integer, text, text, text),
  institution.admin_clear_retention_rule(text, text) TO ductus_app;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('    (''audit.input_rhythm_unit_event'', 26, ''{}''::text[]),' || E'\n',
     '    (''audit.retention_rule_event'', 26, ''{}''::text[]),' || E'\n'),
    ('    (''institution.input_rhythm_unit_setting'', 10, ''{}''::text[]),' || E'\n',
     '    (''institution.retention_rule'', 10, ''{}''::text[]),' || E'\n')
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
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(
    pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''audit.retention_rule_event'', 26, ''{}''::text[]),' || E'\n', ''),
    '    (''institution.retention_rule'', 10, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION institution.admin_clear_retention_rule(text, text);
DROP FUNCTION institution.admin_set_retention_rule(text, text, text, integer, text, text, text);
DROP FUNCTION institution.write_retention_rule(text, text, jsonb);
DROP FUNCTION institution.admin_retention_rules();
DROP TABLE audit.retention_rule_event;
DROP TABLE institution.retention_rule;
DROP FUNCTION institution.is_retention_rule(text, integer, text, text, text);
DROP FUNCTION institution.retention_work_types();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
