-- migrate:up
-- NF-A-OBAVIJEST-SRV nf-a-obavijest-srv (Ductus#2071; orchestrator 6 Dec 2026 after Daniel's
-- „napravi apsolutno sve”): an announcement of an administrator to the whole institution, or to
-- part of it, in the application (and by e-mail where the server has an address; see below).
--
--   institution.institution_announcement   one announcement: the audience, title (1 to 120
--                                          characters), text (1 to 4000, line breaks allowed),
--                                          author, how many accounts were told, time. Text only:
--                                          no attachment has a place here. Append-only.
--   institution.institution_announcement_daily_limit  N = 5 announcements an institution in 24 hours
--   institution.institution_announcement_audience     who an audience is, from membership only
--   institution.post_institution_announcement         the administrator posts; every account of the
--                                          audience is told in the application, never the author
--   institution.list_institution_announcement_notifications  the caller's own notifications of the
--                                          new kind 'institution_announcement', with title and text
--   app.admin_action_log                   gains the source institution_announcement_sent, with the
--                                          number of accounts told (new last column recipient_count)
--
-- The audience is computed from membership in this institution, never from a list of addresses:
--   teachers    every account with the teacher role at the institution, confirmed and not revoked
--   students    every account with an open student membership (member_to null) of a course of the
--               institution
--   study_year  the students above whose year of study (identity.student_study_status, from AAI or
--               ISVU) is the given year; a student without a study row is not in any year
--   course      the open student members of one course of the institution
-- The author is never told. An audience that holds nobody is ZD422 and writes nothing.
--
-- Who may (the role from the session, never an argument): only a confirmed, unrevoked administrator
-- of the institution (institution.require_transfer_admin; ZD403 for anyone else, ZD401 without a
-- session). For the course audience, a course of another institution, an unknown and a null course
-- are ZD404. The administrator reads nothing of a work (§3): the audience is a role, a year or a
-- course, and the answer is a count. No measure of writing, no AI share, no rank or suspicion (§5 rules 1-4).
--
-- E-mail: no address of any account is stored (D-73, server/external/srce-auth/claims.ts), so the
-- database gives the server the accounts told (recipient_ids) and the server sends only where its
-- address book has an address; with no address book nothing is sent. The count in the log is the
-- accounts told in the application.
--
-- The notification store keeps the kind, the announcement as target and the key; the title and the
-- text are read with the recipient's own list. The bound is counted under a lock of the institution,
-- so two posts at once cannot pass it together.
--
-- Contract: institution_announcement is not added to notifications.list.get nor to the contract's
-- muted kinds (a wider response enum breaks clients); clients read it from
-- notifications.institution-announcements.list.get, mark it with notifications.read.post and may
-- archive, snooze and restore it (own_notification_for_update names it; the list gives the state).
-- institution_announcement_sent is not added to institution.admin-actions(.page).get (closed against
-- a new kind of action, contracts:breaking), as mentorship_transferred.
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD404 not there, ZD422 invalid input,
-- an empty audience or the bound reached.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.institution_announcement_daily_limit() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 5 $$;
REVOKE ALL ON FUNCTION institution.institution_announcement_daily_limit() FROM PUBLIC;

CREATE TABLE institution.institution_announcement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  audience text NOT NULL CHECK (audience IN ('teachers', 'students', 'study_year', 'course')),
  study_year smallint CHECK (study_year BETWEEN 1 AND 8),
  course_id uuid,
  title text NOT NULL CHECK (length(title) <= 120 AND institution.is_plain_label(title)),
  body text NOT NULL CHECK (institution.is_announcement_text(body)),
  author_id uuid NOT NULL,
  recipient_count integer NOT NULL CHECK (recipient_count >= 1),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((audience = 'study_year') = (study_year IS NOT NULL)),
  CHECK ((audience = 'course') = (course_id IS NOT NULL)),
  UNIQUE (id, institution_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX institution_announcement_institution_idx
  ON institution.institution_announcement (institution_id, created_at);
CREATE INDEX institution_announcement_course_idx ON institution.institution_announcement (course_id)
  WHERE course_id IS NOT NULL;
CREATE INDEX institution_announcement_author_idx
  ON institution.institution_announcement (author_id, institution_id);
CREATE TRIGGER institution_announcement_append_only BEFORE UPDATE OR DELETE
  ON institution.institution_announcement FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER institution_announcement_no_truncate BEFORE TRUNCATE
  ON institution.institution_announcement FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE institution.institution_announcement ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.institution_announcement FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the definers below; the web process has no grant on the table.
CREATE POLICY institution_announcement_owner ON institution.institution_announcement
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.institution_announcement FROM PUBLIC;

-- The new kind at the end (as 20261223370000, which added retention_warning), after
-- mentor_substitute (20261223600000) and deadline_request_new, deadline_request_decided
-- (20261223640000).
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message', 'retention_warning', 'mentor_substitute',
                  'deadline_request_new', 'deadline_request_decided', 'institution_announcement')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement', 'mentor_changed', 'assessment_objection',
               'conversation_message', 'retention_warning', 'mentor_substitute',
               'deadline_request_new', 'deadline_request_decided', 'institution_announcement']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261223640000, with the new kind: its list gives the state
-- (notifications.institution-announcements.list.get).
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
                    'conversation_message', 'retention_warning', 'mentor_substitute',
                    'deadline_request_new', 'deadline_request_decided', 'institution_announcement')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The accounts of an audience of the session's institution (never an argument, U1), each once, from
-- membership only (see the header). Internal: no grant; the post below calls it after its own checks.
CREATE FUNCTION institution.institution_announcement_audience(p_audience text, p_study_year integer,
                                                              p_course_id uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH actor AS (SELECT a.institution_id AS actor_institution FROM app.current_actor() a)
  SELECT r.user_id FROM actor, institution.institution_role r
   WHERE p_audience = 'teachers' AND r.institution_id = actor_institution AND r.role = 'teacher'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
   WHERE p_audience = 'students' AND m.institution_id = actor_institution
     AND m.role = 'student' AND m.member_to IS NULL
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
    JOIN identity.student_study_status s
      ON s.user_id = m.user_id AND s.institution_id = m.institution_id
   WHERE p_audience = 'study_year' AND m.institution_id = actor_institution
     AND m.role = 'student' AND m.member_to IS NULL AND s.year_of_study = p_study_year
  UNION
  SELECT m.user_id FROM actor, institution.course_member m
   WHERE p_audience = 'course' AND m.institution_id = actor_institution AND m.course_id = p_course_id
     AND m.role = 'student' AND m.member_to IS NULL
$$;
REVOKE ALL ON FUNCTION institution.institution_announcement_audience(text, integer, uuid) FROM PUBLIC;

-- The administrator posts an announcement. Returns its id, the number of accounts told, those
-- accounts (for the server's e-mail; never sent to the client) and the time. Who may and the
-- errors: see the header. The checks run in this order: the role (ZD403), the course (ZD404), the
-- input (ZD422), the bound and the audience (ZD422).
CREATE FUNCTION institution.post_institution_announcement(p_audience text, p_study_year integer,
                                                          p_course_id uuid, p_title text, p_body text)
RETURNS TABLE (id uuid, recipient_count integer, recipient_ids uuid[], created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_recipients uuid[];
  v_row institution.institution_announcement;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution
    FROM institution.require_transfer_admin() a;
  -- Another institution's course is the same as none.
  IF p_audience = 'course' AND NOT EXISTS (
       SELECT 1 FROM institution.course c WHERE c.id = p_course_id AND c.institution_id = v_institution) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_audience IS NULL OR p_audience NOT IN ('teachers', 'students', 'study_year', 'course')
     OR (p_audience = 'study_year') <> (p_study_year IS NOT NULL)
     OR (p_audience = 'course') <> (p_course_id IS NOT NULL)
     OR NOT coalesce(p_study_year BETWEEN 1 AND 8, true)
     OR NOT coalesce(length(p_title) <= 120 AND institution.is_plain_label(p_title), false)
     OR NOT coalesce(institution.is_announcement_text(p_body), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.institution_announcement:' || v_institution, 0));
  IF (SELECT count(*) FROM institution.institution_announcement x
       WHERE x.institution_id = v_institution
         AND x.created_at > statement_timestamp() - interval '24 hours')
     >= institution.institution_announcement_daily_limit() THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(array_agg(a.user_id ORDER BY a.user_id), '{}') INTO v_recipients
    FROM institution.institution_announcement_audience(p_audience, p_study_year, p_course_id) a
   WHERE a.user_id <> v_user;
  IF cardinality(v_recipients) = 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.institution_announcement (institution_id, audience, study_year, course_id,
                                                    title, body, author_id, recipient_count)
  VALUES (v_institution, p_audience, p_study_year, p_course_id, p_title, p_body, v_user,
          cardinality(v_recipients))
  RETURNING * INTO v_row;
  -- The notification carries the time of the announcement, so the inbox and the log agree.
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
  SELECT v_institution, r, 'institution_announcement', 'institution_announcement:' || v_row.id, v_row.id,
         v_row.created_at
    FROM unnest(v_recipients) AS r;
  RETURN QUERY SELECT v_row.id, v_row.recipient_count, v_recipients, v_row.created_at;
END
$$;
REVOKE ALL ON FUNCTION institution.post_institution_announcement(text, integer, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.post_institution_announcement(text, integer, uuid, text, text) TO ductus_app;

-- The caller's own notifications of the new kind, newest first, at most 51, each with the title and
-- the text of its announcement. Only the recipient reads them: the announcement went to the
-- account, so it stays after a membership ends. A cursor that is not the caller's own, or not of
-- this kind, is ZD403.
CREATE FUNCTION institution.list_institution_announcement_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, title text, body text,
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
      AND n.kind = 'institution_announcement';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, a.title, a.body, n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.institution_announcement a
    ON a.id = n.target_id AND a.institution_id = n.institution_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'institution_announcement'
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_institution_announcement_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_institution_announcement_notifications(uuid) TO ductus_app;

-- 20261223550000's log with one more source (institution_announcement_sent, after the roster and
-- teacher imports) and one more column at the end, recipient_count (null for every other source). A new
-- result type, so DROP and CREATE with the same grant (as 20261221830000).
-- squawk-ignore ban-drop-function
DROP FUNCTION app.admin_action_log();
CREATE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text, recipient_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id AND r.role = 'admin'
     AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT l.occurred_at, l.actor_role, l.action, l.subject_role, 'completed'::text,
         l.course_id, l.enrolled_count, l.already_enrolled_count, l.skipped_count,
         -- The operator is never a named account, whatever a source holds.
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END,
         l.recipient_count
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count, NULL::integer AS recipient_count
        FROM (
          SELECT e.occurred_at, 'institution_admin'::text AS actor_role, 'role_' || e.kind AS action,
                 'teacher'::text AS subject_role, e.actor_id
            FROM audit.teacher_role_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT r.confirmed_at,
                 CASE WHEN ae.actor_id IS NOT NULL THEN 'institution_admin' ELSE 'operator' END,
                 'role_confirmed', 'institution_admin', ae.actor_id
            FROM institution.institution_role r
            LEFT JOIN LATERAL (SELECT x.actor_id FROM audit.institution_admin_event x
                                WHERE x.role_id = r.id AND x.institution_id = r.institution_id
                                ORDER BY x.occurred_at LIMIT 1) ae ON true
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.confirmed_at IS NOT NULL
          UNION ALL
          SELECT r.revoked_at, 'operator', 'role_revoked', 'institution_admin', NULL::uuid
            FROM institution.institution_role r
           WHERE r.institution_id = v_actor.institution_id AND r.role = 'admin' AND r.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin',
                 CASE e.kind WHEN 'appointed' THEN 'role_confirmed' ELSE 'role_revoked' END, 'network_engineer',
                 e.actor_id
            FROM audit.network_engineer_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.appointed_at, 'operator', 'role_confirmed', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id
          UNION ALL
          SELECT c.revoked_at, 'operator', 'role_revoked', 'registry_clerk', NULL::uuid
            FROM app.registry_clerk c WHERE c.institution_id = v_actor.institution_id AND c.revoked_at IS NOT NULL
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'rule_published', NULL, e.actor_id
            FROM audit.faculty_rule_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT e.occurred_at, 'institution_admin', 'threshold_changed', NULL, e.actor_id
            FROM audit.origin_threshold_event e WHERE e.institution_id = v_actor.institution_id
          UNION ALL
          SELECT h.occurred_at, CASE WHEN h.by_operator THEN 'operator' ELSE 'institution_admin' END, h.action, NULL,
                 h.actor_id
            FROM app.legal_hold_trail() h
          UNION ALL
          SELECT x.requested_at, 'registry_clerk', 'export_requested', NULL, x.requested_by
            FROM app.student_data_export x WHERE x.institution_id = v_actor.institution_id
          UNION ALL
          SELECT x.approved_at, 'institution_admin', 'export_approved', NULL, x.approved_by
            FROM app.student_data_export x
           WHERE x.institution_id = v_actor.institution_id AND x.approved_at IS NOT NULL
          UNION ALL
          -- OP-PRAVA-ALATI: a completed repair by the administrator of the time.
          SELECT t.finished_at, 'institution_admin', 'tool_repair_completed', NULL, t.user_id
            FROM identity.network_tool_run t
           WHERE t.institution_id = v_actor.institution_id AND t.tool = 'cache_clear'
             AND t.outcome = 'completed'
             AND EXISTS (SELECT 1 FROM institution.institution_role a
                          WHERE a.institution_id = t.institution_id AND a.user_id = t.user_id
                            AND a.role = 'admin' AND a.confirmed_at <= t.started_at
                            AND (a.revoked_at IS NULL OR a.revoked_at > t.started_at))
          UNION ALL
          -- NF-A-MENTOR-PRIJENOS-SRV: a transfer of mentorships and committee places.
          SELECT x.occurred_at, 'institution_admin', 'mentorship_transferred', 'teacher', x.actor_id
            FROM institution.mentorship_transfer x WHERE x.institution_id = v_actor.institution_id
        ) AS b
      UNION ALL
      SELECT i.confirmed_at, 'institution_admin'::text, 'roster_import_confirmed'::text, NULL::text, i.confirmed_by,
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count, NULL::integer
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-UVOZ-NASTAVNIKA-SRV: a confirmed import of teacher candidates.
      SELECT i.confirmed_at, 'institution_admin'::text, 'teacher_import_confirmed'::text, 'teacher'::text,
             i.confirmed_by, NULL::uuid, i.imported_count, i.already_count, 0, NULL::integer
        FROM institution.teacher_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
      UNION ALL
      -- NF-A-OBAVIJEST-SRV: an announcement to the institution and how many accounts were told;
      -- the course of a course audience, never the title or the text.
      SELECT x.created_at, 'institution_admin'::text, 'institution_announcement_sent'::text, NULL::text,
             x.author_id, x.course_id, NULL::integer, NULL::integer, NULL::integer, x.recipient_count
        FROM institution.institution_announcement x
       WHERE x.institution_id = v_actor.institution_id
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;
REVOKE ALL ON FUNCTION app.admin_action_log() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_action_log() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223370000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-A-OBAVIJEST-SRV (institution_announcement) does not go down; recreate the local database';
END
$$;
