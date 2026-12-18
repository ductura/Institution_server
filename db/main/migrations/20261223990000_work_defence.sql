-- migrate:up
-- STUDIO-15-SRV (Ductus#2074, package "Ductura Studio 60", LAB-EDITOR
-- c.7663626718, functions 55, 56 and 57 "Obrana uživo"): the live defence of
-- a work as one confirmed channel between the teachers of the work and its
-- student, instead of a convention in the text of a comment thread.
--
--   55  a teacher of the work opens a round: a question on a claim of the work
--       (a text anchor of the exact span);
--   56  the student answers with an explanation and hands in, as evidence, the
--       exact span of a sentence of the work (a text anchor, never the claim
--       itself);
--   57  a teacher asks a follow-up question or for the opposite stance, then
--       concludes the round (only after the opposite stance was defended) or
--       stops it at any time, each with optional feedback.
--
-- Each step is one row of an append-only log; nothing is ever updated, so the
-- number of rows of a work is a revision a tab can poll and compare. Every
-- write names the round and the last step its author saw: a stale tab (the
-- other side wrote in the meantime, or a second tab already acted) is refused
-- with ZD409 and never overwrites anything. Nothing here writes the document,
-- a revision, a segment, a receipt or a hash, so a defence never enters the
-- hash chain of the work, and no number, grade or ranking is computed from it.
--
--   collaboration.work_defence_event      one row per step; forced RLS,
--                                         owner policy only
--   collaboration.read_work_defence       the steps of a work, for its student
--                                         and its teachers
--   collaboration.act_in_work_defence     one step, by the side whose turn it is
--   collaboration.delete_work_defence     retention only: the steps of a
--                                         document go with the document
--   collaboration.purge_orphan_work_data  the retention sweep, now also over the
--                                         defence of a work that is gone
--
-- Access comes from the relation, never from the role alone (C-23):
-- collaboration.actor_role on every call, so a removed teacher or a student who
-- left a team loses the channel at once. A teacher of the work asks, a student
-- of the work answers; the other side of a step and every other caller get
-- ZD403, the one answer also for a document that does not exist. The
-- institution, the author, the owner and the assignment come from the session
-- and the document, never from a parameter. Errors carry no input: ZD401 no
-- session, ZD403 no relation, ZD409 not this side's turn or a stale step,
-- ZD422 invalid input or a bound reached (10 rounds of a work, 30 steps of a
-- round).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.work_defence_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  round_no integer NOT NULL CHECK (round_no BETWEEN 1 AND 10),
  step integer NOT NULL CHECK (step BETWEEN 1 AND 30),
  kind text NOT NULL CHECK (kind IN ('open', 'reply', 'follow_up', 'counter', 'conclude', 'stop')),
  -- The question (open, follow_up, counter) or the explanation (reply).
  body text CHECK (body IS NULL OR collaboration.is_comment_body(body)),
  -- The claim (open) or the evidence (reply): the exact span in the work.
  anchor jsonb CHECK (anchor IS NULL OR collaboration.is_text_anchor(anchor)),
  -- The teacher's feedback on the answer before (follow_up, counter, conclude, stop).
  feedback text CHECK (feedback IS NULL OR collaboration.is_comment_body(feedback)),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (document_id, institution_id, round_no, step),
  CHECK ((kind = 'open') = (step = 1)),
  CHECK ((kind IN ('open', 'reply')) = (anchor IS NOT NULL)),
  CHECK ((kind IN ('open', 'reply', 'follow_up', 'counter')) = (body IS NOT NULL)),
  CHECK (kind NOT IN ('open', 'reply') OR feedback IS NULL),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE collaboration.work_defence_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_defence_event FORCE ROW LEVEL SECURITY;
CREATE POLICY work_defence_event_owner ON collaboration.work_defence_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- The steps of a work, round by round, for its student and its teachers alike:
-- both sides read the same channel. own is true for the caller's own steps; no
-- other person is named, and no time is given (the order is the step).
CREATE FUNCTION collaboration.read_work_defence(p_document_id text)
RETURNS TABLE (round_no integer, step integer, kind text, body text, anchor jsonb, feedback text, own boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT e.round_no, e.step, e.kind, e.body, e.anchor, e.feedback, e.author_id = actor.user_id
      FROM collaboration.work_defence_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
     ORDER BY e.round_no, e.step;
END
$$;

-- One step of the side whose turn it is. p_round and p_after are what the
-- caller saw: the number of the round (for open, the next one) and its last
-- step (for open, 0). Returns the step written and the new revision of the work.
CREATE FUNCTION collaboration.act_in_work_defence(
  p_document_id text, p_round integer, p_after integer, p_kind text,
  p_body text, p_anchor jsonb, p_feedback text
)
RETURNS TABLE (round_no integer, step integer, revision bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  v_role text;
  v_latest integer;
  v_last_step integer;
  v_last_kind text;
  v_claim jsonb;
  v_counter boolean;
  v_allowed boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  -- A student only answers, a teacher only asks and closes.
  IF v_role IS NULL OR (v_role = 'student') IS DISTINCT FROM (p_kind = 'reply') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_kind NOT IN ('open', 'reply', 'follow_up', 'counter', 'conclude', 'stop')
     OR p_round IS NULL OR p_round NOT BETWEEN 1 AND 10
     OR p_after IS NULL OR p_after NOT BETWEEN 0 AND 29
     OR (p_kind = 'open') IS DISTINCT FROM (p_after = 0)
     OR (p_kind IN ('open', 'reply', 'follow_up', 'counter'))
        IS DISTINCT FROM coalesce(collaboration.is_comment_body(p_body), false)
     OR (p_kind IN ('conclude', 'stop') AND p_body IS NOT NULL)
     OR (p_kind IN ('open', 'reply')) IS DISTINCT FROM coalesce(collaboration.is_text_anchor(p_anchor), false)
     OR (p_kind NOT IN ('open', 'reply') AND p_anchor IS NOT NULL)
     OR (p_kind IN ('open', 'reply') AND p_feedback IS NOT NULL)
     OR (p_feedback IS NOT NULL AND NOT coalesce(collaboration.is_comment_body(p_feedback), false)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One writer per work at a time, so two tabs never both take the same turn.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_defence:' || p_document_id, 0));
  SELECT max(e.round_no) INTO v_latest FROM collaboration.work_defence_event e
   WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id;
  IF v_latest IS NOT NULL THEN
    SELECT e.step, e.kind INTO v_last_step, v_last_kind FROM collaboration.work_defence_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id AND e.round_no = v_latest
     ORDER BY e.step DESC LIMIT 1;
  END IF;
  IF p_kind = 'open' THEN
    -- A new round only after the last one is closed, and only as the next one.
    v_allowed := p_round = coalesce(v_latest, 0) + 1
      AND (v_latest IS NULL OR v_last_kind IN ('conclude', 'stop'));
  ELSE
    SELECT e.anchor INTO v_claim FROM collaboration.work_defence_event e
     WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
       AND e.round_no = p_round AND e.step = 1;
    v_counter := EXISTS (
      SELECT 1 FROM collaboration.work_defence_event e
       WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id
         AND e.round_no = p_round AND e.kind = 'counter');
    v_allowed := p_round = v_latest AND v_last_step = p_after
      AND v_last_kind NOT IN ('conclude', 'stop')
      AND CASE p_kind
        WHEN 'reply' THEN v_last_kind IN ('open', 'follow_up', 'counter')
        WHEN 'follow_up' THEN v_last_kind = 'reply'
        -- The opposite stance once per round, after an answer.
        WHEN 'counter' THEN v_last_kind = 'reply' AND NOT v_counter
        -- Concluded only once the opposite stance was answered.
        WHEN 'conclude' THEN v_last_kind = 'reply' AND v_counter
        ELSE true
      END;
  END IF;
  IF NOT coalesce(v_allowed, false) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The evidence is another span than the claim itself.
  IF p_kind = 'reply' AND (
       (p_anchor->>'nodeId' = v_claim->>'nodeId'
        AND p_anchor->'startHint' = v_claim->'startHint' AND p_anchor->'endHint' = v_claim->'endHint')
       OR normalize(btrim(p_anchor->>'quote'), NFC) = normalize(btrim(v_claim->>'quote'), NFC)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The last two steps of a round are kept for closing it.
  IF p_kind NOT IN ('conclude', 'stop') AND p_after >= 28 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    WITH written AS (
      INSERT INTO collaboration.work_defence_event AS e
        (institution_id, document_id, assignment_id, owner_id, author_id, round_no, step, kind, body, anchor, feedback)
      VALUES (scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id, actor.user_id,
              p_round, p_after + 1, p_kind, p_body, p_anchor, p_feedback)
      RETURNING e.round_no, e.step)
    SELECT w.round_no, w.step, (SELECT count(*) + 1 FROM collaboration.work_defence_event e
                                 WHERE e.document_id = p_document_id AND e.institution_id = scope.institution_id)
      FROM written w;
END
$$;

-- For the retention role only: called by the retention sweep below, as
-- delete_defence_questions, so the defence goes when the work goes. No rows:
-- nothing happens. Takes and returns no text.
CREATE FUNCTION collaboration.delete_work_defence(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.work_defence_event e
   WHERE e.document_id = p_document_id AND e.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.read_work_defence(text),
  collaboration.act_in_work_defence(text, integer, integer, text, text, jsonb, text),
  collaboration.delete_work_defence(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.read_work_defence(text),
  collaboration.act_in_work_defence(text, integer, integer, text, text, jsonb, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_work_defence(text, uuid) TO ductus_retention;

-- The retention sweep of 20261223980000 (which already carries the studio
-- assessments of 20261223960000 and the version reading progress of
-- 20261223980000), unchanged but for the defence of a work that no longer
-- exists: found, held under a legal hold like every other kind, counted and
-- removed.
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
            UNION SELECT tn.document_id, tn.institution_id FROM collaboration.teacher_text_note tn
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.studio_exchange ts
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.teacher_studio ts
            UNION SELECT sa.document_id, sa.institution_id FROM collaboration.studio_assessment sa
            UNION SELECT vr.document_id, vr.institution_id FROM collaboration.teacher_version_reading_progress vr
            UNION SELECT de.document_id, de.institution_id FROM collaboration.work_defence_event de) k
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
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id) o (student_id)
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
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id) a (assignment_id)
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
          WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_exchange ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_studio ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_assessment sa
          WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_version_reading_progress vr
          WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_defence_event de
          WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id);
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
               WHERE tn.document_id = w.document_id AND tn.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.studio_exchange ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id, sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id, vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id, de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id) o (assignment_id, student_id)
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
    PERFORM collaboration.delete_studio_exchange(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_studio(w.document_id, w.institution_id);
    PERFORM collaboration.delete_version_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_defence(w.document_id, w.institution_id);
    PERFORM collaboration.delete_studio_assessments(w.document_id, w.institution_id);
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
-- Forward only, as 20261223870000, whose retention sweep this one replaces: a
-- local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'STUDIO-15-SRV (20261223990000) does not go down; recreate the local database';
END
$$;
