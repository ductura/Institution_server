-- migrate:up
-- SRV-ED-ROKOVI (ED-CIJELI B103, B20, C-16; Ductus#2063): the student's own deadline of a
-- chapter ("Rok poglavlja", "Vaš rok za {poglavlje}", set by the student alone) is kept with the
-- plan of the work (20261220380000, versioned by 20261221240000), next to the purpose of each
-- chapter: one calendar day per chapter, the chapter being the id of its heading block, as a
-- purpose's nodeId. Like the plan it is not a change of the document: it is in no evidence, no
-- live view and no reproduction, and writes no revision, segment, receipt or hash.
--
-- Additive: the plan's other functions and their answers stay as they are.
--
--   collaboration.is_plan_dues          an array of up to 200 {nodeId, dueOn}, a block id once,
--                                       dueOn a real day 2000-01-01 to 2099-12-31 as YYYY-MM-DD
--   collaboration.work_plan.dues        the deadlines kept; '[]' for every existing plan
--   collaboration.write_work_plan_dues  the one write, as write_work_plan, plus the deadlines:
--                                       p_dues NULL keeps those kept (an older device, or the
--                                       old whole write, never erases them), '[]' removes them
--   collaboration.write_work_plan       the same signature and answer; now goes through it
--   collaboration.get_work_plan_state   as get_work_plan, plus the deadlines
--   collaboration.put_work_plan_dues_v  as put_work_plan_v, plus the deadlines
--
-- A plan is empty, and not kept, only with no question, no purpose, no term and no deadline.
-- Who may is unchanged (C-23, D-234 point 2): the student who owns the work, alone,
-- collaboration.self_note_scope on every call; the mentor and the teachers of the work read the
-- same "not there" as anyone else (ZD403). Errors carry no input: ZD401 no session, ZD403 not
-- allowed, ZD409 a version that is no longer the plan's, ZD422 invalid input. The delete for
-- retention and the orphan sweep remove the row, so the deadlines go with the plan.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The deadlines of the chapters: an array of up to 200 objects with exactly nodeId and dueOn.
CREATE FUNCTION collaboration.is_plan_dues(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  e jsonb;
  v_day text;
  v_ids text[] := ARRAY[]::text[];
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'array' OR jsonb_array_length(p_value) > 200 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_value) x LOOP
    IF jsonb_typeof(e) <> 'object'
       OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) IS DISTINCT FROM ARRAY['dueOn', 'nodeId']
       OR jsonb_typeof(e->'nodeId') <> 'string'
       OR e->>'nodeId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR jsonb_typeof(e->'dueOn') <> 'string'
       OR e->>'dueOn' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
       OR lower(e->>'nodeId') = ANY (v_ids) THEN
      RETURN false;
    END IF;
    -- A day that does not exist (2027-02-30) rolls into the next month and reads back otherwise.
    v_day := e->>'dueOn';
    IF to_char(make_date(substr(v_day, 1, 4)::integer, substr(v_day, 6, 2)::integer, 1)
               + (substr(v_day, 9, 2)::integer - 1), 'YYYY-MM-DD') <> v_day THEN
      RETURN false;
    END IF;
    v_ids := v_ids || lower(e->>'nodeId');
  END LOOP;
  RETURN true;
END
$$;

-- Every existing plan has no deadline, so the new rules hold at once.
ALTER TABLE collaboration.work_plan
  ADD COLUMN dues jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE collaboration.work_plan
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_plan_dues_check CHECK (collaboration.is_plan_dues(dues));
-- A plan with nothing in it is deleted, never kept; a deadline alone is something. The rule is
-- replaced by a looser one in the same transaction: every row that held the old one holds the new.
-- squawk-ignore ban-drop-constraint
ALTER TABLE collaboration.work_plan DROP CONSTRAINT work_plan_check;
ALTER TABLE collaboration.work_plan
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_plan_check
  CHECK (question IS NOT NULL OR purposes <> '[]'::jsonb OR terms <> '[]'::jsonb OR dues <> '[]'::jsonb);

-- The one write of a plan, as write_work_plan (20261221240000), plus the deadlines. p_dues NULL
-- keeps the deadlines kept; p_expected NULL is the old whole write (any version). The version row
-- is taken first, so the deadlines kept are read under it, and a refusal is ZD409 before the plan
-- is touched. Answers one row: the plan as kept (null and empty lists when none) and both versions.
CREATE FUNCTION collaboration.write_work_plan_dues(p_document_id text, p_question text, p_purposes jsonb,
                                                   p_terms jsonb, p_dues jsonb, p_expected bigint)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, dues jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
  v_dues jsonb;
  v_empty boolean;
  v_state bigint;
  v_cleared bigint;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF (p_question IS NOT NULL AND NOT collaboration.is_plan_line(p_question, 300))
     OR NOT collaboration.is_plan_purposes(p_purposes) OR NOT collaboration.is_plan_terms(p_terms)
     OR (p_dues IS NOT NULL AND NOT collaboration.is_plan_dues(p_dues))
     OR p_expected < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The first write of a work makes its row at version 0; a second first write waits for it here
  -- and then finds the version moved.
  IF p_expected IS NULL OR p_expected = 0 THEN
    INSERT INTO collaboration.work_plan_version AS v
      (institution_id, document_id, owner_id, state_version, last_cleared_version)
    VALUES (v_scope.institution_id, p_document_id, v_scope.owner_id, 0, 0)
    ON CONFLICT (document_id, institution_id) DO NOTHING;
  END IF;
  SELECT v.state_version INTO v_state
    FROM collaboration.work_plan_version v
   WHERE v.document_id = p_document_id AND v.institution_id = v_scope.institution_id
     AND (p_expected IS NULL OR v.state_version = p_expected)
     FOR UPDATE;
  IF v_state IS NULL THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  v_dues := coalesce(p_dues,
                     (SELECT p.dues FROM collaboration.work_plan p
                       WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id),
                     '[]'::jsonb);
  v_empty := p_question IS NULL AND p_purposes = '[]'::jsonb AND p_terms = '[]'::jsonb
             AND v_dues = '[]'::jsonb;
  UPDATE collaboration.work_plan_version AS v
     SET state_version = v.state_version + 1,
         last_cleared_version = CASE WHEN v_empty THEN v.state_version + 1 ELSE v.last_cleared_version END
   WHERE v.document_id = p_document_id AND v.institution_id = v_scope.institution_id
  RETURNING v.state_version, v.last_cleared_version INTO v_state, v_cleared;
  IF v_empty THEN
    DELETE FROM collaboration.work_plan p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id;
    RETURN QUERY SELECT NULL::text, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, NULL::timestamptz, v_state, v_cleared;
    RETURN;
  END IF;
  RETURN QUERY
    INSERT INTO collaboration.work_plan AS p
      (institution_id, document_id, owner_id, question, purposes, terms, dues, updated_at)
    VALUES (v_scope.institution_id, p_document_id, v_scope.owner_id, p_question, p_purposes, p_terms,
            v_dues, statement_timestamp())
    ON CONFLICT (document_id, institution_id) DO UPDATE
      SET question = EXCLUDED.question, purposes = EXCLUDED.purposes, terms = EXCLUDED.terms,
          dues = EXCLUDED.dues, updated_at = EXCLUDED.updated_at
    RETURNING p.question, p.purposes, p.terms, p.dues, p.updated_at, v_state, v_cleared;
END
$$;

-- The same signature and answer as before; the deadlines kept stay as they are.
CREATE OR REPLACE FUNCTION collaboration.write_work_plan(p_document_id text, p_question text, p_purposes jsonb,
                                                         p_terms jsonb, p_expected bigint)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT w.question, w.purposes, w.terms, w.updated_at, w.state_version, w.last_cleared_version
    FROM collaboration.write_work_plan_dues(p_document_id, p_question, p_purposes, p_terms, NULL,
                                            p_expected) w
$$;

-- The owner's plan of a work with its deadlines and both versions, in one query: no row when the
-- work was never written; a row with no question, empty lists and a null updated_at when the plan
-- was emptied.
CREATE FUNCTION collaboration.get_work_plan_state(p_document_id text)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, dues jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.self_note_scope(p_document_id);
  RETURN QUERY
    SELECT p.question, coalesce(p.purposes, '[]'::jsonb), coalesce(p.terms, '[]'::jsonb),
           coalesce(p.dues, '[]'::jsonb), p.updated_at, v.state_version, v.last_cleared_version
      FROM collaboration.work_plan_version v
      LEFT JOIN collaboration.work_plan p
        ON p.document_id = v.document_id AND p.institution_id = v.institution_id
     WHERE v.document_id = p_document_id AND v.institution_id = v_scope.institution_id;
END
$$;

-- The conditional write (work.plan.state.put) with the deadlines: p_dues NULL keeps them.
CREATE FUNCTION collaboration.put_work_plan_dues_v(p_document_id text, p_question text, p_purposes jsonb,
                                                   p_terms jsonb, p_dues jsonb, p_expected bigint)
RETURNS TABLE (question text, purposes jsonb, terms jsonb, dues jsonb, updated_at timestamptz,
               state_version bigint, last_cleared_version bigint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT w.question, w.purposes, w.terms, w.dues, w.updated_at, w.state_version, w.last_cleared_version
    FROM collaboration.write_work_plan_dues(p_document_id, p_question, p_purposes, p_terms, p_dues,
                                            coalesce(p_expected, -1)) w
$$;

REVOKE ALL ON FUNCTION
  collaboration.is_plan_dues(jsonb),
  collaboration.write_work_plan_dues(text, text, jsonb, jsonb, jsonb, bigint),
  collaboration.get_work_plan_state(text),
  collaboration.put_work_plan_dues_v(text, text, jsonb, jsonb, jsonb, bigint)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.get_work_plan_state(text),
  collaboration.put_work_plan_dues_v(text, text, jsonb, jsonb, jsonb, bigint)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.put_work_plan_dues_v(text, text, jsonb, jsonb, jsonb, bigint);
DROP FUNCTION collaboration.get_work_plan_state(text);

-- As 20261221240000: write_work_plan writes the plan itself again.
CREATE OR REPLACE FUNCTION collaboration.write_work_plan(p_document_id text, p_question text, p_purposes jsonb,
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
  IF (p_question IS NOT NULL AND NOT collaboration.is_plan_line(p_question, 300))
     OR NOT collaboration.is_plan_purposes(p_purposes) OR NOT collaboration.is_plan_terms(p_terms)
     OR p_expected < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_empty := p_question IS NULL AND p_purposes = '[]'::jsonb AND p_terms = '[]'::jsonb;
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

DROP FUNCTION collaboration.write_work_plan_dues(text, text, jsonb, jsonb, jsonb, bigint);

-- A plan whose only content was its deadlines would break the old rule: it goes (its version row
-- stays, as for any emptied plan).
DELETE FROM collaboration.work_plan p
 WHERE p.question IS NULL AND p.purposes = '[]'::jsonb AND p.terms = '[]'::jsonb;
ALTER TABLE collaboration.work_plan DROP CONSTRAINT work_plan_check;
ALTER TABLE collaboration.work_plan
  ADD CONSTRAINT work_plan_check
  CHECK (question IS NOT NULL OR purposes <> '[]'::jsonb OR terms <> '[]'::jsonb);
ALTER TABLE collaboration.work_plan DROP CONSTRAINT work_plan_dues_check;
ALTER TABLE collaboration.work_plan DROP COLUMN dues;
DROP FUNCTION collaboration.is_plan_dues(jsonb);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
