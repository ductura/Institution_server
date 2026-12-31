-- EF-14: a student's reflection on one submission: what they revised and why, with the comment threads it
-- answers. Optional: no submission waits for it and nothing about the submission changes.
--
--   evidence.submission_reflection   one reflection of a submission, never changed
--   app.add_submission_reflection    a student of the assignment writes it, for a team's submission one of its
--                                    current members; ZD409 when the submission already has one, ZD403 for a
--                                    submission that is not theirs or is withdrawn, ZD422 for a comment thread
--                                    of another work or one the student cannot see
--   app.my_submission_reflections    for a student of the assignment, withdrawn submissions too
--   app.teacher_submission_reflections   for a reader of the student's work, as app.teacher_submission_history;
--                                    not for a withdrawn submission
--
-- The thread ids stay as they were written, also when a thread is later removed.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT USAGE ON SCHEMA identity TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
GRANT REFERENCES ON identity.user_account TO ductus_evidence;

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''evidence.submission_request_contents'', 16, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'EF-14: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    '    (''evidence.submission_reflection'', 16, ''{}''::text[]),' || E'\n' || v_line);
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.submission_reflection (
  submission_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  author_id uuid NOT NULL,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000 AND text ~ '[^[:space:]]'),
  thread_ids uuid[] NOT NULL
    CHECK (cardinality(thread_ids) <= 50 AND array_position(thread_ids, NULL) IS NULL),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (submission_id, institution_id) REFERENCES evidence.submission (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX submission_reflection_author_idx ON evidence.submission_reflection (author_id, institution_id);
ALTER TABLE evidence.submission_reflection ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.submission_reflection FORCE ROW LEVEL SECURITY;
CREATE POLICY submission_reflection_owner ON evidence.submission_reflection
  TO ductus_evidence USING (true) WITH CHECK (true);
REVOKE ALL ON evidence.submission_reflection FROM PUBLIC, ductus_app;
CREATE TRIGGER submission_reflection_append_only BEFORE UPDATE OR DELETE ON evidence.submission_reflection
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
CREATE TRIGGER submission_reflection_no_truncate BEFORE TRUNCATE ON evidence.submission_reflection
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- The writer and the reader check no access: only the functions of ductus_identity below call them.
-- False when the submission already has a reflection.
CREATE FUNCTION app.submission_reflection_append(p_submission_id uuid, p_author_id uuid, p_text text, p_thread_ids uuid[])
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO evidence.submission_reflection (submission_id, institution_id, author_id, text, thread_ids)
  SELECT p_submission_id, a.institution_id, p_author_id, p_text, p_thread_ids
    FROM app.current_actor() a WHERE a.institution_id IS NOT NULL
  ON CONFLICT (submission_id) DO NOTHING;
  RETURN FOUND;
END
$$;
CREATE FUNCTION app.submission_reflections_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, withdrawn boolean, text text, thread_ids uuid[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.submission_id, c.attempt, c.revision, c.withdrawn, r.text, r.thread_ids
    FROM app.current_actor() a
    JOIN evidence.submission_reflection r ON r.institution_id = a.institution_id
    JOIN app.submission_contents_of(p_assignment_id, p_principal_id) c ON c.submission_id = r.submission_id
$$;
REVOKE ALL ON FUNCTION app.submission_reflection_append(uuid, uuid, text, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.submission_reflections_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_reflection_append(uuid, uuid, text, uuid[]) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.submission_reflections_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.my_submission_reflections(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, text text, thread_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.submission_id, r.attempt, r.revision, r.text, r.thread_ids
                 FROM app.submission_reflections_of(p_assignment_id, v_principal) r ORDER BY r.attempt;
END
$$;

CREATE FUNCTION app.teacher_submission_reflections(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (submission_id uuid, attempt integer, revision bigint, text text, thread_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- The one check of a reader of the student's work: it raises for everyone else.
  PERFORM 1 FROM app.teacher_submission_history(p_assignment_id, p_student_id);
  RETURN QUERY SELECT r.submission_id, r.attempt, r.revision, r.text, r.thread_ids
                 FROM app.submission_reflections_of(p_assignment_id, p_student_id) r
                WHERE NOT r.withdrawn ORDER BY r.attempt;
END
$$;

-- p_request_key as app.add_submission_note_with_key: the relation is checked before the key is taken, and
-- again when a repeat is answered.
CREATE FUNCTION app.add_submission_reflection(p_assignment_id uuid, p_submission_id uuid, p_text text,
                                              p_thread_ids uuid[], p_request_key uuid DEFAULT NULL)
RETURNS TABLE (attempt integer, revision bigint, text text, thread_ids uuid[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'student.submission-reflection.post';
  v_user uuid;
  v_institution uuid;
  v_principal uuid;
  v_key record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_principal := app.my_submission_principal(p_assignment_id);
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND 2000 OR p_text !~ '[^[:space:]]'
     OR p_thread_ids IS NULL OR cardinality(p_thread_ids) > 50 OR array_position(p_thread_ids, NULL) IS NOT NULL
     OR cardinality(p_thread_ids) <> (SELECT count(DISTINCT x.id) FROM unnest(p_thread_ids) AS x(id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
      'assignment', p_assignment_id, 'submission', p_submission_id, 'text', p_text, 'threads', p_thread_ids));
    IF v_key.replayed THEN
      -- A relation that ended while this waited must not learn from the key.
      RETURN QUERY SELECT r.attempt, r.revision, r.text, r.thread_ids
                     FROM app.my_submission_reflections(p_assignment_id) r
                    WHERE r.submission_id = v_key.outcome_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
      END IF;
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.submission_contents_of(p_assignment_id, v_principal) c
                  WHERE c.submission_id = p_submission_id AND NOT c.withdrawn) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- A thread of this work with a comment the student can see; an unpublished draft is refused as an unknown id.
  IF (SELECT count(*) FROM collaboration.comment_thread t
       WHERE t.id = ANY (p_thread_ids) AND t.institution_id = v_institution
         AND t.assignment_id = p_assignment_id AND t.owner_id = v_principal
         AND EXISTS (SELECT 1 FROM collaboration.comment m
                      WHERE m.thread_id = t.id AND m.institution_id = t.institution_id
                        AND m.published_at IS NOT NULL)) <> cardinality(p_thread_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT app.submission_reflection_append(p_submission_id, v_user, p_text, p_thread_ids) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_request_key IS NOT NULL THEN
    PERFORM institution.record_request_key(c_action, p_request_key, p_submission_id);
  END IF;
  RETURN QUERY SELECT r.attempt, r.revision, r.text, r.thread_ids
                 FROM app.submission_reflections_of(p_assignment_id, v_principal) r
                WHERE r.submission_id = p_submission_id;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_reflections(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_submission_reflections(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.add_submission_reflection(uuid, uuid, text, uuid[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_reflections(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_submission_reflections(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.add_submission_reflection(uuid, uuid, text, uuid[], uuid) TO ductus_app;

REVOKE REFERENCES ON identity.user_account FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE USAGE ON SCHEMA identity FROM ductus_evidence;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.add_submission_reflection(uuid, uuid, text, uuid[], uuid);
DROP FUNCTION app.teacher_submission_reflections(uuid, uuid);
DROP FUNCTION app.my_submission_reflections(uuid);
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''evidence.submission_reflection'', 16, ''{}''::text[]),' || E'\n', '');
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submission_reflections_of(uuid, uuid);
DROP FUNCTION app.submission_reflection_append(uuid, uuid, text, uuid[]);
DROP TABLE evidence.submission_reflection;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;
