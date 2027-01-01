-- migrate:up
-- OC-22: a teacher of the work links one comment thread a teacher opened to one
-- criterion of the assignment's rubric, by hand. The thread keeps its place in
-- the text, so it carries both. The link holds no level, number or reason:
-- it changes no mark, no published assessment and nothing of the submitted work.
--
-- The criterion is taken from the rubric version in force (0 are the six
-- default criteria the student reads while the teacher set none) and is kept
-- with that version, as for an interview question (20261229100000).
--
-- Who reads the criterion: whoever reads the comment and is a teacher who reads
-- the rubric of the assignment, or the student while that same criterion (id and
-- title) is in the rubric they read now. Otherwise it is null.
--
-- Errors, in this order: ZD401 no session, ZD404 no relation or a thread the
-- caller does not see (another teacher's draft too), ZD403 the student and a
-- teacher who does not read the rubric, ZD422 a criterion that is not in the
-- version in force, ZD409 a resolved thread or one a student opened.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.comment_thread
  ADD COLUMN rubric_version integer,
  ADD COLUMN criterion_id text;
-- Validated by the next migration, after this lock is released.
ALTER TABLE collaboration.comment_thread
  ADD CONSTRAINT comment_thread_criterion_check CHECK (
    num_nulls(rubric_version, criterion_id) IN (0, 2)
    AND (criterion_id IS NULL OR (rubric_version >= 0 AND criterion_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'))
  ) NOT VALID;

-- The linked criterion as the caller may read it, or null. Called only by the
-- lists below, which decide first who reads the thread.
CREATE FUNCTION collaboration.comment_thread_criterion(p_thread_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object('rubricVersion', t.rubric_version, 'criterionId', t.criterion_id, 'title', l.title)
    FROM collaboration.comment_thread t
   CROSS JOIN LATERAL (SELECT institution.rubric_criterion_title(t.assignment_id, t.rubric_version, t.criterion_id) AS title) l
   WHERE t.id = p_thread_id AND t.criterion_id IS NOT NULL
     AND CASE institution.assignment_rubric_role(t.assignment_id)
           WHEN 'teacher' THEN true
           WHEN 'student' THEN EXISTS (
             SELECT 1 FROM collaboration.rubric_criterion_ids(t.assignment_id) c
              WHERE c.criterion_id = t.criterion_id
                AND institution.rubric_criterion_title(t.assignment_id, c.rubric_version, c.criterion_id) = l.title)
           ELSE false END
$$;

-- Links the thread to a criterion, or removes the link when both are null.
CREATE FUNCTION collaboration.set_comment_thread_criterion(
  p_document_id text, p_thread_id uuid, p_rubric_version integer, p_criterion_id text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t collaboration.comment_thread%ROWTYPE;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  -- A thread that is still a draft is seen by its author alone.
  IF t.id IS NULL OR v_role IS NULL OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id
          AND (x.published_at IS NOT NULL OR (v_role = 'teacher' AND x.author_id = actor.user_id))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' OR institution.assignment_rubric_role(t.assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF num_nulls(p_rubric_version, p_criterion_id) = 1
     OR (p_criterion_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM collaboration.rubric_criterion_ids(t.assignment_id) r
            WHERE r.rubric_version = p_rubric_version AND r.criterion_id = p_criterion_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The row is locked, so a thread resolved meanwhile takes no link.
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id FOR UPDATE;
  IF t.id IS NULL OR t.state = 'resolved' OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
        WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The same link again changes nothing.
  IF (t.rubric_version, t.criterion_id) IS DISTINCT FROM (p_rubric_version, p_criterion_id) THEN
    UPDATE collaboration.comment_thread c
       SET rubric_version = p_rubric_version, criterion_id = p_criterion_id, updated_at = now()
     WHERE c.id = t.id;
  END IF;
END
$$;

-- list_comments_v3 with the criterion on the opening comment.
CREATE FUNCTION collaboration.list_comments_v4(p_document_id text)
RETURNS TABLE (thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
               body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz,
               revision bigint, kind text, confirmed boolean, also jsonb,
               suggestion_id uuid, suggestion_text text, suggestion_state text, place jsonb, criterion jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.thread_id, l.comment_id, l.comment_position, l.author_role, l.is_own, l.body, l.anchor, l.state,
         l.created_window, l.deleted_window, l.revision, l.kind, l.confirmed, l.also,
         l.suggestion_id, l.suggestion_text, l.suggestion_state, l.place,
         CASE WHEN l.comment_position = 1 THEN collaboration.comment_thread_criterion(l.thread_id) END
  FROM collaboration.list_comments_v3(p_document_id) WITH ORDINALITY AS l
  ORDER BY l.ordinality
$$;

-- list_comment_drafts with the criterion on a draft that opens a thread.
CREATE FUNCTION collaboration.list_comment_drafts_v2(p_document_id text)
RETURNS TABLE (thread_id uuid, comment_id uuid, comment_position integer, body text, anchor jsonb, state text,
               created_window timestamptz, kind text, criterion jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.thread_id, l.comment_id, l.comment_position, l.body, l.anchor, l.state, l.created_window, l.kind,
         CASE WHEN l.comment_position = 1 THEN collaboration.comment_thread_criterion(l.thread_id) END
  FROM collaboration.list_comment_drafts(p_document_id) WITH ORDINALITY AS l
  ORDER BY l.ordinality
$$;

REVOKE ALL ON FUNCTION collaboration.comment_thread_criterion(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.set_comment_thread_criterion(text, uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.list_comments_v4(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.list_comment_drafts_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.set_comment_thread_criterion(text, uuid, integer, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.list_comments_v4(text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.list_comment_drafts_v2(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_comment_drafts_v2(text);
DROP FUNCTION collaboration.list_comments_v4(text);
DROP FUNCTION collaboration.set_comment_thread_criterion(text, uuid, integer, text);
DROP FUNCTION collaboration.comment_thread_criterion(uuid);
ALTER TABLE collaboration.comment_thread
  DROP CONSTRAINT comment_thread_criterion_check, DROP COLUMN rubric_version, DROP COLUMN criterion_id;
RESET ROLE;
