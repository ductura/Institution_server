-- migrate:up
-- OC-55 (razgovor o radu): a teacher of the work closes one question of the
-- interview preparation with a reason. The first step of closing is the check
-- whether the cause is a system error, so the answer to it is a required input
-- with no default and is kept with the reason.
--
-- A question is closed after the invitation, once, and is not opened again; it
-- may be closed before or after the interview is held. The student who owns the
-- work reads the closing as the teacher side does (PRODUCT §5, D-249) and may
-- still explain. A closed question is not removed: its closing is part of what
-- the student was told. Closing says nothing about the work: there is no
-- outcome, grade or sanction in it.
--
-- Errors as in the rest of the preparation: ZD401 no session, ZD403 no
-- relation, wrong role or a question the caller does not read, ZD422 no answer
-- to the check or no reason, ZD409 before the invitation or already closed.
-- Removing a closed question is ZD403.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.work_interview_question
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_by uuid,
  ADD COLUMN closed_system_error boolean,
  ADD COLUMN closed_reason text CHECK (closed_reason IS NULL OR collaboration.is_comment_body(closed_reason)),
  -- The columns are new and empty, so there is nothing to check.
  -- squawk-ignore constraint-missing-not-valid, adding-foreign-key-constraint
  ADD CONSTRAINT work_interview_question_closed_by_fkey
    FOREIGN KEY (closed_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  -- the whole closing or none of it
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_interview_question_closing_check
    CHECK (num_nulls(closed_at, closed_by, closed_system_error, closed_reason) IN (0, 4));

-- The list of kinds only grows, so no row and no client loses anything; the check scans the
-- few rows of a preparation once.
-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.work_interview_event DROP CONSTRAINT work_interview_event_kind_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE audit.work_interview_event ADD CONSTRAINT work_interview_event_kind_check
  CHECK (kind IN ('invited', 'scheduled', 'held', 'note_attached', 'question_closed'));

-- One question as the caller reads it; whether they may read it is decided before.
-- An open question carries no closing at all.
CREATE FUNCTION institution.work_interview_question_json(q institution.work_interview_question, p_actor_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', q.id, 'paragraphRef', q.paragraph_ref, 'questionText', q.question_text,
    'createdAt', q.created_at, 'mine', q.author_id = p_actor_id)
    || CASE WHEN q.closed_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('closing', jsonb_build_object(
         'closedAt', q.closed_at, 'systemError', q.closed_system_error, 'reason', q.closed_reason)) END
$$;

-- As in 20261212110000, with the questions through the function above.
CREATE OR REPLACE FUNCTION institution.work_interview_read(
  p_document_id text, p_actor_id uuid, p_role text, p_interview_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'invitedAt', i.invited_at,
    'questions', coalesce((
      SELECT jsonb_agg(institution.work_interview_question_json(q, p_actor_id) ORDER BY q.created_at, q.id)
        FROM institution.work_interview_question q
       WHERE q.interview_id = i.id
         AND (i.invited_at IS NOT NULL
              OR (q.author_id = p_actor_id
                  AND q.created_at > statement_timestamp() - make_interval(days => institution.work_interview_draft_days())))
    ), '[]'::jsonb),
    'explanations', CASE WHEN i.invited_at IS NULL THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', e.id, 'questionId', e.question_id, 'text', e.explanation_text, 'createdAt', e.created_at)
             ORDER BY e.created_at, e.id)
        FROM institution.work_interview_explanation e WHERE e.interview_id = i.id
    ), '[]'::jsonb) END,
    'appointment', CASE
      WHEN i.consultation_slot_id IS NOT NULL THEN (
        SELECT jsonb_build_object('consultationSlotId', s.id, 'startsAt', s.starts_at)
          FROM institution.consultation_slot s WHERE s.id = i.consultation_slot_id AND s.institution_id = i.institution_id)
      WHEN i.at IS NOT NULL THEN jsonb_build_object('place', i.place, 'at', i.at)
    END,
    'heldOn', i.held_on)
  FROM institution.work_interview i
  WHERE i.id = p_interview_id
$$;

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

-- A question of the work the teacher may change, locked: before the invitation
-- only its author's own, after it any. An unknown one reads as forbidden.
CREATE FUNCTION institution.work_interview_question_for_change(c record, p_question_id uuid)
RETURNS institution.work_interview_question
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  v_question institution.work_interview_question;
BEGIN
  IF c.role IS DISTINCT FROM 'teacher' OR c.interview_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT q.* INTO v_question FROM institution.work_interview_question q
   WHERE q.id = p_question_id AND q.interview_id = c.interview_id
     AND (c.invited OR q.author_id = c.actor_id)
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_question;
END
$$;

-- As in 20261212110000, and a closed question stays: nobody may remove it.
CREATE OR REPLACE FUNCTION institution.remove_work_interview_question(p_document_id text, p_question_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  v_question institution.work_interview_question;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  v_question := institution.work_interview_question_for_change(c, p_question_id);
  IF v_question.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- An explanation about a removed question stays, as a general one.
  UPDATE institution.work_interview_explanation e SET question_id = NULL
   WHERE e.question_id = p_question_id AND e.interview_id = c.interview_id;
  DELETE FROM institution.work_interview_question q WHERE q.id = p_question_id;
END
$$;

CREATE FUNCTION institution.close_work_interview_question(
  p_document_id text, p_question_id uuid, p_system_error boolean, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  v_question institution.work_interview_question;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  v_question := institution.work_interview_question_for_change(c, p_question_id);
  IF p_system_error IS NULL OR NOT coalesce(collaboration.is_comment_body(p_reason), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF NOT c.invited OR v_question.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.work_interview_question q
     SET closed_at = statement_timestamp(), closed_by = c.actor_id,
         closed_system_error = p_system_error, closed_reason = p_reason
   WHERE q.id = p_question_id
  RETURNING q.* INTO v_question;
  INSERT INTO audit.work_interview_event (institution_id, interview_id, kind, actor_id, occurred_at)
  VALUES (c.institution_id, c.interview_id, 'question_closed', c.actor_id, statement_timestamp());
  RETURN institution.work_interview_question_json(v_question, c.actor_id);
END
$$;

REVOKE ALL ON FUNCTION institution.work_interview_question_json(institution.work_interview_question, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_interview_question_for_change(record, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.close_work_interview_question(text, uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.close_work_interview_question(text, uuid, boolean, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.close_work_interview_question(text, uuid, boolean, text);
CREATE OR REPLACE FUNCTION institution.work_interview_read(p_document_id text, p_actor_id uuid, p_role text, p_interview_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'invitedAt', i.invited_at,
    'questions', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', q.id, 'paragraphRef', q.paragraph_ref, 'questionText', q.question_text,
               'createdAt', q.created_at, 'mine', q.author_id = p_actor_id)
             ORDER BY q.created_at, q.id)
        FROM institution.work_interview_question q
       WHERE q.interview_id = i.id
         AND (i.invited_at IS NOT NULL
              OR (q.author_id = p_actor_id
                  AND q.created_at > statement_timestamp() - make_interval(days => institution.work_interview_draft_days())))
    ), '[]'::jsonb),
    'explanations', CASE WHEN i.invited_at IS NULL THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', e.id, 'questionId', e.question_id, 'text', e.explanation_text, 'createdAt', e.created_at)
             ORDER BY e.created_at, e.id)
        FROM institution.work_interview_explanation e WHERE e.interview_id = i.id
    ), '[]'::jsonb) END,
    'appointment', CASE
      WHEN i.consultation_slot_id IS NOT NULL THEN (
        SELECT jsonb_build_object('consultationSlotId', s.id, 'startsAt', s.starts_at)
          FROM institution.consultation_slot s WHERE s.id = i.consultation_slot_id AND s.institution_id = i.institution_id)
      WHEN i.at IS NOT NULL THEN jsonb_build_object('place', i.place, 'at', i.at)
    END,
    'heldOn', i.held_on)
  FROM institution.work_interview i
  WHERE i.id = p_interview_id
$$;
CREATE OR REPLACE FUNCTION institution.add_work_interview_question(p_document_id text, p_paragraph_ref text, p_question_text text)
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
  RETURN jsonb_build_object('id', v_question.id, 'paragraphRef', v_question.paragraph_ref,
    'questionText', v_question.question_text, 'createdAt', v_question.created_at, 'mine', true);
END
$$;
CREATE OR REPLACE FUNCTION institution.remove_work_interview_question(p_document_id text, p_question_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  IF c.role IS DISTINCT FROM 'teacher' OR c.interview_id IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM institution.work_interview_question q
        WHERE q.id = p_question_id AND q.interview_id = c.interview_id
          AND (c.invited OR q.author_id = c.actor_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- An explanation about a removed question stays, as a general one.
  UPDATE institution.work_interview_explanation e SET question_id = NULL
   WHERE e.question_id = p_question_id AND e.interview_id = c.interview_id;
  DELETE FROM institution.work_interview_question q WHERE q.id = p_question_id;
END
$$;
DROP FUNCTION institution.work_interview_question_for_change(record, uuid);
DROP FUNCTION institution.work_interview_question_json(institution.work_interview_question, uuid);
-- The trail is append-only: rows of the new kind stay, so the old check comes back unvalidated.
ALTER TABLE audit.work_interview_event DROP CONSTRAINT work_interview_event_kind_check;
ALTER TABLE audit.work_interview_event ADD CONSTRAINT work_interview_event_kind_check
  CHECK (kind IN ('invited', 'scheduled', 'held', 'note_attached')) NOT VALID;
ALTER TABLE institution.work_interview_question
  DROP CONSTRAINT work_interview_question_closing_check,
  DROP CONSTRAINT work_interview_question_closed_by_fkey,
  DROP COLUMN closed_at, DROP COLUMN closed_by, DROP COLUMN closed_system_error, DROP COLUMN closed_reason;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
