-- migrate:up
-- ED-NOV-16-SRV: which types of sources the instructions of an assignment allow, with a short note, both
-- optional and in the hands of its teacher. Nothing recorded, or an empty list, means every type is allowed.
-- Only a warning for the student: no function of a submission or of a work reads it, so nothing is refused.
--
--   institution.assignment_source_rule_change   append only: the rule from set_at until the next row, so it can be
--                   said which rule stood when (as institution.assignment_late_rule_change). No row: none was set.
--                   The names of the types come from document v5 (the route checks them against
--                   document/format-v5.json); here only their shape, so a new type needs no migration.
--
--   institution.set_assignment_source_rule   the teacher of the assignment sets both; the rule in force again
--                   writes nothing and keeps its time
--   app.my_assignment_source_rule            the rule in force, for a student of the assignment
--   app.teacher_assignment_source_rule       the same rule, for the teacher of the assignment
--
-- Who may (C-23, from the relation): as the late rule (20261231040000). Errors: ZD401 no session, ZD403 not the
-- teacher of the assignment, ZD422 invalid input; the reads answer not_found.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- At most 50 names of at most 40 letters, each once, in one dimension and without NULL.
CREATE FUNCTION institution.is_source_type_list(p_types text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_types IS NOT NULL AND pg_catalog.cardinality(p_types) <= 50
     AND coalesce(pg_catalog.array_ndims(p_types), 1) = 1
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(p_types) t(name)
                      WHERE t.name IS NULL OR t.name !~ '^[a-z][A-Za-z]{0,39}$')
     AND pg_catalog.cardinality(p_types) = (SELECT count(DISTINCT t.name) FROM pg_catalog.unnest(p_types) t(name))
$$;

CREATE TABLE institution.assignment_source_rule_change (
  change_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  allowed_types text[] NOT NULL CHECK (institution.is_source_type_list(allowed_types)),
  note text CHECK (note IS NULL OR (collaboration.is_revision_text(note) AND char_length(note) <= 500)),
  -- The clock, not the start of the statement: a setter that waited for the row records when it changed it.
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assignment_source_rule_change_assignment_idx
  ON institution.assignment_source_rule_change (assignment_id, change_seq DESC);
ALTER TABLE institution.assignment_source_rule_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_source_rule_change FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_source_rule_change_owner ON institution.assignment_source_rule_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_source_rule_change FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_assignment_source_rule_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment source rule change is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_source_rule_change_immutable BEFORE UPDATE OR DELETE ON institution.assignment_source_rule_change
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_source_rule_change();
CREATE TRIGGER assignment_source_rule_change_no_truncate BEFORE TRUNCATE ON institution.assignment_source_rule_change
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_assignment_source_rule_change();

-- The rule in force: one row, with an empty list and no time when none was set. No access check: only the
-- functions below, which check first, call it.
CREATE FUNCTION institution.assignment_source_rule_in_force(p_assignment_id uuid)
RETURNS TABLE (allowed_types text[], note text, set_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(c.allowed_types, '{}'::text[]), c.note, c.set_at
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT r.allowed_types, r.note, r.set_at
        FROM institution.assignment_source_rule_change r
       WHERE r.assignment_id = p_assignment_id
       ORDER BY r.change_seq DESC LIMIT 1) c ON true
$$;

CREATE FUNCTION institution.set_assignment_source_rule(p_assignment_id uuid, p_allowed_types text[], p_note text)
RETURNS TABLE (allowed_types text[], note text, set_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_source_type_list(p_allowed_types) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One setter at a time, so the comparison below sees the last rule.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO institution.assignment_source_rule_change (assignment_id, institution_id, allowed_types, note)
  SELECT p_assignment_id, v_institution, p_allowed_types, p_note
    FROM institution.assignment_source_rule_in_force(p_assignment_id) f
   WHERE (f.allowed_types, f.note) IS DISTINCT FROM (p_allowed_types, p_note);
  RETURN QUERY SELECT * FROM institution.assignment_source_rule_in_force(p_assignment_id);
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.my_assignment_source_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, allowed_types text[], note text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text[], NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, f.* FROM institution.assignment_source_rule_in_force(p_assignment_id) f;
END
$$;

CREATE FUNCTION app.teacher_assignment_source_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, allowed_types text[], note text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text[], NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, f.* FROM institution.assignment_source_rule_in_force(p_assignment_id) f;
END
$$;

REVOKE ALL ON FUNCTION institution.is_source_type_list(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.reject_assignment_source_rule_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.assignment_source_rule_in_force(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_assignment_source_rule(uuid, text[], text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_assignment_source_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_assignment_source_rule(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_assignment_source_rule(uuid, text[], text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_assignment_source_rule(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_assignment_source_rule(uuid) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_rubric_version'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'ED-NOV-16-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_source_rule_change'', 9, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.assignment_source_rule_change'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.teacher_assignment_source_rule(uuid);
DROP FUNCTION app.my_assignment_source_rule(uuid);
DROP FUNCTION institution.set_assignment_source_rule(uuid, text[], text);
DROP FUNCTION institution.assignment_source_rule_in_force(uuid);
DROP TABLE institution.assignment_source_rule_change;
DROP FUNCTION institution.reject_assignment_source_rule_change();
DROP FUNCTION institution.is_source_type_list(text[]);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
