-- migrate:up
-- SRV-PREDANO-4 (Ductus#2071, LAB-EDITOR proposal c.7667121802, approved by the orchestrator
-- 13. 12. 2026): the mentor's closing review of a submitted work. The teacher of the work keeps
-- a draft that only the teacher who wrote it reads, and publishes it; the student who owns the
-- work reads only the latest publication, never a draft, and nothing before the first one. No
-- grade, points or level is stored or computed here: the grade stays in Merlin/Studomat. A
-- publication is appended and never changed (as 20261222020000): a correction is a new row that
-- names the one it replaces. Publishing touches neither the submission nor the evidence, and
-- nothing here writes the document, a revision, a segment, a receipt or a hash.
--
--   collaboration.work_conclusion_draft        one row per work and teacher; forced RLS,
--                                              owner policy only
--   collaboration.work_conclusion_publication  append-only; forced RLS, owner policy only
--   collaboration.teacher_work_conclusion      the caller's own draft and the latest publication
--   collaboration.save_work_conclusion_draft   sets or (null) clears the caller's own draft
--   collaboration.publish_work_conclusion      publishes the caller's own draft, only after the
--                                              work is submitted
--   collaboration.student_work_conclusion      the owner's read of the latest publication
--
-- Access comes from the relation (C-23): a teacher of the work (collaboration.actor_role, the
-- course or its seminar group, decided on every call) for the draft and the publication; the
-- student owner (collaboration.self_note_scope) for the read. Another teacher of the same work
-- never reads a draft that is not theirs; a co-mentor or committee member by work grant, an
-- administrator and a student of another course are refused. The institution and the author
-- come from the session. Errors carry no input: ZD401 no session, ZD403 no relation (one answer
-- also for a document that does not exist), ZD409 conflict (no draft to publish, the work is
-- not submitted, a publication at the same moment), ZD422 invalid text.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The text of a review: NFC, 1 to 8000 characters with a non-space, no control character but
-- newline and tab, no bidirectional override or isolate (collaboration.is_consultation_text).
CREATE TABLE collaboration.work_conclusion_draft (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (collaboration.is_consultation_text(body, 1, 8000)),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (document_id, institution_id, author_id),
  CHECK (author_id <> owner_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

CREATE TABLE collaboration.work_conclusion_publication (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (collaboration.is_consultation_text(body, 1, 8000)),
  -- The earlier publication of the same work this one corrects; null for the first one.
  replaces_id uuid,
  published_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (id),
  UNIQUE (id, institution_id),
  -- A publication is corrected at most once, so the publications of a work form one chain.
  UNIQUE (replaces_id),
  CHECK (author_id <> owner_id),
  CHECK (replaces_id IS DISTINCT FROM id),
  FOREIGN KEY (replaces_id, institution_id)
    REFERENCES collaboration.work_conclusion_publication (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
-- One first publication per work, so two at the same moment cannot both start a chain.
CREATE UNIQUE INDEX work_conclusion_publication_first
  ON collaboration.work_conclusion_publication (document_id, institution_id) WHERE replaces_id IS NULL;
CREATE INDEX work_conclusion_publication_work
  ON collaboration.work_conclusion_publication (document_id, institution_id);

ALTER TABLE collaboration.work_conclusion_draft ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_conclusion_draft FORCE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_conclusion_publication ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_conclusion_publication FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the tables.
CREATE POLICY work_conclusion_draft_owner ON collaboration.work_conclusion_draft
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE POLICY work_conclusion_publication_owner ON collaboration.work_conclusion_publication
  TO ductus_identity USING (true) WITH CHECK (true);

-- Append-only: a stored publication is never changed. Only the orphan sweep removes rows.
CREATE FUNCTION collaboration.work_conclusion_publication_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'work conclusion publication is append-only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER work_conclusion_publication_append_only
  BEFORE UPDATE ON collaboration.work_conclusion_publication
  FOR EACH ROW EXECUTE FUNCTION collaboration.work_conclusion_publication_append_only();

-- The scope of a work for its teacher, or ZD403. Not callable by any runtime role.
CREATE FUNCTION collaboration.work_conclusion_teacher_scope(p_document_id text,
  OUT institution_id uuid, OUT assignment_id uuid, OUT owner_id uuid, OUT author_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS NULL OR v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
        IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  institution_id := v_scope.institution_id;
  assignment_id := v_scope.assignment_id;
  owner_id := v_scope.principal_id;
  author_id := v_actor.user_id;
END
$$;

-- The latest publication of a work: the one no other publication replaces. Not callable by any
-- runtime role.
CREATE FUNCTION collaboration.latest_work_conclusion(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, body text, published_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.id, p.body, p.published_at
    FROM collaboration.work_conclusion_publication p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_conclusion_publication n
        WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id)
$$;

-- The caller's own draft (null when none) and the latest publication of the work (null before
-- the first one). Always exactly one row for a teacher of the work.
CREATE FUNCTION collaboration.teacher_work_conclusion(p_document_id text)
RETURNS TABLE (draft_body text, draft_updated_at timestamptz,
               published_body text, published_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  RETURN QUERY
    SELECT d.body, d.updated_at, l.body, l.published_at
      FROM (SELECT 1) AS one
      LEFT JOIN collaboration.work_conclusion_draft d
        ON d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id
      LEFT JOIN collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l ON true;
END
$$;

-- Sets the caller's own draft, replacing it; null clears it. Answers as teacher_work_conclusion.
CREATE FUNCTION collaboration.save_work_conclusion_draft(p_document_id text, p_body text)
RETURNS TABLE (draft_body text, draft_updated_at timestamptz,
               published_body text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_conclusion_teacher_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_body IS NOT NULL AND NOT coalesce(collaboration.is_consultation_text(p_body, 1, 8000), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_body IS NULL THEN
    DELETE FROM collaboration.work_conclusion_draft d
     WHERE d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id;
  ELSE
    INSERT INTO collaboration.work_conclusion_draft AS d
      (institution_id, document_id, assignment_id, owner_id, author_id, body)
    VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
            v_scope.author_id, p_body)
    ON CONFLICT (document_id, institution_id, author_id)
    DO UPDATE SET body = EXCLUDED.body, updated_at = statement_timestamp();
  END IF;
  RETURN QUERY
    SELECT d.body, d.updated_at, l.body, l.published_at
      FROM (SELECT 1) AS one
      LEFT JOIN collaboration.work_conclusion_draft d
        ON d.document_id = p_document_id AND d.institution_id = v_scope.institution_id
       AND d.author_id = v_scope.author_id
      LEFT JOIN collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l ON true;
END
$$;

-- Publishes the caller's own draft as the latest publication of the work. The draft stays, so
-- the teacher may correct it and publish again. The same text as the latest publication is a
-- retry and adds nothing. No draft, a work that is not submitted (or withdrawn) and another
-- publication at the same moment are ZD409. Answers as teacher_work_conclusion.
CREATE FUNCTION collaboration.publish_work_conclusion(p_document_id text)
RETURNS TABLE (draft_body text, draft_updated_at timestamptz,
               published_body text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_draft record;
  v_latest record;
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

  SELECT l.id, l.body INTO v_latest
    FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l;
  IF v_latest.id IS NULL OR v_latest.body IS DISTINCT FROM v_draft.body THEN
    BEGIN
      INSERT INTO collaboration.work_conclusion_publication
        (institution_id, document_id, assignment_id, owner_id, author_id, body, replaces_id)
      VALUES (v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
              v_scope.author_id, v_draft.body, v_latest.id);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END;
  END IF;

  RETURN QUERY
    SELECT v_draft.body, v_draft.updated_at, l.body, l.published_at
      FROM collaboration.latest_work_conclusion(p_document_id, v_scope.institution_id) l;
END
$$;

-- Only the student owner reads the latest publication of an own work. No row before the first
-- publication; never a draft, the author or an earlier publication.
CREATE FUNCTION collaboration.student_work_conclusion(p_document_id text)
RETURNS TABLE (body text, published_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY
    SELECT l.body, l.published_at
      FROM collaboration.latest_work_conclusion(p_document_id, v_owner.institution_id) l
      JOIN collaboration.work_conclusion_publication p
        ON p.id = l.id AND p.institution_id = v_owner.institution_id AND p.owner_id = v_owner.owner_id;
END
$$;

REVOKE ALL ON FUNCTION collaboration.work_conclusion_publication_append_only(),
  collaboration.work_conclusion_teacher_scope(text),
  collaboration.latest_work_conclusion(text, uuid),
  collaboration.teacher_work_conclusion(text),
  collaboration.save_work_conclusion_draft(text, text),
  collaboration.publish_work_conclusion(text),
  collaboration.student_work_conclusion(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.teacher_work_conclusion(text),
  collaboration.save_work_conclusion_draft(text, text),
  collaboration.publish_work_conclusion(text),
  collaboration.student_work_conclusion(text) TO ductus_app;

-- Extend the shared sweep (as 20261223210000) with the drafts and publications of a work that
-- is gone.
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
            UNION SELECT o.document_id, o.institution_id FROM collaboration.assessment_objection o
            UNION SELECT rp.document_id, rp.institution_id FROM collaboration.teacher_reading_progress rp
            UNION SELECT pn.document_id, pn.institution_id FROM collaboration.teacher_private_note pn
            UNION SELECT dq.document_id, dq.institution_id FROM collaboration.teacher_defence_question dq
            UNION SELECT cd.document_id, cd.institution_id FROM collaboration.work_conclusion_draft cd
            UNION SELECT cp.document_id, cp.institution_id FROM collaboration.work_conclusion_publication cp) k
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
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id) o (student_id)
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
               WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id) a (assignment_id)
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
          WHERE cp.document_id = w.document_id AND cp.institution_id = w.institution_id);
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
-- Forward only, as 20261223210000: the shared sweep above replaces its earlier body. A local
-- database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'SRV-PREDANO-4 (20261223570000) does not go down; recreate the local database';
END
$$;
