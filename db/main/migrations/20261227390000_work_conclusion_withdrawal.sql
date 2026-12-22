-- migrate:up
-- ED-PREDANO-STUDENT-OSVRT-SRV, part B (Ductus#2077): a teacher of the work withdraws a published
-- closing review (20261223570000, 20261223630000), and the student owner is told of a publication
-- and of a withdrawal.
--
--   work_conclusion_publication.withdrawn
--                              a withdrawal is one more row of the same append-only chain: it has no
--                              text and replaces the publication it withdraws. The text it withdraws
--                              stays stored, as that of every earlier publication; no read answers
--                              it. The orphan sweep and the institution exit remove whole chains of
--                              this table, so they cover a withdrawal as they are.
--   collaboration.withdraw_work_conclusion
--                              withdraws the publication the caller names, the one they were shown
--   collaboration.work_conclusion_chain_end
--                              the last row of the chain, a withdrawal too: what the next row
--                              replaces. For the writes only
--   collaboration.latest_work_conclusion
--                              no row after a withdrawal, so every read of the review answers as
--                              before the first publication
--   collaboration.work_conclusion_package
--                              no row for a withdrawal; a version counts publications only
--   notification kinds work_conclusion_published, work_conclusion_withdrawn
--                              one notice for each row of the chain, to the student owner alone.
--                              Identifiers only: no text of the review and no reason. Read through
--                              institution.list_work_conclusion_notifications
--
-- After a withdrawal the student reads no review and no export, the teachers read no publication,
-- the drafts keep their text, and a publication, of the same text too, is a new one that continues
-- the chain. A draft that was published as a package takes a new revision: the answer of the
-- revision it had was a package that is withdrawn, so a late repeat of that publication is ZD409
-- and never brings the review back.
--
-- Access comes from the relation on every call (C-23): a teacher of the work withdraws, whoever
-- published. A review of a work whose submission was withdrawn or returned since can be withdrawn
-- too, because the student still reads it. Errors carry no input: ZD401 no session, ZD403 no
-- relation (also no document), ZD409 the publication named is not the one the student reads
-- (nothing published, another one since, already withdrawn and published again), ZD422 no id.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A constant default rewrites no stored row, so the append-only trigger is not involved.
ALTER TABLE collaboration.work_conclusion_publication ADD COLUMN withdrawn boolean NOT NULL DEFAULT false;
-- Only a withdrawal has no text (the check below), and no read answers one.
-- squawk-ignore ban-drop-not-null
ALTER TABLE collaboration.work_conclusion_publication ALTER COLUMN body DROP NOT NULL;
-- squawk-ignore ban-drop-constraint
ALTER TABLE collaboration.work_conclusion_publication DROP CONSTRAINT work_conclusion_publication_body_check;
ALTER TABLE collaboration.work_conclusion_publication ADD CONSTRAINT work_conclusion_publication_body_check
  CHECK (CASE WHEN withdrawn THEN body IS NULL AND draft_rev IS NULL AND replaces_id IS NOT NULL
              ELSE collaboration.is_consultation_text(body, 1, 8000) END) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE collaboration.work_conclusion_publication VALIDATE CONSTRAINT work_conclusion_publication_body_check;

-- The last row of the chain of a work, a publication or a withdrawal. Not callable by any runtime
-- role; a read uses latest_work_conclusion.
CREATE FUNCTION collaboration.work_conclusion_chain_end(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, body text, withdrawn boolean, replaces_id uuid)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.id, p.body, p.withdrawn, p.replaces_id
    FROM collaboration.work_conclusion_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_conclusion_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id)
$$;

-- As 20261223570000, and no row when the last row of the chain is a withdrawal.
CREATE OR REPLACE FUNCTION collaboration.latest_work_conclusion(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, body text, published_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.id, p.body, p.published_at
    FROM collaboration.work_conclusion_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id
     AND NOT p.withdrawn
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_conclusion_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id)
$$;

-- As 20261223630000, and a withdrawal is neither a package nor a version.
CREATE OR REPLACE FUNCTION collaboration.work_conclusion_package(p_id uuid, p_institution_id uuid)
RETURNS TABLE (id uuid, version integer, body text, published_at timestamptz, content_sha256 text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH RECURSIVE chain AS (
    SELECT p.id, p.replaces_id, p.withdrawn FROM collaboration.work_conclusion_publication p
     WHERE p.id = p_id AND p.institution_id = p_institution_id
    UNION ALL
    SELECT e.id, e.replaces_id, e.withdrawn FROM collaboration.work_conclusion_publication e
      JOIN chain c ON e.id = c.replaces_id AND e.institution_id = p_institution_id
  )
  SELECT p.id, (SELECT count(*)::integer FROM chain c WHERE NOT c.withdrawn), p.body, p.published_at,
         encode(sha256(convert_to(p.body, 'UTF8')), 'hex')
    FROM collaboration.work_conclusion_publication p
   WHERE p.id = p_id AND p.institution_id = p_institution_id AND NOT p.withdrawn
$$;

-- As 20261223570000, but the new row replaces the end of the chain, a withdrawal too. A
-- withdrawal has no text, so after one the same text is a new publication.
CREATE OR REPLACE FUNCTION collaboration.publish_work_conclusion(p_document_id text)
RETURNS TABLE (draft_body text, draft_updated_at timestamptz,
               published_body text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_draft record;
  v_end record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  SELECT d.body, d.updated_at INTO v_draft
    FROM collaboration.work_conclusion_draft d
   WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
     AND d.author_id = v_scope.author_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF NOT app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  SELECT e.id, e.body INTO v_end
    FROM collaboration.work_conclusion_chain_end(p_document_id, v_scope.institution_id) e;
  IF v_end.id IS NULL OR v_end.body IS DISTINCT FROM v_draft.body THEN
    BEGIN
      INSERT INTO collaboration.work_conclusion_publication
        (institution_id, document_id, assignment_id, owner_id, author_id, body, replaces_id)
      VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
              v_scope.author_id, v_draft.body, v_end.id);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END;
  END IF;

  RETURN QUERY
    SELECT v_draft.body, v_draft.updated_at, l.body, l.published_at
      FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l;
  -- Another teacher withdrew the publication this text repeats, at the same moment.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- As 20261223630000, but the new row replaces the end of the chain, a withdrawal too, and a
-- package from before a withdrawal answers no repeat.
CREATE OR REPLACE FUNCTION collaboration.publish_work_conclusion_package(p_document_id text, p_rev bigint)
RETURNS TABLE (draft_body text, draft_rev bigint, draft_updated_at timestamptz,
               package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text,
               made_id uuid, made_version integer, made_body text,
               made_published_at timestamptz, made_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_draft record;
  v_end record;
  v_made uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  IF p_rev IS NULL OR p_rev < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The draft row is locked for the whole call, so a save, a withdrawal or another publication of
  -- the same teacher on the same work waits for it.
  SELECT d.body, d.rev, d.updated_at, d.published_package_id INTO v_draft
    FROM collaboration.work_conclusion_draft d
   WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
     AND d.author_id = v_scope.author_id
   FOR UPDATE;
  IF NOT FOUND OR v_draft.rev <> p_rev THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  SELECT e.id, e.body, e.withdrawn INTO v_end
    FROM collaboration.work_conclusion_chain_end(p_document_id, v_scope.institution_id) e;
  -- A retry of this revision answers the package it was published as, made or reused, also
  -- after another teacher published since. A withdrawal clears it from every draft it finds; a
  -- draft made at the same moment may still hold it, and its next publication is a new one.
  v_made := CASE WHEN v_end.withdrawn THEN NULL ELSE v_draft.published_package_id END;
  IF v_made IS NULL THEN
    IF NOT app.document_submitted(p_document_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    IF v_end.id IS NOT NULL AND v_end.body = v_draft.body THEN
      v_made := v_end.id;
    ELSE
      BEGIN
        INSERT INTO collaboration.work_conclusion_publication
          (institution_id, document_id, assignment_id, owner_id, author_id, body, replaces_id, draft_rev)
        VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
                v_scope.author_id, v_draft.body, v_end.id, p_rev)
        RETURNING id INTO v_made;
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
      END;
    END IF;
    -- Remember the package of this revision; the revision and the instant of the draft stay.
    UPDATE collaboration.work_conclusion_draft d SET published_package_id = v_made
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id;
  END IF;
  RETURN QUERY
    SELECT v_draft.body, v_draft.rev, v_draft.updated_at,
           k.id, k.version, k.body, k.published_at, k.content_sha256,
           m.id, m.version, m.body, m.published_at, m.content_sha256
      FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l
      CROSS JOIN collaboration.work_conclusion_package(l.id, v_scope.institution_id) k
      CROSS JOIN collaboration.work_conclusion_package(v_made, v_scope.institution_id) m;
  -- Another teacher withdrew the publication this text repeats, at the same moment.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

-- Withdraws the publication p_package_id, only while it is the one the student reads. The same
-- withdrawal again adds nothing and answers the same. Answers as teacher_work_conclusion_package.
CREATE FUNCTION collaboration.withdraw_work_conclusion(p_document_id text, p_package_id uuid)
RETURNS TABLE (draft_body text, draft_rev bigint, draft_updated_at timestamptz,
               package_id uuid, package_version integer, package_body text,
               package_published_at timestamptz, package_sha256 text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_end record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  IF p_package_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The assignment, which the new row references, before the drafts, as in hold_shown_submission.
  PERFORM 1 FROM institution.assignment a
    WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
    FOR KEY SHARE OF a;
  -- A publication holds the draft it publishes, so it ends before this reads the chain or starts
  -- after this ends. Of a draft made since, the unique replaces_id lets only one of the two in.
  PERFORM 1 FROM collaboration.work_conclusion_draft d
    WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
    ORDER BY d.author_id
    FOR UPDATE;
  -- A relation that ended while this waited withdraws nothing.
  PERFORM collaboration.work_conclusion_teacher_scope(p_document_id);

  SELECT e.id, e.withdrawn, e.replaces_id INTO v_end
    FROM collaboration.work_conclusion_chain_end(p_document_id, v_scope.institution_id) e;
  -- Nothing to do for a repeat: the last row withdraws this very publication.
  IF NOT coalesce(v_end.withdrawn AND v_end.replaces_id = p_package_id, false) THEN
    IF v_end.id IS DISTINCT FROM p_package_id OR v_end.withdrawn THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    BEGIN
      INSERT INTO collaboration.work_conclusion_publication
        (institution_id, document_id, assignment_id, owner_id, author_id, withdrawn, replaces_id)
      VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
              v_scope.author_id, true, v_end.id);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END;
    UPDATE collaboration.work_conclusion_draft d
       SET published_package_id = NULL, rev = nextval('collaboration.work_conclusion_draft_rev')
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.published_package_id IS NOT NULL;
  END IF;
  RETURN QUERY SELECT * FROM collaboration.teacher_work_conclusion_package(p_document_id);
END
$$;

-- Was a publication, or a correction of it, withdrawn since? Not callable by any runtime role.
CREATE FUNCTION collaboration.work_conclusion_withdrawn_since(p_id uuid, p_institution_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  WITH RECURSIVE later AS (
    SELECT p.id, p.withdrawn FROM collaboration.work_conclusion_publication p
     WHERE p.replaces_id = p_id AND p.institution_id = p_institution_id
    UNION ALL
    SELECT n.id, n.withdrawn FROM collaboration.work_conclusion_publication n
      JOIN later l ON n.replaces_id = l.id AND n.institution_id = p_institution_id
  )
  SELECT EXISTS (SELECT 1 FROM later l WHERE l.withdrawn)
$$;

REVOKE ALL ON FUNCTION collaboration.work_conclusion_chain_end(text, uuid),
  collaboration.work_conclusion_withdrawn_since(uuid, uuid),
  collaboration.withdraw_work_conclusion(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.withdraw_work_conclusion(text, uuid) TO ductus_app;

-- The new kinds at the end (as 20261226000000): every set already stored keeps its order.
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE institution.notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                  'deadline_reminder', 'returned_for_revision', 'mentorship_opened', 'message_posted',
                  'slot_requested', 'slot_proposed', 'questionnaire_opened', 'submission_received',
                  'revision_sent', 'mentorship_requested', 'course_announcement', 'mentor_changed',
                  'assessment_objection', 'conversation_message', 'retention_warning',
                  'mentor_substitute', 'deadline_request_new', 'deadline_request_decided',
                  'institution_announcement', 'notification_digest', 'rubric_changed',
                  'work_conclusion_published', 'work_conclusion_withdrawn')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.notification VALIDATE CONSTRAINT notification_kind_check;

-- As 20261226000000, with the new kinds.
CREATE OR REPLACE FUNCTION institution.notification_kind_order() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT ARRAY['comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
               'deadline_reminder', 'returned_for_revision', 'mentorship_opened', 'message_posted',
               'slot_requested', 'slot_proposed', 'questionnaire_opened', 'submission_received',
               'revision_sent', 'mentorship_requested', 'course_announcement', 'mentor_changed',
               'assessment_objection', 'conversation_message', 'retention_warning', 'mentor_substitute',
               'deadline_request_new', 'deadline_request_decided', 'institution_announcement',
               'notification_digest', 'rubric_changed', 'work_conclusion_published',
               'work_conclusion_withdrawn']
$$;
REVOKE ALL ON FUNCTION institution.notification_kind_order() FROM PUBLIC;

-- As 20261226000000, with the new kinds.
CREATE OR REPLACE FUNCTION institution.own_notification_for_update(p_user uuid, p_id uuid)
RETURNS TABLE (archived_at timestamptz, snoozed_until timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT n.archived_at, n.snoozed_until FROM institution.notification n
   WHERE n.id = p_id AND n.recipient_id = p_user
     AND n.kind IN ('comment_posted', 'assignment_version', 'submission_recorded', 'course_handover',
                    'deadline_reminder', 'returned_for_revision', 'mentorship_opened', 'message_posted',
                    'slot_requested', 'slot_proposed', 'questionnaire_opened', 'submission_received',
                    'revision_sent', 'mentorship_requested', 'course_announcement', 'mentor_changed',
                    'assessment_objection', 'conversation_message', 'retention_warning',
                    'mentor_substitute', 'deadline_request_new', 'deadline_request_decided',
                    'institution_announcement', 'notification_digest', 'rubric_changed',
                    'work_conclusion_published', 'work_conclusion_withdrawn')
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.own_notification_for_update(uuid, uuid) FROM PUBLIC;

-- As 20261226000000, with the new kinds.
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
    WHEN 'work_conclusion_published' THEN 'predaje'
    WHEN 'work_conclusion_withdrawn' THEN 'predaje'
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

-- One notice for each publication and each withdrawal, to the student owner of the work and
-- nobody else, by the relation (C-23). A retry adds no row to the chain, so it tells nobody. A
-- failed notice never fails the act it tells of (C-42): its own subtransaction, and a warning
-- without data. A withdrawal also archives the notices of what it withdraws: their list leaves them
-- out, so the student could never read them away, and the digest counts what is not in the archive.
-- The clock, not the start of the transaction, so the notices keep the order of the chain also when
-- one act waited for the other.
CREATE FUNCTION institution.notify_work_conclusion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_kind text := CASE WHEN NEW.withdrawn THEN 'work_conclusion_withdrawn' ELSE 'work_conclusion_published' END;
BEGIN
  BEGIN
    INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id, created_at)
    SELECT NEW.institution_id, NEW.owner_id, v_kind, v_kind || ':' || NEW.id, NEW.assignment_id, clock_timestamp()
     WHERE institution.work_relation(NEW.owner_id, NEW.assignment_id) = 'student'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
    IF NEW.withdrawn THEN
      UPDATE institution.notification n SET archived_at = statement_timestamp()
        FROM collaboration.work_conclusion_publication p
       WHERE p.document_id = NEW.document_id AND p.institution_id = NEW.institution_id AND NOT p.withdrawn
         AND n.recipient_id = p.owner_id AND n.event_key = 'work_conclusion_published:' || p.id
         AND n.archived_at IS NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'work conclusion notification not written';
  END;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION institution.notify_work_conclusion() FROM PUBLIC;
CREATE TRIGGER work_conclusion_notify AFTER INSERT ON collaboration.work_conclusion_publication
  FOR EACH ROW EXECUTE FUNCTION institution.notify_work_conclusion();

-- The caller's own notices of the two kinds, newest first, at most 51 (a page of 50 and one to
-- tell there is more), each with the work. As in the other lists, a row is left out when what it
-- tells of is gone or the caller has lost the relation: the notice of a publication from the
-- moment that publication, or a correction of it, is withdrawn (the notice of the withdrawal
-- stands in its place, and a later publication has its own); every notice when the caller is no
-- longer the student of the work. A cursor that is not the caller's own, or not of these kinds, is
-- ZD403.
CREATE FUNCTION institution.list_work_conclusion_notifications(p_before uuid)
RETURNS TABLE (id uuid, kind text, target_id uuid, document_id text,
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
      AND n.kind IN ('work_conclusion_published', 'work_conclusion_withdrawn');
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY
  SELECT n.id, n.kind, n.target_id, p.document_id, n.created_at, n.read_at
  FROM institution.notification n
  JOIN collaboration.work_conclusion_publication p
    ON p.id = substring(n.event_key FROM length(n.kind) + 2)::uuid
   AND p.institution_id = n.institution_id AND p.owner_id = n.recipient_id
  WHERE n.recipient_id = actor.user_id AND n.institution_id = actor.institution_id
    AND n.kind IN ('work_conclusion_published', 'work_conclusion_withdrawn')
    AND collaboration.actor_role(p.institution_id, p.assignment_id, p.owner_id) = 'student'
    AND (p.withdrawn OR NOT collaboration.work_conclusion_withdrawn_since(p.id, p.institution_id))
    AND (p_before IS NULL OR (n.created_at, n.id) < (cursor_at, p_before))
  ORDER BY n.created_at DESC, n.id DESC LIMIT 51;
END
$$;
REVOKE ALL ON FUNCTION institution.list_work_conclusion_notifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.list_work_conclusion_notifications(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Forward only, as 20261226000000: a database with a withdrawal or a notice of the new kinds
-- cannot go back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'work_conclusion_withdrawal does not go down; recreate the local database';
END
$$;
