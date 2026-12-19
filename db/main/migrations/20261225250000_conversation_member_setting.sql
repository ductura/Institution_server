-- migrate:up
-- POST-SRV-PORUKE-UTISAJ (Daniel 12 Dec 2026, settings and sounds): a member of a conversation
-- mutes it for 8 hours, a week or always, and archives it, each for themselves only. A muted
-- conversation makes no notification (so no sound and no push either: both start from a
-- notification), but its messages stay and still count as unread. Archiving only marks the
-- conversation for its member's own list: no message is hidden, and no other member sees or loses
-- anything.
--
--   institution.conversation_member_setting  one member's own state of one conversation: until when
--                                            it is muted ('infinity' for always, null when not)
--                                            and since when it is archived (null when not)
--
--   institution.mute_conversation            the member mutes it (eight_hours, week, always) or
--                                            unmutes it (null)
--   institution.archive_conversation         the member archives it (true) or takes it back (false)
--   institution.my_conversation_settings     the caller's own state of the conversations named
--   institution.conversation_setting_state   the state as a member reads it (helper)
--   institution.write_conversation_message   as 20261223330000, but a member whose mute holds at
--                                            the message's time is not told
--
-- Unmuting and unarchiving are the same two routes with null and false: a mute "always" and an
-- archive that could not be undone would leave the feature unusable. A new message does not
-- unarchive a conversation; the member's state changes only on the member's own request.
--
-- Who may comes from the relation (C-23): only a member sets or reads their own state of a
-- conversation; anyone else, the administrator included, and an unknown id read ZD404. RLS on the
-- new table lets the owner role write a row only for the session's own account (app.current_user_id
-- and current_institution_id, each an initplan, as the policy of identity.user_pins),
-- so even a definer cannot change another member's state; reading stays open to the owner role,
-- because the writer of a message must see who of the others muted it. The web process has no grant.
-- Errors carry no input: ZD401 no session, ZD404 not a member or unknown, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.conversation_member_setting (
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  -- Until when the member is not told of new messages; 'infinity' for always; null when not muted.
  muted_until timestamptz,
  -- Since when the member keeps it archived; null when not archived.
  archived_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (conversation_id, user_id),
  -- Only a member has a state, in the member's own institution.
  FOREIGN KEY (conversation_id, user_id, institution_id)
    REFERENCES institution.conversation_member (conversation_id, user_id, institution_id)
);

ALTER TABLE institution.conversation_member_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_member_setting FORCE ROW LEVEL SECURITY;
-- The owner role reads every row (the writer of a message checks the others' mutes) and writes only
-- the row of the session's own account. No DELETE policy: a state is cleared by null, never removed.
CREATE POLICY conversation_member_setting_read ON institution.conversation_member_setting
  FOR SELECT TO ductus_identity USING (true);
CREATE POLICY conversation_member_setting_insert ON institution.conversation_member_setting
  FOR INSERT TO ductus_identity
  WITH CHECK (user_id = (SELECT app.current_user_id())
              AND institution_id = (SELECT app.current_institution_id()));
CREATE POLICY conversation_member_setting_update ON institution.conversation_member_setting
  FOR UPDATE TO ductus_identity
  USING (user_id = (SELECT app.current_user_id())
         AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id())
              AND institution_id = (SELECT app.current_institution_id()));

-- The state as its member reads it: muted only while the mute holds, its end null when it is always;
-- archived while archived_at is set.
CREATE FUNCTION institution.conversation_setting_state(p_muted_until timestamptz,
                                                       p_archived_at timestamptz)
RETURNS TABLE (muted boolean, muted_until timestamptz, archived boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(p_muted_until > statement_timestamp(), false),
         CASE WHEN p_muted_until > statement_timestamp() AND p_muted_until < 'infinity'::timestamptz
              THEN p_muted_until END,
         p_archived_at IS NOT NULL
$$;
REVOKE ALL ON FUNCTION institution.conversation_setting_state(timestamptz, timestamptz) FROM PUBLIC;

-- A member mutes the conversation for eight hours, a week or always, from now, or unmutes it (null),
-- and gets the new state. Muting again replaces the end. Anyone else ZD404, before the input is
-- read; an unknown duration ZD422.
CREATE FUNCTION institution.mute_conversation(p_conversation_id uuid, p_duration text)
RETURNS TABLE (muted boolean, muted_until timestamptz, archived boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.conversation_member_setting;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_duration IS NOT NULL AND p_duration NOT IN ('eight_hours', 'week', 'always') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.conversation_member_setting AS s
    (conversation_id, user_id, institution_id, muted_until)
  VALUES (p_conversation_id, v_user, v_institution,
          CASE p_duration
            WHEN 'eight_hours' THEN statement_timestamp() + interval '8 hours'
            WHEN 'week' THEN statement_timestamp() + interval '7 days'
            WHEN 'always' THEN 'infinity'::timestamptz
          END)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET muted_until = EXCLUDED.muted_until, updated_at = statement_timestamp()
  RETURNING s.* INTO v_row;
  RETURN QUERY SELECT x.muted, x.muted_until, x.archived
    FROM institution.conversation_setting_state(v_row.muted_until, v_row.archived_at) x;
END
$$;
REVOKE ALL ON FUNCTION institution.mute_conversation(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.mute_conversation(uuid, text) TO ductus_app;

-- A member archives the conversation (true) or takes it back (false) and gets the new state.
-- Archiving again keeps the first time. Anyone else ZD404, before the input is read; null ZD422.
CREATE FUNCTION institution.archive_conversation(p_conversation_id uuid, p_archived boolean)
RETURNS TABLE (muted boolean, muted_until timestamptz, archived boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.conversation_member_setting;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_archived IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.conversation_member_setting AS s
    (conversation_id, user_id, institution_id, archived_at)
  VALUES (p_conversation_id, v_user, v_institution,
          CASE WHEN p_archived THEN statement_timestamp() END)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET archived_at = CASE WHEN p_archived THEN coalesce(s.archived_at, EXCLUDED.archived_at) END,
                updated_at = statement_timestamp()
  RETURNING s.* INTO v_row;
  RETURN QUERY SELECT x.muted, x.muted_until, x.archived
    FROM institution.conversation_setting_state(v_row.muted_until, v_row.archived_at) x;
END
$$;
REVOKE ALL ON FUNCTION institution.archive_conversation(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.archive_conversation(uuid, boolean) TO ductus_app;

-- The caller's own state of the conversations named (at most 100, as a page of my_conversations),
-- one row for each that has a state of the caller; a conversation without one is not muted and not
-- archived. Another's state is never read: a conversation the caller is not a member of has no row
-- of the caller, so it gives no row, the same as an unknown id. No list or a null element ZD422.
CREATE FUNCTION institution.my_conversation_settings(p_conversation_ids uuid[])
RETURNS TABLE (conversation_id uuid, muted boolean, muted_until timestamptz, archived boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_conversation_ids IS NULL OR array_position(p_conversation_ids, NULL) IS NOT NULL
     OR cardinality(p_conversation_ids) > 100 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT s.conversation_id, x.muted, x.muted_until, x.archived
    FROM institution.conversation_member_setting s
    CROSS JOIN LATERAL institution.conversation_setting_state(s.muted_until, s.archived_at) x
   WHERE s.user_id = v_user AND s.institution_id = v_institution
     AND s.conversation_id = ANY (p_conversation_ids)
   ORDER BY s.conversation_id;
END
$$;
REVOKE ALL ON FUNCTION institution.my_conversation_settings(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.my_conversation_settings(uuid[]) TO ductus_app;

-- As 20261223330000, with one change: a member whose mute holds at the time of the message is not
-- told (no notification, so no sound and no push). The message itself, its order, its bounds and
-- the unread count are unchanged.
CREATE OR REPLACE FUNCTION institution.write_conversation_message(p_user_id uuid, p_conversation_id uuid,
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
  -- The conversation's order (see 20261223330000): its time is taken only once every earlier write
  -- of the conversation has committed and no member is taking a read mark.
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
       -- A member who muted the conversation is not told while the mute holds.
       AND NOT EXISTS (SELECT 1 FROM institution.conversation_member_setting s
                        WHERE s.conversation_id = p_conversation_id AND s.user_id = m.user_id
                          AND s.muted_until > v_row.created_at)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the message stands without the notice.
    RAISE WARNING 'conversation_message notification not written';
  END;
  RETURN v_row.id;
END
$$;
REVOKE ALL ON FUNCTION institution.write_conversation_message(uuid, uuid, text) FROM PUBLIC;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6). The writer goes back to
-- 20261223330000 first, as it reads the table.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.write_conversation_message(p_user_id uuid, p_conversation_id uuid,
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
DROP FUNCTION institution.my_conversation_settings(uuid[]);
DROP FUNCTION institution.archive_conversation(uuid, boolean);
DROP FUNCTION institution.mute_conversation(uuid, text);
DROP FUNCTION institution.conversation_setting_state(timestamptz, timestamptz);
DROP TABLE institution.conversation_member_setting;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
