-- migrate:up
-- PODUDARNOST-POSTAVKE-SRV (D-260; docs/contracts/work-similarity-v1.md): the teacher of a course sets, for
-- one course assignment, how the share of the similarity check ("Provjera podudarnosti") is counted: which
-- kinds of matches count, the shortest match, the smallest part of a source and a kind of source that is
-- left out. The student reads the same settings with the work, before the first check and before submission.
-- No row means the settings of the application. The report of the check never changes and no share is stored.
--
--   institution.assignment_similarity_setting   at most one row per assignment: the settings and when set
--
--   app.assignment_similarity_settings       the settings of an assignment, for the teacher of its course
--   app.set_assignment_similarity_settings   sets them; NULL kinds of matches remove them
--   app.work_similarity_settings             the settings of the assignment of a work, for its owner and readers
--
-- Who may (C-23, from the relation): institution.require_course_assignment_teacher and
-- app.origin_work_access. Errors: ZD401 no session, ZD404 not the teacher of the course of a course
-- assignment, ZD403 no part in the work, ZD422 invalid input. No account is kept: who set them is not asked.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.assignment_similarity_setting (
  assignment_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  -- The kinds of matches that count, as server/domain/similarity-categories; at least one, none twice.
  categories text[] NOT NULL CHECK (
    categories <@ ARRAY['correctly-cited', 'cited-without-quotes', 'uncited', 'own-earlier']
    AND array_position(categories, NULL) IS NULL
    AND cardinality(categories) BETWEEN 1 AND 4
    AND cardinality(categories) = ('correctly-cited' = ANY (categories))::integer
      + ('cited-without-quotes' = ANY (categories))::integer
      + ('uncited' = ANY (categories))::integer + ('own-earlier' = ANY (categories))::integer),
  min_words integer NOT NULL CHECK (min_words IN (8, 10, 15, 20, 30)),
  -- In percent of the work.
  min_source numeric(2, 1) NOT NULL CHECK (min_source IN (0, 0.5, 1, 2, 5)),
  -- The kind of source left out; NULL when both are looked at.
  without_source text CHECK (without_source IN ('paper', 'web')),
  set_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
ALTER TABLE institution.assignment_similarity_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_similarity_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_similarity_setting_owner ON institution.assignment_similarity_setting
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_similarity_setting FROM PUBLIC, ductus_app;

CREATE FUNCTION app.assignment_similarity_settings(p_assignment_id uuid)
RETURNS TABLE (categories text[], min_words integer, min_source numeric, without_source text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid := institution.require_course_assignment_teacher(p_assignment_id);
BEGIN
  RETURN QUERY
    SELECT s.categories, s.min_words, s.min_source, s.without_source, s.set_at
      FROM institution.assignment_similarity_setting s
     WHERE s.assignment_id = p_assignment_id AND s.institution_id = v_institution_id;
END
$$;

CREATE FUNCTION app.set_assignment_similarity_settings(
  p_assignment_id uuid, p_categories text[], p_min_words integer, p_min_source numeric, p_without_source text)
RETURNS TABLE (categories text[], min_words integer, min_source numeric, without_source text, set_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution_id uuid := institution.require_course_assignment_teacher(p_assignment_id);
BEGIN
  IF p_categories IS NULL THEN
    DELETE FROM institution.assignment_similarity_setting s
     WHERE s.assignment_id = p_assignment_id AND s.institution_id = v_institution_id;
    RETURN;
  END IF;
  -- The column would round 0.96 to 1.0 before its check.
  IF p_min_source IS NULL OR p_min_source NOT IN (0, 0.5, 1, 2, 5) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The same settings again keep their time: nothing changed for the student.
  INSERT INTO institution.assignment_similarity_setting AS s
    (assignment_id, institution_id, categories, min_words, min_source, without_source)
  VALUES (p_assignment_id, v_institution_id, p_categories, p_min_words, p_min_source, p_without_source)
  ON CONFLICT (assignment_id) DO UPDATE
    SET categories = EXCLUDED.categories, min_words = EXCLUDED.min_words, min_source = EXCLUDED.min_source,
        without_source = EXCLUDED.without_source, set_at = EXCLUDED.set_at
  WHERE NOT (s.categories <@ EXCLUDED.categories AND s.categories @> EXCLUDED.categories)
     OR (s.min_words, s.min_source, s.without_source)
        IS DISTINCT FROM (EXCLUDED.min_words, EXCLUDED.min_source, EXCLUDED.without_source);
  RETURN QUERY SELECT * FROM app.assignment_similarity_settings(p_assignment_id);
EXCEPTION WHEN check_violation OR not_null_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.work_similarity_settings(p_document_id text)
RETURNS TABLE (categories text[], min_words integer, min_source numeric, without_source text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT s.categories, s.min_words, s.min_source, s.without_source, s.set_at
      FROM institution.assignment_similarity_setting s
     WHERE s.assignment_id = v_access.assignment_id;
END
$$;

REVOKE ALL ON FUNCTION app.assignment_similarity_settings(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_assignment_similarity_settings(uuid, text[], integer, numeric, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.work_similarity_settings(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_similarity_settings(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.set_assignment_similarity_settings(uuid, text[], integer, numeric, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.work_similarity_settings(text) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_rubric_version'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'PODUDARNOST-POSTAVKE-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_similarity_setting'', 9, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.assignment_similarity_setting'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.work_similarity_settings(text);
DROP FUNCTION app.set_assignment_similarity_settings(uuid, text[], integer, numeric, text);
DROP FUNCTION app.assignment_similarity_settings(uuid);
DROP TABLE institution.assignment_similarity_setting;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
