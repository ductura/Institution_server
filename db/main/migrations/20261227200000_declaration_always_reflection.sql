-- migrate:up
-- AI-IZJAVA-UVIJEK-SRV (Daniel 18. 12. 2026 "Može da", analysis of similar
-- applications, point 2; replaces OD-6 of 23. 11.): the declaration about the
-- use of AI is required with every submission, also when no AI was used
-- (ai.use = not_used, which declaration-v1 already carries), and the student
-- may add a short reflection in free text (models: AIAS, La Trobe). Expand
-- only; declaration-v1 payloads, their hashes and the receipt stay byte-equal.
--
-- 1. Required wherever the institution publishes a declaration form. PRODUCT
--    section 5 rule 11 lets a submission require only the confirmation of a
--    declaration the faculty prescribes, so an institution without a
--    published form (config/faculties/<slug>/declaration) is not blocked:
--    without a form no declaration can be confirmed. The forms are files the
--    web process reads, so the web process, before it reads or saves a
--    declaration and before the submission gate, tells the database that the
--    caller's institution has a form; app.require_declaration_for_form then
--    sets institution.assignment.declaration_required to true for that
--    assignment. It never sets false. The gate, the triggers and
--    view_statement read the switch as before (unchanged), so the triggers
--    stay the guarantee. declaration.submission_gate_for_form is the gate with
--    that step first. Turning the switch off for an institution with a form
--    is refused by the web process (422 invalid_input), and the
--    next read or submission sets it again. The default stays false (OD-6
--    stays for institutions without a form). The step writes no
--    audit.declaration_required_event row, since that table names a teacher
--    as the actor of a change; this migration records the rule.
--
-- 2. Reflection. declaration.reflection holds the student's optional
--    reflection, up to 2000 code points, bound to one statement row exactly
--    as the mismatch explanation (20261220570000): not part of the hashed
--    payload, stale or bound exactly when that version is, never changed once
--    the version is confirmed. It never blocks a submission.
--
--   declaration.save_statement_reflected()  save_statement_explained and the
--                   reflection in one transaction; nothing is written when
--                   any of them is refused.
--   declaration.view_statement()  also reflection.
--   declaration.bound_reflection_of(), app.teacher_declaration_reflection()
--                   the teacher or mentor of the student's work reads the
--                   reflection bound to the live submission, with the same
--                   relation check and access-log row as
--                   app.teacher_declaration_answer (C-23).
--
-- Nobody writes another person's reflection: the only writer is the owner's
-- save_statement_reflected, under the student's own session. Errors carry no
-- input: ZD401 no session, ZD403 no relation or a confirmed version's
-- reflection, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA declaration TO ductus_evidence;

SET LOCAL ROLE ductus_identity;

-- 1. Required wherever the institution publishes a form. For the student or
-- the teacher of the assignment (institution.work_relation, C-23) the switch
-- becomes true and the answer is true; for anyone else nothing is written and
-- the answer is false, so a read that calls it first answers its own refusal.
-- True already writes nothing.
CREATE FUNCTION app.require_declaration_for_form(p_assignment_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_current boolean;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR coalesce(institution.work_relation(v_user, p_assignment_id), '') NOT IN ('student', 'teacher') THEN
    RETURN false;
  END IF;
  SELECT a.declaration_required INTO v_current FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT v_current THEN
    UPDATE institution.assignment a SET declaration_required = true
     WHERE a.id = p_assignment_id AND a.institution_id = v_institution;
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.require_declaration_for_form(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.require_declaration_for_form(uuid) TO ductus_app, ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- declaration.submission_gate with the step of section 1 first when the web
-- process says the caller's institution has a form. The assignment is the
-- one of the document the caller submits: their own, or the shared document of
-- their current team, which any member submits in the name of its holder
-- (20261224040000). Any other document takes no step and the gate answers as
-- before.
CREATE FUNCTION declaration.submission_gate_for_form(p_document_id text, p_revision bigint, p_form boolean)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor record;
  v_principal uuid;
  v_assignment uuid;
BEGIN
  IF p_form THEN
    SELECT * INTO v_actor FROM app.current_actor();
    v_principal := app.team_submission_principal_of_document(p_document_id, v_actor.user_id);
    SELECT pr.assignment_id INTO v_assignment
      FROM evidence.document d
      JOIN evidence.project pr ON pr.id = d.project_id AND pr.institution_id = d.institution_id
     WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_principal AND pr.principal_id = v_principal
       AND app.team_submission_acts_for(pr.assignment_id, d.principal_id, v_actor.user_id);
    IF v_assignment IS NOT NULL THEN
      PERFORM app.require_declaration_for_form(v_assignment);
    END IF;
  END IF;
  RETURN declaration.submission_gate(p_document_id, p_revision);
END $$;
REVOKE ALL ON FUNCTION declaration.submission_gate_for_form(text, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION declaration.submission_gate_for_form(text, bigint, boolean) TO ductus_app;

-- 2. Reflection.
CREATE TABLE declaration.reflection (
  statement_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  reflection_text text NOT NULL CHECK (declaration.valid_text(reflection_text, 2000, true)),
  FOREIGN KEY (statement_id, institution_id) REFERENCES declaration.statement (id, institution_id)
);
ALTER TABLE declaration.reflection ENABLE ROW LEVEL SECURITY;
ALTER TABLE declaration.reflection FORCE ROW LEVEL SECURITY;
CREATE POLICY reflection_owner ON declaration.reflection
  TO ductus_evidence USING (true) WITH CHECK (true);

-- No update; a delete only when its statement row is not a confirmed version.
CREATE TRIGGER reflection_immutable BEFORE UPDATE OR DELETE ON declaration.reflection
  FOR EACH ROW EXECUTE FUNCTION declaration.reject_answer_change();
CREATE TRIGGER reflection_no_truncate BEFORE TRUNCATE ON declaration.reflection
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change();

-- save_statement replaces the draft row by deleting it; its reflection goes
-- first. A confirmed row is never deleted (statement_immutable).
CREATE FUNCTION declaration.delete_draft_reflection() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  DELETE FROM declaration.reflection r
   WHERE r.statement_id = OLD.id AND r.institution_id = OLD.institution_id;
  RETURN OLD;
END $$;
CREATE TRIGGER statement_draft_reflection BEFORE DELETE ON declaration.statement
  FOR EACH ROW WHEN (OLD.draft IS NOT NULL) EXECUTE FUNCTION declaration.delete_draft_reflection();
REVOKE ALL ON FUNCTION declaration.delete_draft_reflection() FROM PUBLIC;

-- save_statement_explained and the reflection in one call. p_reflection is
-- null (no reflection) or a text of 1 to 2000 code points (as
-- declaration.valid_text, multiline). Every refusal of
-- save_statement_explained is returned unchanged; an invalid reflection is
-- invalid_input and nothing of the save stays.
CREATE FUNCTION declaration.save_statement_reflected(p_assignment uuid, p_body jsonb, p_form_file text,
  p_answer jsonb, p_explanation text, p_reflection text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor record;
  v_result jsonb;
  v_statement declaration.statement%ROWTYPE;
BEGIN
  BEGIN
    v_result := declaration.save_statement_explained(p_assignment, p_body, p_form_file, p_answer, p_explanation);
    IF v_result->>'status' = 'ok' AND p_reflection IS NOT NULL THEN
      -- Checked after the save, so a refusal of its own is answered first.
      IF NOT declaration.valid_text(p_reflection, 2000, true) THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
      SELECT * INTO v_actor FROM app.current_actor();
      SELECT * INTO v_statement FROM declaration.statement s
       WHERE (s.institution_id, s.assignment_id, s.principal_id) = (v_actor.institution_id, p_assignment, v_actor.user_id)
       ORDER BY s.version DESC LIMIT 1;
      INSERT INTO declaration.reflection (statement_id, institution_id, reflection_text)
      VALUES (v_statement.id, v_statement.institution_id, p_reflection);
      v_result := jsonb_set(v_result, '{statement,reflection}', to_jsonb(p_reflection));
    END IF;
  EXCEPTION WHEN SQLSTATE 'ZD422' THEN
    -- The subtransaction is rolled back: neither the statement row, the
    -- answer nor the explanation is written.
    RETURN '{"status":"invalid_input"}';
  END;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION declaration.save_statement_reflected(uuid, jsonb, text, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION declaration.save_statement_reflected(uuid, jsonb, text, jsonb, text, text) TO ductus_app;

-- As 20261220570000, with reflection: the reflection of the row the state is
-- about, so it is draft, confirmed, stale or bound exactly as the
-- declaration is.
CREATE OR REPLACE FUNCTION declaration.view_statement(p_institution uuid, p_assignment uuid, p_student uuid,
  p_revision bigint, p_assignment_version integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_request evidence.submission_request%ROWTYPE;
  v_saved declaration.statement%ROWTYPE;
  v_uploads jsonb;
  v_state text;
BEGIN
  SELECT * INTO v_request FROM evidence.submission_request q
    WHERE (q.institution_id, q.assignment_id, q.principal_id) = (p_institution, p_assignment, p_student)
      AND evidence.request_live(q.id, q.institution_id);
  SELECT * INTO v_saved FROM declaration.statement s
    WHERE (s.institution_id, s.assignment_id, s.principal_id) = (p_institution, p_assignment, p_student)
      AND (v_request.id IS NULL OR s.id = v_request.declaration_version_id)
    ORDER BY s.version DESC LIMIT 1;
  v_state := CASE WHEN v_saved.id IS NULL THEN 'none'
    WHEN v_request.id IS NOT NULL THEN 'bound'
    WHEN v_saved.draft IS NOT NULL THEN 'draft'
    WHEN declaration.is_fresh(v_saved, v_saved.document_id, p_revision, p_assignment_version) THEN 'confirmed'
    ELSE 'stale' END;
  SELECT coalesce(jsonb_agg(declaration.attachment_ref(a) ORDER BY a.id), '[]'::jsonb) INTO v_uploads
    FROM declaration.external_attachment a
    WHERE (a.institution_id, a.assignment_id, a.principal_id) = (p_institution, p_assignment, p_student);
  RETURN jsonb_build_object('status', 'ok', 'statement', jsonb_build_object(
    'state', v_state, 'submitted', v_request.id IS NOT NULL, 'currentRevision', p_revision,
    'version', coalesce(v_saved.version, 0), 'formText', v_saved.form_text, 'draft', v_saved.draft,
    'payload', v_saved.payload_jcs::jsonb, 'declarationSha256', v_saved.content_sha256, 'uploads', v_uploads,
    'declarationRequired', app.assignment_declaration_required(p_assignment),
    'teacherQuestion', app.assignment_declaration_question(p_assignment),
    'questionAnswer', (SELECT declaration.answer_ref(a) FROM declaration.question_answer a
                        WHERE a.statement_id = v_saved.id AND a.institution_id = p_institution),
    'mismatchExplanation', (SELECT e.explanation_text FROM declaration.mismatch_explanation e
                             WHERE e.statement_id = v_saved.id AND e.institution_id = p_institution),
    'reflection', (SELECT r.reflection_text FROM declaration.reflection r
                    WHERE r.statement_id = v_saved.id AND r.institution_id = p_institution)));
END $$;
REVOKE ALL ON FUNCTION declaration.view_statement(uuid, uuid, uuid, bigint, integer) FROM PUBLIC;

-- The reflection bound to the live (not withdrawn) submission of a student,
-- as declaration.bound_answer_of; reflection is null when that version has
-- none. The evidence owner's helper, executable by the identity role only.
CREATE FUNCTION declaration.bound_reflection_of(p_institution_id uuid, p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE(document_id text, reflection text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.document_id, f.reflection_text
    FROM evidence.submission x
    JOIN evidence.submission_request r
      ON r.id = x.submission_request_id AND r.institution_id = x.institution_id
    JOIN declaration.statement s
      ON s.id = r.declaration_version_id AND s.institution_id = r.institution_id
    LEFT JOIN declaration.reflection f
      ON f.statement_id = s.id AND f.institution_id = s.institution_id
   WHERE x.institution_id = p_institution_id AND x.assignment_id = p_assignment_id
     AND x.principal_id = p_student_id AND NOT evidence.submission_withdrawn(x.id)
     AND s.content_sha256 = r.declaration_sha256
$$;
REVOKE ALL ON FUNCTION declaration.bound_reflection_of(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION declaration.bound_reflection_of(uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- The teacher of the course or the mentor of the student's work reads the
-- reflection bound to the live submission (null without one or without a
-- reflection), with the relation check of app.teacher_declaration_answer.
-- Reading a bound reflection is written to the access log with the surface
-- 'declaration' (one row per five minutes, as the declaration read). Anyone
-- else is refused (ZD403) and nothing is written.
CREATE FUNCTION app.teacher_declaration_reflection(p_assignment_id uuid, p_student_id uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_row record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL OR p_student_id IS NULL
     OR coalesce(audit.reader_role(v_institution, p_assignment_id, p_student_id), '') NOT IN ('teacher', 'mentor')
     OR NOT EXISTS (
       SELECT 1 FROM institution.assignment s
        WHERE s.id = p_assignment_id AND s.institution_id = v_institution
          AND (EXISTS (SELECT 1 FROM institution.course_member m
                        WHERE m.course_id = s.course_id AND m.institution_id = s.institution_id
                          AND m.user_id = p_student_id AND m.role = 'student')
               OR EXISTS (SELECT 1 FROM institution.mentorship ms
                           WHERE ms.id = s.mentorship_id AND ms.institution_id = s.institution_id
                             AND ms.student_id = p_student_id))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT b.document_id, b.reflection INTO v_row
    FROM declaration.bound_reflection_of(v_institution, p_assignment_id, p_student_id) b;
  IF v_row.document_id IS NOT NULL THEN
    PERFORM audit.record_work_opening(v_institution, v_row.document_id, p_assignment_id, p_student_id,
                                      'declaration');
  END IF;
  RETURN v_row.reflection;
END
$$;
REVOKE ALL ON FUNCTION app.teacher_declaration_reflection(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_declaration_reflection(uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA declaration FROM ductus_evidence;

-- migrate:down
-- Local only. The assignments set to true stay true.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
GRANT CREATE ON SCHEMA declaration TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.teacher_declaration_reflection(uuid, uuid);
DROP FUNCTION app.require_declaration_for_form(uuid);
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION declaration.view_statement(p_institution uuid, p_assignment uuid, p_student uuid,
  p_revision bigint, p_assignment_version integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_request evidence.submission_request%ROWTYPE;
  v_saved declaration.statement%ROWTYPE;
  v_uploads jsonb;
  v_state text;
BEGIN
  SELECT * INTO v_request FROM evidence.submission_request q
    WHERE (q.institution_id, q.assignment_id, q.principal_id) = (p_institution, p_assignment, p_student)
      AND evidence.request_live(q.id, q.institution_id);
  SELECT * INTO v_saved FROM declaration.statement s
    WHERE (s.institution_id, s.assignment_id, s.principal_id) = (p_institution, p_assignment, p_student)
      AND (v_request.id IS NULL OR s.id = v_request.declaration_version_id)
    ORDER BY s.version DESC LIMIT 1;
  v_state := CASE WHEN v_saved.id IS NULL THEN 'none'
    WHEN v_request.id IS NOT NULL THEN 'bound'
    WHEN v_saved.draft IS NOT NULL THEN 'draft'
    WHEN declaration.is_fresh(v_saved, v_saved.document_id, p_revision, p_assignment_version) THEN 'confirmed'
    ELSE 'stale' END;
  SELECT coalesce(jsonb_agg(declaration.attachment_ref(a) ORDER BY a.id), '[]'::jsonb) INTO v_uploads
    FROM declaration.external_attachment a
    WHERE (a.institution_id, a.assignment_id, a.principal_id) = (p_institution, p_assignment, p_student);
  RETURN jsonb_build_object('status', 'ok', 'statement', jsonb_build_object(
    'state', v_state, 'submitted', v_request.id IS NOT NULL, 'currentRevision', p_revision,
    'version', coalesce(v_saved.version, 0), 'formText', v_saved.form_text, 'draft', v_saved.draft,
    'payload', v_saved.payload_jcs::jsonb, 'declarationSha256', v_saved.content_sha256, 'uploads', v_uploads,
    'declarationRequired', app.assignment_declaration_required(p_assignment),
    'teacherQuestion', app.assignment_declaration_question(p_assignment),
    'questionAnswer', (SELECT declaration.answer_ref(a) FROM declaration.question_answer a
                        WHERE a.statement_id = v_saved.id AND a.institution_id = p_institution),
    'mismatchExplanation', (SELECT e.explanation_text FROM declaration.mismatch_explanation e
                             WHERE e.statement_id = v_saved.id AND e.institution_id = p_institution)));
END $$;
DROP FUNCTION declaration.submission_gate_for_form(text, bigint, boolean);
DROP FUNCTION declaration.bound_reflection_of(uuid, uuid, uuid);
DROP FUNCTION declaration.save_statement_reflected(uuid, jsonb, text, jsonb, text, text);
DROP TRIGGER statement_draft_reflection ON declaration.statement;
DROP TABLE declaration.reflection;
DROP FUNCTION declaration.delete_draft_reflection();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
REVOKE CREATE ON SCHEMA declaration FROM ductus_evidence;
