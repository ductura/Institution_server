-- migrate:up
-- ED-NOV-02-SRV: what a student adds to a thesis for its place in a repository:
-- the language, titles, abstracts and keywords by language, funding, a
-- statement of originality and how open the work will be. The form fills the
-- repository package; it is no part of the work, of a submission or of a grade.
--
--   institution.repository_details       one row per work, kept by its student
--   institution.is_repository_details    the shape of the record
--   app.read_repository_details(work)    the record, its version (0: never
--                                        kept) and the assignment of the work
--   app.save_repository_details(...)     replaces the record, only at the
--                                        version last read (compare and swap)
--
-- Who (C-23, from the relation, through institution.thesis_work_context): the
-- student owner of a mentored thesis. The mentor, the administrator, a course
-- teacher, another student, another institution, a course work and an unknown
-- one: ZD404. So does everything once the mentorship has ended, as for the topic.
--
-- Errors carry no input: ZD401 no session, ZD404 not there or not theirs, ZD409
-- an old version, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Safe to call with any jsonb: the answer is never an error.
CREATE FUNCTION institution.is_repository_details(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_field record;
  v_entry jsonb;
  v_word jsonb;
  v_languages text[];
  v_access jsonb;
  v_licences constant text[] :=
    ARRAY['cc-by', 'cc-by-sa', 'cc-by-nc', 'cc-by-nc-sa', 'cc-by-nd', 'cc-by-nc-nd'];
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  IF (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(p_value) k) IS DISTINCT FROM
     ARRAY['abstracts', 'access', 'funding', 'keywords', 'language', 'statement', 'titles'] THEN
    RETURN false;
  END IF;
  IF p_value->'language' <> 'null'::jsonb
     AND (jsonb_typeof(p_value->'language') IS DISTINCT FROM 'string'
          OR (p_value->>'language') !~ '^[a-z]{2,3}$') THEN
    RETURN false;
  END IF;

  FOR v_field IN SELECT * FROM (VALUES ('titles', 'text', 512), ('abstracts', 'text', 5000),
                                       ('keywords', 'words', 100)) AS f(name, content, most) LOOP
    IF jsonb_typeof(p_value->v_field.name) IS DISTINCT FROM 'array' THEN
      RETURN false;
    END IF;
    IF jsonb_array_length(p_value->v_field.name) > 5 THEN
      RETURN false;
    END IF;
    v_languages := ARRAY[]::text[];
    FOR v_entry IN SELECT x FROM jsonb_array_elements(p_value->v_field.name) x LOOP
      IF jsonb_typeof(v_entry) IS DISTINCT FROM 'object' THEN
        RETURN false;
      END IF;
      IF (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_entry) k)
           IS DISTINCT FROM ARRAY['language', v_field.content]
         OR jsonb_typeof(v_entry->'language') IS DISTINCT FROM 'string'
         OR (v_entry->>'language') !~ '^[a-z]{2,3}$'
         OR (v_entry->>'language') = ANY (v_languages) THEN
        RETURN false;
      END IF;
      v_languages := v_languages || (v_entry->>'language');
      IF v_field.content = 'text' THEN
        IF jsonb_typeof(v_entry->'text') IS DISTINCT FROM 'string'
           OR NOT institution.is_thesis_text(v_entry->>'text', v_field.most)
           OR (v_field.name = 'titles' AND (v_entry->>'text') ~ '[\n\t]') THEN
          RETURN false;
        END IF;
      ELSE
        IF jsonb_typeof(v_entry->'words') IS DISTINCT FROM 'array' THEN
          RETURN false;
        END IF;
        IF jsonb_array_length(v_entry->'words') NOT BETWEEN 1 AND 20 THEN
          RETURN false;
        END IF;
        FOR v_word IN SELECT x FROM jsonb_array_elements(v_entry->'words') x LOOP
          IF jsonb_typeof(v_word) IS DISTINCT FROM 'string'
             OR NOT institution.is_thesis_text(v_word #>> '{}', v_field.most)
             OR (v_word #>> '{}') ~ '[\n\t]' THEN
            RETURN false;
          END IF;
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;

  FOR v_field IN SELECT * FROM (VALUES ('funding', 1000), ('statement', 2000)) AS f(name, most) LOOP
    IF p_value->v_field.name <> 'null'::jsonb
       AND (jsonb_typeof(p_value->v_field.name) IS DISTINCT FROM 'string'
            OR NOT institution.is_thesis_text(p_value->>v_field.name, v_field.most)) THEN
      RETURN false;
    END IF;
  END LOOP;

  v_access := p_value->'access';
  IF v_access = 'null'::jsonb THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(v_access) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  IF v_access->>'kind' = 'open' THEN
    RETURN v_access - 'kind' - 'licence' = '{}'::jsonb
      AND jsonb_typeof(v_access->'licence') IS NOT DISTINCT FROM 'string'
      AND (v_access->>'licence') = ANY (v_licences);
  END IF;
  RETURN (v_access->>'kind') IS NOT DISTINCT FROM 'embargo'
    AND v_access - 'kind' - 'licence' - 'until' = '{}'::jsonb
    AND jsonb_typeof(v_access->'until') IS NOT DISTINCT FROM 'string'
    AND institution.is_task_plan_day(v_access->>'until')
    AND v_access ? 'licence'
    AND (v_access->'licence' = 'null'::jsonb
         OR (jsonb_typeof(v_access->'licence') = 'string' AND (v_access->>'licence') = ANY (v_licences)));
END
$$;

CREATE TABLE institution.repository_details (
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  student_id uuid NOT NULL,
  details jsonb NOT NULL CHECK (institution.is_repository_details(details)),
  state_version bigint NOT NULL CHECK (state_version >= 1),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (institution_id, document_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX repository_details_student_idx ON institution.repository_details (student_id, institution_id);

ALTER TABLE institution.repository_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.repository_details FORCE ROW LEVEL SECURITY;
-- Only the rows of the session's account, for every command of the owner role.
CREATE POLICY repository_details_session_owner ON institution.repository_details TO ductus_identity
  USING (student_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (student_id = (SELECT app.current_user_id()) AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON institution.repository_details FROM PUBLIC, ductus_app;

-- One row for the student owner of the thesis; details NULL and version 0 when never kept.
CREATE FUNCTION app.read_repository_details(p_document_id text)
RETURNS TABLE (assignment_id uuid, details jsonb, version bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_ctx record;
  v_assignment uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.thesis_work_context(p_document_id);
  IF v_ctx.o_part <> 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT s.assignment_id INTO v_assignment FROM collaboration.document_scope(p_document_id) s;
  RETURN QUERY
    SELECT v_assignment, d.details, coalesce(d.state_version, 0::bigint)
      FROM (SELECT 1) one
      LEFT JOIN institution.repository_details d
        ON d.institution_id = v_ctx.o_institution_id AND d.document_id = p_document_id;
END
$$;

-- Replaces the record at the version last read (0 when never kept), ZD409 otherwise, and returns
-- the new version. A record may be emptied; its row stays, so the version never goes back.
CREATE FUNCTION app.save_repository_details(p_document_id text, p_expected bigint, p_details jsonb)
RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_assignment uuid;
  v_kept bigint;
BEGIN
  -- Ordered against a logout of the same session as institution.set_student_task_plan.
  PERFORM 1 FROM identity.session s WHERE s.token_hash = app.session_key() FOR SHARE;
  SELECT * INTO v_ctx FROM institution.thesis_work_context(p_document_id);
  IF v_ctx.o_part <> 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_expected IS NULL OR p_expected < 0 OR institution.is_repository_details(p_details) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Two writes of one work queue here, also while it has no row; the second then reads the first.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('repository_details:' || v_ctx.o_institution_id || ':' || p_document_id, 0));
  SELECT s.assignment_id INTO v_assignment FROM collaboration.document_scope(p_document_id) s;
  -- After the wait: the mentorship may have ended meanwhile.
  IF NOT institution.lock_assignment_student(v_assignment, v_ctx.o_user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT d.state_version INTO v_kept FROM institution.repository_details d
   WHERE d.institution_id = v_ctx.o_institution_id AND d.document_id = p_document_id
     FOR UPDATE;
  IF coalesce(v_kept, 0) <> p_expected THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.repository_details AS d (institution_id, document_id, student_id, details, state_version)
  VALUES (v_ctx.o_institution_id, p_document_id, v_ctx.o_user_id, p_details, 1)
  ON CONFLICT (institution_id, document_id) DO UPDATE
    SET details = excluded.details, state_version = d.state_version + 1, updated_at = statement_timestamp();
  RETURN p_expected + 1;
END
$$;

REVOKE ALL ON FUNCTION institution.is_repository_details(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_repository_details(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.save_repository_details(text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_repository_details(text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.save_repository_details(text, bigint, jsonb) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.save_repository_details(text, bigint, jsonb);
DROP FUNCTION app.read_repository_details(text);
DROP TABLE institution.repository_details;
DROP FUNCTION institution.is_repository_details(jsonb);
SET LOCAL ROLE ductus_migrator;
