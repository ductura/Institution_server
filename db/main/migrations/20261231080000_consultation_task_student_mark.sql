-- migrate:up
-- IDE-R19-SRV: the student says of an agreed task of a consultation that it is done, in a record of its own with
-- who and when. The mark of the mentor (collaboration.consultation_task_mark, 20261216130000), its functions and
-- its answers stay as they are; neither mark is ever read as the other.
--
--   collaboration.consultation_task_student_mark   append only: done or not done from its moment on; the newest is
--                   the state. No row: the student has marked nothing.
--
--   collaboration.mark_consultation_task_by_student   the student of the work marks a task of the work; a mark equal
--                   to the state in force adds nothing and keeps its time and author. Returns the task id.
--   collaboration.list_consultation_task_student_marks   every agreed task of the work with the student's state, in
--                   the order of list_consultation_tasks; the same rows for the student and the teacher of the work.
--
-- Who may (C-23): collaboration.consultation_relation, as every function of the agreed tasks. A current member of a
-- team is the student of the team's shared work, so the name says which of them marked. While the assignment hides
-- the names (collaboration.anonymous_grading_hides), its teacher reads the marks without one. Errors: ZD401 no session,
-- ZD403 no relation, not the student, or a task of another work, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.consultation_task_student_mark (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  done boolean NOT NULL,
  author_id uuid NOT NULL,
  -- The clock, not the start of the statement: a call that waited for the task records when it marked it.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (task_id, institution_id) REFERENCES collaboration.consultation_task (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX consultation_task_student_mark_task_idx
  ON collaboration.consultation_task_student_mark (task_id, created_at DESC, id DESC);
ALTER TABLE collaboration.consultation_task_student_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.consultation_task_student_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY consultation_task_student_mark_owner ON collaboration.consultation_task_student_mark
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.consultation_task_student_mark FROM PUBLIC, ductus_app;
CREATE TRIGGER consultation_task_student_mark_append_only
  BEFORE UPDATE OR DELETE ON collaboration.consultation_task_student_mark
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_consultation_change();
CREATE TRIGGER consultation_task_student_mark_no_truncate
  BEFORE TRUNCATE ON collaboration.consultation_task_student_mark
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_consultation_change();

CREATE FUNCTION collaboration.mark_consultation_task_by_student(p_document_id text, p_task_id uuid, p_done boolean)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
  t record;
  v_current boolean;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF rel.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One marker at a time, so the comparison below sees the last mark.
  SELECT k.id, k.institution_id INTO t FROM collaboration.consultation_task k
    JOIN collaboration.consultation_record c ON c.id = k.record_id AND c.institution_id = k.institution_id
   WHERE k.id = p_task_id AND c.document_id = p_document_id AND k.institution_id = rel.institution_id
     FOR UPDATE OF k;
  IF t.id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_done IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT m.done INTO v_current FROM collaboration.consultation_task_student_mark m
   WHERE m.task_id = t.id AND m.institution_id = t.institution_id
   ORDER BY m.created_at DESC, m.id DESC LIMIT 1;
  IF coalesce(v_current, false) IS DISTINCT FROM p_done THEN
    INSERT INTO collaboration.consultation_task_student_mark (task_id, institution_id, done, author_id)
    VALUES (t.id, t.institution_id, p_done, rel.user_id);
  END IF;
  RETURN t.id;
END
$$;

CREATE FUNCTION collaboration.list_consultation_task_student_marks(p_document_id text)
RETURNS TABLE (task_id uuid, done boolean, marked_at timestamptz, given_name text, family_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  rel record;
  v_hidden boolean;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  -- Always false for the student of the work.
  SELECT collaboration.anonymous_grading_hides(s.assignment_id) INTO STRICT v_hidden
    FROM collaboration.document_scope(p_document_id) s;
  RETURN QUERY
    SELECT t.id, coalesce(m.done, false), pg_catalog.date_trunc('minute', m.created_at, 'UTC'),
           p.given_name, p.family_name
      FROM collaboration.consultation_task t
      JOIN collaboration.consultation_record r ON r.id = t.record_id AND r.institution_id = t.institution_id
      LEFT JOIN LATERAL (
        SELECT k.done, k.created_at, k.author_id FROM collaboration.consultation_task_student_mark k
         WHERE k.task_id = t.id AND k.institution_id = t.institution_id
         ORDER BY k.created_at DESC, k.id DESC LIMIT 1
      ) m ON true
      LEFT JOIN identity.person_name p ON p.institution_id = t.institution_id AND p.user_id = m.author_id AND NOT v_hidden
     WHERE r.document_id = p_document_id AND r.institution_id = rel.institution_id
     ORDER BY r.held_on, r.created_at, r.id, t.position;
END
$$;

REVOKE ALL ON FUNCTION collaboration.mark_consultation_task_by_student(text, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.list_consultation_task_student_marks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.mark_consultation_task_by_student(text, uuid, boolean) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.list_consultation_task_student_marks(text) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''collaboration.consultation_task_mark'', 18, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'IDE-R19-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''collaboration.consultation_task_student_mark'', 18, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''collaboration.consultation_task_student_mark'', 18, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION collaboration.list_consultation_task_student_marks(text);
DROP FUNCTION collaboration.mark_consultation_task_by_student(text, uuid, boolean);
DROP TABLE collaboration.consultation_task_student_mark;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;
