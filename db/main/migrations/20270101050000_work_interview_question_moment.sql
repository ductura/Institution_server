-- migrate:up
-- EF-172, R-30 (razgovor o radu): a question of the interview preparation may
-- name the moment of the work's record it is about, as a saved revision of the
-- work. The questions with a moment are the teacher's list of moments for the
-- conversation, the question text is the note, and the student reads the same
-- list from the invitation on (D-249), so nothing else is stored and nothing
-- new decides who reads it.
--
-- The moment is checked as the revision of a teacher's comment is
-- (collaboration.comment_revision_visible, 20261214140000): it exists for the
-- work and the teacher may see it, so at most the newest standing submission
-- once there is one. Any other revision is one ZD422. It is set when the
-- question is asked and does not change; the work, its revisions and its
-- submission are only read.
--
--   work_interview_question.at_revision   null: the question names no moment
--   add_work_interview_question/4         as the three-argument one, with the
--                                         moment; that one stays for the web
--                                         process of the previous release
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.work_interview_question
  -- The column is new and empty, so there is nothing to check.
  ADD COLUMN at_revision bigint CHECK (at_revision BETWEEN 1 AND 9007199254740991);

-- As in 20261229100000, with the moment.
CREATE OR REPLACE FUNCTION institution.work_interview_question_json(q institution.work_interview_question, p_actor_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', q.id, 'paragraphRef', q.paragraph_ref, 'questionText', q.question_text,
    'createdAt', q.created_at, 'mine', q.author_id = p_actor_id)
    || CASE WHEN q.closed_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('closing', jsonb_build_object(
         'closedAt', q.closed_at, 'systemError', q.closed_system_error, 'reason', q.closed_reason)) END
    || CASE WHEN q.criterion_id IS NULL THEN '{}'::jsonb ELSE institution.work_interview_question_criterion(q) END
    || CASE WHEN q.at_revision IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('atRevision', q.at_revision) END
$$;

-- As in 20261229090000, with the moment.
CREATE FUNCTION institution.add_work_interview_question(
  p_document_id text, p_paragraph_ref text, p_question_text text, p_at_revision bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  v_id uuid;
  v_question institution.work_interview_question;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  IF c.role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT collaboration.is_comment_body(p_question_text)
     OR (p_paragraph_ref IS NOT NULL AND (char_length(p_paragraph_ref) NOT BETWEEN 1 AND 256
                                          OR p_paragraph_ref ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One answer for a revision that does not exist and one the teacher may not see.
  IF p_at_revision IS NOT NULL
     AND NOT collaboration.comment_revision_visible(p_document_id, c.institution_id, p_at_revision, c.role) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_id := institution.work_interview_ensure(p_document_id, c);
  IF (SELECT count(*) FROM institution.work_interview_question q WHERE q.interview_id = v_id) >= 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_interview_question (institution_id, interview_id, author_id, paragraph_ref, question_text, at_revision)
  VALUES (c.institution_id, v_id, c.actor_id, p_paragraph_ref, p_question_text, p_at_revision)
  RETURNING * INTO v_question;
  RETURN institution.work_interview_question_json(v_question, c.actor_id);
END
$$;

CREATE OR REPLACE FUNCTION institution.add_work_interview_question(p_document_id text, p_paragraph_ref text, p_question_text text)
RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT institution.add_work_interview_question(p_document_id, p_paragraph_ref, p_question_text, NULL)
$$;

REVOKE ALL ON FUNCTION institution.add_work_interview_question(text, text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_work_interview_question(text, text, text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.add_work_interview_question(
  p_document_id text, p_paragraph_ref text, p_question_text text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  v_id uuid;
  v_question institution.work_interview_question;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  IF c.role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT collaboration.is_comment_body(p_question_text)
     OR (p_paragraph_ref IS NOT NULL AND (char_length(p_paragraph_ref) NOT BETWEEN 1 AND 256
                                          OR p_paragraph_ref ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_id := institution.work_interview_ensure(p_document_id, c);
  IF (SELECT count(*) FROM institution.work_interview_question q WHERE q.interview_id = v_id) >= 50 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_interview_question (institution_id, interview_id, author_id, paragraph_ref, question_text)
  VALUES (c.institution_id, v_id, c.actor_id, p_paragraph_ref, p_question_text)
  RETURNING * INTO v_question;
  RETURN institution.work_interview_question_json(v_question, c.actor_id);
END
$$;
DROP FUNCTION institution.add_work_interview_question(text, text, text, bigint);
CREATE OR REPLACE FUNCTION institution.work_interview_question_json(q institution.work_interview_question, p_actor_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', q.id, 'paragraphRef', q.paragraph_ref, 'questionText', q.question_text,
    'createdAt', q.created_at, 'mine', q.author_id = p_actor_id)
    || CASE WHEN q.closed_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('closing', jsonb_build_object(
         'closedAt', q.closed_at, 'systemError', q.closed_system_error, 'reason', q.closed_reason)) END
    || CASE WHEN q.criterion_id IS NULL THEN '{}'::jsonb ELSE institution.work_interview_question_criterion(q) END
$$;
ALTER TABLE institution.work_interview_question DROP COLUMN at_revision;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
