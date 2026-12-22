-- migrate:up
-- ED-OGL-18-MJESTO-SRV: the field "Mjesto" of a teacher's new comment. Beside
-- the whole work (no anchor) and a marked text (a text anchor, 20261017120000)
-- a thread can now stand on
--
--   {"type": "title", "quote": ...}                the title of the work
--   {"type": "node", "nodeId": ..., "quote": ...}  one whole node of the text:
--                                                  a paragraph or an object
--
-- A text anchor cannot say either: the title is no node of the document, a
-- paragraph may be longer than a quote, and an object has no text to quote.
-- The place is a column of its own and the anchor of such a thread stays null,
-- so every reader that knows only text anchors sees a general comment and
-- never an anchor of a shape it does not know.
--
-- Additive: the other comment functions and their answers stay as they are.
-- Like a comment itself (D-266) none of this writes the document, a revision,
-- a segment, a receipt or a hash.
--
--   collaboration.comment_thread.place          null for a general or an anchored thread
--   collaboration.is_comment_place              the shape of a place
--   collaboration.create_placed_comment         the teacher opens a thread on a place
--   collaboration.list_comments_v3              list_comments_v2, plus the place
--
-- Access comes from the relation (C-23), decided on every call and before
-- anything else is looked at: only the teacher of the work writes a place;
-- the student who owns the work and everybody else are ZD403, also for a
-- document that does not exist. Errors carry no input: ZD401 no session,
-- ZD422 an invalid body, place, kind or revision, ZD409 a title that is not
-- the work's now. A node is stored as it comes; the route checks it against
-- the current text, as it does for a text anchor.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Exactly the keys of its type. The quote is what the place held when the
-- comment was written, at most 500 characters under the character rule of a
-- text anchor's quote; it is empty only for a node without text.
CREATE FUNCTION collaboration.is_comment_place(p_place jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_keys text[];
BEGIN
  IF jsonb_typeof(p_place) IS DISTINCT FROM 'object' THEN
    RETURN false;
  END IF;
  SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(p_place) k;
  IF jsonb_typeof(p_place->'type') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_place->'quote') IS DISTINCT FROM 'string'
     OR char_length(p_place->>'quote') > 500
     OR translate(p_place->>'quote', E'\n\t', '') ~ '[[:cntrl:]]'
     OR (p_place->>'quote') ~ E'[\u202A-\u202E\u2066-\u2069]' THEN
    RETURN false;
  END IF;
  IF p_place->>'type' = 'title' THEN
    RETURN v_keys = ARRAY['quote', 'type'] AND p_place->>'quote' <> '';
  END IF;
  RETURN p_place->>'type' = 'node'
    AND v_keys = ARRAY['nodeId', 'quote', 'type']
    AND jsonb_typeof(p_place->'nodeId') = 'string'
    AND (p_place->>'nodeId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
END
$$;
REVOKE ALL ON FUNCTION collaboration.is_comment_place(jsonb) FROM PUBLIC;

-- A thread has a text anchor, a place or neither, never both.
ALTER TABLE collaboration.comment_thread
  ADD COLUMN place jsonb,
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT comment_thread_place_check
    CHECK (place IS NULL OR (anchor IS NULL AND collaboration.is_comment_place(place)));

-- The teacher of the work opens a published thread on a place, with a kind or
-- none. The body, the revision and the kind are checked by the functions of
-- the same comment without a place, so those rules stay in one place.
CREATE FUNCTION collaboration.create_placed_comment(
  p_document_id text, p_body text, p_place jsonb, p_revision bigint, p_kind text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_title text;
  v_thread uuid;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_comment_place(p_place), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_place->>'type' = 'title' THEN
    -- The title the student gave the work, or the assignment's while there is none.
    SELECT coalesce(
      (SELECT w.title FROM institution.work_profile w
        WHERE w.assignment_id = scope.assignment_id AND w.student_id = scope.principal_id
          AND w.institution_id = scope.institution_id),
      (SELECT v.title FROM institution.assignment a
         JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
        WHERE a.id = scope.assignment_id AND a.institution_id = scope.institution_id)) INTO v_title;
    IF left(v_title, 500) IS DISTINCT FROM p_place->>'quote' THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  IF p_kind IS NULL THEN
    v_thread := collaboration.create_revision_comment(p_document_id, p_body, NULL, p_revision);
  ELSE
    v_thread := collaboration.create_typed_comment(p_document_id, p_body, NULL, p_revision, p_kind, NULL, NULL);
  END IF;
  UPDATE collaboration.comment_thread t SET place = p_place
   WHERE t.id = v_thread AND t.institution_id = scope.institution_id;
  RETURN v_thread;
END
$$;

-- The published comments as list_comments_v2 answers them, in its order, plus
-- the thread's place on the opening comment; null on every other one.
CREATE FUNCTION collaboration.list_comments_v3(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean, also jsonb, suggestion_id uuid, suggestion_text text, suggestion_state text, place jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.thread_id, l.comment_id, l.comment_position, l.author_role, l.is_own, l.body, l.anchor, l.state,
         l.created_window, l.deleted_window, l.revision, l.kind, l.confirmed, l.also,
         l.suggestion_id, l.suggestion_text, l.suggestion_state, t.place
  FROM collaboration.list_comments_v2(p_document_id) WITH ORDINALITY AS l
  LEFT JOIN collaboration.comment_thread t ON t.id = l.thread_id AND l.comment_position = 1
  ORDER BY l.ordinality
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_placed_comment(text, text, jsonb, bigint, text),
  collaboration.list_comments_v3(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_placed_comment(text, text, jsonb, bigint, text),
  collaboration.list_comments_v3(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- A thread on a place stays, as a general comment.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_comments_v3(text);
DROP FUNCTION collaboration.create_placed_comment(text, text, jsonb, bigint, text);
ALTER TABLE collaboration.comment_thread DROP COLUMN place;
DROP FUNCTION collaboration.is_comment_place(jsonb);
RESET ROLE;
