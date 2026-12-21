-- migrate:up
-- ARH-D4: a teacher of a course who was a student of it before is a teacher of
-- its peer reviews like any other, except those of their own work: one they
-- wrote themselves, or the shared document of a team they are or were in. Those
-- are not shown to them and are left to the other teachers.
--
--   institution.actor_own_work   is the work of this student the actor's own?
--   peer_review_overview (and _v2, which reads it), peer_review_detail,
--   moderate_peer_review, withdraw_peer_review and the usefulness rows of
--   peer_review_calibration_overview
--   leave the reviews of such a work out; a review named by its id is not found.
-- A review the teacher wrote as a student is read as any other, but approved,
-- returned and withdrawn only by another teacher (not found, as above).
-- Signatures, owners and grants are unchanged.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Called only from definer functions of ductus_identity, as actor_course_work.
CREATE FUNCTION institution.actor_own_work(p_assignment_id uuid, p_student_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.current_actor() a
     WHERE a.user_id = p_student_id
        OR EXISTS (SELECT 1 FROM institution.work_team_member_event e
                    WHERE e.assignment_id = p_assignment_id AND e.student_id = a.user_id
                      AND e.team_id = app.team_document_team(p_assignment_id, p_student_id))
  )
$$;
REVOKE ALL ON FUNCTION institution.actor_own_work(uuid, uuid) FROM PUBLIC;

-- As 20261219340000.
CREATE OR REPLACE FUNCTION app.peer_review_overview(p_assignment_id uuid)
RETURNS TABLE (review_id uuid, reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               author_id uuid, author_given_name text, author_family_name text, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  RETURN QUERY
    SELECT r.id, a.reviewer_id, rn.given_name, rn.family_name, a.author_id, an.given_name, an.family_name,
           CASE WHEN r.id IS NULL THEN 'pending'
                WHEN EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
                THEN 'withdrawn' ELSE 'submitted' END
      FROM institution.peer_review_allocation a
      LEFT JOIN institution.peer_review r ON r.task_id = a.id
      LEFT JOIN identity.person_name rn ON rn.user_id = a.reviewer_id AND rn.institution_id = a.institution_id
      LEFT JOIN identity.person_name an ON an.user_id = a.author_id AND an.institution_id = a.institution_id
     WHERE a.assignment_id = p_assignment_id AND a.institution_id = v_ctx.o_institution_id
       AND NOT institution.actor_own_work(p_assignment_id, a.author_id)
     ORDER BY rn.family_name, rn.given_name, a.reviewer_id, an.family_name, an.given_name, a.author_id;
END
$$;

-- As 20261219340000.
CREATE OR REPLACE FUNCTION app.withdraw_peer_review(p_assignment_id uuid, p_review_id uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  IF p_review_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.peer_review r
         JOIN institution.peer_review_allocation a ON a.id = r.task_id
        WHERE r.id = p_review_id AND r.assignment_id = p_assignment_id AND r.institution_id = v_ctx.o_institution_id
          AND a.reviewer_id <> v_ctx.o_user_id
          AND NOT institution.actor_own_work(p_assignment_id, a.author_id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 600 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.peer_review_lock(p_assignment_id);
  IF EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_withdrawal (institution_id, assignment_id, review_id, teacher_id, reason)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_review_id, v_ctx.o_user_id, p_reason);
  RETURN p_review_id;
END
$$;

-- As 20261223860000.
CREATE OR REPLACE FUNCTION app.peer_review_detail(p_assignment_id uuid, p_review_id uuid)
RETURNS TABLE (review_id uuid, by_rubric jsonb, general text, submitted_at timestamptz,
               moderation text, reason text, response text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  RETURN QUERY
    SELECT x.id, institution.peer_review_labeled(r.rubrics, x.body_json), x.body_json ->> 'general', x.submitted_at,
           coalesce(d.decision, 'awaiting'), d.reason, s.response
      FROM institution.peer_review_attempt x
      JOIN institution.peer_review_allocation a ON a.id = x.task_id
      JOIN institution.peer_review_round r ON r.id = a.round_id
      LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
      LEFT JOIN institution.peer_review_response s ON s.review_id = x.id
     WHERE x.id = p_review_id AND x.assignment_id = p_assignment_id AND x.institution_id = v_ctx.o_institution_id
       AND NOT institution.actor_own_work(p_assignment_id, a.author_id)
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_attempt m
                        WHERE m.task_id = x.task_id AND m.attempt > x.attempt);
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
END
$$;

-- As 20261223860000.
CREATE OR REPLACE FUNCTION app.moderate_peer_review(p_assignment_id uuid, p_review_id uuid, p_action text, p_reason text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_attempt institution.peer_review_attempt;
  v_due timestamptz;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  PERFORM institution.peer_review_lock(p_assignment_id);
  SELECT x.* INTO v_attempt FROM institution.peer_review_attempt x
   WHERE x.id = p_review_id AND x.assignment_id = p_assignment_id AND x.institution_id = v_ctx.o_institution_id;
  SELECT r.due_at INTO v_due FROM institution.peer_review_round r
    JOIN institution.peer_review_allocation a ON a.round_id = r.id
   WHERE a.id = v_attempt.task_id AND r.moderated AND a.reviewer_id <> v_ctx.o_user_id
     AND NOT institution.actor_own_work(p_assignment_id, a.author_id)
     AND EXISTS (SELECT 1 FROM app.peer_review_submitted(p_assignment_id) w WHERE w.submission_id = a.author_work_ref);
  IF v_due IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('approve', 'return')
     OR (p_action = 'approve' AND p_reason IS NOT NULL)
     OR (p_action = 'return' AND (p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 600
                                OR p_reason !~ '[^[:space:]]')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.peer_review_decision d WHERE d.attempt_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_action = 'return' AND statement_timestamp() > v_due THEN
    RAISE EXCEPTION 'closed' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_decision (attempt_id, institution_id, assignment_id, teacher_id, decision, reason)
  VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, v_ctx.o_user_id,
          CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'returned' END, p_reason);
  IF p_action = 'approve' THEN
    INSERT INTO institution.peer_review (id, institution_id, assignment_id, task_id, body_json, submitted_at)
    VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, v_attempt.task_id,
            v_attempt.body_json, v_attempt.submitted_at);
  END IF;
  RETURN p_review_id;
END
$$;

-- As 20261226140000.
CREATE OR REPLACE FUNCTION app.peer_review_calibration_overview(p_assignment_id uuid)
RETURNS TABLE (part text, sample_id uuid, ord integer, title text, body text, teacher_levels jsonb,
               reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               own_levels jsonb, deviation jsonb, review_id uuid, level integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_round institution.peer_review_round;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  v_round := institution.peer_review_round_of(p_assignment_id);
  IF v_round.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'sample'::text, s.id, (row_number() OVER (ORDER BY s.seq))::integer, s.title, s.body, s.levels,
           NULL::uuid, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb, NULL::uuid, NULL::integer
      FROM institution.peer_review_calibration_sample s
     WHERE s.round_id = v_round.id
     ORDER BY s.seq;
  RETURN QUERY
    WITH smp AS (
      SELECT s.id, s.levels, s.seq, (row_number() OVER (ORDER BY s.seq))::integer AS n
        FROM institution.peer_review_calibration_sample s WHERE s.round_id = v_round.id
    ), rev AS (
      SELECT DISTINCT a.reviewer_id FROM institution.peer_review_allocation a WHERE a.round_id = v_round.id
    )
    SELECT 'calibration'::text, smp.id, smp.n, NULL::text, NULL::text, NULL::jsonb,
           rev.reviewer_id, pn.given_name, pn.family_name, x.levels,
           CASE WHEN x.id IS NOT NULL THEN institution.peer_review_deviation(x.levels, smp.levels) END,
           NULL::uuid, NULL::integer
      FROM smp CROSS JOIN rev
      LEFT JOIN institution.peer_review_calibration_rating x ON x.sample_id = smp.id AND x.reviewer_id = rev.reviewer_id
      LEFT JOIN identity.person_name pn ON pn.user_id = rev.reviewer_id AND pn.institution_id = v_ctx.o_institution_id
     ORDER BY smp.seq, pn.family_name, pn.given_name, rev.reviewer_id;
  RETURN QUERY
    SELECT 'usefulness'::text, NULL::uuid, NULL::integer, NULL::text, NULL::text, NULL::jsonb,
           a.reviewer_id, pn.given_name, pn.family_name, NULL::jsonb, NULL::jsonb, r.id, u.level
      FROM institution.peer_review_allocation a
      JOIN institution.peer_review r ON r.task_id = a.id
      LEFT JOIN institution.peer_review_usefulness u ON u.review_id = r.id
      LEFT JOIN identity.person_name pn ON pn.user_id = a.reviewer_id AND pn.institution_id = a.institution_id
     WHERE a.round_id = v_round.id AND a.institution_id = v_ctx.o_institution_id
       AND NOT institution.actor_own_work(p_assignment_id, a.author_id)
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
     ORDER BY pn.family_name, pn.given_name, a.reviewer_id, r.id;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The bodies named above.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.peer_review_overview(p_assignment_id uuid)
RETURNS TABLE (review_id uuid, reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               author_id uuid, author_given_name text, author_family_name text, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  RETURN QUERY
    SELECT r.id, a.reviewer_id, rn.given_name, rn.family_name, a.author_id, an.given_name, an.family_name,
           CASE WHEN r.id IS NULL THEN 'pending'
                WHEN EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
                THEN 'withdrawn' ELSE 'submitted' END
      FROM institution.peer_review_allocation a
      LEFT JOIN institution.peer_review r ON r.task_id = a.id
      LEFT JOIN identity.person_name rn ON rn.user_id = a.reviewer_id AND rn.institution_id = a.institution_id
      LEFT JOIN identity.person_name an ON an.user_id = a.author_id AND an.institution_id = a.institution_id
     WHERE a.assignment_id = p_assignment_id AND a.institution_id = v_ctx.o_institution_id
     ORDER BY rn.family_name, rn.given_name, a.reviewer_id, an.family_name, an.given_name, a.author_id;
END
$$;

CREATE OR REPLACE FUNCTION app.withdraw_peer_review(p_assignment_id uuid, p_review_id uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  IF p_review_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.peer_review r
        WHERE r.id = p_review_id AND r.assignment_id = p_assignment_id AND r.institution_id = v_ctx.o_institution_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 600 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.peer_review_lock(p_assignment_id);
  IF EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_withdrawal (institution_id, assignment_id, review_id, teacher_id, reason)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_review_id, v_ctx.o_user_id, p_reason);
  RETURN p_review_id;
END
$$;

CREATE OR REPLACE FUNCTION app.peer_review_detail(p_assignment_id uuid, p_review_id uuid)
RETURNS TABLE (review_id uuid, by_rubric jsonb, general text, submitted_at timestamptz,
               moderation text, reason text, response text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  RETURN QUERY
    SELECT x.id, institution.peer_review_labeled(r.rubrics, x.body_json), x.body_json ->> 'general', x.submitted_at,
           coalesce(d.decision, 'awaiting'), d.reason, s.response
      FROM institution.peer_review_attempt x
      JOIN institution.peer_review_allocation a ON a.id = x.task_id
      JOIN institution.peer_review_round r ON r.id = a.round_id
      LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
      LEFT JOIN institution.peer_review_response s ON s.review_id = x.id
     WHERE x.id = p_review_id AND x.assignment_id = p_assignment_id AND x.institution_id = v_ctx.o_institution_id
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_attempt m
                        WHERE m.task_id = x.task_id AND m.attempt > x.attempt);
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.moderate_peer_review(p_assignment_id uuid, p_review_id uuid, p_action text, p_reason text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_attempt institution.peer_review_attempt;
  v_due timestamptz;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  PERFORM institution.peer_review_lock(p_assignment_id);
  SELECT x.* INTO v_attempt FROM institution.peer_review_attempt x
   WHERE x.id = p_review_id AND x.assignment_id = p_assignment_id AND x.institution_id = v_ctx.o_institution_id;
  SELECT r.due_at INTO v_due FROM institution.peer_review_round r
    JOIN institution.peer_review_allocation a ON a.round_id = r.id
   WHERE a.id = v_attempt.task_id AND r.moderated
     AND EXISTS (SELECT 1 FROM app.peer_review_submitted(p_assignment_id) w WHERE w.submission_id = a.author_work_ref);
  IF v_due IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('approve', 'return')
     OR (p_action = 'approve' AND p_reason IS NOT NULL)
     OR (p_action = 'return' AND (p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 1 AND 600
                                OR p_reason !~ '[^[:space:]]')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.peer_review_decision d WHERE d.attempt_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_action = 'return' AND statement_timestamp() > v_due THEN
    RAISE EXCEPTION 'closed' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_decision (attempt_id, institution_id, assignment_id, teacher_id, decision, reason)
  VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, v_ctx.o_user_id,
          CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'returned' END, p_reason);
  IF p_action = 'approve' THEN
    INSERT INTO institution.peer_review (id, institution_id, assignment_id, task_id, body_json, submitted_at)
    VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, v_attempt.task_id,
            v_attempt.body_json, v_attempt.submitted_at);
  END IF;
  RETURN p_review_id;
END
$$;

CREATE OR REPLACE FUNCTION app.peer_review_calibration_overview(p_assignment_id uuid)
RETURNS TABLE (part text, sample_id uuid, ord integer, title text, body text, teacher_levels jsonb,
               reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               own_levels jsonb, deviation jsonb, review_id uuid, level integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_round institution.peer_review_round;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  v_round := institution.peer_review_round_of(p_assignment_id);
  IF v_round.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'sample'::text, s.id, (row_number() OVER (ORDER BY s.seq))::integer, s.title, s.body, s.levels,
           NULL::uuid, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb, NULL::uuid, NULL::integer
      FROM institution.peer_review_calibration_sample s
     WHERE s.round_id = v_round.id
     ORDER BY s.seq;
  RETURN QUERY
    WITH smp AS (
      SELECT s.id, s.levels, s.seq, (row_number() OVER (ORDER BY s.seq))::integer AS n
        FROM institution.peer_review_calibration_sample s WHERE s.round_id = v_round.id
    ), rev AS (
      SELECT DISTINCT a.reviewer_id FROM institution.peer_review_allocation a WHERE a.round_id = v_round.id
    )
    SELECT 'calibration'::text, smp.id, smp.n, NULL::text, NULL::text, NULL::jsonb,
           rev.reviewer_id, pn.given_name, pn.family_name, x.levels,
           CASE WHEN x.id IS NOT NULL THEN institution.peer_review_deviation(x.levels, smp.levels) END,
           NULL::uuid, NULL::integer
      FROM smp CROSS JOIN rev
      LEFT JOIN institution.peer_review_calibration_rating x ON x.sample_id = smp.id AND x.reviewer_id = rev.reviewer_id
      LEFT JOIN identity.person_name pn ON pn.user_id = rev.reviewer_id AND pn.institution_id = v_ctx.o_institution_id
     ORDER BY smp.seq, pn.family_name, pn.given_name, rev.reviewer_id;
  RETURN QUERY
    SELECT 'usefulness'::text, NULL::uuid, NULL::integer, NULL::text, NULL::text, NULL::jsonb,
           a.reviewer_id, pn.given_name, pn.family_name, NULL::jsonb, NULL::jsonb, r.id, u.level
      FROM institution.peer_review_allocation a
      JOIN institution.peer_review r ON r.task_id = a.id
      LEFT JOIN institution.peer_review_usefulness u ON u.review_id = r.id
      LEFT JOIN identity.person_name pn ON pn.user_id = a.reviewer_id AND pn.institution_id = a.institution_id
     WHERE a.round_id = v_round.id AND a.institution_id = v_ctx.o_institution_id
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
     ORDER BY pn.family_name, pn.given_name, a.reviewer_id, r.id;
END
$$;

DROP FUNCTION institution.actor_own_work(uuid, uuid);

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
