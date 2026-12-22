-- migrate:up
-- RUBRIKA-STATISTIKA-SRV rubrika-statistika-srv (Ductus#2074; Daniel 18 Dec 2026 „Može da”,
-- docs analysis of similar apps: Gradescope, SpeedGrader): statistics per criterion of the rubric of
-- an assignment, and a change of the criteria after grading that recalculates and is recorded.
--
--   app.assignment_rubric_stats        for a teacher of the assignment: per criterion of the latest
--                                      rubric version, how many works the CALLER marked at the
--                                      lowest, middle and highest level. Counts only: no mean, no
--                                      sum, no share, no rank, no student, no work id, no note; the
--                                      criteria come in the rubric's own order, never by a count.
--                                      Another teacher's marks are never counted (as list_work_rubric).
--   institution.assignment_rubric_change
--                                      the record of a replaced rubric: from and to version, the
--                                      criteria added, removed and reworded (ids only), and how many
--                                      marks were carried to the new version and how many dropped.
--                                      Append only, for every role (ZD409), as the versions.
--   app.publish_assignment_rubric      as before (20261219240000), and now, in the same transaction:
--                                      the marks on the previous version of every criterion that is
--                                      still in the new one are carried to the new version
--                                      (recalculation: the level and the note stay, the version
--                                      moves), the change is recorded, and the students whose work
--                                      has a published assessment are notified. A criterion that is
--                                      gone keeps its marks on the old version; they are not carried.
--   app.list_assignment_rubric_changes the record, newest first, for the side asked (teacher: with the counts of
--                                      carried and dropped marks) and for a student of the assignment
--                                      (ids only, no counts, nobody's name).
--   notification kind rubric_changed   the student owner of a work with a published assessment is
--                                      told a rubric was changed after grading. Identifiers only
--                                      (D1): the kind, the assignment as target, the change in the
--                                      key. Read through notifications.rubric-changes.list.get.
--
-- Nothing is a grade: a level is a position and stays one (D-130, PRODUCT 5). Published assessments
-- (collaboration.assessment_publication) are append only and keep the version they were made
-- against; the student reads them as published.
--
-- Who may (C-23, from the relation): a teacher of the assignment (assignment_rubric_role) reads
-- the statistics and publishes; a teacher or a student of it reads the changes. Anyone else,
-- another institution and an unknown assignment are the same ZD404. Errors carry no input: ZD401 no
-- session, ZD404, ZD409 conflict, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.assignment_rubric_change (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  from_version integer NOT NULL CHECK (from_version >= 0),
  to_version integer NOT NULL CHECK (to_version >= 1),
  changed_by uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  added text[] NOT NULL,
  removed text[] NOT NULL,
  reworded text[] NOT NULL,
  carried integer NOT NULL CHECK (carried >= 0),
  dropped integer NOT NULL CHECK (dropped >= 0),
  PRIMARY KEY (id),
  UNIQUE (assignment_id, to_version),
  CHECK (to_version > from_version),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (changed_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
ALTER TABLE institution.assignment_rubric_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_rubric_change FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_rubric_change_owner ON institution.assignment_rubric_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_rubric_change FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_assignment_rubric_change_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment rubric change is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_rubric_change_immutable BEFORE UPDATE OR DELETE ON institution.assignment_rubric_change
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_rubric_change_record();
CREATE TRIGGER assignment_rubric_change_no_truncate BEFORE TRUNCATE ON institution.assignment_rubric_change
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_assignment_rubric_change_record();

-- The new kind at the end (as 20261223640000 and later): every set already stored keeps its order.
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection',
                  'conversation_message', 'retention_warning', 'mentor_substitute',
                  'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
                  'notification_digest', 'rubric_changed')) NOT VALID;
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
               'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
               'notification_digest', 'rubric_changed']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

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
                    'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
                    'notification_digest', 'rubric_changed')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.notification_kind_group(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE p_kind
    WHEN 'deadline_reminder' THEN 'rokovi'
    WHEN 'deadline_request_new' THEN 'rokovi'
    WHEN 'deadline_request_decided' THEN 'rokovi'
    WHEN 'comment_posted' THEN 'komentari'
    WHEN 'assignment_version' THEN 'predaje'
    WHEN 'submission_recorded' THEN 'predaje'
    WHEN 'submission_received' THEN 'predaje'
    WHEN 'returned_for_revision' THEN 'predaje'
    WHEN 'revision_sent' THEN 'predaje'
    WHEN 'assessment_objection' THEN 'predaje'
    WHEN 'rubric_changed' THEN 'predaje'
    WHEN 'message_posted' THEN 'poruke'
    WHEN 'slot_requested' THEN 'poruke'
    WHEN 'slot_proposed' THEN 'poruke'
    WHEN 'conversation_message' THEN 'poruke'
    WHEN 'mentorship_opened' THEN 'mentorstvo'
    WHEN 'mentorship_requested' THEN 'mentorstvo'
    WHEN 'mentor_changed' THEN 'mentorstvo'
    WHEN 'mentor_substitute' THEN 'mentorstvo'
    WHEN 'course_handover' THEN 'ustanova'
    WHEN 'questionnaire_opened' THEN 'ustanova'
    WHEN 'course_announcement' THEN 'ustanova'
    WHEN 'institution_announcement' THEN 'ustanova'
    WHEN 'retention_warning' THEN 'sustav'
  END
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_group(text) FROM PUBLIC;

-- Replaces a rubric by the next version, as before, and recalculates what grading already made.
-- The criteria that stay (same id) keep every teacher's marks: the rows of the previous version are
-- copied to the new one with the level and the note unchanged. The marks of a criterion that is
-- gone are counted as dropped and stay on the old version. The change is recorded; a first rubric
-- over an assignment with no marks at all (nothing was graded) records nothing.
CREATE OR REPLACE FUNCTION app.publish_assignment_rubric(
  p_assignment_id uuid, p_expected_version integer, p_criteria jsonb
) RETURNS TABLE (version integer, criteria jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_latest integer;
  v_old jsonb;
  v_old_ids text[];
  v_new_ids text[];
  v_added text[];
  v_removed text[];
  v_reworded text[];
  v_carried integer := 0;
  v_dropped integer := 0;
  v_change uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id FOR UPDATE;
  IF NOT FOUND OR NOT institution.lock_assignment_teacher(p_assignment_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_expected_version IS NULL OR p_expected_version < 0
     OR NOT institution.is_rubric_criteria(p_criteria) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT coalesce(max(v.version), 0) INTO v_latest
    FROM institution.assignment_rubric_version v WHERE v.assignment_id = p_assignment_id;
  IF v_latest <> p_expected_version THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.assignment_rubric_version
    (institution_id, assignment_id, version, criteria, created_by)
  VALUES (v_actor.institution_id, p_assignment_id, v_latest + 1, p_criteria, v_actor.user_id);

  -- The previous criteria: the stored version, or the six default ones while there was none.
  SELECT v.criteria INTO v_old FROM institution.assignment_rubric_version v
   WHERE v.assignment_id = p_assignment_id AND v.version = v_latest;
  IF v_old IS NULL THEN
    v_old_ids := ARRAY['topic', 'structure', 'sources', 'method', 'language', 'formatting'];
  ELSE
    SELECT array_agg(e ->> 'id' ORDER BY o) INTO v_old_ids FROM jsonb_array_elements(v_old) WITH ORDINALITY AS t (e, o);
  END IF;
  SELECT array_agg(e ->> 'id' ORDER BY o) INTO v_new_ids FROM jsonb_array_elements(p_criteria) WITH ORDINALITY AS t (e, o);
  v_added := coalesce(ARRAY(SELECT i FROM unnest(v_new_ids) i WHERE i <> ALL (v_old_ids)), ARRAY[]::text[]);
  v_removed := coalesce(ARRAY(SELECT i FROM unnest(v_old_ids) i WHERE i <> ALL (v_new_ids)), ARRAY[]::text[]);
  -- Reworded: the id stays, the title or a level is not the same (only known for a stored version).
  v_reworded := CASE WHEN v_old IS NULL THEN ARRAY[]::text[] ELSE
    coalesce(ARRAY(
      SELECT n.e ->> 'id'
        FROM jsonb_array_elements(p_criteria) AS n (e)
        JOIN jsonb_array_elements(v_old) AS o (e) ON o.e ->> 'id' = n.e ->> 'id'
       WHERE n.e IS DISTINCT FROM o.e), ARRAY[]::text[]) END;

  -- Recalculation: the marks of the criteria that stay move to the new version.
  WITH moved AS (
    INSERT INTO collaboration.work_rubric_level AS w
      (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, criterion_id, level, note)
    SELECT m.institution_id, m.document_id, m.assignment_id, m.owner_id, m.author_id,
           v_latest + 1, m.criterion_id, m.level, m.note
      FROM collaboration.work_rubric_level m
     WHERE m.assignment_id = p_assignment_id AND m.institution_id = v_actor.institution_id
       AND m.rubric_version = v_latest AND m.criterion_id = ANY (v_new_ids)
    ON CONFLICT DO NOTHING
    RETURNING 1)
  SELECT count(*) INTO v_carried FROM moved;
  SELECT count(*) INTO v_dropped
    FROM collaboration.work_rubric_level m
   WHERE m.assignment_id = p_assignment_id AND m.institution_id = v_actor.institution_id
     AND m.rubric_version = v_latest AND m.criterion_id <> ALL (v_new_ids);

  IF v_latest >= 1 OR v_carried + v_dropped > 0 THEN
    INSERT INTO institution.assignment_rubric_change
      (institution_id, assignment_id, from_version, to_version, changed_by,
       added, removed, reworded, carried, dropped)
    VALUES (v_actor.institution_id, p_assignment_id, v_latest, v_latest + 1, v_actor.user_id,
            v_added, v_removed, v_reworded, v_carried, v_dropped)
    RETURNING id INTO v_change;
    -- The students whose work has a published assessment: one notice per change and student.
    -- A failed notice never fails the change (C-42): no input in the message.
    BEGIN
      INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
      SELECT v_actor.institution_id, s.owner_id, 'rubric_changed', 'rubric_changed:' || v_change, p_assignment_id
        FROM (SELECT DISTINCT p.owner_id FROM collaboration.assessment_publication p
               WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id) s
       WHERE s.owner_id <> v_actor.user_id
         AND institution.work_relation(s.owner_id, p_assignment_id) = 'student'
      ON CONFLICT (recipient_id, event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'rubric_changed notification not written';
    END;
  END IF;
  RETURN QUERY SELECT v_latest + 1, p_criteria;
END
$$;

-- Counts per criterion of the latest rubric version, of the caller's own marks only.
CREATE FUNCTION app.assignment_rubric_stats(p_assignment_id uuid)
RETURNS TABLE (rubric_version integer, criterion_id text, level_low integer, level_middle integer,
               level_high integer, works integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF institution.assignment_rubric_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT c.rubric_version, c.criterion_id,
           (count(w.document_id) FILTER (WHERE w.level = 0))::integer,
           (count(w.document_id) FILTER (WHERE w.level = 1))::integer,
           (count(w.document_id) FILTER (WHERE w.level = 2))::integer,
           (count(w.document_id) FILTER (WHERE w.level IS NOT NULL))::integer
      FROM collaboration.rubric_criterion_ids(p_assignment_id) c
      LEFT JOIN collaboration.work_rubric_level w
        ON w.criterion_id = c.criterion_id AND w.rubric_version = c.rubric_version
       AND w.assignment_id = p_assignment_id AND w.institution_id = v_actor.institution_id
       AND w.author_id = v_actor.user_id
     GROUP BY c.rubric_version, c.criterion_id, c.ord
     ORDER BY c.ord;
END
$$;

-- The record of changes, newest first, for one side (p_side: 'teacher' or 'student') the caller is of the
-- assignment. The counts of carried and dropped marks are for the teacher and count the marks of every
-- teacher of the assignment (all of them are carried), not only the caller's.
CREATE FUNCTION app.list_assignment_rubric_changes(p_assignment_id uuid, p_side text)
RETURNS TABLE (id uuid, from_version integer, to_version integer, changed_at timestamptz,
               added text[], removed text[], reworded text[], carried integer, dropped integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_role text;
BEGIN
  IF (SELECT a.user_id FROM app.current_actor() a) IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  v_role := institution.assignment_rubric_role(p_assignment_id);
  -- The route names the side it serves: the wrong side reads the same 404 as a stranger.
  IF p_side NOT IN ('teacher', 'student') OR v_role IS DISTINCT FROM p_side THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT c.id, c.from_version, c.to_version, c.changed_at, c.added, c.removed, c.reworded,
           CASE WHEN v_role = 'teacher' THEN c.carried END,
           CASE WHEN v_role = 'teacher' THEN c.dropped END
      FROM institution.assignment_rubric_change c
     WHERE c.assignment_id = p_assignment_id
     ORDER BY c.to_version DESC LIMIT 50;
END
$$;

-- The caller's own notifications of the kind, newest first, at most 51 (a page of 50 and one to
-- tell there is more), each with the change. A row is left out when the caller is no longer a
-- student of the assignment. A cursor that is not the caller's own or not of the kind is ZD403.
CREATE FUNCTION institution.list_rubric_change_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, change_id uuid, to_version integer,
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
      AND n.kind = 'rubric_changed';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, c.id, c.to_version, n.created_at, n.read_at
  FROM institution.notification n
  JOIN institution.assignment_rubric_change c
    ON c.id = substring(n.event_key FROM length(n.kind) + 2)::uuid
   AND c.institution_id = n.institution_id AND c.assignment_id = n.target_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'rubric_changed'
    AND institution.work_relation(n.recipient_id, c.assignment_id) = 'student'
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;

REVOKE ALL ON FUNCTION institution.reject_assignment_rubric_change_record() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assignment_rubric_stats(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.list_assignment_rubric_changes(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.list_rubric_change_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assignment_rubric_stats(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.list_assignment_rubric_changes(uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.list_rubric_change_notifications(uuid) TO ductus_app;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261225210000: publish_assignment_rubric writes to the record and a database with a
-- notification of the new kind cannot go back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'RUBRIKA-STATISTIKA-SRV (rubric_changed) does not go down; recreate the local database';
END
$$;
