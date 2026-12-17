-- migrate:up
-- Opt-in at the first version of a round. A moderated submission is an
-- attempt, never an author-visible review until the teacher approves it.
-- Attempts, decisions and replies follow the existing peer-review retention
-- policy: append-only with their allocation, including after withdrawal.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- A constant default leaves existing rounds on their original publication path.
-- squawk-ignore adding-not-nullable-field
ALTER TABLE institution.peer_review_round ADD COLUMN moderated boolean NOT NULL DEFAULT false;

CREATE TABLE institution.peer_review_attempt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  task_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  body_json jsonb NOT NULL CHECK (jsonb_typeof(body_json) = 'object'),
  submitted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (task_id, attempt),
  UNIQUE (id, assignment_id, institution_id),
  FOREIGN KEY (task_id, assignment_id, institution_id)
    REFERENCES institution.peer_review_allocation (id, assignment_id, institution_id)
);
CREATE INDEX peer_review_attempt_assignment_idx ON institution.peer_review_attempt (assignment_id, institution_id);

-- A decision belongs to an immutable attempt. A reason belongs only to a return.
CREATE TABLE institution.peer_review_decision (
  attempt_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  teacher_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved', 'returned')),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 600 AND reason ~ '[^[:space:]]'),
  decided_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((decision = 'returned') = (reason IS NOT NULL)),
  FOREIGN KEY (attempt_id, assignment_id, institution_id)
    REFERENCES institution.peer_review_attempt (id, assignment_id, institution_id),
  FOREIGN KEY (teacher_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX peer_review_decision_teacher_idx ON institution.peer_review_decision (teacher_id, institution_id);
CREATE INDEX peer_review_decision_assignment_idx ON institution.peer_review_decision (assignment_id, institution_id);

CREATE TABLE institution.peer_review_response (
  review_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  response text NOT NULL CHECK (char_length(response) BETWEEN 1 AND 4000 AND response ~ '[^[:space:]]'),
  responded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (review_id, assignment_id, institution_id)
    REFERENCES institution.peer_review (id, assignment_id, institution_id)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['peer_review_attempt', 'peer_review_decision', 'peer_review_response'] LOOP
    EXECUTE format('ALTER TABLE institution.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE institution.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON institution.%I TO ductus_identity USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON institution.%I FROM PUBLIC, ductus_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON institution.%I '
                   'FOR EACH ROW EXECUTE FUNCTION institution.reject_peer_review_record_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON institution.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_peer_review_record_change()', t || '_no_truncate', t);
  END LOOP;
END
$$;

CREATE FUNCTION app.set_peer_review_round_v2(p_assignment_id uuid, p_opens_at timestamptz, p_due_at timestamptz,
                                          p_reviews_per_student integer, p_rubrics jsonb, p_moderated boolean)
RETURNS TABLE (round_id uuid, opens_at timestamptz, due_at timestamptz, reviews_per_student integer, rubrics jsonb, moderated boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_current institution.peer_review_round;
  v_id uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  IF p_opens_at IS NULL OR p_due_at IS NULL OR p_opens_at >= p_due_at
     OR p_reviews_per_student IS NULL OR p_reviews_per_student NOT BETWEEN 1 AND 3
     OR NOT institution.peer_review_rubrics_valid(p_rubrics) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.peer_review_lock(p_assignment_id);
  v_current := institution.peer_review_round_of(p_assignment_id);
  IF v_current.id IS NOT NULL AND institution.peer_review_allocated(v_current.id) THEN
    RAISE EXCEPTION 'already_allocated' USING ERRCODE = 'ZD409';
  END IF;
  IF v_current.id IS NOT NULL AND p_moderated IS NOT NULL AND p_moderated <> v_current.moderated THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  p_moderated := coalesce(v_current.moderated, p_moderated, false);
  INSERT INTO institution.peer_review_round
    (institution_id, assignment_id, opens_at, due_at, reviews_per_student, rubrics, set_by, moderated)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_opens_at, p_due_at, p_reviews_per_student, p_rubrics,
          v_ctx.o_user_id, p_moderated)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, p_opens_at, p_due_at, p_reviews_per_student, p_rubrics, p_moderated;
END
$$;

-- Existing callers cannot switch off a round's moderation or publish around it.
CREATE OR REPLACE FUNCTION app.set_peer_review_round(p_assignment_id uuid, p_opens_at timestamptz, p_due_at timestamptz,
                                                     p_reviews_per_student integer, p_rubrics jsonb)
RETURNS TABLE (round_id uuid, opens_at timestamptz, due_at timestamptz, reviews_per_student integer, rubrics jsonb)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT round_id, opens_at, due_at, reviews_per_student, rubrics
    FROM app.set_peer_review_round_v2($1, $2, $3, $4, $5, NULL)
$$;

CREATE FUNCTION app.peer_review_round_v2(p_assignment_id uuid)
RETURNS TABLE (round_id uuid, opens_at timestamptz, due_at timestamptz, reviews_per_student integer, rubrics jsonb,
               allocated_at timestamptz, state text, submitted_works integer, min_submissions integer, moderated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.*, coalesce(d.moderated, false)
    FROM app.peer_review_round($1) r LEFT JOIN institution.peer_review_round d ON d.id = r.round_id
$$;

CREATE FUNCTION app.add_peer_review_v2(p_task_id uuid, p_by_rubric jsonb, p_general text, p_previous_review_id uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_task institution.peer_review_allocation;
  v_round institution.peer_review_round;
  v_id uuid;
  v_previous institution.peer_review_attempt;
  v_body jsonb;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  SELECT * INTO v_task FROM institution.peer_review_allocation a
   WHERE a.id = p_task_id AND a.reviewer_id = v_actor.user_id AND a.institution_id = v_actor.institution_id;
  IF v_task.id IS NULL
     OR institution.work_relation(v_actor.user_id, v_task.assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT * INTO v_round FROM institution.peer_review_round r WHERE r.id = v_task.round_id;
  IF statement_timestamp() < v_round.opens_at
     OR NOT EXISTS (SELECT 1 FROM app.peer_review_submitted(v_task.assignment_id) w
                     WHERE w.submission_id = v_task.author_work_ref) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_by_rubric IS NULL OR jsonb_typeof(p_by_rubric) <> 'array'
     OR jsonb_array_length(p_by_rubric) <> jsonb_array_length(v_round.rubrics)
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_by_rubric) e
        WHERE jsonb_typeof(e) <> 'object'
           OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) IS DISTINCT FROM ARRAY['key', 'text']
           OR jsonb_typeof(e -> 'key') <> 'string' OR jsonb_typeof(e -> 'text') <> 'string'
           OR char_length(e ->> 'text') NOT BETWEEN 1 AND 4000
           OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_round.rubrics) q WHERE q ->> 'key' = e ->> 'key'))
     OR (SELECT count(DISTINCT e ->> 'key') FROM jsonb_array_elements(p_by_rubric) e) <> jsonb_array_length(p_by_rubric)
     OR (p_general IS NOT NULL AND char_length(p_general) NOT BETWEEN 1 AND 4000) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM institution.peer_review_lock(v_task.assignment_id);
  IF statement_timestamp() > v_round.due_at THEN
    RAISE EXCEPTION 'closed' USING ERRCODE = 'ZD409';
  END IF;
  v_body := jsonb_build_object('byRubric', p_by_rubric);
  IF p_general IS NOT NULL THEN
    v_body := v_body || jsonb_build_object('general', p_general);
  END IF;
  IF v_round.moderated THEN
    SELECT * INTO v_previous FROM institution.peer_review_attempt x
     WHERE x.task_id = v_task.id ORDER BY x.attempt DESC LIMIT 1;
    IF v_previous.id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM institution.peer_review_decision d
       WHERE d.attempt_id = v_previous.id AND d.decision = 'returned'
    ) THEN
      RAISE EXCEPTION 'already_reviewed' USING ERRCODE = 'ZD409';
    END IF;
    IF p_previous_review_id IS DISTINCT FROM v_previous.id THEN
      RAISE EXCEPTION 'already_reviewed' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.peer_review_attempt (institution_id, assignment_id, task_id, attempt, body_json)
    VALUES (v_task.institution_id, v_task.assignment_id, v_task.id, coalesce(v_previous.attempt, 0) + 1, v_body)
    RETURNING id INTO v_id;
  ELSE
    IF p_previous_review_id IS NOT NULL THEN
      RAISE EXCEPTION 'already_reviewed' USING ERRCODE = 'ZD409';
    END IF;
    IF EXISTS (SELECT 1 FROM institution.peer_review r WHERE r.task_id = v_task.id) THEN
      RAISE EXCEPTION 'already_reviewed' USING ERRCODE = 'ZD409';
    END IF;
    INSERT INTO institution.peer_review (institution_id, assignment_id, task_id, body_json)
    VALUES (v_task.institution_id, v_task.assignment_id, v_task.id, v_body) RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION app.add_peer_review(p_task_id uuid, p_by_rubric jsonb, p_general text)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$ SELECT app.add_peer_review_v2($1, $2, $3, NULL) $$;

CREATE FUNCTION app.moderate_peer_review(p_assignment_id uuid, p_review_id uuid, p_action text, p_reason text)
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

CREATE FUNCTION app.respond_peer_review(p_assignment_id uuid, p_review_id uuid, p_response text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'student');
  PERFORM institution.peer_review_lock(p_assignment_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.peer_review r
    JOIN institution.peer_review_allocation a ON a.id = r.task_id
    JOIN institution.peer_review_round d ON d.id = a.round_id AND d.moderated
    WHERE r.id = p_review_id AND a.author_id = v_ctx.o_user_id
      AND a.assignment_id = p_assignment_id AND a.institution_id = v_ctx.o_institution_id
      AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
  ) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  IF p_response IS NULL OR char_length(p_response) NOT BETWEEN 1 AND 4000 OR p_response !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.peer_review_response x WHERE x.review_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_response (review_id, institution_id, assignment_id, response)
    VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, p_response);
  RETURN p_review_id;
END
$$;

-- Label the rubric text in the same order as the published review.
CREATE FUNCTION institution.peer_review_labeled(p_rubrics jsonb, p_body jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT jsonb_agg(jsonb_build_object('key', r.item ->> 'key', 'label', r.item ->> 'label', 'text', t ->> 'text')
                   ORDER BY r.pos)
    FROM jsonb_array_elements(p_rubrics) WITH ORDINALITY r(item, pos)
    JOIN jsonb_array_elements(p_body -> 'byRubric') t ON t ->> 'key' = r.item ->> 'key'
$$;
REVOKE ALL ON FUNCTION institution.peer_review_labeled(jsonb, jsonb) FROM PUBLIC;

CREATE FUNCTION app.peer_review_overview_v2(p_assignment_id uuid)
RETURNS TABLE (review_id uuid, reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               author_id uuid, author_given_name text, author_family_name text, state text,
               moderated boolean, moderation text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(x.id, o.review_id), o.reviewer_id, o.reviewer_given_name, o.reviewer_family_name,
         o.author_id, o.author_given_name, o.author_family_name,
         CASE WHEN x.id IS NOT NULL AND d.decision IS NULL THEN 'submitted' ELSE o.state END,
         r.moderated, CASE WHEN x.id IS NOT NULL THEN coalesce(d.decision, 'awaiting') END
    FROM app.peer_review_overview($1) o
    JOIN institution.peer_review_allocation a ON a.assignment_id = $1 AND a.reviewer_id = o.reviewer_id
                                            AND a.author_id = o.author_id
    JOIN institution.peer_review_round r ON r.id = a.round_id
    LEFT JOIN LATERAL (SELECT m.id FROM institution.peer_review_attempt m WHERE m.task_id = a.id
                        ORDER BY m.attempt DESC LIMIT 1) x ON true
    LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
   ORDER BY o.reviewer_family_name, o.reviewer_given_name, o.reviewer_id,
            o.author_family_name, o.author_given_name, o.author_id
$$;

CREATE FUNCTION app.peer_review_detail(p_assignment_id uuid, p_review_id uuid)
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

-- Reuse the existing relation, opening time and withdrawn-submission filters.
CREATE FUNCTION app.peer_review_tasks_v2(p_assignment_id uuid)
RETURNS TABLE (round_state text, task_id uuid, task_state text, due_at timestamptz, moderated boolean,
               moderation text, reason text, response text, review_id uuid, by_rubric jsonb, general text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.round_state, t.task_id,
         CASE WHEN x.id IS NOT NULL AND d.decision IS NULL THEN 'submitted' ELSE t.task_state END,
         t.due_at, coalesce(r.moderated, false),
         CASE WHEN x.id IS NOT NULL THEN coalesce(d.decision, 'awaiting') END, d.reason, s.response,
         x.id, institution.peer_review_labeled(r.rubrics, x.body_json), x.body_json ->> 'general'
    FROM app.peer_review_tasks($1) t
    LEFT JOIN institution.peer_review_allocation a ON a.id = t.task_id
    LEFT JOIN institution.peer_review_round r ON r.id = a.round_id
    LEFT JOIN LATERAL (SELECT m.id, m.body_json FROM institution.peer_review_attempt m
                        WHERE m.task_id = a.id ORDER BY m.attempt DESC LIMIT 1) x ON true
    LEFT JOIN institution.peer_review_decision d ON d.attempt_id = x.id
    LEFT JOIN institution.peer_review_response s ON s.review_id = x.id
         AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = x.id)
   ORDER BY t.task_id
$$;

CREATE FUNCTION app.peer_review_task_info(p_task_id uuid)
RETURNS TABLE (round_state text, task_id uuid, task_state text, due_at timestamptz, moderated boolean,
               moderation text, reason text, response text, review_id uuid, by_rubric jsonb, general text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT a.assignment_id INTO v_assignment FROM institution.peer_review_allocation a
   WHERE a.id = p_task_id AND a.reviewer_id = v_actor.user_id AND a.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
  RETURN QUERY SELECT t.* FROM app.peer_review_tasks_v2(v_assignment) t
                WHERE t.task_id = p_task_id AND t.round_state = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404'; END IF;
END
$$;

-- Only the published projection. No candidate, return reason or person identifier.
CREATE FUNCTION app.peer_reviews_received_v2(p_assignment_id uuid)
RETURNS TABLE (review_id uuid, by_rubric jsonb, general text, submitted_at timestamptz,
               moderated boolean, response text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.*, d.attempt_id IS NOT NULL, s.response
    FROM app.peer_reviews_received($1) r
    LEFT JOIN institution.peer_review_decision d ON d.attempt_id = r.review_id
    LEFT JOIN institution.peer_review_response s ON s.review_id = r.review_id
   ORDER BY r.submitted_at, r.review_id
$$;

REVOKE ALL ON FUNCTION
  app.set_peer_review_round_v2(uuid, timestamptz, timestamptz, integer, jsonb, boolean),
  app.peer_review_round_v2(uuid),
  app.add_peer_review_v2(uuid, jsonb, text, uuid),
  app.moderate_peer_review(uuid, uuid, text, text),
  app.respond_peer_review(uuid, uuid, text),
  app.peer_review_overview_v2(uuid),
  app.peer_review_detail(uuid, uuid),
  app.peer_review_tasks_v2(uuid),
  app.peer_review_task_info(uuid),
  app.peer_reviews_received_v2(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.set_peer_review_round_v2(uuid, timestamptz, timestamptz, integer, jsonb, boolean),
  app.peer_review_round_v2(uuid),
  app.add_peer_review_v2(uuid, jsonb, text, uuid),
  app.moderate_peer_review(uuid, uuid, text, text),
  app.respond_peer_review(uuid, uuid, text),
  app.peer_review_overview_v2(uuid),
  app.peer_review_detail(uuid, uuid),
  app.peer_review_tasks_v2(uuid),
  app.peer_review_task_info(uuid),
  app.peer_reviews_received_v2(uuid)
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Irreversible: falling back to direct publication would disclose pending reviews.
DO $$
BEGIN
  RAISE EXCEPTION 'peer review moderation does not go down; recreate the local database';
END
$$;
