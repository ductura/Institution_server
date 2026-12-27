-- R-13-SRV (docs/contracts/replay-moments-v1.md): where the comments and the
-- declarations of a work stand in its replay. Everything is already kept; this
-- migration only reads it, so no table, row or right on a table changes:
--   * app.replay_comment_revision: the revision a comment stands at;
--   * app.replay_declaration_marks: the submissions that carried a declaration;
--   * app.read_replay_moments: both, for who may read the replay.
-- The answer has no text, author, time or id of a submission or a person.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

SET LOCAL ROLE ductus_evidence;

-- The later of the revision the thread was written on and the last revision saved
-- when the shown window of the comment began. The caller passes that window and
-- never the exact time, so the place says no more than the list of comments does.
-- As the replay, it ends at the live submission. 0: before the first saved revision.
-- The institution comes from the session; the caller has already checked access.
CREATE FUNCTION app.replay_comment_revision(p_document_id text, p_thread_revision bigint, p_window timestamptz)
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT least(
    greatest(p_thread_revision, 0,
      (SELECT d.revision FROM evidence.document_revision d
        WHERE d.document_id = p_document_id AND d.institution_id = a.institution_id
          AND d.created_at <= p_window
        ORDER BY d.revision DESC LIMIT 1)),
    (SELECT max(x.revision) FROM evidence.submission_request r
       JOIN evidence.submission x ON x.submission_request_id = r.id AND x.institution_id = r.institution_id
      WHERE r.document_id = p_document_id AND r.institution_id = a.institution_id
        AND NOT evidence.submission_withdrawn(x.id)))
    FROM app.current_actor() a
$$;
REVOKE ALL ON FUNCTION app.replay_comment_revision(text, bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_comment_revision(text, bigint, timestamptz) TO ductus_identity;

-- The recorded submissions of the document that carried a confirmed declaration,
-- every one or only the live one. A draft and a request never recorded are not here.
CREATE FUNCTION app.replay_declaration_marks(p_document_id text, p_every boolean)
RETURNS TABLE (attempt integer, revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.attempt, x.revision
    FROM app.current_actor() a
    JOIN evidence.submission_request r ON r.institution_id = a.institution_id
    JOIN evidence.submission x ON x.submission_request_id = r.id AND x.institution_id = r.institution_id
    JOIN declaration.statement s ON s.id = r.declaration_version_id AND s.institution_id = r.institution_id
   WHERE r.document_id = p_document_id AND s.content_sha256 = r.declaration_sha256
     AND (p_every OR NOT evidence.submission_withdrawn(x.id))
$$;
REVOKE ALL ON FUNCTION app.replay_declaration_marks(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_declaration_marks(text, boolean) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- ZD401 without an open session, one ZD403 for no access and an unknown work.
-- A teacher's read is logged as the replay. The comments are the published ones
-- that are not deleted, in the order of collaboration.list_comments. Declarations:
-- the student whose work it is gets every submission; the teacher or the mentor
-- only the one app.teacher_declaration shows, on its conditions; a teacher of the
-- seminar group and another member of the team get none.
CREATE FUNCTION app.read_replay_moments(p_document_id text)
RETURNS TABLE (kind text, thread_id uuid, comment_id uuid, attempt integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_role text;
  v_every boolean;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY
    SELECT 'comment'::text, t.id, c.id, NULL::integer,
           app.replay_comment_revision(p_document_id, t.revision,
             date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'))
      FROM collaboration.comment_thread t
      JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
     WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
       AND c.published_at IS NOT NULL AND c.deleted_at IS NULL
     ORDER BY t.created_at, t.id, c.position;
  IF v_role = 'student' AND v_scope.principal_id = v_actor.user_id THEN
    v_every := true;
  ELSIF v_role = 'teacher'
    AND audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IN ('teacher', 'mentor')
    AND EXISTS (
      SELECT 1 FROM institution.assignment s
       WHERE s.id = v_scope.assignment_id AND s.institution_id = v_scope.institution_id
         AND (EXISTS (SELECT 1 FROM institution.course_member m
                       WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                         AND m.user_id = v_scope.principal_id AND m.role = 'student')
              OR EXISTS (SELECT 1 FROM institution.mentorship ms
                          WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id
                            AND ms.student_id = v_scope.principal_id))) THEN
    v_every := false;
  ELSE
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'declaration'::text, NULL::uuid, NULL::uuid, d.attempt, d.revision
      FROM app.replay_declaration_marks(p_document_id, v_every) d
     ORDER BY d.attempt;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_moments(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_moments(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_moments(text);
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_declaration_marks(text, boolean);
DROP FUNCTION app.replay_comment_revision(text, bigint, timestamptz);
RESET ROLE;
