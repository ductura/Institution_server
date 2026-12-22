-- migrate:up
-- POST-SRV-ODSUTNOST (Daniel 12 Dec 2026, settings and sounds): a person sets an away period with a
-- short note of their own. Whoever writes to them in that period sees the note in the conversation
-- at most once a day, and the members of their conversations read that they are away (a state; the
-- words "Odsutan" and "Odsutna" are the front's).
--
--   identity.user_away                     one row per account: the period and the note (1 to 500
--                                          characters of plain text, line breaks allowed)
--   institution.conversation_away_notice   the note shown in a conversation: one per away member,
--                                          conversation and day (Europe/Zagreb), after the message
--                                          that brought it; a copy of the note as it was then
--
--   identity.my_away                       the owner reads their period while it has not ended
--   identity.set_my_away                   the owner sets it, or clears it with three nulls
--   institution.my_conversation_away       which other members of the caller's conversations are
--                                          away now
--   institution.conversation_away_notices  a member reads the notes shown after the messages named,
--                                          never the notes about themselves
--   institution.write_conversation_message as 20261225290000, and a message to a member who is
--                                          away at its time shows their note, unless that member's
--                                          note was shown in the conversation that day already
--
-- Never to the away person themselves: their own message shows no note about them, and they never
-- read one. In a group the note of one away member is shown once a day, whoever writes; two away
-- members each have their own. The day is the calendar day in Europe/Zagreb of the message's time,
-- and the conversation's lock (see 20261223330000) orders the writers, so two messages at once
-- cannot both show it (the primary key is the second guard).
--
-- Who may comes from the relation (C-23): only the owner sets and reads their own period (the row
-- policy is the session's account for every write); the note is read only by the members of a
-- conversation it was shown in, and the away state only by the other members of a conversation
-- with the person. Anyone else, the administrator included, reads ZD404 or no row. The owner role
-- reads every period, as the writer of a message must see whether the others are away. The web
-- process has no grant on either table. Notes shown are kept with the conversation's messages,
-- never changed or removed (append-only). Errors carry no input: ZD401 no session, ZD404 not a
-- member or an unknown id, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity TO ductus_identity;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The note: as the text of a message (line breaks allowed, no control or invisible character, not
-- only white space), at most 500 characters.
CREATE FUNCTION institution.is_away_note(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT length(p_text) <= 500 AND institution.is_announcement_text(p_text) $$;
REVOKE ALL ON FUNCTION institution.is_away_note(text) FROM PUBLIC;

CREATE TABLE identity.user_away (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  note text NOT NULL CHECK (institution.is_away_note(note)),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX user_away_account_idx ON identity.user_away (user_id, institution_id);

ALTER TABLE identity.user_away ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.user_away FORCE ROW LEVEL SECURITY;
-- The owner role reads every period (the writer of a message checks the others') and writes only
-- the row of the session's own account.
CREATE POLICY user_away_read ON identity.user_away FOR SELECT TO ductus_identity USING (true);
CREATE POLICY user_away_insert ON identity.user_away FOR INSERT TO ductus_identity
  WITH CHECK (user_id = (SELECT app.current_user_id())
              AND institution_id = (SELECT app.current_institution_id()));
CREATE POLICY user_away_update ON identity.user_away FOR UPDATE TO ductus_identity
  USING (user_id = (SELECT app.current_user_id())
         AND institution_id = (SELECT app.current_institution_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id())
              AND institution_id = (SELECT app.current_institution_id()));
CREATE POLICY user_away_delete ON identity.user_away FOR DELETE TO ductus_identity
  USING (user_id = (SELECT app.current_user_id())
         AND institution_id = (SELECT app.current_institution_id()));
REVOKE ALL ON identity.user_away FROM PUBLIC, ductus_app;

-- A notice names the message that brought it, in the same conversation and institution.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX conversation_message_key_idx ON institution.conversation_message
  (id, conversation_id, institution_id);

CREATE TABLE institution.conversation_away_notice (
  conversation_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  -- The member who is away; never the author of the message.
  away_user_id uuid NOT NULL,
  message_id uuid NOT NULL,
  -- The calendar day in Europe/Zagreb of the message's time.
  notice_day date NOT NULL,
  note text NOT NULL CHECK (institution.is_away_note(note)),
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (conversation_id, away_user_id, notice_day),
  FOREIGN KEY (conversation_id, away_user_id, institution_id)
    REFERENCES institution.conversation_member (conversation_id, user_id, institution_id),
  FOREIGN KEY (message_id, conversation_id, institution_id)
    REFERENCES institution.conversation_message (id, conversation_id, institution_id)
);
CREATE INDEX conversation_away_notice_message_idx ON institution.conversation_away_notice
  (conversation_id, message_id);
CREATE INDEX conversation_away_notice_member_idx ON institution.conversation_away_notice
  (conversation_id, away_user_id, institution_id);
CREATE INDEX conversation_away_notice_key_idx ON institution.conversation_away_notice
  (message_id, conversation_id, institution_id);

CREATE TRIGGER conversation_away_notice_append_only BEFORE UPDATE OR DELETE
  ON institution.conversation_away_notice FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER conversation_away_notice_no_truncate BEFORE TRUNCATE
  ON institution.conversation_away_notice FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE institution.conversation_away_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.conversation_away_notice FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; the web process has no grant.
CREATE POLICY conversation_away_notice_owner ON institution.conversation_away_notice
  TO ductus_identity USING (true) WITH CHECK (true);

-- The caller's period while it has not ended, with whether it holds now; no row when there is none
-- or it has ended. ZD401 without a live session.
CREATE FUNCTION identity.my_away()
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz, note text, active boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM app.current_actor() a;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN QUERY
  SELECT w.starts_at, w.ends_at, w.note, w.starts_at <= statement_timestamp()
    FROM identity.user_away w
   WHERE w.user_id = v_user AND w.ends_at > statement_timestamp();
END
$$;

-- Sets the caller's period and note and answers them as kept; three nulls clear it and answer no
-- row. ZD401 without a live session; ZD422 for a missing part, an end not after the start or not in
-- the future, a period longer than 366 days or ending more than 366 days from now, and a note out
-- of bounds. Ordered against a logout of the same session as identity.set_my_presence.
CREATE FUNCTION identity.set_my_away(p_starts_at timestamptz, p_ends_at timestamptz, p_note text)
RETURNS TABLE (starts_at timestamptz, ends_at timestamptz, note text, active boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row identity.user_away;
BEGIN
  PERFORM 1 FROM identity.session s
   WHERE s.token_hash = app.session_key()
     FOR SHARE;
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_starts_at IS NULL AND p_ends_at IS NULL AND p_note IS NULL THEN
    DELETE FROM identity.user_away w WHERE w.user_id = v_user;
    RETURN;
  END IF;
  IF p_starts_at IS NULL OR p_ends_at IS NULL OR NOT isfinite(p_starts_at) OR NOT isfinite(p_ends_at)
     OR p_ends_at <= p_starts_at OR p_ends_at <= statement_timestamp()
     OR p_ends_at - p_starts_at > interval '366 days'
     OR p_ends_at > statement_timestamp() + interval '366 days'
     OR NOT coalesce(institution.is_away_note(p_note), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO identity.user_away AS w (user_id, institution_id, starts_at, ends_at, note)
  VALUES (v_user, v_institution, p_starts_at, p_ends_at, p_note)
  ON CONFLICT (user_id) DO UPDATE
    SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, note = EXCLUDED.note,
        updated_at = statement_timestamp()
  RETURNING w.* INTO v_row;
  RETURN QUERY SELECT v_row.starts_at, v_row.ends_at, v_row.note, v_row.starts_at <= statement_timestamp();
END
$$;

-- Of the conversations named (at most 100, as a page of my_conversations), the other members who
-- are away now, one row each. A conversation the caller is not a member of, and an unknown id,
-- give no row. No list or a null element ZD422.
CREATE FUNCTION institution.my_conversation_away(p_conversation_ids uuid[])
RETURNS TABLE (conversation_id uuid, user_id uuid)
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
  SELECT other.conversation_id, other.user_id
    FROM institution.conversation_member me
    JOIN institution.conversation_member other
      ON other.conversation_id = me.conversation_id AND other.institution_id = me.institution_id
    JOIN identity.user_away w ON w.user_id = other.user_id AND w.institution_id = other.institution_id
   WHERE me.user_id = v_user AND me.institution_id = v_institution
     AND me.conversation_id = ANY (p_conversation_ids)
     AND other.user_id <> v_user
     AND w.starts_at <= statement_timestamp() AND w.ends_at > statement_timestamp()
   ORDER BY other.conversation_id, other.user_id;
END
$$;

-- The notes shown in a conversation after the messages named (at most 51, a page of
-- conversation_messages), for a member, newest first; a note about the caller is never read.
-- Anyone else ZD404, before the list is read; no list or a null element ZD422.
CREATE FUNCTION institution.conversation_away_notices(p_conversation_id uuid, p_message_ids uuid[])
RETURNS TABLE (message_id uuid, away_user_id uuid, note text, ends_at timestamptz,
               created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.is_conversation_member(v_user, p_conversation_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_message_ids IS NULL OR array_position(p_message_ids, NULL) IS NOT NULL
     OR cardinality(p_message_ids) > 51 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT n.message_id, n.away_user_id, n.note, n.ends_at, n.created_at
    FROM institution.conversation_away_notice n
   WHERE n.conversation_id = p_conversation_id AND n.institution_id = v_institution
     AND n.message_id = ANY (p_message_ids)
     AND n.away_user_id <> v_user
   ORDER BY n.created_at DESC, n.message_id DESC, n.away_user_id;
END
$$;

REVOKE ALL ON FUNCTION identity.my_away(), identity.set_my_away(timestamptz, timestamptz, text),
  institution.my_conversation_away(uuid[]), institution.conversation_away_notices(uuid, uuid[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.my_away(), identity.set_my_away(timestamptz, timestamptz, text),
  institution.my_conversation_away(uuid[]), institution.conversation_away_notices(uuid, uuid[])
  TO ductus_app;

-- Body copied verbatim from 20261225290000_conversation_member_setting.sql, the latest definition
-- before this migration (itself from 20261223330000_conversation_messages.sql); the only new part
-- is the POST-SRV-ODSUTNOST insert marked below. A later change to this function starts from here.
-- As 20261225290000, with one change: after the message, the note of every other member who is
-- away at the message's time is shown, unless that member's note was shown in this conversation
-- on the same day already. The author is never one of them. The message itself, its order, its
-- bounds, the unread count and the notifications are unchanged.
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
  -- POST-SRV-ODSUTNOST: the note of every other member away at the message's time, at most once a
  -- day per member and conversation (under the conversation's lock, so the first writer of the
  -- day shows it and the rest find it).
  INSERT INTO institution.conversation_away_notice
    (conversation_id, institution_id, away_user_id, message_id, notice_day, note, ends_at, created_at)
  SELECT p_conversation_id, v_institution, m.user_id, v_row.id,
         (v_row.created_at AT TIME ZONE 'Europe/Zagreb')::date, w.note, w.ends_at, v_row.created_at
    FROM institution.conversation_member m
    JOIN identity.user_away w ON w.user_id = m.user_id AND w.institution_id = m.institution_id
   WHERE m.conversation_id = p_conversation_id AND m.institution_id = v_institution
     AND m.user_id <> p_user_id
     AND w.starts_at <= v_row.created_at AND w.ends_at > v_row.created_at
  ON CONFLICT (conversation_id, away_user_id, notice_day) DO NOTHING;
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
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6). The writer goes back to
-- 20261225290000 first, as it reads the tables.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity TO ductus_identity;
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
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.conversation:' || p_conversation_id, 0));
  INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body)
  VALUES (v_institution, p_conversation_id, p_user_id, p_body)
  RETURNING * INTO v_row;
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
       AND NOT EXISTS (SELECT 1 FROM institution.conversation_member_setting s
                        WHERE s.conversation_id = p_conversation_id AND s.user_id = m.user_id
                          AND s.muted_until > v_row.created_at)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'conversation_message notification not written';
  END;
  RETURN v_row.id;
END
$$;
DROP FUNCTION institution.conversation_away_notices(uuid, uuid[]);
DROP FUNCTION institution.my_conversation_away(uuid[]);
DROP FUNCTION identity.set_my_away(timestamptz, timestamptz, text);
DROP FUNCTION identity.my_away();
DROP TABLE institution.conversation_away_notice;
DROP INDEX institution.conversation_message_key_idx;
DROP TABLE identity.user_away;
DROP FUNCTION institution.is_away_note(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA identity FROM ductus_identity;
