-- migrate:up
-- SRV-ED-KOM-POTVRDA (ED-CIJELI, D47; Ductus#2063): closing a mandatory
-- comment in two steps. A thread a teacher opened with a comment of kind must
-- (D43, D62) that is resolved waits for the confirmation of the teacher of the
-- work: the teacher confirms it ("Potvrdi rješenje") or sends it back to the
-- student ("Vrati studentu") with an optional note. Sending back reopens the
-- thread, so it is the student's turn again, and the note is the teacher's
-- reply in it. Every change of the thread's state (resolve, reopen, send back)
-- clears an earlier confirmation, so a confirmation always belongs to the
-- resolution it confirms.
--
-- Additive: the comment table, the other comment functions and their answers
-- stay as they are; list_comments gets one more column, confirmed. Like a
-- comment itself (D-266) none of this writes the document, a revision, a
-- segment, a receipt or a hash.
--
--   collaboration.comment_thread.confirmed_at       null = not confirmed
--   collaboration.comment_thread.confirmed_by       the teacher who confirmed
--   collaboration.set_thread_state                  as before, and it clears the confirmation
--   collaboration.confirmation_thread               the thread of a confirmation step (internal)
--   collaboration.confirm_comment_thread            the teacher confirms a resolved must thread
--   collaboration.send_back_comment_thread          the teacher sends it back, with a note or none
--   collaboration.list_comments                     as before, plus confirmed
--
-- Access comes from the relation (C-23), as for resolve and reopen:
-- collaboration.actor_role, decided on every call. Only the teacher of the
-- work takes these steps; the student who owns the work is refused (ZD403);
-- anyone else, another institution's thread, a thread a student cannot see
-- yet and a thread that does not exist read as missing (ZD404). Errors carry
-- no input: ZD401 no session, ZD409 a thread that is not a published must
-- thread of a teacher, resolved and not yet confirmed (or a full thread for
-- the note), ZD422 a note that is not a comment text.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.comment_thread
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN confirmed_by uuid;
-- Every existing thread is unconfirmed (both null), so the new rules hold at once.
ALTER TABLE collaboration.comment_thread
  -- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
  ADD CONSTRAINT comment_thread_confirmed_by_fkey
  FOREIGN KEY (confirmed_by, institution_id) REFERENCES identity.user_account (id, institution_id);
-- A confirmation has its teacher and stands only on a resolved thread.
ALTER TABLE collaboration.comment_thread
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT comment_thread_confirmed_check
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL) AND (confirmed_at IS NULL OR state = 'resolved'));

-- As 20261017120000, and the step clears a confirmation: a reopened thread
-- has none, and a thread resolved again waits for a new one.
CREATE OR REPLACE FUNCTION collaboration.set_thread_state(p_thread_id uuid, p_to text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  t record;
BEGIN
  SELECT * INTO t FROM collaboration.thread_for_actor(p_thread_id, true);
  IF t.role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF (p_to = 'resolved' AND t.state = 'resolved') OR (p_to = 'open' AND t.state <> 'resolved') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.comment_thread c
  SET state = p_to, confirmed_at = NULL, confirmed_by = NULL, updated_at = now()
  WHERE c.id = t.thread_id;
END
$$;

-- The thread of a confirmation step, locked, for the teacher of the work.
-- waiting: the thread is resolved, not yet confirmed, and its opening comment
-- is a published must comment of a teacher. Not executable by the web role.
CREATE FUNCTION collaboration.confirmation_thread(p_thread_id uuid, OUT thread_id uuid, OUT waiting boolean)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_role text;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.comment_thread c WHERE c.id = p_thread_id AND c.institution_id = actor.institution_id;
  v_role := collaboration.actor_role(t.institution_id, t.assignment_id, t.owner_id);
  IF t.id IS NULL OR v_role IS NULL
     OR (v_role = 'student' AND NOT EXISTS (
           SELECT 1 FROM collaboration.comment x WHERE x.thread_id = t.id AND x.published_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT c.state, c.confirmed_at INTO t.state, t.confirmed_at
  FROM collaboration.comment_thread c WHERE c.id = t.id FOR UPDATE;
  thread_id := t.id;
  waiting := t.state = 'resolved' AND t.confirmed_at IS NULL AND EXISTS (
    SELECT 1 FROM collaboration.comment x
    WHERE x.thread_id = t.id AND x.position = 1 AND x.author_role = 'teacher'
      AND x.kind = 'must' AND x.published_at IS NOT NULL);
END
$$;

-- The teacher of the work confirms the resolution of a must thread.
CREATE FUNCTION collaboration.confirm_comment_thread(p_thread_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.confirmation_thread(p_thread_id);
  IF NOT t.waiting THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.comment_thread c
  SET confirmed_at = statement_timestamp(), confirmed_by = actor.user_id, updated_at = now()
  WHERE c.id = t.thread_id;
END
$$;

-- The teacher of the work sends a resolved must thread back to the student:
-- the thread opens again (the student's turn) and a note, when given, is the
-- teacher's reply in it, published at once like any reply.
CREATE FUNCTION collaboration.send_back_comment_thread(p_thread_id uuid, p_note text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  t record;
  v_last integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO t FROM collaboration.confirmation_thread(p_thread_id);
  IF p_note IS NOT NULL AND NOT coalesce(collaboration.is_comment_body(p_note), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT t.waiting THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_note IS NOT NULL THEN
    SELECT max(c.position) INTO v_last FROM collaboration.comment c WHERE c.thread_id = t.thread_id;
    -- As reply_comment (20261101160000): a full thread takes no more comments.
    IF v_last >= 10000 THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body)
    VALUES (t.thread_id, actor.institution_id, v_last + 1, actor.user_id, 'teacher', p_note);
  END IF;
  UPDATE collaboration.comment_thread c
  SET state = 'open', confirmed_at = NULL, confirmed_by = NULL, updated_at = now()
  WHERE c.id = t.thread_id;
END
$$;

-- The published comments, as before (20261220300000), plus whether the
-- thread's resolution is confirmed; the same on every row of a thread. A new
-- column changes the result type, so the function is dropped and made again
-- with its grant, as 20261220300000 did.
-- squawk-ignore ban-drop-function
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

REVOKE ALL ON FUNCTION
  collaboration.confirmation_thread(uuid),
  collaboration.confirm_comment_thread(uuid),
  collaboration.send_back_comment_thread(uuid, text),
  collaboration.list_comments(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.confirm_comment_thread(uuid),
  collaboration.send_back_comment_thread(uuid, text),
  collaboration.list_comments(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- A confirmation exists only after this migration and goes with its columns.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.send_back_comment_thread(uuid, text);
DROP FUNCTION collaboration.confirm_comment_thread(uuid);
DROP FUNCTION collaboration.confirmation_thread(uuid);

DROP FUNCTION collaboration.list_comments(text);
CREATE FUNCTION collaboration.list_comments(p_document_id text)
RETURNS TABLE (
  thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean,
  body text, anchor jsonb, state text, created_window timestamptz, deleted_window timestamptz, revision bigint, kind text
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
           t.revision, c.kind
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id AND c.institution_id = t.institution_id
    WHERE t.document_id = p_document_id AND t.institution_id = scope.institution_id
      AND c.published_at IS NOT NULL
    ORDER BY t.created_at, t.id, c.position;
END
$$;
REVOKE ALL ON FUNCTION collaboration.list_comments(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.list_comments(text) TO ductus_app;

CREATE OR REPLACE FUNCTION collaboration.set_thread_state(p_thread_id uuid, p_to text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  t record;
BEGIN
  SELECT * INTO t FROM collaboration.thread_for_actor(p_thread_id, true);
  IF t.role <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF (p_to = 'resolved' AND t.state = 'resolved') OR (p_to = 'open' AND t.state <> 'resolved') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE collaboration.comment_thread c SET state = p_to, updated_at = now() WHERE c.id = t.thread_id;
END
$$;

ALTER TABLE collaboration.comment_thread DROP CONSTRAINT comment_thread_confirmed_check;
ALTER TABLE collaboration.comment_thread DROP CONSTRAINT comment_thread_confirmed_by_fkey;
ALTER TABLE collaboration.comment_thread DROP COLUMN confirmed_by, DROP COLUMN confirmed_at;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
