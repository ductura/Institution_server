-- migrate:up
-- STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md): the private Studio
-- notebook of a student on her own work, kept on the server in the shape of
-- the teacher's (20261223840000). Each student who acts on the work as its
-- student has her own notebook (S-1: in a team's shared document every current
-- member has hers); no teacher, mentor, administrator or operator reads it
-- (S-2); it is not encrypted on the client (S-3); it is part of the student's
-- own-data export (S-4); and it stays writable after submission while the
-- relation holds (S-5). It never enters the work, its evidence, submission,
-- export or provenance. Voice and images have their own lane
-- (studio-exchange), so a state carrying a base64 data: URL is refused.
--
--   collaboration.student_studio          forced RLS, only the owner's policy
--   collaboration.get_student_studio      ductus_app: the student reads hers
--   collaboration.save_student_studio     ductus_app: compare-and-write
--   collaboration.delete_student_studio   ductus_retention: the work's rows
--   collaboration.purge_orphan_work_data  the sweep, with this table
--   app.my_data_export_contents           the export, with the notebooks
--
-- Errors carry no input: ZD401 no session, ZD403 not the student of the work
-- or no such work (one answer), ZD409 stale revision, ZD422 invalid state.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- True when the state is a JSON object without a base64 data: URL anywhere.
-- jsonb prints every string without escapes, so "data\u003a…" is found as
-- well; a state jsonb cannot read (such as one with \u0000) is refused.
CREATE FUNCTION collaboration.is_student_studio_state(p_state text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
BEGIN
  IF p_state IS NULL OR octet_length(p_state) > 262144 OR p_state IS NOT JSON OBJECT THEN
    RETURN false;
  END IF;
  RETURN (p_state::jsonb)::text NOT ILIKE '%data:%;base64,%';
EXCEPTION WHEN data_exception THEN
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION collaboration.is_student_studio_state(text) FROM PUBLIC;

CREATE TABLE collaboration.student_studio (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  -- Preserve the exact encoding the client saved, including whitespace.
  state text NOT NULL CHECK (octet_length(state) <= 262144 AND state IS JSON OBJECT),
  CHECK (collaboration.is_student_studio_state(state)),
  PRIMARY KEY (document_id, institution_id, owner_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
-- The own-data export reads a person's notebooks.
CREATE INDEX student_studio_owner_idx ON collaboration.student_studio (owner_id, institution_id);

ALTER TABLE collaboration.student_studio ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.student_studio FORCE ROW LEVEL SECURITY;
CREATE POLICY student_studio_owner ON collaboration.student_studio
  TO ductus_identity USING (true) WITH CHECK (true);

-- The institution, work and owner come from the document and the session,
-- never from the request; anyone but the work's student gets the answer of an
-- unknown work.
CREATE FUNCTION collaboration.get_student_studio(p_document_id text)
RETURNS TABLE (revision bigint, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.revision, s.state FROM collaboration.student_studio s
     WHERE s.document_id = p_document_id AND s.institution_id = scope.institution_id
       AND s.assignment_id = scope.assignment_id AND s.owner_id = actor.user_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0::bigint, '{}'::text;
  END IF;
END
$$;

CREATE FUNCTION collaboration.save_student_studio(
  p_document_id text, p_expected_revision bigint, p_state text
)
RETURNS TABLE (revision bigint, state text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 0 AND 9007199254740990
     OR NOT collaboration.is_student_studio_state(p_state) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Both the initial insert and later edits compare and write atomically.
  -- An empty object still advances the revision, so stale edits stay stale.
  IF p_expected_revision = 0 THEN
    RETURN QUERY
      INSERT INTO collaboration.student_studio AS s
        (institution_id, document_id, assignment_id, owner_id, revision, state)
      VALUES (scope.institution_id, p_document_id, scope.assignment_id, actor.user_id, 1, p_state)
      ON CONFLICT (document_id, institution_id, owner_id) DO NOTHING
      RETURNING s.revision, s.state;
  ELSE
    RETURN QUERY
      UPDATE collaboration.student_studio AS s
         SET revision = s.revision + 1, state = p_state
       WHERE s.document_id = p_document_id AND s.institution_id = scope.institution_id
         AND s.assignment_id = scope.assignment_id AND s.owner_id = actor.user_id
         AND s.revision = p_expected_revision
      RETURNING s.revision, s.state;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;

CREATE FUNCTION collaboration.delete_student_studio(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.student_studio s
   WHERE s.document_id = p_document_id AND s.institution_id = p_institution_id
$$;

REVOKE ALL ON FUNCTION
  collaboration.get_student_studio(text),
  collaboration.save_student_studio(text, bigint, text),
  collaboration.delete_student_studio(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.get_student_studio(text),
  collaboration.save_student_studio(text, bigint, text)
TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.delete_student_studio(text, uuid) TO ductus_retention;

-- The retention sweep of 20261225200000, unchanged but for the notebooks:
-- found, held under a legal hold on the work, their student or assignment,
-- counted and removed with the work, as every other kind.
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
            UNION SELECT ra.document_id, ra.institution_id FROM collaboration.work_rubric_aid ra
            UNION SELECT ts.document_id, ts.institution_id FROM collaboration.teacher_studio ts
            UNION SELECT sa.document_id, sa.institution_id FROM collaboration.studio_assessment sa
            UNION SELECT vr.document_id, vr.institution_id FROM collaboration.teacher_version_reading_progress vr
            UNION SELECT de.document_id, de.institution_id FROM collaboration.work_defence_event de
            UNION SELECT wp.document_id, wp.institution_id FROM collaboration.work_prep_event wp
            UNION SELECT tm.document_id, tm.institution_id FROM collaboration.two_mentor_event tm
            UNION SELECT rn.document_id, rn.institution_id FROM collaboration.reading_note rn
            UNION SELECT wa.document_id, wa.institution_id FROM collaboration.work_agreement wa
            UNION SELECT ss.document_id, ss.institution_id FROM collaboration.student_studio ss) k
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
              UNION SELECT ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.owner_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id) o (student_id)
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
              UNION SELECT ra.assignment_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.assignment_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id) a (assignment_id)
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
      + (SELECT count(*) FROM collaboration.work_rubric_aid ra
          WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_studio ts
          WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.studio_assessment sa
          WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_version_reading_progress vr
          WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_defence_event de
          WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_prep_event wp
          WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.two_mentor_event tm
          WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.reading_note rn
          WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_agreement wa
          WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.student_studio ss
          WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id);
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
              UNION SELECT ra.assignment_id, ra.owner_id FROM collaboration.work_rubric_aid ra
               WHERE ra.document_id = w.document_id AND ra.institution_id = w.institution_id
              UNION SELECT ts.assignment_id, ts.owner_id FROM collaboration.teacher_studio ts
               WHERE ts.document_id = w.document_id AND ts.institution_id = w.institution_id
              UNION SELECT sa.assignment_id, sa.owner_id FROM collaboration.studio_assessment sa
               WHERE sa.document_id = w.document_id AND sa.institution_id = w.institution_id
              UNION SELECT vr.assignment_id, vr.owner_id FROM collaboration.teacher_version_reading_progress vr
               WHERE vr.document_id = w.document_id AND vr.institution_id = w.institution_id
              UNION SELECT de.assignment_id, de.owner_id FROM collaboration.work_defence_event de
               WHERE de.document_id = w.document_id AND de.institution_id = w.institution_id
              UNION SELECT wp.assignment_id, wp.owner_id FROM collaboration.work_prep_event wp
               WHERE wp.document_id = w.document_id AND wp.institution_id = w.institution_id
              UNION SELECT tm.assignment_id, tm.owner_id FROM collaboration.two_mentor_event tm
               WHERE tm.document_id = w.document_id AND tm.institution_id = w.institution_id
              UNION SELECT rn.assignment_id, rn.owner_id FROM collaboration.reading_note rn
               WHERE rn.document_id = w.document_id AND rn.institution_id = w.institution_id
              UNION SELECT wa.assignment_id, wa.owner_id FROM collaboration.work_agreement wa
               WHERE wa.document_id = w.document_id AND wa.institution_id = w.institution_id
              UNION SELECT ss.assignment_id, ss.owner_id FROM collaboration.student_studio ss
               WHERE ss.document_id = w.document_id AND ss.institution_id = w.institution_id) o (assignment_id, student_id)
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
    PERFORM collaboration.delete_work_rubric_aid(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_studio(w.document_id, w.institution_id);
    PERFORM collaboration.delete_version_reading_progress(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_defence(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_prep(w.document_id, w.institution_id);
    PERFORM collaboration.delete_two_mentors(w.document_id, w.institution_id);
    PERFORM collaboration.delete_reading_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_agreements(w.document_id, w.institution_id);
    PERFORM collaboration.delete_student_studio(w.document_id, w.institution_id);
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

-- The package of 20261225260000, unchanged but for one more part (S-4): the
-- person's own Studio notebooks, each with its work and the state exactly as
-- saved; never the notebook of anyone else.
CREATE OR REPLACE FUNCTION app.my_data_export_contents(p_export uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'profile', (
      SELECT pg_catalog.jsonb_build_object(
        'givenName', n.given_name,
        'familyName', n.family_name,
        'institution', pg_catalog.jsonb_build_object('slug', i.slug, 'displayName', s.display_name),
        'roles', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.role ORDER BY r.role), '[]'::jsonb) FROM (
            SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
              FROM institution.institution_role ir
             WHERE ir.user_id = e.user_id AND ir.institution_id = e.institution_id AND institution.role_in_force(ir)
            UNION
            SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
             WHERE ne.user_id = e.user_id AND ne.institution_id = e.institution_id
               AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
            UNION
            SELECT 'student' FROM institution.course_member m
             WHERE m.user_id = e.user_id AND m.institution_id = e.institution_id
               AND m.role = 'student' AND m.member_to IS NULL) r),
        'interfaceLocale', p.interface_locale,
        'accountCreatedAt', u.created_at)
        FROM identity.user_account u
        JOIN identity.institution i ON i.id = u.institution_id
        LEFT JOIN institution.institution_settings s ON s.institution_id = u.institution_id
        LEFT JOIN identity.person_name n ON n.user_id = u.id AND n.institution_id = u.institution_id
        LEFT JOIN identity.user_preference p ON p.user_id = u.id AND p.institution_id = u.institution_id
       WHERE u.id = e.user_id AND u.institution_id = e.institution_id),
    'settings', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', v.key, 'value', v.value, 'updatedAt', v.updated_at) ORDER BY v.key), '[]'::jsonb)
        FROM settings.value v
       WHERE v.level = 'personal' AND v.user_id = e.user_id AND v.institution_id = e.institution_id),
    'settingsHistory', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', c.key, 'oldValue', c.old_value, 'newValue', c.new_value, 'byBound', c.cause = 'bound',
               'changedByMe', c.changed_by = e.user_id, 'changedAt', c.changed_at)
             ORDER BY c.changed_at, c.id), '[]'::jsonb)
        FROM settings.change c
       WHERE c.level = 'personal' AND c.user_id = e.user_id AND c.institution_id = e.institution_id),
    'notifications', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'kind', o.kind, 'createdAt', o.created_at, 'readAt', o.read_at, 'archivedAt', o.archived_at)
             ORDER BY o.created_at, o.id), '[]'::jsonb)
        FROM institution.notification o
       WHERE o.recipient_id = e.user_id AND o.institution_id = e.institution_id),
    'messages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'conversationId', m.conversation_id, 'conversationKind', c.kind, 'sentAt', m.created_at,
               'body', m.body)
             ORDER BY m.created_at, m.id), '[]'::jsonb)
        FROM institution.conversation_message m
        JOIN institution.conversation c ON c.id = m.conversation_id AND c.institution_id = m.institution_id
       WHERE m.sender_id = e.user_id AND m.institution_id = e.institution_id),
    'studioNotebooks', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', s.document_id, 'assignmentId', s.assignment_id, 'revision', s.revision,
               'state', s.state)
             ORDER BY s.document_id), '[]'::jsonb)
        FROM collaboration.student_studio s
       WHERE s.owner_id = e.user_id AND s.institution_id = e.institution_id))
    FROM app.my_data_export e
   WHERE e.id = p_export
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261225200000, whose retention sweep this one replaces: a
-- local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'student_studio (20261226200000) does not go down; recreate the local database';
END
$$;
