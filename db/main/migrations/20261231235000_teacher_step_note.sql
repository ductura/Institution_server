-- migrate:up
-- R-3: a teacher's private note on one step of the replay of a work. Not a
-- second system of notes: the table, the author-only reading and the bound of
-- 20261121120000 and 20261223780000, with one more place a note may stand:
--
--   event_id   the step as the replay names it, step-note/<hash of the
--              segment>/<sequence of the event>/<step>. It is a place and not a
--              claim: the identity role has no right on the evidence schema,
--              so the form is checked and not whether the work has the step. A
--              note on a step that is not there tells its author nothing.
--
-- As before at most one place is set, and a note is the teacher's working
-- record: the student never gets it, it enters no summary, export, submission
-- or access log, and nothing here writes the document or its evidence.
--
--   collaboration.teacher_note.event_id           new, nullable
--   collaboration.create_teacher_step_note        writes a note on a step
--   collaboration.list_teacher_notes_v3           the caller's own notes with
--                                                 every kind of place
--   collaboration.list_teacher_notes, _v2         same signatures; a note on a
--                                                 step is in neither, so a
--                                                 reader that does not know the
--                                                 step never shows such a note
--                                                 as one on the whole work
--
-- Access comes from the relation (C-23) and the scope from the session and the
-- document, as in the two migrations above. Errors carry no input: ZD401 no
-- session, ZD403 no relation or no such document, ZD422 a text that is not a
-- comment body, an id that is not a step or a 501st note.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.teacher_note ADD COLUMN event_id text;
-- The table holds a few rows of working notes, none with the new column set.
ALTER TABLE collaboration.teacher_note
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT teacher_note_event_check CHECK (
    event_id IS NULL
    OR event_id ~ '^step-note/[0-9a-f]{64}/(0|[1-9][0-9]{0,8})/(0|[1-9][0-9]{0,8})$'
  );
ALTER TABLE collaboration.teacher_note
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT teacher_note_one_place_event_check CHECK (
    event_id IS NULL OR num_nonnulls(anchor, paragraph_id, thread_id) = 0
  );

-- The teacher of the work writes a private note on one step of its replay.
CREATE FUNCTION collaboration.create_teacher_step_note(p_document_id text, p_body text, p_event_id text)
RETURNS TABLE (note_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR NOT coalesce(p_event_id ~ '^step-note/[0-9a-f]{64}/(0|[1-9][0-9]{0,8})/(0|[1-9][0-9]{0,8})$', false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The same lock and bound as the other two writers: 500 notes of one author
  -- on one work, whatever their place.
  PERFORM pg_advisory_xact_lock(hashtextextended('teacher_note:' || p_document_id || ':' || actor.user_id, 0));
  IF (SELECT count(*) >= 500 FROM collaboration.teacher_note n
       WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
         AND n.author_id = actor.user_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.teacher_note AS n
      (institution_id, document_id, assignment_id, owner_id, author_id, event_id, body)
    VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
            p_event_id, p_body)
    RETURNING n.id, n.created_at;
END
$$;

-- The caller's own notes on one work with their place, a step included, oldest
-- first, then by id. Only while the caller is a teacher of the work.
CREATE FUNCTION collaboration.list_teacher_notes_v3(p_document_id text)
RETURNS TABLE (note_id uuid, body text, anchor jsonb, paragraph_id uuid, thread_id uuid, event_id text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.body, n.anchor, n.paragraph_id, n.thread_id, n.event_id, n.created_at
      FROM collaboration.teacher_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.author_id = actor.user_id
     ORDER BY n.created_at, n.id;
END
$$;

-- As before, without the notes on a step, which these two readers do not know.
CREATE OR REPLACE FUNCTION collaboration.list_teacher_notes_v2(p_document_id text)
RETURNS TABLE (note_id uuid, body text, anchor jsonb, paragraph_id uuid, thread_id uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.body, n.anchor, n.paragraph_id, n.thread_id, n.created_at
      FROM collaboration.teacher_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.author_id = actor.user_id AND n.event_id IS NULL
     ORDER BY n.created_at, n.id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_teacher_notes(p_document_id text)
RETURNS TABLE (note_id uuid, body text, anchor jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.body, n.anchor, n.created_at
      FROM collaboration.teacher_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.author_id = actor.user_id AND n.paragraph_id IS NULL AND n.thread_id IS NULL AND n.event_id IS NULL
     ORDER BY n.created_at, n.id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_teacher_step_note(text, text, text),
  collaboration.list_teacher_notes_v3(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_teacher_step_note(text, text, text),
  collaboration.list_teacher_notes_v3(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_teacher_notes_v3(text);
DROP FUNCTION collaboration.create_teacher_step_note(text, text, text);
CREATE OR REPLACE FUNCTION collaboration.list_teacher_notes_v2(p_document_id text)
RETURNS TABLE (note_id uuid, body text, anchor jsonb, paragraph_id uuid, thread_id uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.body, n.anchor, n.paragraph_id, n.thread_id, n.created_at
      FROM collaboration.teacher_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.author_id = actor.user_id
     ORDER BY n.created_at, n.id;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.list_teacher_notes(p_document_id text)
RETURNS TABLE (note_id uuid, body text, anchor jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT n.id, n.body, n.anchor, n.created_at
      FROM collaboration.teacher_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.author_id = actor.user_id AND n.paragraph_id IS NULL AND n.thread_id IS NULL
     ORDER BY n.created_at, n.id;
END
$$;

-- A note on a step has no place in the old table.
DELETE FROM collaboration.teacher_note WHERE event_id IS NOT NULL;
ALTER TABLE collaboration.teacher_note DROP CONSTRAINT teacher_note_one_place_event_check;
ALTER TABLE collaboration.teacher_note DROP CONSTRAINT teacher_note_event_check;
ALTER TABLE collaboration.teacher_note DROP COLUMN event_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
