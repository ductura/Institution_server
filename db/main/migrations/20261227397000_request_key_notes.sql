-- migrate:up
-- The shared request key (20261227290000) on three entries nobody can delete, where a request sent
-- twice leaves two for good: a teacher's question for the defence, a mentor's note and a student's
-- explanation for the conversation about a work. As in 20261227390000, each function wraps the one
-- without the key, which stays as it is:
--   the caller's relation, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The relation of create_defence_question: a teacher of the work.
CREATE FUNCTION collaboration.require_defence_question_author(p_document_id text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
     IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.create_defence_question_with_key(
  p_document_id text, p_request_key uuid, p_body text, p_anchor jsonb
) RETURNS TABLE (question_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'teacher.defence-questions.post';
  v_key record;
  v_new record;
BEGIN
  PERFORM collaboration.require_defence_question_author(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'body', p_body, 'anchor', p_anchor));
  IF v_key.replayed THEN
    -- A relation that ended while this waited must not learn from the key.
    PERFORM collaboration.require_defence_question_author(p_document_id);
    RETURN QUERY SELECT q.id, q.created_at FROM collaboration.teacher_defence_question q
      WHERE q.id = v_key.outcome_id AND q.document_id = p_document_id;
    RETURN;
  END IF;
  SELECT * INTO v_new FROM collaboration.create_defence_question(p_document_id, p_body, p_anchor);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.question_id);
  RETURN QUERY SELECT v_new.question_id, v_new.created_at;
END
$$;

CREATE FUNCTION institution.create_mentor_note_with_key(
  p_mentorship_id uuid, p_request_key uuid, p_body text
) RETURNS TABLE (id uuid, body text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'mentorship.notes.post';
  v_key record;
  v_new record;
BEGIN
  PERFORM institution.require_actor();
  IF institution.actor_mentorship_role(p_mentorship_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'mentorship', p_mentorship_id, 'body', p_body));
  IF v_key.replayed THEN
    IF institution.actor_mentorship_role(p_mentorship_id) IS DISTINCT FROM 'teacher' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY SELECT n.id, n.body, n.created_at FROM institution.mentor_note n
      WHERE n.id = v_key.outcome_id AND n.mentorship_id = p_mentorship_id;
    RETURN;
  END IF;
  SELECT * INTO v_new FROM institution.create_mentor_note(p_mentorship_id, p_body);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.id);
  RETURN QUERY SELECT v_new.id, v_new.body, v_new.created_at;
END
$$;

CREATE FUNCTION institution.add_work_interview_explanation_with_key(
  p_document_id text, p_request_key uuid, p_question_id uuid, p_text text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.interview-explanations.post';
  v_context record;
  v_key record;
  v_result jsonb;
BEGIN
  SELECT * INTO v_context FROM institution.work_interview_context(p_document_id);
  IF v_context.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'document', p_document_id, 'question', p_question_id, 'text', p_text));
  IF v_key.replayed THEN
    SELECT * INTO v_context FROM institution.work_interview_context(p_document_id);
    IF v_context.role IS DISTINCT FROM 'student' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    -- As it is stored now: a question the teacher removed since then leaves a general explanation.
    SELECT pg_catalog.jsonb_build_object('id', e.id, 'questionId', e.question_id,
             'text', e.explanation_text, 'createdAt', e.created_at)
      INTO v_result
      FROM institution.work_interview_explanation e
     WHERE e.id = v_key.outcome_id AND e.interview_id = v_context.interview_id;
    RETURN v_result;
  END IF;
  v_result := institution.add_work_interview_explanation(p_document_id, p_question_id, p_text);
  PERFORM institution.record_request_key(c_action, p_request_key, (v_result ->> 'id')::uuid);
  RETURN v_result;
END
$$;

REVOKE ALL ON FUNCTION collaboration.require_defence_question_author(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_defence_question_with_key(text, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.create_mentor_note_with_key(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.add_work_interview_explanation_with_key(text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.create_defence_question_with_key(text, uuid, text, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.create_mentor_note_with_key(uuid, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.add_work_interview_explanation_with_key(text, uuid, uuid, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.add_work_interview_explanation_with_key(text, uuid, uuid, text);
DROP FUNCTION institution.create_mentor_note_with_key(uuid, uuid, text);
DROP FUNCTION collaboration.create_defence_question_with_key(text, uuid, text, jsonb);
DROP FUNCTION collaboration.require_defence_question_author(text);
RESET ROLE;
