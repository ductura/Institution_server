-- migrate:up
-- SRV-ED-KOM-VISE-MJESTA (ED-CIJELI, D56; Ductus#2063): one comment in
-- several places. The teacher of the work adds a further place (a text
-- anchor) to a thread a teacher opened, so one comment points at every passage
-- it is about ("Dodaj ovo mjesto"). The thread's own anchor stays its first
-- place; the further ones are kept in order in a table of their own and listed
-- with the thread as also (the also[] of the editor's comment model).
--
-- Additive: the comment tables, the other comment functions and their answers
-- stay as they are; list_comments gets one more column, also. Like a comment
-- itself (D-266) none of this writes the document, a revision, a segment, a
-- receipt or a hash. The server stores an anchor and never resolves it
-- against the content (as 20261017120000); the route checks a new place
-- against the current text, as it does for a new thread.
--
--   collaboration.comment_thread_place          the further places of a thread, in order
--   collaboration.add_comment_thread_place      the teacher adds one place
--   collaboration.list_comments                 as before, plus also
--
-- Access comes from the relation (C-23), decided on every call, as for
-- resolve, reopen and the confirmation (20261221500000): only the teacher of
-- the work adds a place; the student who owns the work is refused (ZD403);
-- anyone else, another institution's thread, a thread of another document, a
-- thread a student cannot see yet and a thread that does not exist read as
-- missing (ZD404). Errors carry no input: ZD401 no session, ZD422 an anchor
-- that is not a text anchor, ZD409 a thread that is resolved, has no place
-- (a general comment), is not opened by a teacher's published comment, holds
-- this place already or holds the most places.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- No row of the web role: it reaches a place only through the functions below.
-- A place goes with its thread (a discarded draft thread never has one, since
-- a place needs a published opening comment, but the cascade keeps it so).
CREATE TABLE collaboration.comment_thread_place (
  thread_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 20),
  anchor jsonb NOT NULL CHECK (collaboration.is_text_anchor(anchor)),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, position),
  FOREIGN KEY (thread_id, institution_id) REFERENCES collaboration.comment_thread (id, institution_id) ON DELETE CASCADE,
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX comment_thread_place_created_by_idx ON collaboration.comment_thread_place (created_by, institution_id);

-- Forced RLS with only the owner's policy, as the other comment tables.
ALTER TABLE collaboration.comment_thread_place ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.comment_thread_place FORCE ROW LEVEL SECURITY;
CREATE POLICY comment_thread_place_owner ON collaboration.comment_thread_place TO ductus_identity USING (true) WITH CHECK (true);

-- The teacher of the work adds a further place to a thread of the document.
CREATE FUNCTION collaboration.add_comment_thread_place(p_document_id text, p_thread_id uuid, p_anchor jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
  v_last integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c
   WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id AND c.document_id = p_document_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(collaboration.is_text_anchor(p_anchor), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The thread row is locked, so two places added at once get two positions.
  SELECT c.state, c.anchor INTO t.state, t.anchor
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  IF t.state = 'resolved' OR t.anchor IS NULL OR t.anchor = p_anchor
     OR NOT EXISTS (
       SELECT 1 FROM collaboration.comment x
       WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher' AND x.published_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id AND p.anchor = p_anchor) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT coalesce(max(p.position), 0) INTO v_last FROM collaboration.comment_thread_place p WHERE p.thread_id = t.id;
  IF v_last >= 20 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.comment_thread_place (thread_id, institution_id, position, anchor, created_by)
  VALUES (t.id, actor.institution_id, v_last + 1, p_anchor, actor.user_id);
  UPDATE collaboration.comment_thread c SET updated_at = now() WHERE c.id = t.id;
END
$$;

-- The published comments, as before (20261221500000), plus the further places
-- of the thread in order: on the opening comment, like anchor, and an empty
-- array on every other one. A new column changes the result type, so the
-- function is dropped and made again with its grant, as 20261221500000 did.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.list_comments(text);
CREATE FUNCTION collaboration.list_comments(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean, also jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.id, c.id, c.position, c.author_role, c.author_id = actor.user_id, c.body,
           CASE WHEN c.position = 1 THEN t.anchor END, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', c.deleted_at, timestamptz '2000-01-01 00:00:00+00'),
           t.revision, c.kind, t.confirmed_at IS NOT NULL,
           CASE WHEN c.position = 1 THEN coalesce(
             (SELECT jsonb_agg(p.anchor ORDER BY p.position) FROM collaboration.comment_thread_place p
               WHERE p.thread_id = t.id AND p.institution_id = t.institution_id), '[]'::jsonb)
             ELSE '[]'::jsonb END
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND c.published_at IS NOT NULL
    ORDER BY t.created_at, t.id, c.position;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.add_comment_thread_place(text, uuid, jsonb),
  collaboration.list_comments(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.add_comment_thread_place(text, uuid, jsonb),
  collaboration.list_comments(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- A further place exists only after this migration and goes with its table.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.add_comment_thread_place(text, uuid, jsonb);

DROP FUNCTION collaboration.list_comments(text);
CREATE FUNCTION collaboration.list_comments(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text,
  confirmed boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT t.id, c.id, c.position, c.author_role, c.author_id = actor.user_id, c.body,
           CASE WHEN c.position = 1 THEN t.anchor END, t.state,
           date_bin('5 minutes', c.created_at, timestamptz '2000-01-01 00:00:00+00'),
           date_bin('5 minutes', c.deleted_at, timestamptz '2000-01-01 00:00:00+00'),
           t.revision, c.kind, t.confirmed_at IS NOT NULL
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND c.published_at IS NOT NULL
    ORDER BY t.created_at, t.id, c.position;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_comments(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_comments(text) TO ductus_app;

DROP TABLE collaboration.comment_thread_place;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
