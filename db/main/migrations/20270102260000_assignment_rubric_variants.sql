-- migrate:up
-- OC-225, OC-226 and OC-309: the rubric of an assignment in other languages and in plain language.
--   The rubric itself (institution.assignment_rubric_version) is always the authoritative text; the assignment says
--   in which language it is written. A variant is the same rubric in other words: the same criteria in the same
--   order, three levels each, a description exactly where the rubric has one. It holds no weight and no points, so
--   it cannot differ in them. It belongs to one version of the rubric and is never carried to the next one.
--   A student reads a variant only once a teacher of the assignment confirmed that very text after an expert check,
--   and only while it belongs to the latest version. A later text takes the place of the confirmed one at once.
--
--   institution.assignment.rubric_language       the language of the rubric; null until the teacher says it
--   institution.assignment_rubric_variant        append only, one row per text; only the confirmation is added later
--   app.set_assignment_rubric_language           the teacher of the assignment sets the language
--   app.save_assignment_rubric_variant           the teacher adds a text, unconfirmed
--   app.confirm_assignment_rubric_variant        the teacher confirms the latest text of a variant
--   app.read_assignment_rubric_variants          the teacher reads all, a student the confirmed ones only
--
-- Who may (C-23): as the rubric, institution.assignment_rubric_role to read and lock_assignment_teacher to write.
-- Errors: ZD401 no session, ZD404 no relation, ZD409 another version or text in between, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A language code, with a script where both are in use (sr-Latn, sr-Cyrl).
ALTER TABLE institution.assignment
  ADD COLUMN rubric_language text CHECK (rubric_language ~ '^[a-z]{2,3}(-(Latn|Cyrl))?$');

CREATE TABLE institution.assignment_rubric_variant (
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  language text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-(Latn|Cyrl))?$'),
  plain boolean NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  -- No foreign key: the writer checks it is the latest version, and a version is never changed or deleted.
  rubric_version integer NOT NULL CHECK (rubric_version >= 1),
  criteria jsonb NOT NULL CHECK (jsonb_typeof(criteria) = 'array'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  PRIMARY KEY (assignment_id, language, plain, revision),
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (confirmed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
ALTER TABLE institution.assignment_rubric_variant ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_rubric_variant FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_rubric_variant_owner ON institution.assignment_rubric_variant
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_rubric_variant FROM PUBLIC, ductus_app;

-- The only change of a row is its confirmation, once.
CREATE FUNCTION institution.guard_assignment_rubric_variant() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL
       AND pg_catalog.to_jsonb(NEW) - ARRAY['confirmed_by', 'confirmed_at']
           = pg_catalog.to_jsonb(OLD) - ARRAY['confirmed_by', 'confirmed_at'] THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'assignment rubric variant is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_rubric_variant_immutable BEFORE UPDATE OR DELETE ON institution.assignment_rubric_variant
  FOR EACH ROW EXECUTE FUNCTION institution.guard_assignment_rubric_variant();
CREATE TRIGGER assignment_rubric_variant_no_truncate BEFORE TRUNCATE ON institution.assignment_rubric_variant
  FOR EACH STATEMENT EXECUTE FUNCTION institution.guard_assignment_rubric_variant();

-- The same rubric in other words: what both lists have in common is everything but the words.
CREATE FUNCTION institution.same_rubric_shape(p_one jsonb, p_other jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT pg_catalog.count(DISTINCT s.shape) = 1 FROM (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.e ->> 'id',
             (SELECT pg_catalog.jsonb_agg(pg_catalog.btrim(l.e ->> 'descriptor', E' \t\r\n') = '' ORDER BY l.o)
                FROM pg_catalog.jsonb_array_elements(c.e -> 'levels') WITH ORDINALITY l (e, o))) ORDER BY c.o) AS shape
      FROM (VALUES (1, p_one), (2, p_other)) v (n, list)
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(v.list) WITH ORDINALITY c (e, o)
     GROUP BY v.n) s
$$;

-- The one check of a writer: a teacher of the assignment, whose row stays locked; gives the latest version and the language.
CREATE FUNCTION institution.lock_rubric_variants(p_assignment_id uuid)
RETURNS TABLE (user_id uuid, institution_id uuid, rubric_version integer, language text)
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_language text;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT a.rubric_language INTO v_language FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id FOR UPDATE;
  IF NOT FOUND OR NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY SELECT v_actor.user_id, v_actor.institution_id,
    (SELECT coalesce(max(v.version), 0) FROM institution.assignment_rubric_version v
      WHERE v.assignment_id = p_assignment_id), v_language;
END
$$;

CREATE FUNCTION app.set_assignment_rubric_language(p_assignment_id uuid, p_language text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM institution.lock_rubric_variants(p_assignment_id);
  IF p_language IS NULL OR p_language !~ '^[a-z]{2,3}(-(Latn|Cyrl))?$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE institution.assignment a SET rubric_language = p_language
   WHERE a.id = p_assignment_id AND a.rubric_language IS DISTINCT FROM p_language;
END
$$;

CREATE FUNCTION app.save_assignment_rubric_variant(
  p_assignment_id uuid, p_language text, p_plain boolean, p_rubric_version integer, p_expected_revision integer, p_criteria jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_latest integer;
BEGIN
  SELECT * INTO v_scope FROM institution.lock_rubric_variants(p_assignment_id);
  IF p_language IS NULL OR p_language !~ '^[a-z]{2,3}(-(Latn|Cyrl))?$' OR p_plain IS NULL
     OR p_rubric_version IS NULL OR p_expected_revision IS NULL
     OR NOT institution.is_rubric_criteria(p_criteria) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(max(r.revision), 0) INTO v_latest FROM institution.assignment_rubric_variant r
   WHERE r.assignment_id = p_assignment_id AND r.language = p_language AND r.plain = p_plain;
  -- No rubric, no language of it yet, another version, or another text in between.
  IF v_scope.rubric_version = 0 OR v_scope.language IS NULL OR v_scope.rubric_version <> p_rubric_version
     OR v_latest <> p_expected_revision THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The rubric itself is the text in its own language, and a variant changes nothing but the words.
  IF (p_language = v_scope.language AND NOT p_plain)
     OR NOT institution.same_rubric_shape(p_criteria, (SELECT v.criteria FROM institution.assignment_rubric_version v
          WHERE v.assignment_id = p_assignment_id AND v.version = p_rubric_version))
     -- At most 20 variants of one assignment.
     OR (v_latest = 0 AND (SELECT count(*) FROM institution.assignment_rubric_variant r
          WHERE r.assignment_id = p_assignment_id AND r.revision = 1) >= 20) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.assignment_rubric_variant
    (assignment_id, institution_id, language, plain, revision, rubric_version, criteria, created_by)
  VALUES (p_assignment_id, v_scope.institution_id, p_language, p_plain, v_latest + 1, p_rubric_version, p_criteria, v_scope.user_id);
END
$$;

CREATE FUNCTION app.confirm_assignment_rubric_variant(
  p_assignment_id uuid, p_language text, p_plain boolean, p_revision integer
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_last institution.assignment_rubric_variant%ROWTYPE;
BEGIN
  SELECT * INTO v_scope FROM institution.lock_rubric_variants(p_assignment_id);
  SELECT r.* INTO v_last FROM institution.assignment_rubric_variant r
   WHERE r.assignment_id = p_assignment_id AND r.language = p_language AND r.plain = p_plain
   ORDER BY r.revision DESC LIMIT 1;
  -- Only the text the teacher read, and only of the rubric that stands.
  IF v_last.revision IS NULL OR v_last.revision IS DISTINCT FROM p_revision
     OR v_last.rubric_version <> v_scope.rubric_version OR (v_last.language = v_scope.language AND NOT v_last.plain) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.assignment_rubric_variant r SET confirmed_by = v_scope.user_id, confirmed_at = clock_timestamp()
   WHERE r.assignment_id = p_assignment_id AND r.language = p_language AND r.plain = p_plain AND r.revision = p_revision
     AND r.confirmed_at IS NULL;
END
$$;

-- One row. variants: the latest text of each, by language, the plain one second. The teacher also reads one of an
-- earlier version of the rubric, to translate from; a student only confirmed ones of the latest version.
CREATE FUNCTION app.read_assignment_rubric_variants(p_assignment_id uuid, p_side text)
RETURNS TABLE (version integer, language text, variants jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_version integer;
  v_language text;
BEGIN
  IF (SELECT a.user_id FROM app.current_actor() a) IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The wrong side reads the same 404 as a stranger.
  IF p_side IS NULL OR p_side NOT IN ('teacher', 'student')
     OR institution.assignment_rubric_role(p_assignment_id) IS DISTINCT FROM p_side THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT a.rubric_language, (SELECT coalesce(max(v.version), 0) FROM institution.assignment_rubric_version v
                              WHERE v.assignment_id = a.id)
    INTO v_language, v_version FROM institution.assignment a WHERE a.id = p_assignment_id;
  RETURN QUERY
    SELECT v_version, v_language, coalesce(jsonb_agg(
             jsonb_build_object('language', l.language, 'plain', l.plain, 'criteria', l.criteria)
             || CASE WHEN p_side = 'teacher' THEN jsonb_build_object('revision', l.revision, 'rubricVersion', l.rubric_version,
                  'confirmedAt', to_char(l.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE '{}'::jsonb END
             ORDER BY l.language COLLATE "C", l.plain), '[]'::jsonb)
      FROM (SELECT DISTINCT ON (r.language, r.plain) r.* FROM institution.assignment_rubric_variant r
             WHERE r.assignment_id = p_assignment_id ORDER BY r.language, r.plain, r.revision DESC) l
     WHERE (l.plain OR l.language IS DISTINCT FROM v_language)
       AND (p_side = 'teacher' OR (l.confirmed_at IS NOT NULL AND l.rubric_version = v_version));
END
$$;

REVOKE ALL ON FUNCTION institution.guard_assignment_rubric_variant() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.same_rubric_shape(jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lock_rubric_variants(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_assignment_rubric_language(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.save_assignment_rubric_variant(uuid, text, boolean, integer, integer, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.confirm_assignment_rubric_variant(uuid, text, boolean, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_assignment_rubric_variants(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_assignment_rubric_language(uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.save_assignment_rubric_variant(uuid, text, boolean, integer, integer, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.confirm_assignment_rubric_variant(uuid, text, boolean, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.read_assignment_rubric_variants(uuid, text) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_rubric_version'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'OC-225: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_rubric_variant'', 9, ''{}''::text[]),' || E'\n');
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
    '    (''institution.assignment_rubric_variant'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.read_assignment_rubric_variants(uuid, text);
DROP FUNCTION app.confirm_assignment_rubric_variant(uuid, text, boolean, integer);
DROP FUNCTION app.save_assignment_rubric_variant(uuid, text, boolean, integer, integer, jsonb);
DROP FUNCTION app.set_assignment_rubric_language(uuid, text);
DROP FUNCTION institution.lock_rubric_variants(uuid);
DROP FUNCTION institution.same_rubric_shape(jsonb, jsonb);
DROP TABLE institution.assignment_rubric_variant;
DROP FUNCTION institution.guard_assignment_rubric_variant();
ALTER TABLE institution.assignment DROP COLUMN rubric_language;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
