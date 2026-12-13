-- migrate:up
-- SRV-PREDANO-5 (Ductus#2071, LAB-EDITOR c.7667436658, approved by the
-- orchestrator 13. 12. 2026; builds on SRV-PREDANO-1, 20261223470000): the
-- notes a teacher writes beside a marked passage of the text of a submitted
-- work, per work and revision. A note has a kind and a state:
--
--   kind  personal            the teacher's own working note; like the notes
--                             of SRV-8B (D-130) and SRV-PREDANO-1 the student
--                             never gets it (Ductus docs/PRODUCT.md §5 rule 5)
--         must, sugg, praise  feedback for the student, the kinds of the
--                             comment bank (Q-6) without the question, which
--                             stays a defence question of SRV-PREDANO-2
--   state draft               an unconfirmed draft: the student never gets it
--         confirmed           the teacher has confirmed it
--
-- The student of the work reads only the confirmed notes of a feedback kind;
-- the server filters, the client is never given the rest. Every other note is
-- its author's alone: only a teacher of the work reads and writes, and only
-- their own; another teacher of the same work does not learn that one exists.
-- Nothing here writes the document, a revision, a segment, a receipt or a
-- hash, so a note never enters the hash chain of the work, and it is not part
-- of the access log.
--
--   collaboration.teacher_text_note        one row per note; forced RLS, owner
--                                          policy only
--   collaboration.list_text_notes          the caller's own notes on a revision
--   collaboration.create_text_note         a new note on a revision
--   collaboration.update_text_note         changes kind, state or text of an own
--                                          note, guarded by its rev (ZD409)
--   collaboration.delete_text_note         removes an own note
--   collaboration.list_student_text_notes  the student's read: confirmed notes
--                                          of a feedback kind only
--   collaboration.delete_text_notes        retention only: the notes of a
--                                          document go with the document
--   collaboration.purge_orphan_work_data   the shared sweep also removes the
--                                          text notes of a work that is gone
--
-- The passage is a text anchor (is_text_anchor) on the paragraph's node id.
-- That its quote is exactly the characters startHint..endHint of that
-- paragraph in the submitted revision is checked by the server before a note
-- is created (server/http/teacher-private-notes): the database does not read
-- the document. Access comes from the relation (C-23): a teacher of that work
-- (collaboration.actor_role, decided on every call, so a removed teacher loses
-- the notes at once), and for the student read the student of the work. The
-- institution, the author and the owner come from the session and the
-- document, never from a parameter. Errors carry no input: ZD401 no session,
-- ZD403 no relation (one answer also for a document or a note that does not
-- exist, or is another's), ZD409 a stale rev, ZD422 invalid input (a kind,
-- state, anchor, text or revision that is not one, an empty change, or a
-- 501st note of one author on one revision of a work).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.teacher_text_note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  kind text NOT NULL CHECK (kind IN ('personal', 'must', 'sugg', 'praise')),
  state text NOT NULL CHECK (state IN ('draft', 'confirmed')),
  anchor jsonb NOT NULL CHECK (collaboration.is_text_anchor(anchor)
    AND (anchor->>'endHint')::numeric > (anchor->>'startHint')::numeric),
  -- A comment body (is_comment_body) of up to 3200 characters.
  body text NOT NULL CHECK (body IS NFC NORMALIZED AND char_length(body) BETWEEN 1 AND 3200
    AND body ~ '[^[:space:]]' AND translate(body, E'\n\t', '') !~ '[[:cntrl:]]'
    AND body !~ E'[‪-‮⁦-⁩]'),
  rev integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (author_id <> owner_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX teacher_text_note_revision ON collaboration.teacher_text_note
  (document_id, institution_id, revision, author_id);

ALTER TABLE collaboration.teacher_text_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.teacher_text_note FORCE ROW LEVEL SECURITY;
CREATE POLICY teacher_text_note_owner ON collaboration.teacher_text_note
  TO ductus_identity USING (true) WITH CHECK (true);

-- The caller's own notes on one revision of a work, oldest first, then by id.
-- Only while the caller is a teacher of the work; another teacher's notes
-- never come.
CREATE FUNCTION collaboration.list_text_notes(p_document_id text, p_revision bigint)
RETURNS TABLE (id uuid, revision bigint, kind text, state text, anchor jsonb, body text, rev integer,
               created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT n.id, n.revision, n.kind, n.state, n.anchor, n.body, n.rev, n.created_at, n.updated_at
      FROM collaboration.teacher_text_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.revision = p_revision AND n.author_id = actor.user_id
     ORDER BY n.created_at, n.id;
END
$$;

-- A new note of the caller on one revision. The server has checked the quote
-- against that revision's text before it calls.
CREATE FUNCTION collaboration.create_text_note(p_document_id text, p_revision bigint, p_kind text,
                                               p_state text, p_anchor jsonb, p_body text)
RETURNS TABLE (id uuid, revision bigint, kind text, state text, anchor jsonb, body text, rev integer,
               created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 9007199254740991
     OR p_kind IS NULL OR p_kind NOT IN ('personal', 'must', 'sugg', 'praise')
     OR p_state IS NULL OR p_state NOT IN ('draft', 'confirmed')
     OR NOT coalesce(collaboration.is_text_anchor(p_anchor), false)
     OR (p_anchor->>'endHint')::numeric <= (p_anchor->>'startHint')::numeric
     OR NOT coalesce(p_body IS NFC NORMALIZED AND char_length(p_body) BETWEEN 1 AND 3200
          AND p_body ~ '[^[:space:]]' AND translate(p_body, E'\n\t', '') !~ '[[:cntrl:]]'
          AND p_body !~ E'[‪-‮⁦-⁩]', false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per author and document at a time, so the bound holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('teacher_text_note:' || p_document_id || ':' || actor.user_id, 0));
  IF (SELECT count(*) >= 500 FROM collaboration.teacher_text_note n
       WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
         AND n.revision = p_revision AND n.author_id = actor.user_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.teacher_text_note AS n
      (institution_id, document_id, assignment_id, owner_id, author_id, revision, kind, state, anchor, body)
    VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
            p_revision, p_kind, p_state, p_anchor, p_body)
    RETURNING n.id, n.revision, n.kind, n.state, n.anchor, n.body, n.rev, n.created_at, n.updated_at;
END
$$;

-- Changes the kind, the state or the text of an own note; a null keeps the
-- field, all three null is an empty change (ZD422). p_rev must be the note's
-- rev as last read, else ZD409 and nothing changes; a change raises rev by one.
-- The anchor and the revision never change: the quote was checked once.
CREATE FUNCTION collaboration.update_text_note(p_document_id text, p_note_id uuid, p_rev integer,
                                               p_kind text, p_state text, p_body text)
RETURNS TABLE (id uuid, revision bigint, kind text, state text, anchor jsonb, body text, rev integer,
               created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_rev integer;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT n.rev INTO v_rev FROM collaboration.teacher_text_note n
   WHERE n.id = p_note_id AND n.document_id = p_document_id AND n.institution_id = scope.institution_id
     AND n.author_id = actor.user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_rev IS NULL OR p_rev < 1
     OR (p_kind IS NULL AND p_state IS NULL AND p_body IS NULL)
     OR (p_kind IS NOT NULL AND p_kind NOT IN ('personal', 'must', 'sugg', 'praise'))
     OR (p_state IS NOT NULL AND p_state NOT IN ('draft', 'confirmed'))
     OR (p_body IS NOT NULL AND NOT coalesce(p_body IS NFC NORMALIZED AND char_length(p_body) BETWEEN 1 AND 3200
          AND p_body ~ '[^[:space:]]' AND translate(p_body, E'\n\t', '') !~ '[[:cntrl:]]'
          AND p_body !~ E'[‪-‮⁦-⁩]', false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_rev <> p_rev THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY
    UPDATE collaboration.teacher_text_note AS n
       SET kind = coalesce(p_kind, n.kind), state = coalesce(p_state, n.state), body = coalesce(p_body, n.body),
           rev = n.rev + 1, updated_at = statement_timestamp()
     WHERE n.id = p_note_id AND n.institution_id = scope.institution_id
    RETURNING n.id, n.revision, n.kind, n.state, n.anchor, n.body, n.rev, n.created_at, n.updated_at;
END
$$;

-- Removes an own note. Another's, one of another work and one that is not
-- there are the same ZD403.
CREATE FUNCTION collaboration.delete_text_note(p_document_id text, p_note_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  DELETE FROM collaboration.teacher_text_note n
   WHERE n.id = p_note_id AND n.document_id = p_document_id AND n.institution_id = scope.institution_id
     AND n.author_id = actor.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- The student's read of one revision of their work: only the confirmed notes
-- of a feedback kind, of every teacher who wrote one, oldest first. A personal
-- note and a draft never leave the database here; no author is named.
CREATE FUNCTION collaboration.list_student_text_notes(p_document_id text, p_revision bigint)
RETURNS TABLE (id uuid, kind text, anchor jsonb, body text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    SELECT n.id, n.kind, n.anchor, n.body, n.updated_at
      FROM collaboration.teacher_text_note n
     WHERE n.document_id = p_document_id AND n.institution_id = scope.institution_id
       AND n.revision = p_revision AND n.kind <> 'personal' AND n.state = 'confirmed'
     ORDER BY n.created_at, n.id;
END
$$;

-- For the retention role only, as delete_private_notes: the notes go when the
-- work goes. No rows: nothing happens. Takes and returns no text.
CREATE FUNCTION collaboration.delete_text_notes(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.teacher_text_note n
   WHERE n.document_id = p_document_id AND n.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.list_text_notes(text, bigint),
  collaboration.create_text_note(text, bigint, text, text, jsonb, text),
  collaboration.update_text_note(text, uuid, integer, text, text, text),
  collaboration.delete_text_note(text, uuid),
  collaboration.list_student_text_notes(text, bigint),
  collaboration.delete_text_notes(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.list_text_notes(text, bigint),
  collaboration.create_text_note(text, bigint, text, text, jsonb, text),
  collaboration.update_text_note(text, uuid, integer, text, text, text),
  collaboration.delete_text_note(text, uuid),
  collaboration.list_student_text_notes(text, bigint)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_text_notes(text, uuid) TO ductus_retention;

-- Extend the shared sweep (as 20261223640000, which it replaces and which holds
-- the reading progress of SRV-PREDANO-3, the private notes of SRV-PREDANO-1,
-- the defence questions of 20261223540000, the closing review of
-- 20261223570000 and the deadline requests of 20261223640000)
-- with the text notes of a work that is gone; every table of that definition
-- stays in, held works, students and assignments are kept as before. The text
-- notes also count as rows that carry a student and an assignment for the
-- deadline requests of 20261223640000.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  q record;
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
            UNION SELECT o.document_id, o.institution_id FROM collaboration.assessment_objection o
            UNION SELECT rp.document_id, rp.institution_id FROM collaboration.teacher_reading_progress rp
            UNION SELECT pn.document_id, pn.institution_id FROM collaboration.teacher_private_note pn
            UNION SELECT dq.document_id, dq.institution_id FROM collaboration.teacher_defence_question dq
            UNION SELECT cd.document_id, cd.institution_id FROM collaboration.work_conclusion_draft cd
            UNION SELECT cp.document_id, cp.institution_id FROM collaboration.work_conclusion_publication cp
            UNION SELECT tn.document_id, tn.institution_id FROM collaboration.teacher_text_note tn) k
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
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id) o (student_id)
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
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id) a (assignment_id)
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
          WHERE oa.document_id = w.document_id AND oa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_reading_progress rp
          WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_private_note pn
          WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_defence_question dq
          WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_draft cd
          WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_conclusion_publication cp
          WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_text_note tn
          WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id);
    -- NF-S-PRODULJ-OBAV: the deadline requests of the work go with it (app.delete_deadline_requests,
    -- D-12): those of each student and assignment its rows carry, in its institution, unless that
    -- student still has a work in that assignment (then the requests belong to the live work).
    FOR q IN
      SELECT DISTINCT o.assignment_id, o.student_id
        FROM (
              SELECT m.assignment_id, m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id, t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id, l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id, c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id, e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id, v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id, r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id, p.owner_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id, g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id
              UNION SELECT ob.assignment_id, ob.owner_id FROM collaboration.assessment_objection ob
               WHERE ob.document_id = w.document_id AND ob.institution_id = w.institution_id
              UNION SELECT rp.assignment_id, rp.owner_id FROM collaboration.teacher_reading_progress rp
               WHERE rp.document_id = w.document_id AND rp.institution_id = w.institution_id
              UNION SELECT pn.assignment_id, pn.owner_id FROM collaboration.teacher_private_note pn
               WHERE pn.document_id = w.document_id AND pn.institution_id = w.institution_id
              UNION SELECT dq.assignment_id, dq.owner_id FROM collaboration.teacher_defence_question dq
               WHERE dq.document_id = w.document_id AND dq.institution_id = w.institution_id
              UNION SELECT cd.assignment_id, cd.owner_id FROM collaboration.work_conclusion_draft cd
               WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id
              UNION SELECT cp.assignment_id, cp.owner_id FROM collaboration.work_conclusion_publication cp
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id
              UNION SELECT tn.assignment_id, tn.owner_id FROM collaboration.teacher_text_note tn
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id) o (assignment_id, student_id)
        JOIN institution.assignment s ON s.id = o.assignment_id AND s.institution_id = w.institution_id
       WHERE NOT app.student_assignment_has_work(o.assignment_id, o.student_id)
    LOOP
      v_rows := v_rows
        + (SELECT count(*) FROM institution.deadline_request dr
            WHERE dr.assignment_id = q.assignment_id AND dr.student_id = q.student_id)
        + (SELECT count(*) FROM audit.deadline_request_event de
            WHERE de.assignment_id = q.assignment_id AND de.student_id = q.student_id);
      PERFORM app.delete_deadline_requests(q.assignment_id, q.student_id);
    END LOOP;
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
    PERFORM collaboration.delete_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_private_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_defence_questions(w.document_id, w.institution_id);
    PERFORM collaboration.delete_text_notes(w.document_id, w.institution_id);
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
    DELETE FROM collaboration.work_conclusion_draft cd
     WHERE cd.document_id = w.document_id AND cd.institution_id = w.institution_id;
    -- A correction names the publication it replaces: the whole chain of the work goes at once.
    DELETE FROM collaboration.work_conclusion_publication cp
     WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261223640000 before it, whose sweep this one replaces.
-- A local database is made again with db:up.
DO $$
BEGIN
  RAISE EXCEPTION 'SRV-PREDANO-5 (20261223730000) does not go down; recreate the local database';
END
$$;
