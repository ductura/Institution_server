-- migrate:up
-- OC-54 (razgovor o radu): a teacher of the work links one question of the
-- interview preparation to one criterion of the assignment's rubric, by hand.
-- The link holds no level, number or reason and nothing reads it but the
-- preparation: it changes no mark and no published assessment, and nothing
-- links a question by itself.
--
-- The criterion is taken from the rubric version in force (0 are the six
-- default criteria the student reads while the teacher set none) and is kept
-- with that version, as the marks are (20261219270000).
--
-- Who reads the criterion: a teacher who reads the rubric of the assignment,
-- and the student only while that same criterion (id and title) is in the rubric
-- they read now. Otherwise the answer carries no criterion at all, not even
-- that there is one.
--
-- Errors: ZD401 no session, ZD403 no relation, wrong role, a question the
-- caller does not read or a rubric they do not read, ZD422 a criterion that is
-- not in the rubric version in force, ZD409 a closed question.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.work_interview_question
  ADD COLUMN rubric_version integer CHECK (rubric_version >= 0),
  ADD COLUMN criterion_id text CHECK (criterion_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
  -- The columns are new and empty, so there is nothing to check.
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_interview_question_criterion_check CHECK ((rubric_version IS NULL) = (criterion_id IS NULL));

-- The list of kinds only grows, so no row and no client loses anything; the check scans the
-- few rows of a preparation once.
-- squawk-ignore ban-drop-constraint
ALTER TABLE audit.work_interview_event DROP CONSTRAINT work_interview_event_kind_check;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE audit.work_interview_event ADD CONSTRAINT work_interview_event_kind_check
  CHECK (kind IN ('invited', 'scheduled', 'held', 'note_attached', 'question_closed',
                  'criterion_linked', 'criterion_unlinked'));

-- The title of a criterion in one version of a rubric; no row: no such criterion.
-- At version 0 it is the message key the student's rubric carries.
CREATE FUNCTION institution.rubric_criterion_title(p_assignment_id uuid, p_version integer, p_criterion_id text)
RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE WHEN p_version = 0 THEN 'workingCriteria.' || p_criterion_id
    ELSE (SELECT e.item ->> 'title'
            FROM institution.assignment_rubric_version v, jsonb_array_elements(v.criteria) AS e (item)
           WHERE v.assignment_id = p_assignment_id AND v.version = p_version
             AND e.item ->> 'id' = p_criterion_id) END
$$;

-- The linked criterion as the caller may read it, or an empty object.
CREATE FUNCTION institution.work_interview_question_criterion(q institution.work_interview_question)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT jsonb_build_object('criterion', jsonb_build_object(
             'rubricVersion', q.rubric_version, 'criterionId', q.criterion_id, 'title', l.title))
      FROM institution.work_interview i
     CROSS JOIN LATERAL (SELECT institution.rubric_criterion_title(i.assignment_id, q.rubric_version, q.criterion_id) AS title) l
     WHERE i.id = q.interview_id
       AND CASE institution.assignment_rubric_role(i.assignment_id)
             WHEN 'teacher' THEN true
             WHEN 'student' THEN EXISTS (
               SELECT 1 FROM collaboration.rubric_criterion_ids(i.assignment_id) c
                WHERE c.criterion_id = q.criterion_id
                  AND institution.rubric_criterion_title(i.assignment_id, c.rubric_version, c.criterion_id) = l.title)
             ELSE false END
  ), '{}'::jsonb)
$$;

-- As in 20261229090000, with the criterion.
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

-- Links the question to a criterion, or removes the link when both are null.
CREATE FUNCTION institution.set_work_interview_question_criterion(
  p_document_id text, p_question_id uuid, p_rubric_version integer, p_criterion_id text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c record;
  v_question institution.work_interview_question;
BEGIN
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  v_question := institution.work_interview_question_for_change(c, p_question_id);
  IF institution.assignment_rubric_role(c.assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF num_nulls(p_rubric_version, p_criterion_id) = 1
     OR (p_criterion_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM collaboration.rubric_criterion_ids(c.assignment_id) r
            WHERE r.rubric_version = p_rubric_version AND r.criterion_id = p_criterion_id)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_question.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD409';
  END IF;
  -- The same link again changes nothing and leaves nothing on the trail.
  IF (v_question.rubric_version, v_question.criterion_id) IS DISTINCT FROM (p_rubric_version, p_criterion_id) THEN
    UPDATE institution.work_interview_question q
       SET rubric_version = p_rubric_version, criterion_id = p_criterion_id
     WHERE q.id = p_question_id
    RETURNING q.* INTO v_question;
    INSERT INTO audit.work_interview_event (institution_id, interview_id, kind, actor_id, occurred_at)
    VALUES (c.institution_id, c.interview_id,
            CASE WHEN p_criterion_id IS NULL THEN 'criterion_unlinked' ELSE 'criterion_linked' END,
            c.actor_id, statement_timestamp());
  END IF;
  RETURN institution.work_interview_question_json(v_question, c.actor_id);
END
$$;

REVOKE ALL ON FUNCTION institution.rubric_criterion_title(uuid, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.work_interview_question_criterion(institution.work_interview_question) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_work_interview_question_criterion(text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_work_interview_question_criterion(text, uuid, integer, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.set_work_interview_question_criterion(text, uuid, integer, text);
CREATE OR REPLACE FUNCTION institution.work_interview_question_json(q institution.work_interview_question, p_actor_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', q.id, 'paragraphRef', q.paragraph_ref, 'questionText', q.question_text,
    'createdAt', q.created_at, 'mine', q.author_id = p_actor_id)
    || CASE WHEN q.closed_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('closing', jsonb_build_object(
         'closedAt', q.closed_at, 'systemError', q.closed_system_error, 'reason', q.closed_reason)) END
$$;
DROP FUNCTION institution.work_interview_question_criterion(institution.work_interview_question);
DROP FUNCTION institution.rubric_criterion_title(uuid, integer, text);
-- The trail is append-only: rows of the new kinds stay, so the old check comes back unvalidated.
ALTER TABLE audit.work_interview_event DROP CONSTRAINT work_interview_event_kind_check;
ALTER TABLE audit.work_interview_event ADD CONSTRAINT work_interview_event_kind_check
  CHECK (kind IN ('invited', 'scheduled', 'held', 'note_attached', 'question_closed')) NOT VALID;
ALTER TABLE institution.work_interview_question
  DROP CONSTRAINT work_interview_question_criterion_check,
  DROP COLUMN rubric_version, DROP COLUMN criterion_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
