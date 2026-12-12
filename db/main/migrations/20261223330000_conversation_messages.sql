-- migrate:up
-- PORUKE-SRV poruke-medu-ulogama (Ductus#2071; Daniel 12 Dec 2026 in the orchestrator's chat: „sve
-- uloge mogu međusobno komunicirati. Poruke se čuvaju praktički cijelo vrijeme”): conversations
-- between the users of one institution, whatever their roles, one to one or in a group.
--
--   institution.conversation          one conversation: direct (exactly two members, at most one
--                                     per pair) or group (2 to 100 members, an optional title);
--                                     its members are fixed when it starts
--   institution.conversation_member   who is in it; the only relation that gives access to it
--   institution.conversation_message  one message: 1 to 4000 characters, line breaks allowed, no
--                                     attachments; append-only
--   institution.conversation_read     up to which message time a member has read it
--
--   institution.start_conversation              start one with the first message (a direct one
--                                               that exists already takes the message instead)
--   institution.post_conversation_message       a member writes; every other member is told
--   institution.my_conversations                the caller's conversations, latest activity first
--   institution.conversation_messages           the messages of one, newest first
--   institution.read_conversation               the member has read it up to its newest message
--   institution.list_conversation_notifications the caller's own notifications of the new kind
--
-- Who may comes from the relation, never the role alone (C-23): only a member reads or writes a
-- conversation. Anyone else (another user of the institution, an administrator, anyone of another
-- institution) reads ZD404, the same as an unknown id. Who may be added: any account of the
-- caller's own institution (the owner's decision above); an account of another institution is
-- the same as none (ZD404), so no conversation ever crosses an institution.
--
-- Kept for good: no row is ever changed or removed (append-only triggers); a later erasure of an
-- account's data goes through the institution's deletion procedure (open item of the PR).
--
-- Bounds per user (counted under a lock of the user, so two calls at once cannot pass together):
-- 20 messages a minute and 500 in 24 hours, 30 new conversations in 24 hours: ZD429.
--
-- Order of a conversation: a message is written under the conversation's lock, held exclusive to
-- the end of the transaction, and its time is taken under it; a member marks it read under the same
-- lock, shared. So the messages of a conversation commit in the order of their times, and the read
-- mark, taken after every write that started before it has committed, is a committed prefix: no
-- message can commit later with an earlier time and fall below a mark already stored (Codex, vlak
-- #1591). Lock order is the sender's lock, then the conversation's; reading takes only the latter.
-- Errors carry no input: ZD401 no session, ZD404 not a member, an unknown or another
-- institution's id or cursor, ZD422 invalid input, ZD429 a bound reached.
--
-- The notification store stays identifiers only (D1): kind 'conversation_message', the
-- conversation as target, the message in the key. A failed notification never fails the message
-- (C-42): the insert runs in its own subtransaction. The author is never told.
--
-- Contract: the kind is NOT added to notifications.list.get nor to the muted kinds (a wider
-- response enum breaks clients, contracts:breaking); notification_kind_order names it at the end,
-- as every kind of the store must be there. Clients read it from
-- notifications.conversation-messages.list.get and mark it with notifications.read.post or
-- messages.read.post.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.conversation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('direct', 'group')),
  -- Only a group may have a title.
  title text CHECK (title IS NULL OR (length(title) <= 120 AND institution.is_plain_label(title))),
  created_by uuid NOT NULL,
  -- The two members of a direct conversation, the lower id first; null for a group.
  direct_low uuid,
  direct_high uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id),
  CHECK ((kind = 'direct') = (direct_low IS NOT NULL AND direct_high IS NOT NULL)),
  CHECK (kind = 'group' OR (direct_low < direct_high AND title IS NULL)),
  CHECK (kind = 'direct' OR (direct_low IS NULL AND direct_high IS NULL)),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (direct_low, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (direct_high, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE UNIQUE INDEX conversation_direct_pair_idx ON institution.conversation
  (institution_id, direct_low, direct_high) WHERE kind = 'direct';
CREATE INDEX conversation_created_by_idx ON institution.conversation (created_by, institution_id, created_at);
CREATE INDEX conversation_direct_low_idx ON institution.conversation (direct_low, institution_id)
  WHERE direct_low IS NOT NULL;
CREATE INDEX conversation_direct_high_idx ON institution.conversation (direct_high, institution_id)
  WHERE direct_high IS NOT NULL;

CREATE TABLE institution.conversation_member (
  conversation_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (conversation_id, user_id),
  UNIQUE (conversation_id, user_id, institution_id),
  FOREIGN KEY (conversation_id, institution_id) REFERENCES institution.conversation (id, institution_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX conversation_member_user_idx ON institution.conversation_member (user_id, institution_id);
CREATE INDEX conversation_member_conversation_idx ON institution.conversation_member
  (conversation_id, institution_id);

CREATE TABLE institution.conversation_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  sender_id uuid NOT NULL,
  -- As the text of an announcement: 1 to 4000 characters, line breaks allowed, no other control
  -- or invisible character, not only white space.
  body text NOT NULL CHECK (institution.is_announcement_text(body)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (conversation_id, institution_id) REFERENCES institution.conversation (id, institution_id),
  -- Only a member writes.
  FOREIGN KEY (conversation_id, sender_id, institution_id)
    REFERENCES institution.conversation_member (conversation_id, user_id, institution_id)
);
CREATE INDEX conversation_message_order_idx ON institution.conversation_message
  (conversation_id, created_at DESC, id DESC);
CREATE INDEX conversation_message_institution_idx ON institution.conversation_message
  (conversation_id, institution_id);
CREATE INDEX conversation_message_sender_idx ON institution.conversation_message (sender_id, created_at);
CREATE INDEX conversation_message_member_idx ON institution.conversation_message
  (conversation_id, sender_id, institution_id);

CREATE TABLE institution.conversation_read (
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  -- The time of the newest message the member has read; later messages are unread.
  read_up_to timestamptz NOT NULL,
  PRIMARY KEY (conversation_id, user_id),
  FOREIGN KEY (conversation_id, institution_id) REFERENCES institution.conversation (id, institution_id),
  FOREIGN KEY (conversation_id, user_id, institution_id)
    REFERENCES institution.conversation_member (conversation_id, user_id, institution_id)
);
CREATE INDEX conversation_read_institution_idx ON institution.conversation_read
  (conversation_id, institution_id);

CREATE TRIGGER conversation_append_only BEFORE UPDATE OR DELETE
  ON institution.conversation FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_no_truncate BEFORE TRUNCATE
  ON institution.conversation FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_member_append_only BEFORE UPDATE OR DELETE
  ON institution.conversation_member FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_member_no_truncate BEFORE TRUNCATE
  ON institution.conversation_member FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_message_append_only BEFORE UPDATE OR DELETE
  ON institution.conversation_message FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_message_no_truncate BEFORE TRUNCATE
  ON institution.conversation_message FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE institution.conversation ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation FORCE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_member FORCE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_message FORCE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_read ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_read FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the definers below; the web process has no grant on the tables.
CREATE POLICY conversation_owner ON institution.conversation
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY conversation_member_owner ON institution.conversation_member
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY conversation_message_owner ON institution.conversation_message
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY conversation_read_owner ON institution.conversation_read
  TO ductus_identity USING (true) WITH CHECK (true);

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

-- The new kind at the end (as 20261223210000, which added assessment_objection).
CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement', 'mentor_changed', 'assessment_objection',
               'conversation_message']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261223210000, with the new kind: its list gives the state
-- (notifications.conversation-messages.list.get).
CREATE OR REPLACE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user
     AND n.kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                    'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                    'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                    'submission_received', 'revision_sent', 'mentorship_requested',
                    'course_announcement', 'mentor_changed', 'assessment_objection',
                    'conversation_message')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- Is the user a member of the conversation? A member row holds the institution of both the account
-- and the conversation (its foreign keys), so no institution is passed.
CREATE FUNCTION institution.is_conversation_member(p_user_id uuid, p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.conversation_member m
                  WHERE m.conversation_id = p_conversation_id AND m.user_id = p_user_id)
$$;
REVOKE ALL ON FUNCTION institution.is_conversation_member(uuid, uuid) FROM PUBLIC;

-- Writes one message of a member (checked by the caller) and tells every other member. The message
-- bounds of the sender are counted here, under the sender's lock. Not callable by the application.
CREATE FUNCTION institution.write_conversation_message(p_user_id uuid, p_conversation_id uuid,
                                                       p_body text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_row institution.conversation_message;
  v_institution uuid;
BEGIN
  SELECT m.institution_id INTO STRICT v_institution FROM institution.conversation_member m
   WHERE m.conversation_id = p_conversation_id AND m.user_id = p_user_id;
  IF NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation_sender:' || p_user_id, 0));
  IF (SELECT count(*) FROM institution.conversation_message m
       WHERE m.sender_id = p_user_id AND m.created_at > clock_timestamp() - interval '1 minute') >= 20
     OR (SELECT count(*) FROM institution.conversation_message m
          WHERE m.sender_id = p_user_id AND m.created_at > clock_timestamp() - interval '24 hours') >= 500 THEN
    RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
  END IF;
  -- The conversation's order (see the head): its time is taken only once every earlier write of the
  -- conversation has committed and no member is taking a read mark.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation:' || p_conversation_id, 0));
  INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body)
  VALUES (v_institution, p_conversation_id, p_user_id, p_body)
  RETURNING * INTO v_row;
  -- The author has read their own message.
  INSERT INTO institution.conversation_read (conversation_id, user_id, institution_id, read_up_to)
  VALUES (p_conversation_id, p_user_id, v_institution, v_row.created_at)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET read_up_to = greatest(institution.conversation_read.read_up_to, EXCLUDED.read_up_to);
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_institution, m.user_id, 'conversation_message', 'conversation_message:' || v_row.id,
           p_conversation_id
      FROM institution.conversation_member m
     WHERE m.conversation_id = p_conversation_id AND m.institution_id = v_institution
       AND m.user_id <> p_user_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the message stands without the notice.
    RAISE WARNING 'conversation_message notification not written';
  END;
  RETURN v_row.id;
END
$$;
REVOKE ALL ON FUNCTION institution.write_conversation_message(uuid, uuid, text) FROM PUBLIC;

-- Starts a conversation with the first message and returns both ids. p_participants are the other
-- members (the caller is always one; the caller's own id and repeats are dropped): one is a direct
-- conversation unless a title is given, more are a group of at most 100 members. A direct
-- conversation of the same two that exists already takes the message instead and is returned.
-- An account that is not of the caller's institution is ZD404; no other member, too many, a null
-- element, a title or text out of bounds ZD422; more than 30 new conversations in 24 hours ZD429.
CREATE FUNCTION institution.start_conversation(p_participants uuid[], p_title text, p_body text)
RETURNS TABLE (conversation_id uuid, message_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_others uuid[];
  v_conversation uuid;
  v_low uuid;
  v_high uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_participants IS NULL OR array_position(p_participants, NULL) IS NOT NULL
     OR cardinality(p_participants) > 200 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}') INTO v_others
    FROM unnest(p_participants) p WHERE p <> v_user;
  IF cardinality(v_others) NOT BETWEEN 1 AND 99
     OR (p_title IS NOT NULL AND NOT coalesce(length(p_title) <= 120 AND institution.is_plain_label(p_title), false))
     OR NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Another institution's account is the same as an unknown one.
  IF (SELECT count(*) FROM identity.user_account a
       WHERE a.id = ANY (v_others) AND a.institution_id = v_institution) <> cardinality(v_others) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation_sender:' || v_user, 0));
  IF cardinality(v_others) = 1 AND p_title IS NULL THEN
    v_low := least(v_user, v_others[1]);
    v_high := greatest(v_user, v_others[1]);
    SELECT c.id INTO v_conversation FROM institution.conversation c
     WHERE c.institution_id = v_institution AND c.kind = 'direct'
       AND c.direct_low = v_low AND c.direct_high = v_high;
  END IF;
  IF v_conversation IS NULL THEN
    IF (SELECT count(*) FROM institution.conversation c
         WHERE c.created_by = v_user AND c.institution_id = v_institution
           AND c.created_at > statement_timestamp() - interval '24 hours') >= 30 THEN
      RAISE EXCEPTION 'too many requests' USING ERRCODE = 'ZD429';
    END IF;
    -- Two callers starting the same direct conversation at once: one inserts, the other reads it.
    INSERT INTO institution.conversation (institution_id, kind, title, created_by, direct_low, direct_high)
    VALUES (v_institution, CASE WHEN v_low IS NULL THEN 'group' ELSE 'direct' END, p_title, v_user,
            v_low, v_high)
    ON CONFLICT (institution_id, direct_low, direct_high) WHERE kind = 'direct' DO NOTHING
    RETURNING id INTO v_conversation;
    IF v_conversation IS NULL THEN
      SELECT c.id INTO STRICT v_conversation FROM institution.conversation c
       WHERE c.institution_id = v_institution AND c.kind = 'direct'
         AND c.direct_low = v_low AND c.direct_high = v_high;
    ELSE
      INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
      SELECT v_conversation, v_institution, u FROM unnest(array_append(v_others, v_user)) u;
    END IF;
  END IF;
  conversation_id := v_conversation;
  message_id := institution.write_conversation_message(v_user, v_conversation, p_body);
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION institution.start_conversation(uuid[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.start_conversation(uuid[], text, text) TO ductus_app;

-- A member writes a message and gets its id. Anyone else ZD404; text out of bounds ZD422; a bound of
-- the sender ZD429.
CREATE FUNCTION institution.post_conversation_message(p_conversation_id uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN institution.write_conversation_message(v_user, p_conversation_id, p_body);
END
$$;
REVOKE ALL ON FUNCTION institution.post_conversation_message(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.post_conversation_message(uuid, text) TO ductus_app;

-- The caller's conversations, latest activity first (the newest message, else the start), at most 51
-- (a page of 50 and one to tell there is more), each with its members, its newest message and how
-- many messages of the others the caller has not read. A cursor that is not a conversation of the
-- caller is ZD404.
CREATE FUNCTION institution.my_conversations(p_before uuid)
RETURNS TABLE (id uuid, kind text, title text, created_by uuid, created_at timestamptz,
               member_ids uuid[], last_message_id uuid, last_sender_id uuid, last_body text,
               last_at timestamptz, unread_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_cursor_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_before IS NOT NULL THEN
    IF NOT institution.is_conversation_member(v_user, p_before) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    SELECT coalesce((SELECT max(m.created_at) FROM institution.conversation_message m
                      WHERE m.conversation_id = c.id), c.created_at)
      INTO v_cursor_at FROM institution.conversation c WHERE c.id = p_before;
  END IF;
  RETURN QUERY
  WITH mine AS (
    SELECT c.*, l.id AS l_id, l.sender_id AS l_sender, l.body AS l_body, l.created_at AS l_at,
           coalesce(l.created_at, c.created_at) AS activity
      FROM institution.conversation_member me
      JOIN institution.conversation c ON c.id = me.conversation_id AND c.institution_id = me.institution_id
      LEFT JOIN LATERAL (
        SELECT m.id, m.sender_id, m.body, m.created_at FROM institution.conversation_message m
         WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) l ON true
     WHERE me.user_id = v_user AND me.institution_id = v_institution
  )
  SELECT x.id, x.kind, x.title, x.created_by, x.created_at,
         (SELECT array_agg(mm.user_id ORDER BY mm.user_id) FROM institution.conversation_member mm
           WHERE mm.conversation_id = x.id),
         x.l_id, x.l_sender, x.l_body, x.l_at,
         (SELECT count(*)::int FROM institution.conversation_message m
           WHERE m.conversation_id = x.id AND m.sender_id <> v_user
             AND m.created_at > coalesce((SELECT r.read_up_to FROM institution.conversation_read r
                                           WHERE r.conversation_id = x.id AND r.user_id = v_user),
                                         '-infinity'::timestamptz))
    FROM mine x
   WHERE p_before IS NULL OR (x.activity, x.id) < (v_cursor_at, p_before)
   ORDER BY x.activity DESC, x.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.my_conversations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.my_conversations(uuid) TO ductus_app;

-- The messages of a conversation for a member, newest first, at most 51. Anyone else ZD404, and so
-- is a cursor that is not a message of the conversation.
CREATE FUNCTION institution.conversation_messages(p_conversation_id uuid, p_before uuid)
RETURNS TABLE (id uuid, sender_id uuid, body text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_cursor_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT m.created_at INTO v_cursor_at FROM institution.conversation_message m
     WHERE m.id = p_before AND m.conversation_id = p_conversation_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  END IF;
  RETURN QUERY
  SELECT m.id, m.sender_id, m.body, m.created_at FROM institution.conversation_message m
   WHERE m.conversation_id = p_conversation_id
     AND (p_before IS NULL OR (m.created_at, m.id) < (v_cursor_at, p_before))
   ORDER BY m.created_at DESC, m.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.conversation_messages(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.conversation_messages(uuid, uuid) TO ductus_app;

-- A member has read the conversation up to its newest message; the member's notifications of the
-- messages up to the stored mark are read too, and no others. The newest is taken under the
-- conversation's lock (shared; see the head): a write that started before has committed and is seen
-- by the next statement (READ COMMITTED), and a write that starts after waits and takes a later
-- time, so it stays unread in both the count and its notice. A retry changes nothing. Anyone else
-- ZD404.
CREATE FUNCTION institution.read_conversation(p_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_newest timestamptz;
  v_read_up_to timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('institution.conversation:' || p_conversation_id, 0));
  SELECT max(m.created_at) INTO v_newest FROM institution.conversation_message m
   WHERE m.conversation_id = p_conversation_id;
  IF v_newest IS NOT NULL THEN
    INSERT INTO institution.conversation_read (conversation_id, user_id, institution_id, read_up_to)
    VALUES (p_conversation_id, v_user, v_institution, v_newest)
    ON CONFLICT (conversation_id, user_id)
    DO UPDATE SET read_up_to = greatest(institution.conversation_read.read_up_to, EXCLUDED.read_up_to)
    RETURNING institution.conversation_read.read_up_to INTO v_read_up_to;
  END IF;
  IF v_read_up_to IS NULL THEN
    RETURN;
  END IF;
  -- Only the notices of messages the stored mark covers (the message is in the notice's key).
  UPDATE institution.notification n SET read_at = statement_timestamp()
   WHERE n.recipient_id = v_user AND n.institution_id = v_institution
     AND n.kind = 'conversation_message' AND n.target_id = p_conversation_id AND n.read_at IS NULL
     AND EXISTS (SELECT 1 FROM institution.conversation_message m
                  WHERE m.conversation_id = p_conversation_id
                    AND n.event_key = 'conversation_message:' || m.id
                    AND m.created_at <= v_read_up_to);
END
$$;
REVOKE ALL ON FUNCTION institution.read_conversation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.read_conversation(uuid) TO ductus_app;

-- The caller's own notifications of the new kind, newest first, at most 51, each with the
-- conversation and the message (identifiers only). A cursor that is not the caller's own, or not of
-- this kind, is ZD403.
CREATE FUNCTION institution.list_conversation_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, message_id uuid, created_at timestamptz,
               read_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_before IS NOT NULL THEN
    SELECT n.created_at INTO cursor_at FROM institution.notification n
    WHERE n.id = p_before AND n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
      AND n.kind = 'conversation_message';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, substr(n.event_key, length('conversation_message:') + 1)::uuid,
         n.created_at, n.read_at
  FROM institution.notification n
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'conversation_message'
    AND institution.is_conversation_member(n.recipient_id, n.target_id)
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_conversation_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_conversation_notifications(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223210000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'PORUKE-SRV (20261223330000) does not go down; recreate the local database';
END
$$;
