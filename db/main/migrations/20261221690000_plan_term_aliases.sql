-- migrate:up
-- ED-D-POJMOVNIK-SRV (Ductus#2064): a glossary term of the plan of a work (261-work-plan.sql) may
-- keep other names, aliases. Each term may have the key aliases: an array of up to 10 lines of 1
-- to 80 characters. Across the whole glossary every term and every alias is there once, case
-- aside: an alias equal to its own term, to another term or to another alias is refused.
--
-- The check only grows more lenient: a term without the key aliases is valid as before, so every
-- kept row stays valid and nothing is rewritten. Who may read and write the plan does not change.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The glossary: an array of up to 200 objects with exactly term, definition and kind, and
-- optionally aliases.
CREATE OR REPLACE FUNCTION collaboration.is_plan_terms(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  e jsonb;
  a jsonb;
  v_keys text[];
  v_names text[] := ARRAY[]::text[];
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'array' OR jsonb_array_length(p_value) > 200 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
    IF jsonb_typeof(e) <> 'object' THEN
      RETURN false;
    END IF;
    v_keys := (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k);
    IF v_keys IS DISTINCT FROM ARRAY['definition', 'kind', 'term']
         AND v_keys IS DISTINCT FROM ARRAY['aliases', 'definition', 'kind', 'term']
       OR jsonb_typeof(e->'term') <> 'string' OR jsonb_typeof(e->'definition') <> 'string'
       OR jsonb_typeof(e->'kind') <> 'string'
       OR e->>'kind' NOT IN ('term', 'abbreviation')
       OR NOT collaboration.is_plan_line(e->>'term', 80)
       OR NOT collaboration.is_plan_line(e->>'definition', 500)
       OR lower(e->>'term') = ANY (v_names) THEN
      RETURN false;
    END IF;
    v_names := v_names || lower(e->>'term');
    IF e ? 'aliases' THEN
      IF jsonb_typeof(e->'aliases') <> 'array' OR jsonb_array_length(e->'aliases') > 10 THEN
        RETURN false;
      END IF;
      FOR a IN SELECT x FROM jsonb_array_elements(e->'aliases') x LOOP
        IF jsonb_typeof(a) <> 'string'
           OR NOT collaboration.is_plan_line(a #>> '{}', 80)
           OR lower(a #>> '{}') = ANY (v_names) THEN
          RETURN false;
        END IF;
        v_names := v_names || lower(a #>> '{}');
      END LOOP;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). A CHECK is not
-- checked again on CREATE OR REPLACE, so a kept row with aliases stays until it is written again.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.is_plan_terms(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  e jsonb;
  v_terms text[] := ARRAY[]::text[];
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'array' OR jsonb_array_length(p_value) > 200 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
    IF jsonb_typeof(e) <> 'object'
       OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) IS DISTINCT FROM ARRAY['definition', 'kind', 'term']
       OR jsonb_typeof(e->'term') <> 'string' OR jsonb_typeof(e->'definition') <> 'string'
       OR jsonb_typeof(e->'kind') <> 'string'
       OR e->>'kind' NOT IN ('term', 'abbreviation')
       OR NOT collaboration.is_plan_line(e->>'term', 80)
       OR NOT collaboration.is_plan_line(e->>'definition', 500)
       OR lower(e->>'term') = ANY (v_terms) THEN
      RETURN false;
    END IF;
    v_terms := v_terms || lower(e->>'term');
  END LOOP;
  RETURN true;
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
