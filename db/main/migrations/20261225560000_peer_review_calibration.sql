-- migrate:up
-- SRV-V19-KALIBRACIJA-SRV (Ductus#2074; supplement of V19-RECENZIJA): the
-- calibration of the peer review and the author's rating of how useful a review
-- was. Nothing here is a grade, a rank, a sum over students or a sanction, and
-- there is no model, percentage or detector.
--
--   institution.peer_review_calibration_sample  an example text with the
--       teacher's level (1 to 5) for every rubric of the round; written by the
--       teacher (invented or the teacher's own text, never a student's work),
--       at most 5 per round version, while the round is not closed
--   institution.peer_review_calibration_rating  the level a reviewer gives the
--       same rubrics of a sample, once; the reviewer then reads the teacher's
--       levels and the deviation per rubric (absolute difference, 0 to 4)
--   institution.peer_review_usefulness          the author's rating (1 to 5) of
--       a review of their own work, once, only of a review the author may read
--
-- Every table is append-only, has forced RLS and no privilege for ductus_app;
-- only the RPCs below read and write (C-23, from the relation):
--   teacher   the teachers of the course of the assignment add samples and read
--             the overview (samples, one line per sample and allocated
--             reviewer in the order of the name, and the ratings of the
--             reviews); no mean, sum or order by deviation or by rating
--   reviewer  only a student with an allocation in the round in force reads the
--             samples and rates each once, while the round runs; the teacher's
--             levels are shown only for a sample the reviewer has rated; the
--             reviewer also reads the ratings of their own reviews, without the
--             author
--   author    rates a review of their own work that app.peer_reviews_received
--             shows them; never the reviewer
-- Another course, another institution, a mentorship assignment, an unknown or
-- malformed id, another's review: the same refusal. ZD401 no session, ZD404 not
-- there or no part in it, ZD409 closed or conflict, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- Levels: a json object with exactly the keys of the rubrics, each an integer 1 to 5.
CREATE FUNCTION institution.peer_review_levels_valid(p_levels jsonb, p_rubrics jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_levels IS NOT NULL AND jsonb_typeof(p_levels) = 'object'
     AND (SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::text[]) FROM jsonb_object_keys(p_levels) k)
         = (SELECT coalesce(array_agg(e ->> 'key' ORDER BY e ->> 'key'), ARRAY[]::text[])
              FROM jsonb_array_elements(p_rubrics) e)
     AND (SELECT coalesce(bool_and(jsonb_typeof(v) = 'number' AND v::text ~ '^[1-5]$'), false)
            FROM jsonb_each(p_levels) l (k, v))
$$;

-- The deviation per rubric: the absolute difference of two valid level objects.
CREATE FUNCTION institution.peer_review_deviation(p_own jsonb, p_teacher jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_object_agg(t.k, abs((p_own ->> t.k)::integer - (t.v #>> '{}')::integer))
    FROM jsonb_each(p_teacher) t (k, v)
$$;

CREATE TABLE institution.peer_review_calibration_sample (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  round_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120 AND title = btrim(title)
                             AND title !~ '[[:cntrl:]]'),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 6000 AND body ~ '[^[:space:]]'
                            AND body !~ '[\x01-\x08\x0b-\x1f\x7f]'),
  levels jsonb NOT NULL CHECK (jsonb_typeof(levels) = 'object'),
  set_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, assignment_id, institution_id),
  FOREIGN KEY (round_id, assignment_id, institution_id)
    REFERENCES institution.peer_review_round (id, assignment_id, institution_id),
  FOREIGN KEY (set_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX peer_review_calibration_sample_round_idx
  ON institution.peer_review_calibration_sample (round_id, assignment_id, institution_id);
CREATE INDEX peer_review_calibration_sample_author_idx
  ON institution.peer_review_calibration_sample (set_by, institution_id);

CREATE TABLE institution.peer_review_calibration_rating (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  reviewer_id uuid NOT NULL,
  levels jsonb NOT NULL CHECK (jsonb_typeof(levels) = 'object'),
  rated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (sample_id, reviewer_id),
  FOREIGN KEY (sample_id, assignment_id, institution_id)
    REFERENCES institution.peer_review_calibration_sample (id, assignment_id, institution_id),
  FOREIGN KEY (reviewer_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX peer_review_calibration_rating_assignment_idx
  ON institution.peer_review_calibration_rating (assignment_id, institution_id);
CREATE INDEX peer_review_calibration_rating_reviewer_idx
  ON institution.peer_review_calibration_rating (reviewer_id, institution_id);

CREATE TABLE institution.peer_review_usefulness (
  review_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  rated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (review_id, assignment_id, institution_id)
    REFERENCES institution.peer_review (id, assignment_id, institution_id)
);
CREATE INDEX peer_review_usefulness_assignment_idx
  ON institution.peer_review_usefulness (assignment_id, institution_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['peer_review_calibration_sample', 'peer_review_calibration_rating',
                           'peer_review_usefulness'] LOOP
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

-- The student's part as a reviewer of the round in force: the round, once it has
-- opened and the student has an allocation in it. ZD404 for anything else.
CREATE FUNCTION institution.peer_review_calibration_round(p_assignment_id uuid,
                                                          OUT o_user_id uuid, OUT o_institution_id uuid,
                                                          OUT o_round institution.peer_review_round)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'student');
  o_user_id := v_ctx.o_user_id;
  o_institution_id := v_ctx.o_institution_id;
  o_round := institution.peer_review_round_of(p_assignment_id);
  IF o_round.id IS NULL OR statement_timestamp() < o_round.opens_at
     OR NOT EXISTS (SELECT 1 FROM institution.peer_review_allocation a
                     WHERE a.round_id = o_round.id AND a.reviewer_id = o_user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- The teacher adds a sample to the round in force. ZD404 without a round; ZD409
-- closed after the due time, conflict at 5 samples; ZD422 invalid input.
CREATE FUNCTION app.add_peer_review_calibration_sample(p_assignment_id uuid, p_title text, p_body text,
                                                       p_levels jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_round institution.peer_review_round;
  v_id uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'teacher');
  PERFORM institution.peer_review_lock(p_assignment_id);
  v_round := institution.peer_review_round_of(p_assignment_id);
  IF v_round.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_title IS NULL OR char_length(p_title) NOT BETWEEN 1 AND 120 OR p_title <> btrim(p_title)
     OR p_title ~ '[[:cntrl:]]' OR p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 6000
     OR p_body !~ '[^[:space:]]' OR p_body ~ '[\x01-\x08\x0b-\x1f\x7f]'
     OR NOT institution.peer_review_levels_valid(p_levels, v_round.rubrics) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF statement_timestamp() > v_round.due_at THEN
    RAISE EXCEPTION 'closed' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM institution.peer_review_calibration_sample s WHERE s.round_id = v_round.id) >= 5 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_calibration_sample
    (institution_id, assignment_id, round_id, title, body, levels, set_by)
  VALUES (v_ctx.o_institution_id, p_assignment_id, v_round.id, p_title, p_body, p_levels, v_ctx.o_user_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- The samples of the round in force for the reviewer, in the order they were
-- added. own_levels, teacher_levels and deviation are null until the reviewer
-- has rated the sample. No row is no sample. ZD404: not a reviewer of the round.
CREATE FUNCTION app.peer_review_calibration_samples(p_assignment_id uuid)
RETURNS TABLE (sample_id uuid, ord integer, title text, body text, rubrics jsonb,
               own_levels jsonb, teacher_levels jsonb, deviation jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_calibration_round(p_assignment_id);
  RETURN QUERY
    SELECT s.id, (row_number() OVER (ORDER BY s.seq))::integer, s.title, s.body, (v_ctx.o_round).rubrics,
           x.levels, CASE WHEN x.id IS NOT NULL THEN s.levels END,
           CASE WHEN x.id IS NOT NULL THEN institution.peer_review_deviation(x.levels, s.levels) END
      FROM institution.peer_review_calibration_sample s
      LEFT JOIN institution.peer_review_calibration_rating x
        ON x.sample_id = s.id AND x.reviewer_id = v_ctx.o_user_id
     WHERE s.round_id = (v_ctx.o_round).id
     ORDER BY s.seq;
END
$$;

-- The reviewer rates a sample once and reads the teacher's levels and the
-- deviation at once. ZD404: not a reviewer of the round, or not a sample of it;
-- ZD409 closed (after the due time), conflict (rated already); ZD422 levels.
CREATE FUNCTION app.rate_peer_review_calibration(p_assignment_id uuid, p_sample_id uuid, p_levels jsonb)
RETURNS TABLE (sample_id uuid, own_levels jsonb, teacher_levels jsonb, deviation jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_sample institution.peer_review_calibration_sample;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_calibration_round(p_assignment_id);
  PERFORM institution.peer_review_lock(p_assignment_id);
  SELECT * INTO v_sample FROM institution.peer_review_calibration_sample s
   WHERE s.id = p_sample_id AND s.round_id = (v_ctx.o_round).id;
  IF v_sample.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF NOT institution.peer_review_levels_valid(p_levels, (v_ctx.o_round).rubrics) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF statement_timestamp() > (v_ctx.o_round).due_at THEN
    RAISE EXCEPTION 'closed' USING ERRCODE = 'ZD409';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.peer_review_calibration_rating x
              WHERE x.sample_id = v_sample.id AND x.reviewer_id = v_ctx.o_user_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_calibration_rating (institution_id, assignment_id, sample_id, reviewer_id, levels)
  VALUES (v_ctx.o_institution_id, p_assignment_id, v_sample.id, v_ctx.o_user_id, p_levels);
  RETURN QUERY SELECT v_sample.id, p_levels, v_sample.levels,
                      institution.peer_review_deviation(p_levels, v_sample.levels);
END
$$;

-- The ratings the reviewer's own reviews got from their authors: task id and
-- rating, without the author and without the review. ZD404: not a reviewer of
-- the round.
CREATE FUNCTION app.peer_review_usefulness_received(p_assignment_id uuid)
RETURNS TABLE (task_id uuid, rating integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_calibration_round(p_assignment_id);
  RETURN QUERY
    SELECT a.id, u.rating
      FROM institution.peer_review_allocation a
      JOIN institution.peer_review r ON r.task_id = a.id
      JOIN institution.peer_review_usefulness u ON u.review_id = r.id
     WHERE a.round_id = (v_ctx.o_round).id AND a.reviewer_id = v_ctx.o_user_id
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
     ORDER BY a.id;
END
$$;

-- The author rates one review of their own work, once, 1 to 5. Only a review the
-- author may read (app.peer_reviews_received: not withdrawn, approved when the
-- round is moderated). ZD404 otherwise; ZD422 rating; ZD409 conflict (rated).
CREATE FUNCTION app.rate_peer_review_usefulness(p_assignment_id uuid, p_review_id uuid, p_rating integer)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
BEGIN
  SELECT * INTO v_ctx FROM institution.peer_review_context(p_assignment_id, 'student');
  PERFORM institution.peer_review_lock(p_assignment_id);
  IF p_review_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM app.peer_reviews_received(p_assignment_id) x WHERE x.review_id = p_review_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.peer_review_usefulness u WHERE u.review_id = p_review_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.peer_review_usefulness (review_id, institution_id, assignment_id, rating)
  VALUES (p_review_id, v_ctx.o_institution_id, p_assignment_id, p_rating);
  RETURN p_review_id;
END
$$;

-- The overview for the teachers of the course. Samples: id, order, title, text
-- and the teacher's levels of the round in force. Calibration: one row per
-- sample and reviewer allocated in the round, in the order of the sample, then
-- the reviewer's family name, given name and id; own_levels and deviation are
-- null until rated. Usefulness: one row per review that is not withdrawn, in
-- the order of the reviewer's name; rating is null until the author rates it.
-- No mean, sum or order by deviation or rating.
CREATE FUNCTION app.peer_review_calibration_overview(p_assignment_id uuid)
RETURNS TABLE (part text, sample_id uuid, ord integer, title text, body text, teacher_levels jsonb,
               reviewer_id uuid, reviewer_given_name text, reviewer_family_name text,
               own_levels jsonb, deviation jsonb, review_id uuid, rating integer)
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
           a.reviewer_id, pn.given_name, pn.family_name, NULL::jsonb, NULL::jsonb, r.id, u.rating
      FROM institution.peer_review_allocation a
      JOIN institution.peer_review r ON r.task_id = a.id
      LEFT JOIN institution.peer_review_usefulness u ON u.review_id = r.id
      LEFT JOIN identity.person_name pn ON pn.user_id = a.reviewer_id AND pn.institution_id = a.institution_id
     WHERE a.round_id = v_round.id AND a.institution_id = v_ctx.o_institution_id
       AND NOT EXISTS (SELECT 1 FROM institution.peer_review_withdrawal w WHERE w.review_id = r.id)
     ORDER BY pn.family_name, pn.given_name, a.reviewer_id, r.id;
END
$$;

REVOKE ALL ON FUNCTION
  app.add_peer_review_calibration_sample(uuid, text, text, jsonb),
  app.peer_review_calibration_samples(uuid),
  app.rate_peer_review_calibration(uuid, uuid, jsonb),
  app.peer_review_usefulness_received(uuid),
  app.rate_peer_review_usefulness(uuid, uuid, integer),
  app.peer_review_calibration_overview(uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.add_peer_review_calibration_sample(uuid, text, text, jsonb),
  app.peer_review_calibration_samples(uuid),
  app.rate_peer_review_calibration(uuid, uuid, jsonb),
  app.peer_review_usefulness_received(uuid),
  app.rate_peer_review_usefulness(uuid, uuid, integer),
  app.peer_review_calibration_overview(uuid)
TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
DROP FUNCTION app.peer_review_calibration_overview(uuid);
DROP FUNCTION app.rate_peer_review_usefulness(uuid, uuid, integer);
DROP FUNCTION app.peer_review_usefulness_received(uuid);
DROP FUNCTION app.rate_peer_review_calibration(uuid, uuid, jsonb);
DROP FUNCTION app.peer_review_calibration_samples(uuid);
DROP FUNCTION app.add_peer_review_calibration_sample(uuid, text, text, jsonb);
DROP FUNCTION institution.peer_review_calibration_round(uuid);
DROP TABLE institution.peer_review_usefulness;
DROP TABLE institution.peer_review_calibration_rating;
DROP TABLE institution.peer_review_calibration_sample;
DROP FUNCTION institution.peer_review_deviation(jsonb, jsonb);
DROP FUNCTION institution.peer_review_levels_valid(jsonb, jsonb);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
