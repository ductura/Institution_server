-- PL-3R02: when a comment thread was resolved and when it was opened again.
-- Of the kinds of event the replay places, this was the only one kept nowhere:
-- the thread holds its present state alone, and every change overwrites the
-- one before. Here each such change stays as one row.
--
--   collaboration.comment_thread_state_change       one row for a change, never changed
--   collaboration.record_comment_thread_state       the trigger that writes it (internal)
--   app.read_replay_comment_states                  the changes of a work with their places
--
-- The trigger follows the state itself, so every way to change it is recorded:
-- the teacher's resolve and reopen, the student's resolve (20261231210000) and
-- the teacher's sending back (20261221500000). Open and answered are one: a
-- reply already stands in the replay as a comment.
--
-- A thread resolved before this migration has no row; its time is not known and
-- is never guessed: the read says resolved without a role, a time and a
-- revision. The record of the work, v5, does not change: as a comment
-- (D-266), none of this writes the document, a revision, a segment, a receipt
-- or a hash.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The part of the person on the work and never the person.
CREATE TABLE collaboration.comment_thread_state_change (
  thread_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  change text NOT NULL CHECK (change IN ('resolved', 'reopened')),
  actor_role text NOT NULL CHECK (actor_role IN ('teacher', 'student')),
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (thread_id, position),
  FOREIGN KEY (thread_id, institution_id) REFERENCES collaboration.comment_thread (id, institution_id)
);

CREATE TRIGGER comment_thread_state_change_append_only
  BEFORE UPDATE OR DELETE ON collaboration.comment_thread_state_change
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER comment_thread_state_change_no_truncate
  BEFORE TRUNCATE ON collaboration.comment_thread_state_change
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE collaboration.comment_thread_state_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.comment_thread_state_change FORCE ROW LEVEL SECURITY;
CREATE POLICY comment_thread_state_change_owner ON collaboration.comment_thread_state_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.comment_thread_state_change FROM PUBLIC, ductus_app;

-- The thread row is locked by the change itself, so the positions have no gap
-- and no two are equal. A thread of drafts alone is skipped: no one but its
-- teacher has seen it, and a draft can still be deleted with its thread.
CREATE FUNCTION collaboration.record_comment_thread_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM collaboration.comment c WHERE c.thread_id = NEW.id AND c.published_at IS NOT NULL) THEN
    INSERT INTO collaboration.comment_thread_state_change (thread_id, institution_id, position, change, actor_role)
    SELECT NEW.id, NEW.institution_id, coalesce(max(s.position), 0) + 1,
           CASE WHEN NEW.state = 'resolved' THEN 'resolved' ELSE 'reopened' END,
           collaboration.actor_role(NEW.institution_id, NEW.assignment_id, NEW.owner_id)
      FROM collaboration.comment_thread_state_change s WHERE s.thread_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION collaboration.record_comment_thread_state() FROM PUBLIC;
CREATE TRIGGER comment_thread_state_recorded AFTER UPDATE OF state ON collaboration.comment_thread
  FOR EACH ROW WHEN ((OLD.state = 'resolved') IS DISTINCT FROM (NEW.state = 'resolved'))
  EXECUTE FUNCTION collaboration.record_comment_thread_state();

DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_old text := E'    (''collaboration.comment_thread_place'', 18, ''{}''::text[]),\n';
  v_new text := E'    (''collaboration.comment_thread_state_change'', 18, ''{}''::text[]),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'institution_exit_sources does not contain the expected text once: %', v_old;
  END IF;
  EXECUTE replace(v_def, v_old, v_old || v_new);
END
$$;

-- As app.read_replay_moments (20261229170000), which keeps its answer: ZD401
-- without an open session, one ZD403 for no access and an unknown work, and a
-- teacher's read is logged as the replay. Only threads the replay shows, those
-- with a published comment that is not deleted, in the order of the comments.
-- The time is the five-minute window and the revision is placed by that window,
-- as for a comment, so neither says the exact time.
CREATE FUNCTION app.read_replay_comment_states(p_document_id text)
RETURNS TABLE (thread_id uuid, change text, actor_role text, changed_window timestamptz, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
BEGIN
  PERFORM institution.require_actor();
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
    WITH thread AS MATERIALIZED (
      SELECT t.id, t.institution_id, t.state, t.revision, t.created_at FROM collaboration.comment_thread t
       WHERE t.document_id = p_document_id AND t.institution_id = v_scope.institution_id
         AND EXISTS (SELECT 1 FROM collaboration.comment c
                      WHERE c.thread_id = t.id AND c.published_at IS NOT NULL AND c.deleted_at IS NULL)),
    shown AS MATERIALIZED (
      SELECT t.id AS thread, s.change, s.actor_role AS role, t.revision AS written,
             date_bin('5 minutes', s.changed_at, timestamptz '2000-01-01 00:00:00+00') AS at,
             row_number() OVER (ORDER BY t.created_at, t.id, s.position) AS place
        FROM thread t JOIN collaboration.comment_thread_state_change s
          ON s.thread_id = t.id AND s.institution_id = t.institution_id),
    -- Resolved before its first recorded change, or with none: a resolution whose time was not kept.
    unrecorded AS (
      SELECT t.id FROM thread t
       WHERE coalesce((SELECT s.change = 'reopened' FROM collaboration.comment_thread_state_change s
                        WHERE s.thread_id = t.id AND s.position = 1), t.state = 'resolved')),
    answer AS (
      SELECT u.id AS thread, 'resolved' AS change, NULL::text AS role, NULL::timestamptz AS at, NULL::bigint AS revision, 0::bigint AS place
        FROM unrecorded u
      UNION ALL
      SELECT s.thread, s.change, s.role, s.at, r.revision, s.place
        FROM shown s
        JOIN app.replay_comment_revisions(p_document_id,
               (SELECT array_agg(w.written ORDER BY w.place) FROM shown w),
               (SELECT array_agg(w.at ORDER BY w.place) FROM shown w)) r ON r.place = s.place)
    SELECT a.thread, a.change, a.role, a.at, a.revision
      FROM answer a JOIN thread t ON t.id = a.thread ORDER BY t.created_at, t.id, a.place;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_comment_states(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_comment_states(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The recorded changes go with their table.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_comment_states(text);
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_new text := E'    (''collaboration.comment_thread_state_change'', 18, ''{}''::text[]),\n';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_new, ''))) <> length(v_new) THEN
    RAISE EXCEPTION 'institution_exit_sources does not contain the expected text once: %', v_new;
  END IF;
  EXECUTE replace(v_def, v_new, '');
END
$$;
DROP TRIGGER comment_thread_state_recorded ON collaboration.comment_thread;
DROP FUNCTION collaboration.record_comment_thread_state();
DROP TABLE collaboration.comment_thread_state_change;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;
