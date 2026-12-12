-- migrate:up
-- NF-A-MENTOR-PRIJENOS-SRV nf-a-mentor-prijenos-srv (Ductus#2071; orchestrator 6 Dec 2026 after
-- Daniel's „napravi apsolutno sve”): the lasting transfer of a leaving mentor's work. An
-- administrator of the institution moves every open mentorship of one person, and every place of
-- that person in the thesis committee in force of a work whose mentorship is open (an ended work's
-- committee is history and stays), to another confirmed teacher of the same institution,
-- in one transaction.
--
--   institution.mentorship_transfer        one row per transfer: from, to, the administrator, when
--   institution.mentorship_transfer_item   what moved: each mentorship and each committee place
--   app.mentorship_transfer_preview        what a person holds that needs a transfer: the open
--                                          mentorships, the committee places in force and the
--                                          courses the person teaches or holds (listed only; a
--                                          course moves with the existing course handover)
--   app.transfer_mentorships               the transfer itself
--   institution.list_mentor_change_notifications  the student's notices of the new kind
--   app.admin_action_log                   gains the source mentorship_transferred
--
-- Access moves with the mentorship row (C-23): access of a mentor is decided only through
-- institution.mentorship.mentor_id (actor_mentorship_role, mentorship_read and the functions that
-- read it), so from the commit on the old mentor reads nothing of the work and the new one reads it
-- as its mentor. The mentor's working records stay with their author (§5 rule 5, D-130):
-- institution.mentor_note and the other notes are keyed by their author and read only by that
-- author while mentor, so they do not pass to the new mentor and the old one no longer reads them.
--
-- Who may (the role from the session, never an argument): only a confirmed, unrevoked administrator
-- of the institution (ZD403 for anyone else, ZD401 without a session). The person who leaves is any
-- account of the institution; another institution's and a missing one read as not there (the
-- preview's found is false, the transfer ZD404). The new mentor is a teacher confirmed in the same
-- institution and not revoked (ZD404 otherwise, as mentorship.requests.post); the same person, the
-- administrator themself and the student of a moved work are ZD422.
--
-- A transfer that finds nothing to move writes nothing and answers no transfer, so a retry changes
-- nothing. The student of each moved mentorship is told in the application (identifiers only, D1);
-- a failed notice never fails the transfer (C-42): it runs in its own subtransaction. The
-- administrator and the operator read no content of a work (§3): the preview names the mentorship,
-- its kind and start, the work of a committee place and the course, never a text, a grade or a
-- measure of the writing (§5 rules 1-4).
--
-- Contract: mentorship_transferred is not added to institution.admin-actions(.page).get (closed
-- against a new kind of action, contracts:breaking), as roster_import_confirmed and
-- tool_repair_completed; mentor_changed is not added to notifications.list.get nor to the muted
-- kinds of the contract (a wider response enum breaks clients): clients read it from
-- mentorship.mentor-changes.list.get, mark it with notifications.read.post and may archive, snooze
-- and restore it (own_notification_for_update names it; the list gives the state).
--
-- Errors carry no input: ZD401 no session, ZD403 not allowed, ZD404 not there, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.mentorship_transfer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  from_teacher_id uuid NOT NULL,
  to_teacher_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id),
  CHECK (from_teacher_id <> to_teacher_id),
  CHECK (actor_id <> to_teacher_id),
  FOREIGN KEY (from_teacher_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (to_teacher_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX mentorship_transfer_institution_idx ON institution.mentorship_transfer (institution_id, occurred_at);
CREATE INDEX mentorship_transfer_from_idx ON institution.mentorship_transfer (from_teacher_id, institution_id);
CREATE INDEX mentorship_transfer_to_idx ON institution.mentorship_transfer (to_teacher_id, institution_id);
CREATE INDEX mentorship_transfer_actor_idx ON institution.mentorship_transfer (actor_id, institution_id);

-- part 'mentor': one moved mentorship; part 'committee': one moved committee place (the work).
CREATE TABLE institution.mentorship_transfer_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  part text NOT NULL CHECK (part IN ('mentor', 'committee')),
  mentorship_id uuid,
  document_id text,
  CHECK ((part = 'mentor') = (mentorship_id IS NOT NULL)),
  CHECK ((part = 'committee') = (document_id IS NOT NULL)),
  FOREIGN KEY (transfer_id, institution_id) REFERENCES institution.mentorship_transfer (id, institution_id),
  FOREIGN KEY (mentorship_id, institution_id) REFERENCES institution.mentorship (id, institution_id)
);
CREATE INDEX mentorship_transfer_item_transfer_idx ON institution.mentorship_transfer_item (transfer_id, institution_id);
CREATE INDEX mentorship_transfer_item_mentorship_idx
  ON institution.mentorship_transfer_item (mentorship_id, institution_id) WHERE mentorship_id IS NOT NULL;

-- Only ever added: no update, no delete, no truncate, for the owner too. Forced RLS with only the
-- owner's policy and no privilege for any other role: the definers below are the only way in.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mentorship_transfer', 'mentorship_transfer_item'] LOOP
    EXECUTE format('ALTER TABLE institution.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE institution.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON institution.%I TO ductus_identity USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON institution.%I FROM PUBLIC, ductus_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON institution.%I '
                   'FOR EACH ROW EXECUTE FUNCTION institution.reject_thesis_record_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON institution.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_thesis_record_change()', t || '_no_truncate', t);
  END LOOP;
END
$$;

-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed')) NOT VALID;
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
               'course_announcement', 'mentor_changed']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261222000000, with the new kind: its list gives the state (mentorship.mentor-changes.list.get).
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
                    'course_announcement', 'mentor_changed')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The caller must be a confirmed, unrevoked administrator; returns the caller. Internal.
CREATE FUNCTION institution.require_transfer_admin(OUT user_id uuid, OUT institution_id uuid)
RETURNS record
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.require_transfer_admin() FROM PUBLIC;

-- The committees in force of the works of the session's institution (never an argument, U1) that
-- name p_user, only of a work whose mentorship is still open: the work, the change in force and the
-- person's role in it. The committee of an ended mentorship's work stays as it was, history. Internal.
CREATE FUNCTION institution.committee_places_of(p_user_id uuid)
RETURNS TABLE (document_id text, change_id uuid, role text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT c.document_id, c.id, m.role
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT DISTINCT ON (x.document_id) x.document_id, x.id
        FROM institution.work_thesis_committee_change x
       WHERE x.institution_id = a.institution_id
       ORDER BY x.document_id, x.seq DESC) c
    JOIN institution.work_thesis_committee_member m
      ON m.change_id = c.id AND m.institution_id = a.institution_id AND m.user_id = p_user_id
    CROSS JOIN LATERAL collaboration.document_scope(c.document_id) s
    JOIN institution.assignment w ON w.id = s.assignment_id AND w.institution_id = a.institution_id
    JOIN institution.mentorship ms
      ON ms.id = w.mentorship_id AND ms.institution_id = a.institution_id AND ms.ended_at IS NULL
$$;
REVOKE ALL ON FUNCTION institution.committee_places_of(uuid) FROM PUBLIC;

-- An instant as the contracts write it: UTC, milliseconds, Z.
CREATE FUNCTION institution.transfer_instant(p_at timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;
REVOKE ALL ON FUNCTION institution.transfer_instant(timestamptz) FROM PUBLIC;

-- What p_teacher_id holds that needs a transfer. found is false for a person who is not an account
-- of the caller's institution (another institution's is the same as a missing one), with three
-- empty lists. Each list is in a fixed order.
CREATE FUNCTION app.mentorship_transfer_preview(p_teacher_id uuid)
RETURNS TABLE (found boolean, mentorships jsonb, committees jsonb, courses jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_transfer_admin();
  IF p_teacher_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
        WHERE u.id = p_teacher_id AND u.institution_id = v_actor.institution_id) THEN
    RETURN QUERY SELECT false, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;
  RETURN QUERY SELECT true,
    coalesce((SELECT jsonb_agg(jsonb_build_object(
                       'mentorshipId', m.id, 'workType', m.work_type,
                       'startedAt', institution.transfer_instant(m.started_at))
                     ORDER BY m.started_at, m.id)
                FROM institution.mentorship m
               WHERE m.institution_id = v_actor.institution_id AND m.mentor_id = p_teacher_id
                 AND m.ended_at IS NULL), '[]'::jsonb),
    coalesce((SELECT jsonb_agg(jsonb_build_object('documentId', p.document_id, 'role', p.role)
                     ORDER BY p.document_id)
                FROM institution.committee_places_of(p_teacher_id) p), '[]'::jsonb),
    coalesce((SELECT jsonb_agg(jsonb_build_object(
                       'courseId', c.id, 'name', c.name, 'academicYear', c.academic_year,
                       'holder', h.holder)
                     ORDER BY c.academic_year DESC, c.name, c.id)
                FROM institution.course c
                CROSS JOIN LATERAL (
                  SELECT EXISTS (SELECT 1 FROM institution.course_holder x
                                  WHERE x.course_id = c.id AND x.institution_id = c.institution_id
                                    AND x.user_id = p_teacher_id
                                    AND (x.valid_to IS NULL OR x.valid_to > statement_timestamp())) AS holder) h
               WHERE c.institution_id = v_actor.institution_id
                 AND (h.holder OR EXISTS (
                        SELECT 1 FROM institution.course_member cm
                         WHERE cm.course_id = c.id AND cm.institution_id = c.institution_id
                           AND cm.user_id = p_teacher_id AND cm.role = 'teacher' AND cm.member_to IS NULL))),
             '[]'::jsonb);
END
$$;
REVOKE ALL ON FUNCTION app.mentorship_transfer_preview(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mentorship_transfer_preview(uuid) TO ductus_app;

-- The transfer. transfer_id is null, and the counts 0, when there was nothing to move.
CREATE FUNCTION app.transfer_mentorships(p_from_id uuid, p_to_id uuid)
RETURNS TABLE (transfer_id uuid, mentorships integer, committees integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_transfer uuid;
  v_mentorships integer := 0;
  v_committees integer := 0;
  v_place record;
  v_change uuid;
  v_current uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_transfer_admin();
  IF p_from_id IS NULL OR p_to_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.user_account u
                  WHERE u.id = p_from_id AND u.institution_id = v_actor.institution_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_to_id = p_from_id OR p_to_id = v_actor.user_id THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Share-locks the new mentor's role against a concurrent revocation.
  IF institution.lock_teacher_role(p_to_id) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;

  -- One transfer of a person at a time; then the open mentorships and each committee, in order.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('mentorship_transfer:' || v_actor.institution_id || ':' || p_from_id, 0));
  PERFORM 1 FROM institution.mentorship m
   WHERE m.institution_id = v_actor.institution_id AND m.mentor_id = p_from_id AND m.ended_at IS NULL
   ORDER BY m.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(
            hashtextextended('work_thesis_committee:' || v_actor.institution_id || ':' || p.document_id, 0))
     FROM (SELECT DISTINCT x.document_id FROM institution.committee_places_of(p_from_id) x
            ORDER BY x.document_id) p;

  IF EXISTS (SELECT 1 FROM institution.mentorship m
              WHERE m.institution_id = v_actor.institution_id AND m.mentor_id = p_from_id
                AND m.ended_at IS NULL AND m.student_id = p_to_id)
     OR EXISTS (SELECT 1 FROM institution.committee_places_of(p_from_id) p
                 CROSS JOIN LATERAL collaboration.document_scope(p.document_id) s
                 WHERE s.principal_id = p_to_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.institution_id = v_actor.institution_id AND m.mentor_id = p_from_id
                    AND m.ended_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM institution.committee_places_of(p_from_id)) THEN
    RETURN QUERY SELECT NULL::uuid, 0, 0;
    RETURN;
  END IF;

  INSERT INTO institution.mentorship_transfer (institution_id, from_teacher_id, to_teacher_id, actor_id)
  VALUES (v_actor.institution_id, p_from_id, p_to_id, v_actor.user_id)
  RETURNING id INTO v_transfer;

  -- The mentorships: from this statement on, access follows the new mentor.
  WITH moved AS (
    UPDATE institution.mentorship m SET mentor_id = p_to_id
     WHERE m.institution_id = v_actor.institution_id AND m.mentor_id = p_from_id AND m.ended_at IS NULL
    RETURNING m.id
  ), items AS (
    INSERT INTO institution.mentorship_transfer_item (transfer_id, institution_id, part, mentorship_id)
    SELECT v_transfer, v_actor.institution_id, 'mentor', moved.id FROM moved
    RETURNING 1
  )
  SELECT count(*) INTO v_mentorships FROM items;

  -- The student of each moved mentorship is told; a failed notice never fails the transfer.
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT i.institution_id, m.student_id, 'mentor_changed', 'mentor_changed:' || i.id::text, m.id
      FROM institution.mentorship_transfer_item i
      JOIN institution.mentorship m ON m.id = i.mentorship_id AND m.institution_id = i.institution_id
     WHERE i.transfer_id = v_transfer AND i.part = 'mentor'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'mentor_changed notification not written';
  END;

  -- Each committee in force that names the person: a new change of the whole list with the new
  -- teacher in the person's place (one chair at most: a new teacher already in the list keeps the
  -- higher of the two roles). Each work is locked with the lock of app.set_work_thesis_committee
  -- and its list in force is read again under that lock, so a change saved meanwhile is never
  -- overwritten from a stale list; a list that no longer names the person is left as it is.
  FOR v_place IN
    SELECT DISTINCT p.document_id FROM institution.committee_places_of(p_from_id) p ORDER BY p.document_id
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('work_thesis_committee:' || v_actor.institution_id || ':' || v_place.document_id, 0));
    SELECT c.id INTO v_current
      FROM institution.work_thesis_committee_change c
     WHERE c.institution_id = v_actor.institution_id AND c.document_id = v_place.document_id
     ORDER BY c.seq DESC LIMIT 1;
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM institution.work_thesis_committee_member m
       WHERE m.change_id = v_current AND m.institution_id = v_actor.institution_id AND m.user_id = p_from_id);
    IF (SELECT s.principal_id FROM collaboration.document_scope(v_place.document_id) s) = p_to_id THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    INSERT INTO institution.work_thesis_committee_change (institution_id, document_id, changed_by)
    VALUES (v_actor.institution_id, v_place.document_id, v_actor.user_id)
    RETURNING id INTO v_change;
    INSERT INTO institution.work_thesis_committee_member (change_id, institution_id, user_id, role)
    SELECT v_change, v_actor.institution_id, x.user_id,
           CASE WHEN bool_or(x.role = 'chair') THEN 'chair' ELSE 'member' END
      FROM (SELECT CASE WHEN m.user_id = p_from_id THEN p_to_id ELSE m.user_id END AS user_id, m.role
              FROM institution.work_thesis_committee_member m
             WHERE m.change_id = v_current AND m.institution_id = v_actor.institution_id) x
     GROUP BY x.user_id;
    INSERT INTO institution.mentorship_transfer_item (transfer_id, institution_id, part, document_id)
    VALUES (v_transfer, v_actor.institution_id, 'committee', v_place.document_id);
    v_committees := v_committees + 1;
  END LOOP;

  RETURN QUERY SELECT v_transfer, v_mentorships, v_committees;
END
$$;
REVOKE ALL ON FUNCTION app.transfer_mentorships(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_mentorships(uuid, uuid) TO ductus_app;

-- The caller's own notices that the mentor of their mentorship changed, newest first, at most 51:
-- the mentorship, its kind and the name of the mentor it moved to (null when the institution holds
-- none). Never the previous mentor's notes or anything of the work. A cursor that is not the
-- caller's own, or not of this kind, is ZD403.
CREATE FUNCTION institution.list_mentor_change_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, work_type text, given_name text, family_name text,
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
      AND n.kind = 'mentor_changed';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, m.work_type, p.given_name, p.family_name, n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.mentorship m
    ON m.id = n.target_id AND m.institution_id = n.institution_id AND m.student_id = n.recipient_id
  JOIN institution.mentorship_transfer_item i
    ON n.event_key = 'mentor_changed:' || i.id::text AND i.institution_id = n.institution_id
  JOIN institution.mentorship_transfer t ON t.id = i.transfer_id AND t.institution_id = i.institution_id
  LEFT JOIN identity.person_name p ON p.institution_id = t.institution_id AND p.user_id = t.to_teacher_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'mentor_changed'
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_mentor_change_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_mentor_change_notifications(uuid) TO ductus_app;

-- 20261222090000's log with one more source (mentorship_transferred, below the completed repairs);
-- every other line is as it was. Same result and grant, so CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION app.admin_action_log()
RETURNS TABLE (occurred_at timestamptz, actor_role text, action text, subject_role text, outcome text,
               course_id uuid, enrolled_count integer, already_enrolled_count integer, skipped_count integer,
               actor_name text)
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
         CASE WHEN l.actor_role = 'operator' THEN NULL ELSE n.given_name || ' ' || n.family_name END
    FROM (
      SELECT b.occurred_at, b.actor_role, b.action, b.subject_role, b.actor_id, NULL::uuid AS course_id,
             NULL::integer AS enrolled_count, NULL::integer AS already_enrolled_count,
             NULL::integer AS skipped_count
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
             i.course_id, i.enrolled_count, i.already_count, i.skipped_count
        FROM institution.roster_import i
       WHERE i.institution_id = v_actor.institution_id AND i.confirmed_at IS NOT NULL
    ) AS l
    LEFT JOIN identity.person_name n
      ON n.user_id = l.actor_id AND n.institution_id = v_actor.institution_id
   ORDER BY l.occurred_at DESC, l.action, l.actor_role, l.subject_role NULLS FIRST, l.course_id NULLS FIRST,
            n.family_name NULLS FIRST, n.given_name NULLS FIRST;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261222000000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-A-MENTOR-PRIJENOS-SRV (20261223040000) does not go down; recreate the local database';
END
$$;
