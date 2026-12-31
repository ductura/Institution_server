-- migrate:up
-- OC-40 (E26): the student who owns the work resolves a comment only with a
-- change of the marked text or with an explanation. Until now only the teacher
-- could resolve, so the student's "Riješeno" was always refused (ZD403).
--
-- Additive: resolve_thread and reopen_thread stay the teacher's, no table and
-- no answer changes, and nothing here writes the document, a revision, a
-- segment, a receipt or a hash. A resolved must thread waits for the teacher's
-- confirmation as before (20261221500000).
--
--   collaboration.own_thread_explained     is the student's word the last one (internal)
--   collaboration.own_thread_to_resolve    what the server compares with the text
--   collaboration.resolve_own_thread       the student resolves the thread
--
-- The explanation is a reply of the student, which the teacher reads in the
-- thread. A thread that was reopened or sent back needs a new one: its state is
-- open again. A question the student opened needs none while no teacher's
-- comment follows it.
--
-- Whether the text changed is decided by the server, which verifies and reads
-- the snapshot; the database only takes the answer from the web role. Access
-- comes from the relation (C-23): thread_for_actor on every call, ZD403 for
-- everybody else. ZD409 a resolved thread, ZD422 neither a change nor an
-- explanation.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.own_thread_explained(p_thread_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT c.author_role = 'student' AND (t.state = 'answered' OR EXISTS (
             SELECT 1 FROM collaboration.comment f
             WHERE f.thread_id = t.id AND f.position = 1 AND f.author_role = 'student'))
    FROM collaboration.comment_thread t
    JOIN collaboration.comment c ON c.thread_id = t.id
    WHERE t.id = p_thread_id AND c.published_at IS NOT NULL AND c.deleted_at IS NULL
    ORDER BY c.position DESC
    LIMIT 1), false)
$$;

-- For the owning student one row; for the teacher of the work none, so the
-- caller takes resolve_thread. anchors: the thread's place and its further
-- places in the text; empty for a comment on the work, its title or a node.
CREATE FUNCTION collaboration.own_thread_to_resolve(p_thread_id uuid)
RETURNS TABLE (document_id text, explained boolean, anchors jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  t record;
BEGIN
  SELECT * INTO t FROM collaboration.thread_for_actor(p_thread_id, false);
  IF t.role <> 'student' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT c.document_id, collaboration.own_thread_explained(c.id),
           coalesce((SELECT jsonb_agg(a.anchor ORDER BY a.position)
                       FROM (SELECT 0 AS position, c.anchor WHERE c.anchor IS NOT NULL
                             UNION ALL
                             SELECT p.position, p.anchor FROM collaboration.comment_thread_place p
                             WHERE p.thread_id = c.id) a), '[]'::jsonb)
    FROM collaboration.comment_thread c WHERE c.id = t.thread_id;
END
$$;

CREATE FUNCTION collaboration.resolve_own_thread(p_thread_id uuid, p_text_changed boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  t record;
BEGIN
  SELECT * INTO t FROM collaboration.thread_for_actor(p_thread_id, true);
  IF t.role <> 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF t.state = 'resolved' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF NOT coalesce(p_text_changed, false) AND NOT collaboration.own_thread_explained(t.thread_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE collaboration.comment_thread c
  SET state = 'resolved', confirmed_at = NULL, confirmed_by = NULL, updated_at = now()
  WHERE c.id = t.thread_id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.own_thread_explained(uuid),
  collaboration.own_thread_to_resolve(uuid),
  collaboration.resolve_own_thread(uuid, boolean)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.own_thread_to_resolve(uuid),
  collaboration.resolve_own_thread(uuid, boolean)
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.resolve_own_thread(uuid, boolean);
DROP FUNCTION collaboration.own_thread_to_resolve(uuid);
DROP FUNCTION collaboration.own_thread_explained(uuid);
RESET ROLE;
