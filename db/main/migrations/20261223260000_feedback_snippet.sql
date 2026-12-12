-- migrate:up
-- POST-SRV-PREDLOSCI-KOMENTARA (Ductus#2071; ODLUKA Daniel 12. 12. 2026.,
-- postavke i zvukovi): a teacher's feedback snippets, short texts the teacher
-- keeps to reuse in feedback.
--
--   institution.feedback_snippet          one snippet: its owner, its text and
--                                         an optional course it is shared with;
--                                         forced RLS, no grant to the app role
--   institution.feedback_snippets()       the caller's own snippets and the
--                                         ones co-teachers share with a course
--                                         the caller teaches
--   institution.create_feedback_snippet   the owner adds one (at most 200)
--   institution.update_feedback_snippet   the owner changes the text or sharing
--   institution.delete_feedback_snippet   the owner removes one
--
-- Only text: at most 2000 characters, not only white space, no control
-- character but tab and line feed. A snippet holds no student, work or
-- assignment: the table has no column that could point at one, so a snippet
-- is never a student's data. Sharing names one course; a co-teacher reads the
-- snippet while both the owner and the reader are open teachers of that course
-- with a confirmed teacher role (institution.actor_course_role, C-23: the
-- relation, not the role, opens it). Only the owner changes or removes it.
--
-- The owner and the institution come from the session, never from a
-- parameter. Errors carry no input: ZD401 no session, ZD403 no confirmed
-- teacher role (list, create) or a snippet that is not the caller's own, also
-- an unknown one (update, delete; the adapter answers 404), ZD409 the 200th
-- snippet already exists, ZD422 invalid input (also a course the caller does
-- not teach, so a foreign course reads as a malformed one).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.feedback_snippet (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000 AND body ~ E'[^ \t\r\n]'
    AND body !~ E'[\\x01-\\x08\\x0b-\\x1f\\x7f]'),
  shared_course_id uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (shared_course_id, institution_id) REFERENCES institution.course (id, institution_id)
);
CREATE INDEX feedback_snippet_owner_idx ON institution.feedback_snippet (owner_id);
CREATE INDEX feedback_snippet_course_idx ON institution.feedback_snippet (shared_course_id)
  WHERE shared_course_id IS NOT NULL;

ALTER TABLE institution.feedback_snippet ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.feedback_snippet FORCE ROW LEVEL SECURITY;
CREATE POLICY feedback_snippet_owner ON institution.feedback_snippet TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.feedback_snippet FROM PUBLIC, ductus_app;

-- A snippet text: 1 to 2000 characters, not only white space, no control
-- character but tab and line feed.
CREATE FUNCTION institution.is_feedback_snippet_text(p_body text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_body IS NOT NULL AND pg_catalog.char_length(p_body) BETWEEN 1 AND 2000
    AND p_body ~ E'[^ \t\r\n]' AND p_body !~ E'[\\x01-\\x08\\x0b-\\x1f\\x7f]'
$$;

-- The course a snippet may be shared with: null (not shared) or a course the
-- caller is an open teacher of with a confirmed role. Anything else is ZD422.
CREATE FUNCTION institution.check_feedback_snippet_course(p_course_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF p_course_id IS NOT NULL AND institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
END
$$;

CREATE FUNCTION institution.feedback_snippets()
RETURNS TABLE (id uuid, body text, shared_course_id uuid, mine boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.id, s.body, s.shared_course_id, s.owner_id = actor.user_id, s.created_at, s.updated_at
      FROM institution.feedback_snippet s
     WHERE s.institution_id = actor.institution_id
       AND (s.owner_id = actor.user_id
            OR (s.shared_course_id IS NOT NULL
                AND institution.actor_course_role(s.shared_course_id) = 'teacher'
                AND institution.is_confirmed_teacher(s.owner_id, s.shared_course_id)
                AND EXISTS (SELECT 1 FROM institution.course_member m
                             WHERE m.course_id = s.shared_course_id AND m.user_id = s.owner_id
                               AND m.role = 'teacher' AND m.member_to IS NULL)))
     ORDER BY s.owner_id = actor.user_id DESC, s.updated_at DESC, s.id;
END
$$;

CREATE FUNCTION institution.create_feedback_snippet(p_body text, p_shared_course_id uuid)
RETURNS TABLE (id uuid, body text, shared_course_id uuid, mine boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.is_feedback_snippet_text(p_body) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.check_feedback_snippet_course(p_shared_course_id);
  -- Two adds of one owner wait for each other here, so the bound holds.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('institution.feedback_snippet:' || actor.user_id, 0));
  IF (SELECT count(*) FROM institution.feedback_snippet s WHERE s.owner_id = actor.user_id) >= 200 THEN
    RAISE EXCEPTION 'limit reached' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY
    INSERT INTO institution.feedback_snippet AS s (institution_id, owner_id, body, shared_course_id)
    VALUES (actor.institution_id, actor.user_id, p_body, p_shared_course_id)
    RETURNING s.id, s.body, s.shared_course_id, true, s.created_at, s.updated_at;
END
$$;

CREATE FUNCTION institution.update_feedback_snippet(p_id uuid, p_body text, p_shared_course_id uuid)
RETURNS TABLE (id uuid, body text, shared_course_id uuid, mine boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') OR p_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.feedback_snippet s
        WHERE s.id = p_id AND s.owner_id = actor.user_id AND s.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT institution.is_feedback_snippet_text(p_body) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.check_feedback_snippet_course(p_shared_course_id);
  RETURN QUERY
    UPDATE institution.feedback_snippet AS s
       SET body = p_body, shared_course_id = p_shared_course_id, updated_at = statement_timestamp()
     WHERE s.id = p_id AND s.owner_id = actor.user_id AND s.institution_id = actor.institution_id
    RETURNING s.id, s.body, s.shared_course_id, true, s.created_at, s.updated_at;
END
$$;

CREATE FUNCTION institution.delete_feedback_snippet(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('teacher') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM institution.feedback_snippet s
   WHERE s.id = p_id AND s.owner_id = actor.user_id AND s.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION institution.is_feedback_snippet_text(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.check_feedback_snippet_course(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.feedback_snippets() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.create_feedback_snippet(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.update_feedback_snippet(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.delete_feedback_snippet(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.feedback_snippets() TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.create_feedback_snippet(text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.update_feedback_snippet(uuid, text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.delete_feedback_snippet(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.delete_feedback_snippet(uuid);
DROP FUNCTION institution.update_feedback_snippet(uuid, text, uuid);
DROP FUNCTION institution.create_feedback_snippet(text, uuid);
DROP FUNCTION institution.feedback_snippets();
DROP FUNCTION institution.check_feedback_snippet_course(uuid);
DROP FUNCTION institution.is_feedback_snippet_text(text);
DROP TABLE institution.feedback_snippet;
