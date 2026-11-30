-- migrate:up
-- SRV-PLAN-VERZIJA (DAN-622; Ductus#2063, finding WEB#1291 r4734392371): a version of the plan of a
-- work (20261220380000), so that a write from a second device, or one that arrives late after the
-- client gave up on it, can no longer replace or delete a newer plan unseen. put_work_plan replaced
-- the plan unconditionally and an empty plan deleted it.
--
--   collaboration.work_plan_version  one row per work that was ever written: state_version counts
--                                    the accepted writes, last_cleared_version is the version of the
--                                    last write that left the plan empty. No row reads as (0, 0).
--                                    The row stays when the plan is emptied, so a late write behind
--                                    an emptying (and behind an emptying and a new plan) still sees
--                                    that the version moved. Forced RLS, owner policy only.
--   collaboration.get_work_plan      now also answers both versions, in the same query.
--   collaboration.put_work_plan_v    the conditional write: accepted only at the expected version.
--   collaboration.put_work_plan      the old whole write stays (SRV-PLAN-V1-ZATVORI closes it), but
--                                    goes through the same row: it raises the version too.
--   collaboration.delete_work_plans  and the orphan sweep remove the version row with the plan.
--
-- Every write and every delete takes the version row first and the plan row after it, so the two
-- never wait on each other in the opposite order. A write refused at its version (ZD409) has not
-- touched the plan; nothing of the plan is in an error. Who may is unchanged (C-23): the student who
-- owns the work, collaboration.self_note_scope on every call; ZD401, ZD403, ZD422 as before.
--
-- Existing plans start at version 1 with nothing cleared; their content and updated_at stay as they
-- are. Then every plan row must have its version row (a composite foreign key).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.work_plan_version (
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  owner_id uuid NOT NULL,
  state_version bigint NOT NULL,
  last_cleared_version bigint NOT NULL,
  PRIMARY KEY (document_id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (0 <= last_cleared_version AND last_cleared_version <= state_version)
);

ALTER TABLE collaboration.work_plan_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_plan_version FORCE ROW LEVEL SECURITY;
CREATE POLICY work_plan_version_owner ON collaboration.work_plan_version
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.work_plan_version FROM PUBLIC, ductus_app;

-- No plan is written while the versions are filled in and the key is checked.
LOCK TABLE collaboration.work_plan IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO collaboration.work_plan_version
  (institution_id, document_id, owner_id, state_version, last_cleared_version)
SELECT p.institution_id, p.document_id, p.owner_id, 1, 0 FROM collaboration.work_plan p;
-- The key is added and checked at once, not NOT VALID: the plan table is already locked above
-- for the fill, every plan has its version row by now, and dbmate runs this file in one
-- transaction, so a later VALIDATE would hold the same lock.
ALTER TABLE collaboration.work_plan
  -- squawk-ignore adding-foreign-key-constraint, constraint-missing-not-valid
  ADD CONSTRAINT work_plan_version_fkey FOREIGN KEY (document_id, institution_id)
  REFERENCES collaboration.work_plan_version (document_id, institution_id);

-- The one write of a plan, for the two RPCs below and nobody else. p_expected NULL is the old
-- whole write (any version); otherwise the write is accepted only at that version, and a refusal
-- is ZD409 before the plan is touched. Every accepted write raises state_version by one; a write
-- that leaves the plan empty (an empty plan written again too) sets last_cleared_version to it.
-- Answers one row: the plan as kept (null and empty lists when none) and both versions.
CREATE FUNCTION collaboration.write_work_plan(p_document_id text, p_question text, p_purposes jsonb,
                                              p_terms jsonb, p_expected bigint)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_empty boolean;
  v_state bigint;
  v_cleared bigint;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF (p_question IS NOT NULL AND NOT collaboration.is_plan_line(p_question, 300))
     OR NOT collaboration.is_plan_purposes(p_purposes) OR NOT collaboration.is_plan_terms(p_terms)
     OR p_expected < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_empty := p_question IS NULL AND p_purposes = '[]'::jsonb AND p_terms = '[]'::jsonb;
  -- The first write of a work makes its row at version 0; a second first write waits for it here
  -- and then finds the version moved.
  IF p_expected IS NULL OR p_expected = 0 THEN
    INSERT INTO collaboration.work_plan_version AS v
      (institution_id, document_id, owner_id, state_version, last_cleared_version)
    VALUES (v_scope.institution_id, p_document_id, v_scope.owner_id, 0, 0)
    ON CONFLICT (document_id, institution_id) DO NOTHING;
  END IF;
  UPDATE collaboration.work_plan_version AS v
     SET state_version = v.state_version + 1,
         last_cleared_version = CASE WHEN v_empty THEN v.state_version + 1 ELSE v.last_cleared_version END
   WHERE v.document_id = p_document_id AND v.institution_id = v_scope.institution_id
     AND (p_expected IS NULL OR v.state_version = p_expected)
  RETURNING v.state_version, v.last_cleared_version INTO v_state, v_cleared;
  IF v_state IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF v_empty THEN
    DELETE FROM collaboration.work_plan p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id;
    RETURN QUERY SELECT NULL::text, '[]'::jsonb, '[]'::jsonb, NULL::timestamptz, v_state, v_cleared;
    RETURN;
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.work_plan AS p
      (institution_id, document_id, owner_id, question, purposes, terms, updated_at)
    VALUES (v_scope.institution_id, p_document_id, v_scope.owner_id, p_question, p_purposes, p_terms,
            statement_timestamp())
    ON CONFLICT (document_id, institution_id) DO UPDATE
      SET question = EXCLUDED.question, purposes = EXCLUDED.purposes, terms = EXCLUDED.terms,
          updated_at = EXCLUDED.updated_at
    RETURNING p.question, p.purposes, p.terms, p.updated_at, v_state, v_cleared;
END
$$;

-- The owner's plan of a work and both its versions, in one query: no row when the work was never
-- written (read as version 0, nothing cleared); a row with no question, empty lists and a null
-- updated_at when the plan was emptied. Dropped and created again right below: the result gains
-- two columns, which CREATE OR REPLACE cannot change.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.get_work_plan(text);
CREATE FUNCTION collaboration.get_work_plan(p_document_id text)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY
    SELECT p.question, coalesce(p.purposes, '[]'::jsonb), coalesce(p.terms, '[]'::jsonb), p.updated_at,
           v.state_version, v.last_cleared_version
      FROM collaboration.work_plan_version v
      LEFT JOIN collaboration.work_plan p
        ON p.document_id = v.document_id AND p.institution_id = v.institution_id
     WHERE v.document_id = p_document_id AND v.institution_id = v_scope.institution_id;
END
$$;

-- The conditional write (work.plan.state.put): the whole plan at the version the device last saw.
CREATE FUNCTION collaboration.put_work_plan_v(p_document_id text, p_question text, p_purposes jsonb,
                                              p_terms jsonb, p_expected bigint)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT w.question, w.purposes, w.terms, w.updated_at, w.state_version, w.last_cleared_version
    FROM collaboration.write_work_plan(p_document_id, p_question, p_purposes, p_terms,
                                       coalesce(p_expected, -1)) w
$$;

-- The old whole write (work.plan.put), unchanged on the wire: any version, but it raises it.
-- Answers the plan as kept (no row after a delete).
CREATE OR REPLACE FUNCTION collaboration.put_work_plan(p_document_id text, p_question text, p_purposes jsonb, p_terms jsonb)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT w.question, w.purposes, w.terms, w.updated_at
    FROM collaboration.write_work_plan(p_document_id, p_question, p_purposes, p_terms, NULL) w
   WHERE w.updated_at IS NOT NULL
$$;

-- For the retention role only (and the orphan sweep below): the plan and its version go with the
-- document. The version row is taken first, as every write takes it. Takes and returns no text.
CREATE OR REPLACE FUNCTION collaboration.delete_work_plans(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM collaboration.work_plan_version v
   WHERE v.document_id = p_document_id AND v.institution_id = p_institution_id
     FOR UPDATE;
  DELETE FROM collaboration.work_plan p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id;
  DELETE FROM collaboration.work_plan_version v
   WHERE v.document_id = p_document_id AND v.institution_id = p_institution_id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.write_work_plan(text, text, jsonb, jsonb, bigint),
  collaboration.get_work_plan(text),
  collaboration.put_work_plan_v(text, text, jsonb, jsonb, bigint)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.get_work_plan(text),
  collaboration.put_work_plan_v(text, text, jsonb, jsonb, bigint)
TO ductus_app;

-- The orphan sweep (20261220380000) now also removes the version of a plan, with or without a plan.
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
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv) k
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
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id) o (student_id)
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
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id) a (assignment_id)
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
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id);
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
  END LOOP;
  RETURN v_rows;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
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
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p) k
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
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id) o (student_id)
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
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id) a (assignment_id)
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
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id);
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
  END LOOP;
  RETURN v_rows;
END
$$;
CREATE OR REPLACE FUNCTION collaboration.delete_work_plans(p_document_id text, p_institution_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  DELETE FROM collaboration.work_plan p
   WHERE p.document_id = p_document_id AND p.institution_id = p_institution_id
$$;
CREATE OR REPLACE FUNCTION collaboration.put_work_plan(p_document_id text, p_question text, p_purposes jsonb, p_terms jsonb)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF (p_question IS NOT NULL AND NOT collaboration.is_plan_line(p_question, 300))
     OR NOT collaboration.is_plan_purposes(p_purposes) OR NOT collaboration.is_plan_terms(p_terms) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_question IS NULL AND p_purposes = '[]'::jsonb AND p_terms = '[]'::jsonb THEN
    DELETE FROM collaboration.work_plan p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id;
    RETURN;
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.work_plan AS p
      (institution_id, document_id, owner_id, question, purposes, terms, updated_at)
    VALUES (v_scope.institution_id, p_document_id, v_scope.owner_id, p_question, p_purposes, p_terms,
            statement_timestamp())
    ON CONFLICT (document_id, institution_id) DO UPDATE
      SET question = EXCLUDED.question, purposes = EXCLUDED.purposes, terms = EXCLUDED.terms,
          updated_at = EXCLUDED.updated_at
    RETURNING p.question, p.purposes, p.terms, p.updated_at;
END
$$;
DROP FUNCTION collaboration.put_work_plan_v(text, text, jsonb, jsonb, bigint);
DROP FUNCTION collaboration.get_work_plan(text);
CREATE FUNCTION collaboration.get_work_plan(p_document_id text)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY
    SELECT p.question, p.purposes, p.terms, p.updated_at
      FROM collaboration.work_plan p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id;
END
$$;
REVOKE ALL ON FUNCTION collaboration.get_work_plan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.get_work_plan(text) TO ductus_app;
DROP FUNCTION collaboration.write_work_plan(text, text, jsonb, jsonb, bigint);
ALTER TABLE collaboration.work_plan DROP CONSTRAINT work_plan_version_fkey;
DROP TABLE collaboration.work_plan_version;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
