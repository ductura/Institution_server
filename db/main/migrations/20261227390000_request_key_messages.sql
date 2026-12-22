-- migrate:up
-- The shared request key (20261227380000) on the five actions of announcements and messages, where a
-- request sent twice leaves two entries and tells the recipients twice. Each function wraps the one
-- without the key, which stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper. None of the five raises ZD409 itself, so
-- the application can answer it as each route's contract allows.
--
-- institution.request_key gets email_sent_count: how many e-mails the first call of an institution's
-- announcement sent, so that a repeat answers the same number. The announcement itself is append-only
-- and the e-mail goes out after the commit, so the application records the number afterwards
-- (record_institution_announcement_emails). Null: not known, the first call has not come that far.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.request_key
  ADD COLUMN email_sent_count integer CHECK (email_sent_count >= 0);

-- The right to post, as post_course_announcement reads it.
CREATE FUNCTION institution.require_course_announcement_author(p_course_id uuid, p_group_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_relation text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_relation := institution.course_page_relation(v_user, p_course_id);
  IF v_relation IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_group_id IS NULL THEN
    PERFORM institution.course_rules_role(v_user, p_course_id);
    RETURN;
  END IF;
  IF v_relation <> 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institution.seminar_group g
                  WHERE g.id = p_group_id AND g.course_id = p_course_id
                    AND g.institution_id = v_institution) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT (EXISTS (SELECT 1 FROM institution.seminar_group_teacher t
                   WHERE t.group_id = p_group_id AND t.course_id = p_course_id
                     AND t.user_id = v_user AND t.valid_to IS NULL)
          OR EXISTS (SELECT 1 FROM institution.course_holder h
                      WHERE h.course_id = p_course_id AND h.user_id = v_user AND h.valid_to IS NULL)
          OR institution.is_course_team_teacher(v_user, p_course_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION institution.post_course_announcement_with_key(
  p_course_id uuid, p_request_key uuid, p_group_id uuid, p_title text, p_body text, p_corrects_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.course-announcements.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_course_announcement_author(p_course_id, p_group_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'course', p_course_id, 'group', p_group_id, 'title', p_title, 'body', p_body, 'corrects', p_corrects_id));
  IF v_key.replayed THEN
    -- A relation that ended while this waited must not learn from the key.
    PERFORM institution.require_course_announcement_author(p_course_id, p_group_id);
    RETURN v_key.outcome_id;
  END IF;
  v_id := institution.post_course_announcement(p_course_id, p_group_id, p_title, p_body, p_corrects_id);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

CREATE FUNCTION institution.start_conversation_with_key(
  p_request_key uuid, p_participants uuid[], p_title text, p_body text, p_course_id uuid, p_work_id text
) RETURNS TABLE (conversation_id uuid, message_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'messages.conversations.post';
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  -- The order of the participants, and one named twice, are not content.
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'participants', (SELECT pg_catalog.array_agg(DISTINCT p ORDER BY p) FROM pg_catalog.unnest(p_participants) p),
    'title', p_title, 'body', p_body, 'course', p_course_id, 'work', p_work_id));
  IF v_key.replayed THEN
    RETURN QUERY SELECT m.conversation_id, m.id FROM institution.conversation_message m
      WHERE m.id = v_key.outcome_id AND m.sender_id = v_user
        AND institution.is_conversation_member(v_user, m.conversation_id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM institution.start_conversation(p_participants, p_title, p_body, p_course_id, p_work_id);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.message_id);
  RETURN QUERY SELECT v_new.conversation_id, v_new.message_id;
END
$$;

CREATE FUNCTION institution.post_conversation_message_with_key(
  p_conversation_id uuid, p_request_key uuid, p_body text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'messages.conversation-messages.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'conversation', p_conversation_id, 'body', p_body));
  IF v_key.replayed THEN
    IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN v_key.outcome_id;
  END IF;
  v_id := institution.post_conversation_message(p_conversation_id, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

CREATE FUNCTION collaboration.create_work_message_with_key(p_document_id text, p_request_key uuid, p_body text)
RETURNS TABLE (message_id uuid, sender_role text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'work.messages.post';
  scope record;
  v_role text;
  v_user uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  -- As in create_work_message: the student side is written by the holder of the work.
  IF v_role IS NULL OR v_role NOT IN ('student', 'teacher')
     OR (v_role = 'student' AND v_user IS DISTINCT FROM scope.principal_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'body', p_body));
  IF v_key.replayed THEN
    -- The relation again, after the wait. A message deleted with its work is gone for its author too.
    SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
    v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
    IF v_role IS NULL OR v_role NOT IN ('student', 'teacher')
       OR (v_role = 'student' AND v_user IS DISTINCT FROM scope.principal_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY SELECT m.id, m.sender_role, m.created_at FROM collaboration.work_message m
      WHERE m.id = v_key.outcome_id AND m.document_id = p_document_id AND m.author_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new FROM collaboration.create_work_message(p_document_id, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.message_id);
  RETURN QUERY SELECT v_new.message_id, v_new.sender_role, v_new.created_at;
END
$$;

-- A repeat names no recipients, so the application sends no second e-mail; email_sent_count is then the
-- number the first call recorded, null while it is not known (and always for a new announcement).
CREATE FUNCTION institution.post_institution_announcement_with_key(
  p_request_key uuid, p_audience text, p_study_year integer, p_course_id uuid, p_title text, p_body text
) RETURNS TABLE (id uuid, recipient_count integer, recipient_ids uuid[], created_at timestamptz,
                 email_sent_count integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'notifications.institution-announcements.post';
  v_user uuid;
  v_institution uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_transfer_admin() a;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'audience', p_audience, 'year', p_study_year, 'course', p_course_id, 'title', p_title, 'body', p_body));
  IF v_key.replayed THEN
    PERFORM institution.require_transfer_admin();
    RETURN QUERY SELECT x.id, x.recipient_count, '{}'::uuid[], x.created_at,
        (SELECT k.email_sent_count FROM institution.request_key k
          WHERE k.institution_id = v_institution AND k.user_id = v_user
            AND k.action = c_action AND k.request_key = p_request_key)
      FROM institution.institution_announcement x
      WHERE x.id = v_key.outcome_id AND x.institution_id = v_institution;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM institution.post_institution_announcement(p_audience, p_study_year, p_course_id, p_title, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.id);
  -- An expired key taken over still has the number of its earlier announcement.
  UPDATE institution.request_key k SET email_sent_count = NULL
   WHERE k.institution_id = v_institution AND k.user_id = v_user
     AND k.action = c_action AND k.request_key = p_request_key AND k.email_sent_count IS NOT NULL;
  RETURN QUERY SELECT v_new.id, v_new.recipient_count, v_new.recipient_ids, v_new.created_at, NULL::integer;
END
$$;

-- The number of e-mails sent for the announcement under the caller's own key, recorded once. A key that
-- is not the caller's, has no announcement or already has its number is ZD404; a number that is
-- negative or above the accounts told is ZD422.
CREATE FUNCTION institution.record_institution_announcement_emails(p_request_key uuid, p_sent integer) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'notifications.institution-announcements.post';
  v_user uuid;
  v_institution uuid;
  v_told integer;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_transfer_admin() a;
  SELECT x.recipient_count INTO v_told
    FROM institution.request_key k
    JOIN institution.institution_announcement x ON x.id = k.outcome_id AND x.institution_id = k.institution_id
   WHERE k.institution_id = v_institution AND k.user_id = v_user AND k.action = c_action
     AND k.request_key = p_request_key AND k.email_sent_count IS NULL
     FOR UPDATE OF k;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_sent IS NULL OR p_sent < 0 OR p_sent > v_told THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE institution.request_key k SET email_sent_count = p_sent
   WHERE k.institution_id = v_institution AND k.user_id = v_user
     AND k.action = c_action AND k.request_key = p_request_key;
END
$$;

REVOKE ALL ON FUNCTION institution.require_course_announcement_author(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.post_course_announcement_with_key(uuid, uuid, uuid, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.start_conversation_with_key(uuid, uuid[], text, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.post_conversation_message_with_key(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_work_message_with_key(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.post_institution_announcement_with_key(uuid, text, integer, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.record_institution_announcement_emails(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.post_course_announcement_with_key(uuid, uuid, uuid, text, text, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.start_conversation_with_key(uuid, uuid[], text, text, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.post_conversation_message_with_key(uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.create_work_message_with_key(text, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.post_institution_announcement_with_key(uuid, text, integer, uuid, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.record_institution_announcement_emails(uuid, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.record_institution_announcement_emails(uuid, integer);
DROP FUNCTION institution.post_institution_announcement_with_key(uuid, text, integer, uuid, text, text);
DROP FUNCTION collaboration.create_work_message_with_key(text, uuid, text);
DROP FUNCTION institution.post_conversation_message_with_key(uuid, uuid, text);
DROP FUNCTION institution.start_conversation_with_key(uuid, uuid[], text, text, uuid, text);
DROP FUNCTION institution.post_course_announcement_with_key(uuid, uuid, uuid, text, text, uuid);
DROP FUNCTION institution.require_course_announcement_author(uuid, uuid);
ALTER TABLE institution.request_key DROP COLUMN email_sent_count;
RESET ROLE;
