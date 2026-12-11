-- migrate:up
-- NF-N-OBJAVA-SRV nf-n-objava-srv (Ductus#2064; orchestrator 6 Dec 2026 after Daniel's „napravi
-- apsolutno sve”): an announcement of a teacher to the whole course or to one seminar group of it.
--
--   institution.course_announcement            one announcement: course, optional seminar group,
--                                              title (1 to 120 characters), text (1 to 4000), author,
--                                              time. Append-only: a correction is a new announcement
--                                              that names the one it corrects (corrects_id).
--   institution.post_course_announcement       the teacher posts; the current students of the
--                                              course, or of the group, are told in the application
--   institution.teacher_course_announcements   every announcement of the course, for its teaching team
--   institution.student_course_announcements   the announcements of the student's course and group
--   institution.list_course_announcement_notifications  the caller's own notifications of the new
--                                              kind 'course_announcement', newest first
--
-- Who may comes from the relation, never the role alone (C-23):
--   posting to the whole course  the open holder or an open teacher of the course itself with a
--                                confirmed teacher role (institution.course_rules_role); a teacher of
--                                only a seminar group posts to their own group, never to the course
--   posting to a group           as above, or an open teacher of that group who is in the teaching team
--   the teacher's read           the holder or any member of the teaching team (course_page_relation)
--   the student's read           an open student member of the course: the announcements to the whole
--                                course and to the student's own open group. A student who left the
--                                course (member_to set) or the group reads them no longer.
-- An administrator, a teacher of another course and anyone of another institution have no relation
-- and read ZD404: the text of an announcement is never theirs (§5). Nothing here touches the rules
-- of an assignment or what the assistant is told (§5.14, §5.16): an announcement is only text.
--
-- The notification store stays identifiers only (D1): the kind, the announcement as target, the key;
-- the title and the text are read with student_course_announcements. A failed notification never
-- fails the post (C-42): the insert runs in its own subtransaction.
--
-- Bounds: 50 announcements a course in 24 hours (the notice to every student must not be a flood).
-- Errors carry no input: ZD401 no session, ZD403 a relation to the course without the right to post,
-- ZD404 no relation to the course (another's is the same as none), no group or cursor, ZD422 invalid
-- input or a bound reached.
--
-- Contract: the kind is NOT added to notifications.list.get nor to the contract's muted kinds (a
-- wider response enum breaks clients, contracts:breaking; notification_kind_order names it, at the
-- end, as every kind of the store must be there): clients read it from
-- notifications.course-announcements.list.get, mark it with notifications.read.post and may archive,
-- snooze and restore it (own_notification_for_update names it; the list gives the state).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The text of an announcement: 1 to 4000 characters, line breaks allowed, no other control or
-- invisible character, not only white space (as institution.is_course_rule_text, longer).
CREATE FUNCTION institution.is_announcement_text(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT length(p_text) BETWEEN 1 AND 4000
     AND p_text !~ '[\x0001-\x0009\x000B-\x001F\x007F-\x009F\x00AD\x034F\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\U000E0000-\U000E007F]'
     AND p_text ~ '[^\s\x00A0\x034F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\U000E0000-\U000E0FFF]'
$$;
REVOKE ALL ON FUNCTION institution.is_announcement_text(text) FROM PUBLIC;

CREATE TABLE institution.course_announcement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  -- Null: the whole course. Otherwise a seminar group of the same course.
  group_id uuid,
  title text NOT NULL CHECK (length(title) <= 120 AND institution.is_plain_label(title)),
  body text NOT NULL CHECK (institution.is_announcement_text(body)),
  author_id uuid NOT NULL,
  -- The announcement this one corrects: of the same course and audience (post_course_announcement).
  corrects_id uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (group_id, course_id, institution_id)
    REFERENCES institution.seminar_group (id, course_id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (corrects_id, institution_id, course_id)
    REFERENCES institution.course_announcement (id, institution_id, course_id)
);
CREATE INDEX course_announcement_course_idx ON institution.course_announcement (course_id, created_at);
CREATE INDEX course_announcement_group_idx ON institution.course_announcement (group_id)
  WHERE group_id IS NOT NULL;
CREATE INDEX course_announcement_corrects_idx ON institution.course_announcement (corrects_id)
  WHERE corrects_id IS NOT NULL;
CREATE INDEX course_announcement_author_idx ON institution.course_announcement (author_id, institution_id);
CREATE TRIGGER course_announcement_append_only BEFORE UPDATE OR DELETE
  ON institution.course_announcement FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER course_announcement_no_truncate BEFORE TRUNCATE
  ON institution.course_announcement FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE institution.course_announcement ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_announcement FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the definers below; the web process has no grant on the table.
CREATE POLICY course_announcement_owner ON institution.course_announcement
  TO ductus_identity USING (true) WITH CHECK (true);

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

-- The new kind at the end: every set already stored keeps its order and stays valid. The contract's
-- muted kinds (NOTIFICATION_KINDS_ALL) do not take it, so no stored set holds it yet.
CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261221840000, with the new kind: its list gives the state
-- (notifications.course-announcements.list.get).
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
                    'course_announcement')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- Is the user an open student of the course who may read the announcement: to the whole course, or
-- to the open group of the user in that course?
CREATE FUNCTION institution.reads_course_announcement(p_user_id uuid, p_announcement institution.course_announcement)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_announcement.course_id
                    AND m.institution_id = p_announcement.institution_id
                    AND m.user_id = p_user_id AND m.role = 'student' AND m.member_to IS NULL)
     AND (p_announcement.group_id IS NULL
          OR EXISTS (SELECT 1 FROM institution.seminar_group_member g
                      WHERE g.group_id = p_announcement.group_id
                        AND g.course_id = p_announcement.course_id
                        AND g.institution_id = p_announcement.institution_id
                        AND g.user_id = p_user_id AND g.valid_to IS NULL))
$$;
REVOKE ALL ON FUNCTION institution.reads_course_announcement(uuid, institution.course_announcement) FROM PUBLIC;

-- The teacher posts an announcement and gets its id. Who may: see the header. A correction names an
-- earlier announcement of the same course and the same audience (whole course, or the same group);
-- anything else is ZD422. The current students of the audience are told, never the author.
CREATE FUNCTION institution.post_course_announcement(p_course_id uuid, p_group_id uuid, p_title text,
                                                     p_body text, p_corrects_id uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.course_announcement;
  v_relation text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  -- Another's is the same as none (ZD404): anyone without a relation to the course (an
  -- administrator, a teacher of another course, another institution's, an unknown or a null course).
  -- A student of the course, or a teacher of only a seminar group posting to the whole course, has a
  -- relation but no right to post: ZD403.
  v_relation := institution.course_page_relation(v_user, p_course_id);
  IF v_relation IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_group_id IS NULL THEN
    -- ZD403 for anyone but the holder or a teacher of the course itself.
    PERFORM institution.course_rules_role(v_user, p_course_id);
  ELSE
    IF v_relation <> 'teacher' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    -- Only the teaching team learns whether a group exists.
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
  END IF;
  IF NOT coalesce(length(p_title) <= 120 AND institution.is_plain_label(p_title), false)
     OR NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_corrects_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM institution.course_announcement a
        WHERE a.id = p_corrects_id AND a.course_id = p_course_id AND a.institution_id = v_institution
          AND a.group_id IS NOT DISTINCT FROM p_group_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The bound is counted under a lock of the course, so two posts at once cannot pass it together.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.course_announcement:' || p_course_id, 0));
  IF (SELECT count(*) FROM institution.course_announcement a
       WHERE a.course_id = p_course_id AND a.institution_id = v_institution
         AND a.created_at > statement_timestamp() - interval '24 hours') >= 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.course_announcement (institution_id, course_id, group_id, title, body,
                                               author_id, corrects_id)
  VALUES (v_institution, p_course_id, p_group_id, p_title, p_body, v_user, p_corrects_id)
  RETURNING * INTO v_row;
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_institution, m.user_id, 'course_announcement', 'course_announcement:' || v_row.id, v_row.id
      FROM institution.course_member m
     WHERE m.course_id = p_course_id AND m.institution_id = v_institution
       AND m.role = 'student' AND m.member_to IS NULL AND m.user_id <> v_user
       AND institution.reads_course_announcement(m.user_id, v_row)
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the announcement stands without the students' notice.
    RAISE WARNING 'course_announcement notification not written';
  END;
  RETURN v_row.id;
END
$$;
REVOKE ALL ON FUNCTION institution.post_course_announcement(uuid, uuid, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.post_course_announcement(uuid, uuid, text, text, uuid) TO ductus_app;

-- Every announcement of the course for its holder or teaching team, newest first, at most 51 (a page
-- of 50 and one to tell there is more). Anyone else, another institution's, an unknown and a null
-- course are ZD404; so is a cursor that is not an announcement of the course.
CREATE FUNCTION institution.teacher_course_announcements(p_course_id uuid, p_before uuid)
RETURNS TABLE (id uuid, group_id uuid, title text, body text, author_id uuid, corrects_id uuid,
               created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_cursor_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.course_page_relation(v_user, p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT a.created_at INTO v_cursor_at FROM institution.course_announcement a
     WHERE a.id = p_before AND a.course_id = p_course_id AND a.institution_id = v_institution;
    IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  END IF;
  RETURN QUERY
  SELECT a.id, a.group_id, a.title, a.body, a.author_id, a.corrects_id, a.created_at
    FROM institution.course_announcement a
   WHERE a.course_id = p_course_id AND a.institution_id = v_institution
     AND (p_before IS NULL OR (a.created_at, a.id) < (v_cursor_at, p_before))
   ORDER BY a.created_at DESC, a.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.teacher_course_announcements(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.teacher_course_announcements(uuid, uuid) TO ductus_app;

-- The announcements an open student member of the course reads (the whole course and the student's
-- own open group), newest first, at most 51. Anyone else is ZD404, and so is a cursor the student
-- may not read.
CREATE FUNCTION institution.student_course_announcements(p_course_id uuid, p_before uuid)
RETURNS TABLE (id uuid, group_id uuid, title text, body text, author_id uuid, corrects_id uuid,
               created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_cursor_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.course_page_relation(v_user, p_course_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT a.created_at INTO v_cursor_at FROM institution.course_announcement a
     WHERE a.id = p_before AND a.course_id = p_course_id AND a.institution_id = v_institution
       AND institution.reads_course_announcement(v_user, a);
    IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  END IF;
  RETURN QUERY
  SELECT a.id, a.group_id, a.title, a.body, a.author_id, a.corrects_id, a.created_at
    FROM institution.course_announcement a
   WHERE a.course_id = p_course_id AND a.institution_id = v_institution
     AND institution.reads_course_announcement(v_user, a)
     AND (p_before IS NULL OR (a.created_at, a.id) < (v_cursor_at, p_before))
   ORDER BY a.created_at DESC, a.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.student_course_announcements(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_course_announcements(uuid, uuid) TO ductus_app;

-- The caller's own notifications of the new kind, newest first, at most 51, each with the course of
-- the announcement (identifiers only). A row is left out while the caller may not read the
-- announcement (left the course or the group). A cursor that is not the caller's own, or not of this
-- kind, is ZD403.
CREATE FUNCTION institution.list_course_announcement_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, course_id uuid,
               created_at timestamptz, read_at timestamptz)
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
      AND n.kind = 'course_announcement';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, a.course_id, n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.course_announcement a
    ON a.id = n.target_id AND a.institution_id = n.institution_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'course_announcement'
    AND institution.reads_course_announcement(n.recipient_id, a)
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_course_announcement_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_course_announcement_notifications(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261221840000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-N-OBJAVA-SRV (20261222000000) does not go down; recreate the local database';
END
$$;
