-- migrate:up
-- OCJ-BODOVI-SRV (Ductus#2071, Daniel 11 Dec 2026): next to the working grade of a graded work
-- (collaboration.work_grade, NF-N-OCJENA-SRV) the teacher of the work may write points: the
-- number of points and the most points of the work, each from 0 to 1000 with at most one
-- decimal, the points never above the most. Points are only ever the teacher's explicit values:
-- they are never computed from the rubric, the levels, the evidence or the process (Ductus
-- PRODUCT.md §5 rules 2, 7 and 13; D-130, D-135), and nothing is computed from them: no sum,
-- average or rank over students. Like the grade they are a working value, never the official
-- grade (ISVU).
--
-- Points live on the same append-only row as the grade, so they share its history, reasons,
-- publication and access: every change is a new row naming the row it replaces; the student sees
-- points only on published rows; an administrator, another teacher and a co-mentor see nothing;
-- a practice work is refused like for the grade. The first points of a work need no reason
-- (like the first grade); a change or a removal of points does, against the latest row and, when
-- publishing, against the points the student sees. The four-argument put_work_grade (the route
-- without points) keeps the points of the latest row, so a client that sends no points never
-- removes them; the six-argument one sets them, null and null for none.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE collaboration.work_grade ADD COLUMN points numeric(5, 1);
ALTER TABLE collaboration.work_grade ADD COLUMN max_points numeric(5, 1);
ALTER TABLE collaboration.work_grade
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_grade_points_check CHECK (
    (points IS NULL AND max_points IS NULL)
    OR (max_points > 0 AND max_points <= 1000 AND points >= 0 AND points <= max_points)
  );
COMMENT ON COLUMN collaboration.work_grade.points IS
  'Points the teacher wrote (OCJ-BODOVI-SRV); never computed. Null with max_points when none.';
COMMENT ON COLUMN collaboration.work_grade.max_points IS
  'The most points of the work as the teacher wrote it; null with points when none.';

-- The rows of one work in the order of its chain, each with the grade and points of the row
-- before it. Not callable by any runtime role.
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.read_work_grade_history(text);
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.read_work_grade(text);
-- squawk-ignore ban-drop-function
DROP FUNCTION collaboration.work_grade_chain(text, uuid);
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

-- The one writer of a grade row. p_keep_points takes the points of the latest row (and needs
-- null p_points and p_max_points); otherwise p_points and p_max_points are the points, both null
-- for none. Everything else as put_work_grade of 20261222040000. Not callable by any runtime role.
CREATE FUNCTION collaboration.write_work_grade(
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

-- The route without points: the grade as before, the points of the latest row kept.
CREATE OR REPLACE FUNCTION collaboration.put_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT collaboration.write_work_grade(p_document_id, p_grade, p_reason, p_publish, true,
                                        NULL, NULL)
$$;

-- The route with points: p_points and p_max_points are the points, both null for none.
CREATE FUNCTION collaboration.put_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean, p_points numeric,
  p_max_points numeric
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT collaboration.write_work_grade(p_document_id, p_grade, p_reason, p_publish, false,
                                        p_points, p_max_points)
$$;

-- The teacher of the work reads the whole history of its grade and points, oldest first.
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

-- Only the student owner of a graded work reads its published grade rows, oldest first, each with
-- the grade and points published before it. Never an unpublished draft or the author.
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
  collaboration.write_work_grade(text, text, text, boolean, boolean, numeric, numeric),
  collaboration.put_work_grade(text, text, text, boolean, numeric, numeric),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.put_work_grade(text, text, text, boolean, numeric, numeric),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION collaboration.put_work_grade(text, text, text, boolean, numeric, numeric);
DROP FUNCTION collaboration.read_work_grade_history(text);
DROP FUNCTION collaboration.read_work_grade(text);
DROP FUNCTION collaboration.put_work_grade(text, text, text, boolean);
DROP FUNCTION collaboration.write_work_grade(text, text, text, boolean, boolean, numeric, numeric);
DROP FUNCTION collaboration.work_grade_chain(text, uuid);

-- The functions as 20261222040000 made them.
-- The rows of one work in the order of its chain, each with the grade of the row before it.
-- Not callable by any runtime role.
CREATE FUNCTION collaboration.work_grade_chain(p_document_id text, p_institution_id uuid)
RETURNS TABLE (id uuid, grade text, previous_grade text, reason text, published boolean,
               assessment_publication_id uuid, author_id uuid, owner_id uuid,
               assignment_id uuid, recorded_at timestamptz, ord integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH RECURSIVE chain AS (
    SELECT g.id, g.grade, g.reason, g.published, g.assessment_publication_id, g.author_id,
           g.owner_id, g.assignment_id, g.recorded_at, 1 AS ord
      FROM collaboration.work_grade g
     WHERE g.document_id = p_document_id AND g.institution_id = p_institution_id
       AND g.replaces_id IS NULL
    UNION ALL
    SELECT g.id, g.grade, g.reason, g.published, g.assessment_publication_id, g.author_id,
           g.owner_id, g.assignment_id, g.recorded_at, c.ord + 1
      FROM collaboration.work_grade g
      JOIN chain c ON g.replaces_id = c.id
     WHERE g.institution_id = p_institution_id
  )
  SELECT c.id, c.grade, lag(c.grade) OVER (ORDER BY c.ord), c.reason, c.published,
         c.assessment_publication_id, c.author_id, c.owner_id, c.assignment_id, c.recorded_at,
         c.ord
    FROM chain c
   ORDER BY c.ord
$$;

-- The teacher of the work sets its working grade and, if asked, publishes it. p_grade is one of
-- the grades of the course's grade scale, or 1 to 5 while the course has none; p_reason is the
-- teacher's own text or null and is needed for a change of the value, both against the latest
-- row and, when publishing, against the grade the student sees. p_publish shows the grade to the
-- student and needs a published justification of the work. The same grade again (and no
-- publication asked, or one already made) is a retry that adds nothing. Only a submitted work
-- is graded; a work has at most 100 rows. Answers whether a row was added.
CREATE FUNCTION collaboration.put_work_grade(
  p_document_id text, p_grade text, p_reason text, p_publish boolean
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_scale text[];
  v_latest record;
  v_shown text;
  v_justification uuid;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);

  IF p_grade IS NULL OR p_publish IS NULL
     OR p_grade NOT IN ('1', '2', '3', '4', '5', 'pass', 'fail')
     OR (p_reason IS NOT NULL AND collaboration.is_comment_body(p_reason) IS NOT TRUE) THEN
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

  -- The latest row is the one no other row follows; the shown grade is the latest published one.
  SELECT g.id, g.grade, g.published INTO v_latest
    FROM collaboration.work_grade g
   WHERE g.document_id = p_document_id AND g.institution_id = v_scope.institution_id
     AND NOT EXISTS (
       SELECT 1 FROM collaboration.work_grade n
        WHERE n.replaces_id = g.id AND n.institution_id = g.institution_id);
  IF FOUND AND v_latest.grade = p_grade AND (NOT p_publish OR v_latest.published) THEN
    RETURN false;
  END IF;
  SELECT c.grade INTO v_shown
    FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
   WHERE c.published
   ORDER BY c.ord DESC
   LIMIT 1;
  IF p_reason IS NULL
     AND ((v_latest.id IS NOT NULL AND v_latest.grade <> p_grade)
          OR (p_publish AND v_shown IS NOT NULL AND v_shown <> p_grade)) THEN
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
    institution_id, document_id, assignment_id, owner_id, author_id, grade, reason, published,
    assessment_publication_id, replaces_id
  ) VALUES (
    v_scope.institution_id, p_document_id, v_scope.assignment_id, v_scope.owner_id,
    v_scope.actor_id, p_grade, p_reason, p_publish, v_justification, v_latest.id
  );
  RETURN true;
END
$$;

-- The teacher of the work reads the whole history of its grade, oldest first: who, when, the old
-- and the new value, the reason and whether the row was published. No row before the first grade.
CREATE FUNCTION collaboration.read_work_grade_history(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, reason text, published boolean,
               assessment_publication_id uuid, author_id uuid, recorded_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.work_grade_teacher(p_document_id);
  RETURN QUERY
    SELECT c.id, c.grade, c.previous_grade, c.reason, c.published, c.assessment_publication_id,
           c.author_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_scope.institution_id) c
     ORDER BY c.ord;
END
$$;

-- Only the student owner of a graded work reads its published grade rows, oldest first, each with
-- the grade published before it. No row before the first publication; never an unpublished draft
-- or the author.
CREATE FUNCTION collaboration.read_work_grade(p_document_id text)
RETURNS TABLE (id uuid, grade text, previous_grade text, reason text,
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
    SELECT c.id, c.grade, lag(c.grade) OVER (ORDER BY c.ord), c.reason,
           c.assessment_publication_id, c.recorded_at
      FROM collaboration.work_grade_chain(p_document_id, v_owner.institution_id) c
     WHERE c.published AND c.owner_id = v_owner.owner_id
       AND c.assignment_id = v_scope.assignment_id
     ORDER BY c.ord;
END
$$;

REVOKE ALL ON FUNCTION collaboration.work_grade_append_only(),
  collaboration.work_grade_teacher(text),
  collaboration.work_grade_chain(text, uuid),
  collaboration.put_work_grade(text, text, text, boolean),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.put_work_grade(text, text, text, boolean),
  collaboration.read_work_grade_history(text),
  collaboration.read_work_grade(text) TO ductus_app;


ALTER TABLE collaboration.work_grade DROP CONSTRAINT work_grade_points_check;
ALTER TABLE collaboration.work_grade DROP COLUMN max_points;
ALTER TABLE collaboration.work_grade DROP COLUMN points;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
