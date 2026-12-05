-- migrate:up
-- ED-D-PRIJEDLOG-SRV (ED-CIJELI): a comment that carries a text suggestion.
-- The teacher of the work opens a comment thread on a quote and, in the same
-- call, suggests the text that replaces the quote. One transaction writes the
-- thread with its opening comment and a row of collaboration.suggestion
-- (20261220190000) with the same anchor, linked to the thread. The student
-- owner still decides the suggestion through the suggestion functions; the
-- decision is listed with the thread.
--
-- Additive: the comment and suggestion functions stay as they are. Two thin
-- functions call them, so every check of access and input stays where it is:
--
--   collaboration.suggestion.thread_id           the thread a suggestion was made with, or null
--   collaboration.create_suggestion_comment      create_revision_comment, then create_suggestion, then the link
--   collaboration.list_comments_v2               list_comments, plus the suggestion of the opening comment
--
-- Access and errors are those of the two functions called, in this order:
-- create_revision_comment refuses anyone without a relation to the work
-- (ZD403) and an invalid body, anchor or revision (ZD422); create_suggestion
-- refuses the student owner (ZD403), an invalid text, a text equal to the
-- quote and a thread without an anchor (ZD422), a submitted work, a live
-- state other than p_base_hash and the 500th suggestion (ZD409). Any refusal
-- rolls the whole call back, so no thread is left without its suggestion.
--
-- The suggestion takes the anchor the thread is created with. Further places
-- added later (20261221520000) belong to the comment only, never to the
-- suggestion.
--
-- Deleting: no function removes a thread that has a suggestion. delete_comment
-- (20261111120000) marks the student's own comment deleted and keeps the row,
-- and only the student deletes, so a teacher's opening comment stays;
-- discard_comment_draft (20261129100200) removes only a thread whose opening
-- comment is an unpublished draft, and a thread made here is published at once;
-- retention (delete_revision_requests) removes the suggestions of a document
-- and never a thread. The key therefore neither cascades nor nulls (033): a
-- suggestion outlives a deleted comment, and a thread with a suggestion cannot
-- be removed before its suggestion.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.suggestion
  ADD COLUMN thread_id uuid,
  -- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
  ADD CONSTRAINT suggestion_thread_fkey
    FOREIGN KEY (thread_id, institution_id) REFERENCES collaboration.comment_thread (id, institution_id);
-- One suggestion per thread; the index also serves the key and the list.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX suggestion_thread_idx ON collaboration.suggestion (thread_id, institution_id)
  WHERE thread_id IS NOT NULL;

-- The thread first: it answers ZD403 for anyone without a relation, where
-- create_suggestion would answer ZD404. The live hash comes from the route,
-- which reads it with the anchor check (read_live_state).
CREATE FUNCTION collaboration.create_suggestion_comment(
  p_document_id text, p_body text, p_anchor jsonb, p_revision bigint, p_text text, p_base_hash text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_thread uuid;
  v_suggestion uuid;
BEGIN
  v_thread := collaboration.create_revision_comment(p_document_id, p_body, p_anchor, p_revision);
  v_suggestion := collaboration.create_suggestion(p_document_id, p_anchor, p_text, p_base_hash);
  UPDATE collaboration.suggestion s SET thread_id = v_thread WHERE s.id = v_suggestion;
  RETURN v_thread;
END
$$;

-- The published comments as list_comments answers them, in its order, plus
-- the thread's suggestion on the opening comment: its id, text and state,
-- also after the student decided it. Every other comment has nulls.
CREATE FUNCTION collaboration.list_comments_v2(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean, also jsonb, suggestion_id uuid, suggestion_text text, suggestion_state text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.thread_id, l.comment_id, l.comment_position, l.author_role, l.is_own, l.body, l.anchor, l.state,
         l.created_window, l.deleted_window, l.revision, l.kind, l.confirmed, l.also,
         s.id, s.text, s.state
  FROM collaboration.list_comments(p_document_id) WITH ORDINALITY AS l
  LEFT JOIN collaboration.suggestion s ON s.thread_id = l.thread_id AND l.comment_position = 1
  ORDER BY l.ordinality
$$;

REVOKE ALL ON FUNCTION
  collaboration.create_suggestion_comment(text, text, jsonb, bigint, text, text),
  collaboration.list_comments_v2(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.create_suggestion_comment(text, text, jsonb, bigint, text, text),
  collaboration.list_comments_v2(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The link goes with its column; the suggestions themselves stay.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.list_comments_v2(text);
DROP FUNCTION collaboration.create_suggestion_comment(text, text, jsonb, bigint, text, text);
DROP INDEX collaboration.suggestion_thread_idx;
ALTER TABLE collaboration.suggestion DROP COLUMN thread_id;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
