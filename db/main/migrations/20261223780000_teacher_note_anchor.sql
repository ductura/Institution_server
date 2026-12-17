-- migrate:up
-- SRV-BILJESKE-RAD (Ductus#2074; LAB-EDITOR c.7660784257, prototype of the
-- teacher's review DAN-1622): the mentor's private notes of SRV-8B
-- (20261121120000, D-130) beside a work, a paragraph or a comment. Not a
-- second system of notes: the same table, the same author-only reading and
-- the same bound, with two more places a note may stand. Until now a note
-- stood on the work as a whole (no anchor) or on a quoted passage (a text
-- anchor). Now also:
--
--   paragraph_id   the node id of a paragraph, as a text anchor names it
--                  (is_text_anchor, nodeId), without a quoted passage;
--   thread_id      a comment thread of the same work that the author can
--                  see: one with a published comment, or the author's own
--                  draft (20261129100200). Another teacher's draft is as a
--                  thread that is not there.
--
-- At most one of anchor, paragraph_id and thread_id is set; none is a note on
-- the work as a whole. As before a note is the mentor's working record and not
-- a view of the work (Ductus docs/PRODUCT.md §5 rule 5): the student never
-- gets it from the server, it never enters the summary, an export or the
-- submission, it is not part of the access log (rule 17), and nothing here
-- writes the document, a revision, a segment, a receipt or a hash.
--
--   collaboration.teacher_note.paragraph_id     new, nullable
--   collaboration.teacher_note.thread_id        new, nullable; no foreign key,
--                                               as document_id: a comment
--                                               removed later leaves the note
--                                               and its id, nothing else
--   collaboration.create_teacher_note_v2        writes a note on the work, a
--                                               passage, a paragraph or a
--                                               comment
--   collaboration.list_teacher_notes_v2         the caller's own notes with
--                                               every kind of place
--   collaboration.list_teacher_notes            unchanged signature; a note
--                                               on a paragraph or a comment
--                                               is not in it, so an old reader
--                                               never takes one for a note on
--                                               the whole work
--
-- Access comes from the relation, never from the role alone (C-23): only a
-- teacher of the work (collaboration.actor_role, decided on every call), and
-- only the author reads a note. The institution, the author and the owner come
-- from the session and the document, never from a parameter. Errors carry no
-- input: ZD401 no session, ZD403 no relation (also for a document that is not
-- there), ZD422 invalid input: a text that is not a comment body, an anchor
-- that is not a text anchor, a paragraph id that is not a node id, more than
-- one place, a thread that is not one of this work the caller can see (one
-- answer for "not there", "another work" and "another's draft"), or a 501st
-- note of one author on one work.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.teacher_note
  ADD COLUMN paragraph_id uuid,
  ADD COLUMN thread_id uuid;
-- The table holds a few rows of working notes, none with the new columns set.
ALTER TABLE collaboration.teacher_note
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT teacher_note_paragraph_check CHECK (
    paragraph_id IS NULL
    OR paragraph_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  );
ALTER TABLE collaboration.teacher_note
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT teacher_note_one_place_check CHECK (num_nonnulls(anchor, paragraph_id, thread_id) <= 1);

-- The teacher of the work writes a private note on the work (no place), a
-- passage (p_anchor), a paragraph (p_paragraph_id) or a comment thread
-- (p_thread_id).
CREATE FUNCTION collaboration.create_teacher_note_v2(
  p_document_id text, p_body text, p_anchor jsonb, p_paragraph_id uuid, p_thread_id uuid
)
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
     OR (p_anchor IS NOT NULL AND NOT coalesce(collaboration.is_text_anchor(p_anchor), false))
     OR (p_paragraph_id IS NOT NULL
         AND p_paragraph_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
     OR num_nonnulls(p_anchor, p_paragraph_id, p_thread_id) > 1 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- A thread of this work the caller can see: one published comment, or a
  -- comment of the caller's own (a draft). Anything else is one answer.
  IF p_thread_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM collaboration.comment_thread t
      JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
     WHERE t.id = p_thread_id AND t.document_id = p_document_id AND t.institution_id = scope.institution_id
       AND (c.published_at IS NOT NULL OR c.author_id = actor.user_id)
  ) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The same lock and bound as create_teacher_note: 500 notes of one author
  -- on one work, whatever their place.
  PERFORM pg_advisory_xact_lock(hashtextextended('teacher_note:' || p_document_id || ':' || actor.user_id, 0));
  IF (SELECT count(*) >= 500 FROM collaboration.teacher_note n
       WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
         AND n.author_id = actor.user_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.teacher_note AS n
      (institution_id, document_id, assignment_id, owner_id, author_id, anchor, paragraph_id, thread_id, body)
    VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
            p_anchor, p_paragraph_id, p_thread_id, p_body)
    RETURNING n.id, n.created_at;
END
$$;

-- The caller's own notes on one work with their place, oldest first, then by
-- id. Only while the caller is a teacher of the work; another teacher's notes
-- never come.
CREATE FUNCTION collaboration.list_teacher_notes_v2(p_document_id text)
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

-- As before, but a note on a paragraph or a comment is not in it: this reader
-- knows only the anchor, and would show such a note as one on the whole work.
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

REVOKE ALL ON FUNCTION
  collaboration.create_teacher_note_v2(text, text, jsonb, uuid, uuid),
  collaboration.list_teacher_notes_v2(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_teacher_note_v2(text, text, jsonb, uuid, uuid),
  collaboration.list_teacher_notes_v2(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_teacher_notes_v2(text);
DROP FUNCTION collaboration.create_teacher_note_v2(text, text, jsonb, uuid, uuid);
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
       AND n.author_id = actor.user_id
     ORDER BY n.created_at, n.id;
END
$$;
-- A note on a paragraph or a comment has no place in the old table.
DELETE FROM collaboration.teacher_note WHERE paragraph_id IS NOT NULL OR thread_id IS NOT NULL;
ALTER TABLE collaboration.teacher_note DROP CONSTRAINT teacher_note_one_place_check;
ALTER TABLE collaboration.teacher_note DROP CONSTRAINT teacher_note_paragraph_check;
ALTER TABLE collaboration.teacher_note DROP COLUMN thread_id, DROP COLUMN paragraph_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
