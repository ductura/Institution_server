-- migrate:up
-- OC-7 (attack plan Ductus#2094): a working grade remembers the version of the rubric it was given
-- by. A rubric already has versions, and rubric marks and justifications name theirs; the grade did
-- not, so after a change nobody could tell which criteria it followed.
--
-- rubric_version is the version in force when a new value was written: 0 is the built-in criteria,
-- NULL is "not recorded". Rows from before this migration stay NULL: they are never filled in, as
-- the version is not known. Nothing is computed from the version, and publishing another version
-- changes no grade.
--
-- The teacher may name the version they were shown (put_work_grade_for_rubric). Another one than
-- the one in force is ZD409 after the relation is checked, and the same value under a newer version
-- is a new row, which needs no reason. The entry points without a version keep their signature and
-- request key content, so a server or a client from before works on: a new value takes the version in
-- force, and a value already written keeps its own, also when it is published later.
--
-- The student reads the version of published rows only, as the grade. The read of the content of an
-- older rubric version is not a part of this.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.work_grade ADD COLUMN rubric_version integer;
ALTER TABLE collaboration.work_grade
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_grade_rubric_version_check CHECK (rubric_version >= 0);
COMMENT ON COLUMN collaboration.work_grade.rubric_version IS
  'The rubric version the grade was given by (OC-7); 0 is the built-in criteria, null is not recorded.';

-- The rows of one work in the order of its chain, each with its rubric version and the version of
-- the justification it was published with. Not callable by any runtime role.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.read_work_grade_history(text);
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.read_work_grade(text);
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.work_grade_chain(text, uuid);
CREATE FUNCTION collaboration.work_grade_chain(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, rubric_version integer,
               justification_rubric_version integer, reason text,
               published boolean, assessment_publication_id uuid, author_id uuid, owner_id uuid,
               assignment_id uuid, recorded_at timestamptz, ord integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH RECURSIVE chain AS (
    SELECT g.id, g.grade, g.points, g.max_points, g.rubric_version, g.reason, g.published,
           g.assessment_publication_id, g.author_id, g.owner_id, g.assignment_id, g.recorded_at,
           1 AS ord
      FROM collaboration.work_grade g
     WHERE g.document_id = p_document_id AND g.institution_id = p_institution_id
       AND g.replaces_id IS NULL
    UNION ALL
    SELECT g.id, g.grade, g.points, g.max_points, g.rubric_version, g.reason, g.published,
           g.assessment_publication_id, g.author_id, g.owner_id, g.assignment_id, g.recorded_at,
           c.ord + 1
      FROM collaboration.work_grade g
      JOIN chain c ON g.replaces_id = c.id
     WHERE g.institution_id = p_institution_id
  )
  SELECT c.id, c.grade, lag(c.grade) OVER w, c.points, c.max_points, lag(c.points) OVER w,
         lag(c.max_points) OVER w, c.rubric_version, p.rubric_version, c.reason, c.published,
         c.assessment_publication_id, c.author_id, c.owner_id, c.assignment_id, c.recorded_at, c.ord
    FROM chain c
    LEFT JOIN collaboration.assessment_publication p
      ON p.id = c.assessment_publication_id AND p.institution_id = p_institution_id
  WINDOW w AS (ORDER BY c.ord)
   ORDER BY c.ord
$$;

-- The one writer of a grade: as before, and p_rubric_version is the version the teacher was shown,
-- NULL when they named none. Not callable by any runtime role.
CREATE FUNCTION collaboration.write_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean, p_keep_points boolean,
  p_points numeric, p_max_points numeric, p_rubric_version integer
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_scale text[];
  v_latest record;
  v_shown record;
  v_points numeric;
  v_max_points numeric;
  v_justification uuid;
  v_current integer;
  v_same boolean;
  v_version integer;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);

  IF p_grade IS NULL OR p_publish IS NULL OR p_keep_points IS NULL
     OR p_grade NOT IN ('1', '2', '3', '4', '5', 'pass', 'fail')
     OR (p_reason IS NOT NULL AND collaboration.is_comment_body(p_reason) IS NOT TRUE) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_rubric_version < 0 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Points: both or neither, 0 to 1000 with at most one decimal, never above the most.
  IF (p_points IS NULL) <> (p_max_points IS NULL)
     OR (p_keep_points AND p_points IS NOT NULL)
     OR (p_points IS NOT NULL AND (
          p_max_points <= 0 OR p_max_points > 1000 OR p_points < 0 OR p_points > p_max_points
          OR p_points <> round(p_points, 1) OR p_max_points <> round(p_max_points, 1))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The grade scale of the course from its passing rules; 1 to 5 while it states none.
  SELECT array_agg(b.grade) INTO v_scale
    FROM institution.course_grade_band b
   WHERE b.course_id = v_scope.course_id AND b.institution_id = v_scope.institution_id;
  IF NOT (p_grade = ANY (coalesce(v_scale, ARRAY['1', '2', '3', '4', '5']))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  IF NOT app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'not submitted' USING ERRCODE = 'ZD409';
  END IF;

  -- The version in force; publishing another one waits for the assignment row held above.
  v_current := coalesce((SELECT max(r.rubric_version)
                           FROM collaboration.rubric_criterion_ids(v_scope.assignment_id) r), 0);
  IF p_rubric_version <> v_current THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  -- The latest row is the one no other row follows; the shown row is the latest published one.
  SELECT g.id, g.grade, g.points, g.max_points, g.published, g.rubric_version
    INTO v_latest
    FROM collaboration.work_grade g
   WHERE g.document_id = p_document_id AND g.institution_id = v_scope.institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_grade n
        WHERE n.replaces_id = g.id AND n.institution_id = g.institution_id);
  IF p_keep_points THEN
    v_points := v_latest.points;
    v_max_points := v_latest.max_points;
  ELSE
    v_points := p_points;
    v_max_points := p_max_points;
  END IF;
  v_same := v_latest.id IS NOT NULL AND v_latest.grade = p_grade
     AND v_latest.points IS NOT DISTINCT FROM v_points
     AND v_latest.max_points IS NOT DISTINCT FROM v_max_points;
  -- A value already written keeps the version it was given by, unless the teacher names the one
  -- in force: publishing it is not grading again.
  v_version := CASE WHEN v_same AND p_rubric_version IS NULL THEN v_latest.rubric_version
                    ELSE v_current END;
  IF v_same AND v_latest.rubric_version IS NOT DISTINCT FROM v_version
     AND (NOT p_publish OR v_latest.published) THEN
    RETURN false;
  END IF;
  SELECT c.grade, c.points, c.max_points INTO v_shown
    FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
   WHERE c.published
   ORDER BY c.ord DESC
   LIMIT 1;
  -- A reason is needed for a change of the grade or of points already written (the first
  -- points need none), against the latest row and, when publishing, against the shown row.
  IF p_reason IS NULL
     AND ((v_latest.id IS NOT NULL
           AND (v_latest.grade <> p_grade
                OR (v_latest.points IS NOT NULL
                    AND (v_latest.points IS DISTINCT FROM v_points
                         OR v_latest.max_points IS DISTINCT FROM v_max_points))))
          OR (p_publish AND v_shown.grade IS NOT NULL
              AND (v_shown.grade <> p_grade
                   OR (v_shown.points IS NOT NULL
                       AND (v_shown.points IS DISTINCT FROM v_points
                            OR v_shown.max_points IS DISTINCT FROM v_max_points))))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (SELECT count(*) FROM collaboration.work_grade g
       WHERE g.document_id = p_document_id AND g.institution_id = v_scope.institution_id) >= 100 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF p_publish THEN
    SELECT p.id INTO v_justification
      FROM collaboration.assessment_publication p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.assessment_publication n
          WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id);
    IF v_justification IS NULL THEN
      RAISE EXCEPTION 'no justification' USING ERRCODE = 'ZD409';
    END IF;
  END IF;

  INSERT INTO collaboration.work_grade (
    institution_id, document_id, assignment_id, owner_id, author_id, grade, points, max_points,
    rubric_version, reason, published, assessment_publication_id, replaces_id
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
    v_scope.actor_id, p_grade, v_points, v_max_points, v_version, p_reason,
    p_publish, v_justification, v_latest.id
  );
  RETURN true;
END
$$;

-- The entry points without a version name none.
CREATE OR REPLACE FUNCTION collaboration.write_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean, p_keep_points boolean,
  p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT collaboration.write_work_grade(p_document_id, p_grade, p_reason, p_publish, p_keep_points,
                                        p_points, p_max_points, NULL)
$$;

-- As put_work_grade_with_key, with the rubric version the teacher was shown. p_compare_submission
-- also compares the submission they were shown; p_request_key may be NULL. The key of the request
-- is shared with the call without a version, so the same key with another version is ZD409.
CREATE FUNCTION collaboration.put_work_grade_for_rubric(
  p_document_id text, p_rubric_version integer, p_compare_submission boolean,
  p_expected_submission_id uuid, p_request_key uuid, p_grade text, p_reason text,
  p_publish boolean, p_keep_points boolean, p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.work-grade.put';
  v_created boolean;
BEGIN
  -- The teacher of the work, with the assignment and the relation held.
  PERFORM collaboration.work_grade_teacher(p_document_id);
  IF p_rubric_version IS NULL OR p_rubric_version < 0 OR p_compare_submission IS NULL
     OR p_keep_points IS NULL
     OR (NOT p_compare_submission AND p_expected_submission_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_request_key IS NOT NULL AND (
    SELECT t.replayed FROM institution.take_request_key(c_action, p_request_key,
      pg_catalog.jsonb_build_object(
        'document', p_document_id, 'submission', p_expected_submission_id, 'grade', p_grade,
        'reason', p_reason, 'publish', p_publish, 'keepPoints', p_keep_points,
        'points', pg_catalog.trim_scale(p_points), 'maxPoints', pg_catalog.trim_scale(p_max_points),
        'rubricVersion', p_rubric_version)) t) THEN
    RETURN false;
  END IF;
  IF p_compare_submission THEN
    PERFORM collaboration.require_live_submission(p_document_id, p_expected_submission_id);
  END IF;
  v_created := collaboration.write_work_grade(
    p_document_id, p_grade, p_reason, p_publish, p_keep_points, p_points, p_max_points,
    p_rubric_version);
  IF p_request_key IS NOT NULL THEN
    PERFORM institution.record_request_key(c_action, p_request_key, NULL);
  END IF;
  RETURN v_created;
END
$$;

CREATE FUNCTION collaboration.read_work_grade_history(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, rubric_version integer,
               justification_rubric_version integer, reason text,
               published boolean, assessment_publication_id uuid, author_id uuid,
               recorded_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);
  RETURN QUERY
    SELECT c.id, c.grade, c.previous_grade, c.points, c.max_points, c.previous_points,
           c.previous_max_points, c.rubric_version,
           c.justification_rubric_version, c.reason, c.published, c.assessment_publication_id,
           c.author_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
     ORDER BY c.ord;
END
$$;

CREATE FUNCTION collaboration.read_work_grade(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, rubric_version integer,
               justification_rubric_version integer, reason text,
               assessment_publication_id uuid, published_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
  v_scope record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.assignment a
     WHERE a.id = v_scope.assignment_id AND a.institution_id = v_owner.institution_id
       AND NOT a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT c.id, c.grade, lag(c.grade) OVER w, c.points, c.max_points, lag(c.points) OVER w,
           lag(c.max_points) OVER w, c.rubric_version, c.justification_rubric_version, c.reason,
           c.assessment_publication_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_owner.institution_id) c
     WHERE c.published AND c.owner_id = v_owner.owner_id
       AND c.assignment_id = v_scope.assignment_id
    WINDOW w AS (ORDER BY c.ord)
     ORDER BY c.ord;
END
$$;

REVOKE ALL ON FUNCTION collaboration.write_work_grade(text, text, text, boolean, boolean, numeric, numeric, integer),
  collaboration.put_work_grade_for_rubric(text, integer, boolean, uuid, uuid,
    text, text, boolean, boolean, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.put_work_grade_for_rubric(text, integer, boolean, uuid, uuid,
    text, text, boolean, boolean, numeric, numeric) TO ductus_app;
REVOKE ALL ON FUNCTION collaboration.work_grade_chain(text, uuid),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.put_work_grade_for_rubric(text, integer, boolean, uuid, uuid,
  text, text, boolean, boolean, numeric, numeric);
DROP FUNCTION collaboration.read_work_grade_history(text);
DROP FUNCTION collaboration.read_work_grade(text);
DROP FUNCTION collaboration.work_grade_chain(text, uuid);

-- The functions as 20261222250000 made them.
CREATE FUNCTION collaboration.work_grade_chain(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, reason text,
               published boolean, assessment_publication_id uuid, author_id uuid, owner_id uuid,
               assignment_id uuid, recorded_at timestamptz, ord integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH RECURSIVE chain AS (
    SELECT g.id, g.grade, g.points, g.max_points, g.reason, g.published,
           g.assessment_publication_id, g.author_id, g.owner_id, g.assignment_id, g.recorded_at,
           1 AS ord
      FROM collaboration.work_grade g
     WHERE g.document_id = p_document_id AND g.institution_id = p_institution_id
       AND g.replaces_id IS NULL
    UNION ALL
    SELECT g.id, g.grade, g.points, g.max_points, g.reason, g.published,
           g.assessment_publication_id, g.author_id, g.owner_id, g.assignment_id, g.recorded_at,
           c.ord + 1
      FROM collaboration.work_grade g
      JOIN chain c ON g.replaces_id = c.id
     WHERE g.institution_id = p_institution_id
  )
  SELECT c.id, c.grade, lag(c.grade) OVER w, c.points, c.max_points, lag(c.points) OVER w,
         lag(c.max_points) OVER w, c.reason, c.published, c.assessment_publication_id,
         c.author_id, c.owner_id, c.assignment_id, c.recorded_at, c.ord
    FROM chain c
  WINDOW w AS (ORDER BY c.ord)
   ORDER BY c.ord
$$;

CREATE OR REPLACE FUNCTION collaboration.write_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean, p_keep_points boolean,
  p_points numeric, p_max_points numeric
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_scale text[];
  v_latest record;
  v_shown record;
  v_points numeric;
  v_max_points numeric;
  v_justification uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);

  IF p_grade IS NULL OR p_publish IS NULL OR p_keep_points IS NULL
     OR p_grade NOT IN ('1', '2', '3', '4', '5', 'pass', 'fail')
     OR (p_reason IS NOT NULL AND collaboration.is_comment_body(p_reason) IS NOT TRUE) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Points: both or neither, 0 to 1000 with at most one decimal, never above the most.
  IF (p_points IS NULL) <> (p_max_points IS NULL)
     OR (p_keep_points AND p_points IS NOT NULL)
     OR (p_points IS NOT NULL AND (
          p_max_points <= 0 OR p_max_points > 1000 OR p_points < 0 OR p_points > p_max_points
          OR p_points <> round(p_points, 1) OR p_max_points <> round(p_max_points, 1))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The grade scale of the course from its passing rules; 1 to 5 while it states none.
  SELECT array_agg(b.grade) INTO v_scale
    FROM institution.course_grade_band b
   WHERE b.course_id = v_scope.course_id AND b.institution_id = v_scope.institution_id;
  IF NOT (p_grade = ANY (coalesce(v_scale, ARRAY['1', '2', '3', '4', '5']))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  IF NOT app.document_submitted(p_document_id) THEN
    RAISE EXCEPTION 'not submitted' USING ERRCODE = 'ZD409';
  END IF;

  -- The latest row is the one no other row follows; the shown row is the latest published one.
  SELECT g.id, g.grade, g.points, g.max_points, g.published INTO v_latest
    FROM collaboration.work_grade g
   WHERE g.document_id = p_document_id AND g.institution_id = v_scope.institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_grade n
        WHERE n.replaces_id = g.id AND n.institution_id = g.institution_id);
  IF p_keep_points THEN
    v_points := v_latest.points;
    v_max_points := v_latest.max_points;
  ELSE
    v_points := p_points;
    v_max_points := p_max_points;
  END IF;
  IF v_latest.id IS NOT NULL AND v_latest.grade = p_grade
     AND v_latest.points IS NOT DISTINCT FROM v_points
     AND v_latest.max_points IS NOT DISTINCT FROM v_max_points
     AND (NOT p_publish OR v_latest.published) THEN
    RETURN false;
  END IF;
  SELECT c.grade, c.points, c.max_points INTO v_shown
    FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
   WHERE c.published
   ORDER BY c.ord DESC
   LIMIT 1;
  -- A reason is needed for a change of the grade or of points already written (the first
  -- points need none), against the latest row and, when publishing, against the shown row.
  IF p_reason IS NULL
     AND ((v_latest.id IS NOT NULL
           AND (v_latest.grade <> p_grade
                OR (v_latest.points IS NOT NULL
                    AND (v_latest.points IS DISTINCT FROM v_points
                         OR v_latest.max_points IS DISTINCT FROM v_max_points))))
          OR (p_publish AND v_shown.grade IS NOT NULL
              AND (v_shown.grade <> p_grade
                   OR (v_shown.points IS NOT NULL
                       AND (v_shown.points IS DISTINCT FROM v_points
                            OR v_shown.max_points IS DISTINCT FROM v_max_points))))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF (SELECT count(*) FROM collaboration.work_grade g
       WHERE g.document_id = p_document_id AND g.institution_id = v_scope.institution_id) >= 100 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF p_publish THEN
    SELECT p.id INTO v_justification
      FROM collaboration.assessment_publication p
     WHERE p.document_id = p_document_id AND p.institution_id = v_scope.institution_id
       AND NOT EXISTS (
         SELECT 1 FROM collaboration.assessment_publication n
          WHERE n.replaces_id = p.id AND n.institution_id = p.institution_id);
    IF v_justification IS NULL THEN
      RAISE EXCEPTION 'no justification' USING ERRCODE = 'ZD409';
    END IF;
  END IF;

  INSERT INTO collaboration.work_grade (
    institution_id, document_id, assignment_id, owner_id, author_id, grade, points, max_points,
    reason, published, assessment_publication_id, replaces_id
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
    v_scope.actor_id, p_grade, v_points, v_max_points, p_reason, p_publish, v_justification,
    v_latest.id
  );
  RETURN true;
END
$$;

DROP FUNCTION collaboration.write_work_grade(text, text, text, boolean, boolean, numeric, numeric, integer);

CREATE FUNCTION collaboration.read_work_grade_history(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, reason text,
               published boolean, assessment_publication_id uuid, author_id uuid,
               recorded_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);
  RETURN QUERY
    SELECT c.id, c.grade, c.previous_grade, c.points, c.max_points, c.previous_points,
           c.previous_max_points, c.reason, c.published, c.assessment_publication_id,
           c.author_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
     ORDER BY c.ord;
END
$$;

CREATE FUNCTION collaboration.read_work_grade(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, points numeric, max_points numeric,
               previous_points numeric, previous_max_points numeric, reason text,
               assessment_publication_id uuid, published_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_owner record;
  v_scope record;
BEGIN
  SELECT * INTO v_owner FROM collaboration.self_note_scope(p_document_id);
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF NOT EXISTS (
    SELECT 1 FROM institution.assignment a
     WHERE a.id = v_scope.assignment_id AND a.institution_id = v_owner.institution_id
       AND NOT a.is_practice
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY
    SELECT c.id, c.grade, lag(c.grade) OVER w, c.points, c.max_points, lag(c.points) OVER w,
           lag(c.max_points) OVER w, c.reason, c.assessment_publication_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_owner.institution_id) c
     WHERE c.published AND c.owner_id = v_owner.owner_id
       AND c.assignment_id = v_scope.assignment_id
    WINDOW w AS (ORDER BY c.ord)
     ORDER BY c.ord;
END
$$;

REVOKE ALL ON FUNCTION collaboration.work_grade_chain(text, uuid),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) TO ductus_app;

ALTER TABLE collaboration.work_grade DROP CONSTRAINT work_grade_rubric_version_check;
ALTER TABLE collaboration.work_grade DROP COLUMN rubric_version;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
