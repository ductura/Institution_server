-- migrate:up
-- F4S-PREDAJA (F4S-04, F4S-05, F4S-10, F4S-11, F4S-12, F4S-14): the state of
-- a submission attempt is read the same way by every path that decides on it.
--
--   * evidence.request_live: a request is not live once a later attempt of the
--     same work exists, nor while the assignment requires a declaration that
--     the unrecorded request does not carry; the next click then opens the
--     next attempt with its declaration. declaration.require_pinned_submission
--     never records a request that a later attempt has replaced.
--   * declaration.save_statement reads only a live request again, as
--     20261201100100 made it.
--   * app.my_submission_reconstruction reads the live submission of the
--     latest attempt.
--   * app.withdraw_submission answers "returned" for a submission returned for
--     revision and "limit" once the student has withdrawn the work
--     app.submission_withdrawal_limit() times. Nothing is written for either.
--   * app.request_submission lets a click through while the revision date of
--     the latest returned submission lasts.
--   * A withdrawal or a return gives the bursts of the rhythm that carried the
--     date of that submission the date of the work's live submission, or none
--     until the next submission.
--
-- No table is added; every replacement must apply exactly as often as stated.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, evidence, declaration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- 1. The number of withdrawals of one work, a constant of the configuration.
CREATE FUNCTION app.submission_withdrawal_limit() RETURNS integer
LANGUAGE sql STABLE SET search_path = ''
AS $$ SELECT 5 $$;
REVOKE ALL ON FUNCTION app.submission_withdrawal_limit() FROM PUBLIC;

-- 2. The live request.
CREATE OR REPLACE FUNCTION evidence.request_live(p_request_id uuid, p_institution_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM evidence.submission s
     WHERE s.submission_request_id = p_request_id AND s.institution_id = p_institution_id
       AND (EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = s.id)
            OR EXISTS (SELECT 1 FROM evidence.submission_return r WHERE r.submission_id = s.id)))
  AND NOT EXISTS (
    SELECT 1 FROM evidence.submission_request q
      JOIN evidence.submission_request n
        ON n.assignment_id = q.assignment_id AND n.institution_id = q.institution_id
       AND n.principal_id = q.principal_id AND n.attempt > q.attempt
     WHERE q.id = p_request_id AND q.institution_id = p_institution_id)
  AND NOT EXISTS (
    SELECT 1 FROM evidence.submission_request q
     WHERE q.id = p_request_id AND q.institution_id = p_institution_id
       AND q.declaration_version_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM evidence.submission s
                        WHERE s.submission_request_id = q.id AND s.institution_id = q.institution_id)
       AND app.assignment_declaration_required(q.assignment_id))
$$;
REVOKE ALL ON FUNCTION evidence.request_live(uuid, uuid) FROM PUBLIC;

-- 3. A request replaced by a later attempt is never recorded.
CREATE OR REPLACE FUNCTION declaration.require_pinned_submission() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- app.record_submission runs as the evidence owner. Any other caller
  -- reaches its ordinary RLS check without invoking a private helper.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  -- The retry of a recorded submission still finds its row.
  IF EXISTS (SELECT 1 FROM evidence.submission s
              WHERE s.submission_request_id = NEW.submission_request_id
                AND s.institution_id = NEW.institution_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.submission_request q
               JOIN evidence.submission_request n
                 ON n.assignment_id = q.assignment_id AND n.institution_id = q.institution_id
                AND n.principal_id = q.principal_id AND n.attempt > q.attempt
              WHERE q.id = NEW.submission_request_id AND q.institution_id = NEW.institution_id) THEN
    RAISE EXCEPTION 'declaration_required' USING ERRCODE = 'ZD428';
  END IF;
  IF app.assignment_declaration_required(NEW.assignment_id)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_request q
                      WHERE q.id = NEW.submission_request_id AND q.institution_id = NEW.institution_id
                        AND q.declaration_version_id IS NOT NULL) THEN
    RAISE EXCEPTION 'declaration_required' USING ERRCODE = 'ZD428';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION declaration.require_pinned_submission() FROM PUBLIC;

-- 4. The student's own verdict: the live submission of the latest attempt.
CREATE OR REPLACE FUNCTION app.my_submission_reconstruction(p_assignment_id uuid)
RETURNS TABLE (outcome text, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_state text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_assignment_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  SELECT COALESCE(r.status, 'pending') INTO v_state
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    LEFT JOIN evidence.submission_reconstruction r ON r.submission_id = s.id
   WHERE s.assignment_id = p_assignment_id AND s.institution_id = v_actor.institution_id
     AND s.principal_id = v_actor.user_id AND NOT evidence.submission_withdrawn(s.id)
   ORDER BY q.attempt DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_state;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_reconstruction(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_reconstruction(uuid) TO ductus_app;

-- 5. Larger functions change in one place each; their bodies are not repeated.
DO $$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.withdraw_submission(uuid,text,text)',
     E'  IF evidence.submission_withdrawn(v_submission.id) THEN\n    RETURN QUERY SELECT ''existing''::text, w.id,',
     E'  IF EXISTS (SELECT 1 FROM evidence.submission_return r WHERE r.submission_id = v_submission.id)\n'
     '     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = v_submission.id) THEN\n'
     '    RETURN QUERY SELECT ''returned''::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;\n'
     '  END IF;\n'
     '  IF evidence.submission_withdrawn(v_submission.id) THEN\n    RETURN QUERY SELECT ''existing''::text, w.id,', 1),
    ('app.withdraw_submission(uuid,text,text)',
     E'  SELECT r.* INTO v_receipt\n    FROM evidence.submission_receipt r',
     E'  IF (SELECT count(*) FROM evidence.submission_withdrawal w\n'
     '       WHERE w.assignment_id = p_assignment_id AND w.institution_id = v_actor.institution_id\n'
     '         AND w.principal_id = v_actor.user_id) >= app.submission_withdrawal_limit() THEN\n'
     '    RETURN QUERY SELECT ''limit''::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;\n'
     '  END IF;\n'
     '  SELECT r.* INTO v_receipt\n    FROM evidence.submission_receipt r', 1),
    ('app.request_submission(text,bigint)',
     E'''-infinity''::timestamptz) THEN',
     E'''-infinity''::timestamptz)\n'
     '       AND v_now > coalesce((SELECT r.revision_due_at FROM evidence.submission x\n'
     '                               JOIN evidence.submission_return r ON r.submission_id = x.id\n'
     '                              WHERE x.submission_request_id = v_existing.id\n'
     '                                AND x.institution_id = v_existing.institution_id),\n'
     '                            ''-infinity''::timestamptz) THEN', 1),
    ('declaration.save_statement(uuid,jsonb,text)',
     'FROM evidence.submission_request q WHERE (q.institution_id',
     'FROM evidence.submission_request q WHERE evidence.request_live(q.id, q.institution_id) AND (q.institution_id', 1)
  ) AS t (fn, old, new, times)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> v.times THEN
      RAISE EXCEPTION 'F4S-PREDAJA: % does not contain the expected text', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$$;
-- CREATE OR REPLACE keeps the grants; restated so none is executable by PUBLIC.
REVOKE ALL ON FUNCTION app.withdraw_submission(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION declaration.save_statement(uuid, jsonb, text) FROM PUBLIC;

-- 6. A withdrawal or a return: the bursts that carried the date of that
-- submission (and are not yet due) take the date of the live submission, or
-- none until the next one. Runs as the inserting role (app.withdraw_submission
-- and app.return_work_for_revision belong to the evidence role).
CREATE FUNCTION evidence.input_rhythm_due_on_uncount() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_old timestamptz;
BEGIN
  SELECT s.requested_at + make_interval(days => app.input_rhythm_retention_days()) INTO v_old
    FROM evidence.submission s WHERE s.id = NEW.submission_id;
  PERFORM evidence.input_rhythm_lock(NEW.institution_id, NEW.assignment_id, NEW.principal_id);
  UPDATE evidence.input_rhythm r
     SET delete_after = evidence.input_rhythm_due(NEW.institution_id, NEW.assignment_id, NEW.principal_id)
   WHERE r.institution_id = NEW.institution_id AND r.assignment_id = NEW.assignment_id
     AND r.student_id = NEW.principal_id AND r.delete_after = v_old AND r.delete_after > now();
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION evidence.input_rhythm_due_on_uncount() FROM PUBLIC;
CREATE TRIGGER evidence_submission_withdrawal_sets_rhythm_due AFTER INSERT ON evidence.submission_withdrawal
  FOR EACH ROW EXECUTE FUNCTION evidence.input_rhythm_due_on_uncount();
CREATE TRIGGER evidence_submission_return_sets_rhythm_due AFTER INSERT ON evidence.submission_return
  FOR EACH ROW EXECUTE FUNCTION evidence.input_rhythm_due_on_uncount();

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, evidence, declaration FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, evidence, declaration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

DROP TRIGGER evidence_submission_return_sets_rhythm_due ON evidence.submission_return;
DROP TRIGGER evidence_submission_withdrawal_sets_rhythm_due ON evidence.submission_withdrawal;
DROP FUNCTION evidence.input_rhythm_due_on_uncount();

DO $$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.withdraw_submission(uuid,text,text)',
     E'  IF EXISTS (SELECT 1 FROM evidence.submission_return r WHERE r.submission_id = v_submission.id)\n'
     '     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = v_submission.id) THEN\n'
     '    RETURN QUERY SELECT ''returned''::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;\n'
     '  END IF;\n'
     '  IF evidence.submission_withdrawn(v_submission.id) THEN\n    RETURN QUERY SELECT ''existing''::text, w.id,',
     E'  IF evidence.submission_withdrawn(v_submission.id) THEN\n    RETURN QUERY SELECT ''existing''::text, w.id,', 1),
    ('app.withdraw_submission(uuid,text,text)',
     E'  IF (SELECT count(*) FROM evidence.submission_withdrawal w\n'
     '       WHERE w.assignment_id = p_assignment_id AND w.institution_id = v_actor.institution_id\n'
     '         AND w.principal_id = v_actor.user_id) >= app.submission_withdrawal_limit() THEN\n'
     '    RETURN QUERY SELECT ''limit''::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;\n'
     '  END IF;\n'
     '  SELECT r.* INTO v_receipt\n    FROM evidence.submission_receipt r',
     E'  SELECT r.* INTO v_receipt\n    FROM evidence.submission_receipt r', 1),
    ('app.request_submission(text,bigint)',
     E'''-infinity''::timestamptz)\n'
     '       AND v_now > coalesce((SELECT r.revision_due_at FROM evidence.submission x\n'
     '                               JOIN evidence.submission_return r ON r.submission_id = x.id\n'
     '                              WHERE x.submission_request_id = v_existing.id\n'
     '                                AND x.institution_id = v_existing.institution_id),\n'
     '                            ''-infinity''::timestamptz) THEN',
     E'''-infinity''::timestamptz) THEN', 1),
    ('declaration.save_statement(uuid,jsonb,text)',
     'FROM evidence.submission_request q WHERE evidence.request_live(q.id, q.institution_id) AND (q.institution_id',
     'FROM evidence.submission_request q WHERE (q.institution_id', 1)
  ) AS t (fn, old, new, times)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> v.times THEN
      RAISE EXCEPTION 'F4S-PREDAJA: % does not contain the expected text', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app.withdraw_submission(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION declaration.save_statement(uuid, jsonb, text) FROM PUBLIC;
DROP FUNCTION app.submission_withdrawal_limit();

CREATE OR REPLACE FUNCTION app.my_submission_reconstruction(p_assignment_id uuid)
RETURNS TABLE (outcome text, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_state text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_assignment_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  SELECT COALESCE(r.status, 'pending') INTO v_state
    FROM evidence.submission s
    LEFT JOIN evidence.submission_reconstruction r ON r.submission_id = s.id
   WHERE s.assignment_id = p_assignment_id AND s.institution_id = v_actor.institution_id
     AND s.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_state;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_reconstruction(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_reconstruction(uuid) TO ductus_app;

CREATE OR REPLACE FUNCTION declaration.require_pinned_submission() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- app.record_submission runs as the evidence owner. Any other caller
  -- reaches its ordinary RLS check without invoking a private helper.
  IF current_user <> 'ductus_evidence' THEN RETURN NEW; END IF;
  IF app.assignment_declaration_required(NEW.assignment_id)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_request q
                      WHERE q.id = NEW.submission_request_id AND q.institution_id = NEW.institution_id
                        AND q.declaration_version_id IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission s
                      WHERE s.submission_request_id = NEW.submission_request_id
                        AND s.institution_id = NEW.institution_id) THEN
    RAISE EXCEPTION 'declaration_required' USING ERRCODE = 'ZD428';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION declaration.require_pinned_submission() FROM PUBLIC;

CREATE OR REPLACE FUNCTION evidence.request_live(p_request_id uuid, p_institution_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM evidence.submission s
     WHERE s.submission_request_id = p_request_id AND s.institution_id = p_institution_id
       AND (EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = s.id)
            OR EXISTS (SELECT 1 FROM evidence.submission_return r WHERE r.submission_id = s.id)))
$$;
REVOKE ALL ON FUNCTION evidence.request_live(uuid, uuid) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, evidence, declaration FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
