-- migrate:up
-- NF-N-PRIGOVOR-SRV nf-n-prigovor-srv (Ductus#2071; orchestrator 6 Dec 2026 after Daniel's
-- „napravi apsolutno sve”): the student's objection to the published assessment of an own graded
-- work (the levels and justification of NF-N-OBRAZ-SRV, 20261222020000; the grade comes later with
-- NF-N-OCJENA-SRV), and the teacher's answer.
--
--   collaboration.assessment_objection         one objection: the work, the publication it objects
--                                              to (the latest one when it was made), the text (as a
--                                              comment body, 1 to 2000 characters), optionally one
--                                              criterion of that publication and one paragraph
--                                              (nodeId). Never changed.
--   collaboration.assessment_objection_answer  the teacher's one answer to an objection: the text,
--                                              the outcome (answered, or corrected with the later
--                                              publication of the same work that corrects the
--                                              assessment). Never changed.
--   audit.assessment_objection_event           the trail: filed, answered, corrected; ids, codes and
--                                              times only, never a text or a student. Written by
--                                              triggers in the same statement; append-only.
--   institution.institution_settings.assessment_objection_days
--                                              the faculty's period for an objection, in calendar
--                                              days in Zagreb after the publication (default 8)
--
--   collaboration.post_assessment_objection        the student owner objects
--   collaboration.student_assessment_objections    the owner's own objections of the work
--   collaboration.assessment_objection_window      the latest publication and until when it may be
--                                                  objected to, for the owner
--   collaboration.teacher_assessment_objections    the objections of an assignment, for its teacher
--   collaboration.answer_assessment_objection      the teacher answers once
--   institution.list_assessment_objection_notifications  the caller's own notifications of the new
--                                                  kind 'assessment_objection', newest first
--   institution.assessment_objection_trail         the trail of the institution, for an administrator
--
-- State: received (no answer), answered, corrected (the answer names the corrected publication).
-- An objection never changes anything by itself (PRODUCT §11): it does not touch the publication,
-- the grade, the submission or the evidence, and nothing decides or sanctions automatically. A
-- correction is made by the teacher with teacher.assessment-publication.post; the answer only links
-- it.
--
-- Who may comes from the relation to the work, never the role alone (C-23):
--   objecting and reading the own   the student owner of a graded (not practice) work with a
--                                   published assessment (collaboration.self_note_scope)
--   reading and answering           a teacher of the work (collaboration.actor_role = 'teacher', the
--                                   relation the publication is made under)
--   the trail                       a confirmed administrator of the own institution: that an
--                                   objection exists and was answered, never its text or student
-- A teacher of another assignment or course, a student of another course and anyone of another
-- institution have no relation: the same refusal as for an unknown work or objection (ZD403 for the
-- student's work, ZD404 for the teacher's assignment and objection).
--
-- Notifications (identifiers only, D1): every teacher of the work (institution.work_teachers) and
-- every open teacher of the student's open seminar group of the course are told of a new
-- objection, event key the objection id; the student owner is told of the answer, event key the
-- answer id; the target is the objection. A failed notification never fails the act (C-42): each
-- insert runs in its own subtransaction. The kind is NOT added to notifications.list.get (a wider
-- response enum breaks clients, contracts:breaking): clients read it from
-- notifications.assessment-objections.list.get, mark it with notifications.read.post and may
-- archive, snooze and restore it (own_notification_for_update names it); notification_kind_order
-- names it at the end.
--
-- Bounds: one objection of a work open (received) at a time (ZD409); at most 20 objections of a
-- work (ZD422). Errors carry no input: ZD401 no session, ZD403 or ZD404 no relation, ZD409 the
-- publication is no longer the latest, an objection is open, or the objection is already answered,
-- ZD410 the period for an objection has passed, ZD422 invalid input or a bound reached.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, institution, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The faculty's period for an objection (NF-N-PRIGOVOR-SRV: from the faculty's configuration).
ALTER TABLE institution.institution_settings
  ADD COLUMN assessment_objection_days integer NOT NULL DEFAULT 8
    CHECK (assessment_objection_days BETWEEN 1 AND 60);

CREATE TABLE collaboration.assessment_objection (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  -- The latest publication of the work when the objection was made.
  publication_id uuid NOT NULL,
  -- Optionally one criterion of that publication (its selectedLevels).
  criterion_id text CHECK (criterion_id IS NULL OR criterion_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  -- Optionally one paragraph of the work (the editor's node id).
  node_id uuid,
  body text NOT NULL CHECK (collaboration.is_comment_body(body)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (id),
  UNIQUE (id, institution_id),
  FOREIGN KEY (publication_id, institution_id)
    REFERENCES collaboration.assessment_publication (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX assessment_objection_work
  ON collaboration.assessment_objection (document_id, institution_id, created_at);
CREATE INDEX assessment_objection_assignment
  ON collaboration.assessment_objection (assignment_id, institution_id, created_at);
CREATE INDEX assessment_objection_publication
  ON collaboration.assessment_objection (publication_id, institution_id);

CREATE TABLE collaboration.assessment_objection_answer (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  objection_id uuid NOT NULL,
  -- The work of the objection, kept for the orphan sweep.
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  author_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('answered', 'corrected')),
  body text NOT NULL CHECK (collaboration.is_comment_body(body)),
  -- The later publication of the same work that corrects the assessment; only for corrected.
  corrected_publication_id uuid,
  answered_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (id),
  -- One answer per objection.
  UNIQUE (objection_id),
  CHECK ((outcome = 'corrected') = (corrected_publication_id IS NOT NULL)),
  FOREIGN KEY (objection_id, institution_id)
    REFERENCES collaboration.assessment_objection (id, institution_id),
  FOREIGN KEY (corrected_publication_id, institution_id)
    REFERENCES collaboration.assessment_publication (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX assessment_objection_answer_publication
  ON collaboration.assessment_objection_answer (corrected_publication_id, institution_id);
CREATE INDEX assessment_objection_answer_author
  ON collaboration.assessment_objection_answer (author_id, institution_id);

ALTER TABLE collaboration.assessment_objection ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.assessment_objection FORCE ROW LEVEL SECURITY;
ALTER TABLE collaboration.assessment_objection_answer ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.assessment_objection_answer FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the tables.
CREATE POLICY assessment_objection_owner ON collaboration.assessment_objection
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY assessment_objection_answer_owner ON collaboration.assessment_objection_answer
  TO ductus_identity USING (true) WITH CHECK (true);

-- Append-only: a stored objection or answer is never changed. Only the orphan sweep removes rows.
CREATE FUNCTION collaboration.assessment_objection_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assessment objection is append-only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assessment_objection_append_only
  BEFORE UPDATE ON collaboration.assessment_objection
  FOR EACH ROW EXECUTE FUNCTION collaboration.assessment_objection_append_only();
CREATE TRIGGER assessment_objection_answer_append_only
  BEFORE UPDATE ON collaboration.assessment_objection_answer
  FOR EACH ROW EXECUTE FUNCTION collaboration.assessment_objection_append_only();

-- The trail: no text, no student, no foreign key to the objection (it outlives the orphan sweep).
CREATE TABLE audit.assessment_objection_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  assignment_id uuid NOT NULL,
  objection_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('filed', 'answered', 'corrected')),
  occurred_at timestamptz NOT NULL,
  -- filed once, and one of answered or corrected once.
  UNIQUE (objection_id, action),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assessment_objection_event_institution
  ON audit.assessment_objection_event (institution_id, occurred_at, id);
CREATE INDEX assessment_objection_event_assignment
  ON audit.assessment_objection_event (assignment_id, institution_id);

ALTER TABLE audit.assessment_objection_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.assessment_objection_event FORCE ROW LEVEL SECURITY;
CREATE POLICY assessment_objection_event_owner ON audit.assessment_objection_event
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE FUNCTION audit.assessment_objection_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assessment objection event is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER assessment_objection_event_guard
  BEFORE UPDATE OR DELETE ON audit.assessment_objection_event
  FOR EACH ROW EXECUTE FUNCTION audit.assessment_objection_event_guard();
CREATE TRIGGER assessment_objection_event_no_truncate
  BEFORE TRUNCATE ON audit.assessment_objection_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.assessment_objection_event_guard();

CREATE FUNCTION collaboration.assessment_objection_trail() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'assessment_objection' THEN
    INSERT INTO audit.assessment_objection_event
      (institution_id, assignment_id, objection_id, action, occurred_at)
    VALUES (NEW.institution_id, NEW.assignment_id, NEW.id, 'filed', NEW.created_at);
  ELSE
    INSERT INTO audit.assessment_objection_event
      (institution_id, assignment_id, objection_id, action, occurred_at)
    SELECT NEW.institution_id, o.assignment_id, NEW.objection_id, NEW.outcome, NEW.answered_at
      FROM collaboration.assessment_objection o
     WHERE o.id = NEW.objection_id AND o.institution_id = NEW.institution_id;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER assessment_objection_trail AFTER INSERT ON collaboration.assessment_objection
  FOR EACH ROW EXECUTE FUNCTION collaboration.assessment_objection_trail();
CREATE TRIGGER assessment_objection_answer_trail AFTER INSERT ON collaboration.assessment_objection_answer
  FOR EACH ROW EXECUTE FUNCTION collaboration.assessment_objection_trail();

-- The new kind at the end (as 20261223170000, which added mentor_changed).
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
                  'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
                  'submission_received', 'revision_sent', 'mentorship_requested',
                  'course_announcement', 'mentor_changed', 'assessment_objection')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened',
               'message_posted', 'slot_requested', 'slot_proposed', 'questionnaire_opened',
               'submission_received', 'revision_sent', 'mentorship_requested',
               'course_announcement', 'mentor_changed', 'assessment_objection']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261223170000, with the new kind: its list gives the state
-- (notifications.assessment-objections.list.get).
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
                    'course_announcement', 'mentor_changed', 'assessment_objection')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- The latest publication of a work: the one no other publication replaces.
CREATE FUNCTION collaboration.latest_assessment_publication(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, assignment_id uuid, owner_id uuid, author_id uuid, selected_levels jsonb,
               published_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.id, p.assignment_id, p.owner_id, p.author_id, p.selected_levels, p.published_at
    FROM collaboration.assessment_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.assessment_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id)
$$;

-- Until when the publication may be objected to: the faculty's days after it, in Zagreb's calendar
-- (8 when the institution has no settings row).
CREATE FUNCTION collaboration.assessment_objection_until(p_institution_id uuid, p_published_at timestamptz)
RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT ((p_published_at AT TIME ZONE 'Europe/Zagreb')
          + make_interval(days => coalesce(
              (SELECT s.assessment_objection_days FROM institution.institution_settings s
                WHERE s.institution_id = p_institution_id), 8)))
         AT TIME ZONE 'Europe/Zagreb'
$$;

-- The scope of a graded work for its student owner: ZD403 for anyone else, an unknown work and a
-- practice work.
CREATE FUNCTION collaboration.objection_owner_scope(p_document_id text,
                                                    OUT institution_id uuid, OUT owner_id uuid,
                                                    OUT assignment_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_owner record;
  v_scope record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.assignment a
     WHERE a.id = v_scope.assignment_id AND a.institution_id = v_owner.institution_id
       AND NOT a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  institution_id := v_owner.institution_id;
  owner_id := v_owner.owner_id;
  assignment_id := v_scope.assignment_id;
END
$$;

-- The student's row of an objection, with its state and answer.
CREATE FUNCTION collaboration.own_assessment_objection_rows(p_document_id text, p_institution_id uuid,
                                                            p_owner_id uuid, p_id uuid)
RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text, state text,
               answer text, corrected_publication_id uuid, created_at timestamptz,
               answered_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT o.id, o.publication_id, o.criterion_id, o.node_id, o.body,
         coalesce(a.outcome, 'received'), a.body, a.corrected_publication_id, o.created_at,
         a.answered_at
    FROM collaboration.assessment_objection o
    LEFT JOIN collaboration.assessment_objection_answer a
      ON a.objection_id = o.id AND a.institution_id = o.institution_id
   WHERE o.document_id = p_document_id AND o.institution_id = p_institution_id
     AND o.owner_id = p_owner_id AND (p_id IS NULL OR o.id = p_id)
   ORDER BY o.created_at, o.id
$$;

-- The student owner objects to the latest publication of the own graded work, within the period.
CREATE FUNCTION collaboration.post_assessment_objection(
  p_document_id text, p_publication_id uuid, p_body text, p_criterion_id text, p_node_id uuid
) RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text,
                 state text, answer text, corrected_publication_id uuid, created_at timestamptz,
                 answered_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_latest record;
  v_id uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  IF p_publication_id IS NULL OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_criterion_id IS NOT NULL AND p_criterion_id !~ '^[a-z0-9][a-z0-9_-]{0,31}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One objection of a work at a time, so "none open" and the bound hold when it is written.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('collaboration.assessment_objection:' || v_scope.institution_id || ':' || p_document_id, 0));

  SELECT * INTO v_latest
    FROM collaboration.latest_assessment_publication(p_document_id, v_scope.institution_id) l
   WHERE l.owner_id = v_scope.owner_id AND l.assignment_id = v_scope.assignment_id;
  -- Nothing published yet: there is nothing of the student's to object to.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_latest.id IS DISTINCT FROM p_publication_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF statement_timestamp() > collaboration.assessment_objection_until(v_scope.institution_id,
                                                                      v_latest.published_at) THEN
    RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
  END IF;
  IF p_criterion_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_latest.selected_levels) AS e(level_entry)
        WHERE e.level_entry ->> 'criterionId' = p_criterion_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (
       SELECT 1 FROM collaboration.assessment_objection o
        WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id
          AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer a
                           WHERE a.objection_id = o.id AND a.institution_id = o.institution_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM collaboration.assessment_objection o
       WHERE o.document_id = p_document_id AND o.institution_id = v_scope.institution_id) >= 20 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO collaboration.assessment_objection AS o
    (institution_id, document_id, assignment_id, owner_id, publication_id, criterion_id, node_id, body)
  VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
          v_latest.id, p_criterion_id, p_node_id, p_body)
  RETURNING o.id INTO v_id;

  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_scope.institution_id, t.user_id, 'assessment_objection', 'assessment_objection:' || v_id, v_id
      FROM (SELECT w.user_id FROM institution.work_teachers(v_scope.assignment_id, v_scope.owner_id,
                                                            v_scope.owner_id) w
            UNION
            -- The open teachers of the student's open seminar group in the course of the work,
            -- with a confirmed, unrevoked teacher role: they publish and answer too.
            SELECT gt.user_id
              FROM institution.assignment a
              JOIN institution.seminar_group_member gm
                ON gm.course_id = a.course_id AND gm.institution_id = a.institution_id
               AND gm.user_id = v_scope.owner_id AND gm.valid_to IS NULL
              JOIN institution.seminar_group_teacher gt
                ON gt.group_id = gm.group_id AND gt.course_id = gm.course_id
               AND gt.institution_id = gm.institution_id AND gt.valid_to IS NULL
              JOIN institution.institution_role r
                ON r.user_id = gt.user_id AND r.institution_id = gt.institution_id
               AND r.role = 'teacher' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
             WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id) t
     WHERE t.user_id <> v_scope.owner_id
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- No input in the message: the objection stands without the teachers' notice.
    RAISE WARNING 'assessment_objection notification not written';
  END;

  RETURN QUERY SELECT * FROM collaboration.own_assessment_objection_rows(
    p_document_id, v_scope.institution_id, v_scope.owner_id, v_id);
END
$$;

-- The owner's own objections of the work, oldest first; none before the first.
CREATE FUNCTION collaboration.student_assessment_objections(p_document_id text)
RETURNS TABLE (id uuid, publication_id uuid, criterion_id text, node_id uuid, body text, state text,
               answer text, corrected_publication_id uuid, created_at timestamptz,
               answered_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  RETURN QUERY SELECT * FROM collaboration.own_assessment_objection_rows(
    p_document_id, v_scope.institution_id, v_scope.owner_id, NULL);
END
$$;

-- The latest publication of the owner's work and until when it may be objected to; no row before
-- the first publication.
CREATE FUNCTION collaboration.assessment_objection_window(p_document_id text)
RETURNS TABLE (publication_id uuid, open_until timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.objection_owner_scope(p_document_id);
  RETURN QUERY
    SELECT l.id, collaboration.assessment_objection_until(v_scope.institution_id, l.published_at)
      FROM collaboration.latest_assessment_publication(p_document_id, v_scope.institution_id) l
     WHERE l.owner_id = v_scope.owner_id AND l.assignment_id = v_scope.assignment_id;
END
$$;

-- Is the caller a teacher of the assignment, through the course or one of its seminar groups? The
-- gate of the teacher's list; each row is still checked against the work (actor_role).
CREATE FUNCTION collaboration.objection_teacher_gate(p_assignment_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_actor.institution_id
          AND NOT a.is_practice
          AND (institution.actor_assignment_role(p_assignment_id) = 'teacher'
               OR (institution.actor_has_role('teacher') AND EXISTS (
                     SELECT 1 FROM institution.seminar_group_teacher t
                      WHERE t.institution_id = a.institution_id AND t.course_id = a.course_id
                        AND t.user_id = v_actor.user_id AND t.valid_to IS NULL))))
  THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_actor.institution_id;
END
$$;

-- The teacher's rows of the objections of an assignment, of the works the caller teaches.
CREATE FUNCTION collaboration.teacher_assessment_objection_rows(p_assignment_id uuid,
                                                                p_institution_id uuid, p_id uuid)
RETURNS TABLE (id uuid, document_id text, student_id uuid, publication_id uuid, criterion_id text,
               node_id uuid, body text, state text, answer text, answered_by uuid,
               corrected_publication_id uuid, created_at timestamptz, answered_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT o.id, o.document_id, o.owner_id, o.publication_id, o.criterion_id, o.node_id, o.body,
         coalesce(a.outcome, 'received'), a.body, a.author_id, a.corrected_publication_id,
         o.created_at, a.answered_at
    FROM collaboration.assessment_objection o
    LEFT JOIN collaboration.assessment_objection_answer a
      ON a.objection_id = o.id AND a.institution_id = o.institution_id
   WHERE o.assignment_id = p_assignment_id AND o.institution_id = p_institution_id
     AND (p_id IS NULL OR o.id = p_id)
     AND collaboration.actor_role(o.institution_id, o.assignment_id, o.owner_id) = 'teacher'
   ORDER BY o.created_at, o.id
$$;

-- The objections of an assignment for its teacher, oldest first: only those of the works the
-- caller teaches. Anyone else, an unknown, a practice and another institution's assignment: ZD404.
CREATE FUNCTION collaboration.teacher_assessment_objections(p_assignment_id uuid)
RETURNS TABLE (id uuid, document_id text, student_id uuid, publication_id uuid, criterion_id text,
               node_id uuid, body text, state text, answer text, answered_by uuid,
               corrected_publication_id uuid, created_at timestamptz, answered_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  v_institution := collaboration.objection_teacher_gate(p_assignment_id);
  RETURN QUERY SELECT * FROM collaboration.teacher_assessment_objection_rows(
    p_assignment_id, v_institution, NULL);
END
$$;

-- The teacher of the work answers an objection once: answered, or corrected with the later
-- publication of the same work that corrects the assessment (made before with
-- teacher.assessment-publication.post). The answer changes nothing else.
CREATE FUNCTION collaboration.answer_assessment_objection(
  p_assignment_id uuid, p_objection_id uuid, p_outcome text, p_body text,
  p_corrected_publication_id uuid
) RETURNS TABLE (id uuid, document_id text, student_id uuid, publication_id uuid, criterion_id text,
                 node_id uuid, body text, state text, answer text, answered_by uuid,
                 corrected_publication_id uuid, created_at timestamptz, answered_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_institution uuid;
  v_objection record;
  v_answer_id uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  v_institution := collaboration.objection_teacher_gate(p_assignment_id);
  SELECT o.* INTO v_objection FROM collaboration.assessment_objection o
   WHERE o.id = p_objection_id AND o.assignment_id = p_assignment_id
     AND o.institution_id = v_institution
   FOR SHARE;
  IF NOT FOUND OR collaboration.actor_role(v_objection.institution_id, v_objection.assignment_id,
                                           v_objection.owner_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT coalesce(p_outcome IN ('answered', 'corrected'), false)
     OR NOT coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_outcome = 'corrected') IS DISTINCT FROM (p_corrected_publication_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The correction is a later publication of the same work: a descendant of the one objected to
  -- through replaces_id. The order is read from the chain, never from published_at, which is the
  -- start of the publishing statement and may be earlier for a later link of the chain.
  IF p_outcome = 'corrected' AND NOT EXISTS (
       WITH RECURSIVE later (pub_id) AS (
         SELECT c.id FROM collaboration.assessment_publication c
          WHERE c.replaces_id = v_objection.publication_id AND c.institution_id = v_institution
            AND c.document_id = v_objection.document_id
         UNION
         SELECT c.id FROM collaboration.assessment_publication c
           JOIN later l ON c.replaces_id = l.pub_id
          WHERE c.institution_id = v_institution AND c.document_id = v_objection.document_id)
       SELECT 1 FROM later WHERE later.pub_id = p_corrected_publication_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  BEGIN
    INSERT INTO collaboration.assessment_objection_answer AS a
      (institution_id, objection_id, document_id, author_id, outcome, body, corrected_publication_id)
    VALUES (v_institution, v_objection.id, v_objection.document_id, v_actor.user_id, p_outcome,
            p_body, p_corrected_publication_id)
    RETURNING a.id INTO v_answer_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;

  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
    SELECT v_institution, v_objection.owner_id, 'assessment_objection',
           'assessment_objection:' || v_answer_id, v_objection.id
     WHERE institution.work_relation(v_objection.owner_id, v_objection.assignment_id) = 'student'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'assessment_objection notification not written';
  END;

  RETURN QUERY SELECT * FROM collaboration.teacher_assessment_objection_rows(
    p_assignment_id, v_institution, v_objection.id);
END
$$;

-- The caller's own notifications of the new kind, newest first, at most 51: the objection, its
-- assignment and work, and the event (filed for a teacher, answered for the student owner). A row
-- is left out while the caller has no relation to the work any more. A cursor that is not the
-- caller's own, or not of this kind, is ZD403.
CREATE FUNCTION institution.list_assessment_objection_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, assignment_id uuid, document_id text, event text,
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
      AND n.kind = 'assessment_objection';
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, o.assignment_id, o.document_id,
         CASE WHEN n.recipient_id = o.owner_id THEN 'answered' ELSE 'filed' END,
         n.created_at, n.read_at
  FROM institution.notification n
  JOIN collaboration.assessment_objection o
    ON o.id = n.target_id AND o.institution_id = n.institution_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind = 'assessment_objection'
    -- The relation of now: the student owner while still a student of the work, a teacher while
    -- still a teacher of it.
    AND collaboration.actor_role(o.institution_id, o.assignment_id, o.owner_id)
        = CASE WHEN n.recipient_id = o.owner_id THEN 'student' ELSE 'teacher' END
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;

-- The trail of the institution's objections for its administrator, newest first, at most 51: that
-- an objection was filed and answered, never its text, its student or its work. Anyone else is
-- ZD403; a cursor that is not a row of the institution is ZD404.
CREATE FUNCTION institution.assessment_objection_trail(p_before uuid)
RETURNS TABLE (id uuid, objection_id uuid, assignment_id uuid, action text, occurred_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  cursor_seq bigint;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT e.seq INTO cursor_seq FROM audit.assessment_objection_event e
     WHERE e.id = p_before AND e.institution_id = actor.institution_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  END IF;
  RETURN QUERY
  SELECT e.id, e.objection_id, e.assignment_id, e.action, e.occurred_at
    FROM audit.assessment_objection_event e
   WHERE e.institution_id = actor.institution_id
     AND (p_before IS NULL OR e.seq < cursor_seq)
   ORDER BY e.seq DESC LIMIT 51;
END
$$;

REVOKE ALL ON FUNCTION collaboration.assessment_objection_append_only(),
  collaboration.assessment_objection_trail(),
  audit.assessment_objection_event_guard(),
  collaboration.latest_assessment_publication(text, uuid),
  collaboration.assessment_objection_until(uuid, timestamptz),
  collaboration.objection_owner_scope(text),
  collaboration.own_assessment_objection_rows(text, uuid, uuid, uuid),
  collaboration.post_assessment_objection(text, uuid, text, text, uuid),
  collaboration.student_assessment_objections(text),
  collaboration.assessment_objection_window(text),
  collaboration.objection_teacher_gate(uuid),
  collaboration.teacher_assessment_objection_rows(uuid, uuid, uuid),
  collaboration.teacher_assessment_objections(uuid),
  collaboration.answer_assessment_objection(uuid, uuid, text, text, uuid),
  institution.list_assessment_objection_notifications(uuid),
  institution.assessment_objection_trail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.post_assessment_objection(text, uuid, text, text, uuid),
  collaboration.student_assessment_objections(text),
  collaboration.assessment_objection_window(text),
  collaboration.teacher_assessment_objections(uuid),
  collaboration.answer_assessment_objection(uuid, uuid, text, text, uuid),
  institution.list_assessment_objection_notifications(uuid),
  institution.assessment_objection_trail(uuid) TO ductus_app;

-- Extend the shared sweep (as 20261222040000) with the objections and answers of a work that is
-- gone. They name its publications, so they are removed before them. The trail stays.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a
            UNION SELECT g.document_id, g.institution_id FROM collaboration.work_grade g
            UNION SELECT o.document_id, o.institution_id FROM collaboration.assessment_objection o) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id
              UNION SELECT g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_grade g
          WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection o
          WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_objection_answer oa
          WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id);
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.work_grade g
     WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id;
    -- An answer names its objection and may name a publication; an objection names a
    -- publication: both go before the publications.
    DELETE FROM collaboration.assessment_objection_answer oa
     WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_objection o
     WHERE o.document_id = w.document_id AND o.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, institution, audit FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Forward only, as 20261222000000: a database with a notification of the new kind cannot go back.
-- A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'NF-N-PRIGOVOR-SRV (20261223210000) does not go down; recreate the local database';
END
$$;
