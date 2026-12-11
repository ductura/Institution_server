-- migrate:up
-- NF-N-OCJENA-SRV (Ductus#2064): the grade of a graded (not practice) work, as the teacher of the
-- work writes it, and its publication to the student together with the justification
-- (collaboration.assessment_publication, NF-N-OBRAZ-SRV). The grade is a working grade, never the
-- official or final one: the official grade is entered in ISVU (Daniel 6 Dec 2026, PG-10). Its
-- value is one of the grades of the course's grade scale (institution.course_grade_band, the
-- course passing rules), or 1 to 5 while the course has none; it is never computed from the
-- rubric, the levels, the points or the evidence: only the teacher's explicit value is stored.
--
-- Append-only, with its history: every change is a new row that names the row it replaces, with
-- who (author), when, the old and the new value and the reason; a row is never changed. A change
-- of the value needs a reason; the first grade does not. The student sees nothing before the
-- first publication (§5.5), and then only the published rows; an unpublished draft change stays
-- with the teachers of the work until it is published. A publication needs a published
-- justification of the work and names the latest one. No sum, average, ranking or sanction is
-- computed from a grade, and nothing here touches the submission or the evidence.
--
-- Access only from the relation to the work (C-23), as the justification: the teacher of the work
-- through the course or its seminar group writes and reads the history; the student owner reads
-- the published grade and its published history. Another teacher, a co-mentor or committee member
-- by work grant, an administrator (who never sees the value) and a student of another course are
-- refused. Retention: the grade belongs to the submitted work (data class 16, Ductus
-- docs/privacy/06-klase-podataka.md); its period waits for D-30, like the work's, and it is
-- removed together with the work by the orphan sweep below, unless the work, its student or its
-- assignment is under a legal hold.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.work_grade (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NOT NULL,
  grade text NOT NULL CHECK (grade IN ('1', '2', '3', '4', '5', 'pass', 'fail')),
  reason text CHECK (reason IS NULL OR collaboration.is_comment_body(reason)),
  -- Whether this row's grade is shown to the student; a published row names the justification.
  published boolean NOT NULL,
  assessment_publication_id uuid,
  -- The earlier row of the same work this one follows; null for the first one.
  replaces_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (id),
  UNIQUE (id, institution_id),
  -- A row is followed at most once, so the history of a work is one chain.
  UNIQUE (replaces_id),
  CHECK (author_id <> owner_id),
  CHECK (replaces_id IS DISTINCT FROM id),
  CHECK (published = (assessment_publication_id IS NOT NULL)),
  FOREIGN KEY (replaces_id, institution_id)
    REFERENCES collaboration.work_grade (id, institution_id),
  FOREIGN KEY (assessment_publication_id, institution_id)
    REFERENCES collaboration.assessment_publication (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (author_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_grade_work ON collaboration.work_grade (document_id, institution_id);
COMMENT ON TABLE collaboration.work_grade IS
  'Working grade of a graded work (NF-N-OCJENA-SRV), append-only; not the official grade (ISVU). Data class 16; retention waits for D-30.';

ALTER TABLE collaboration.work_grade ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.work_grade FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the table.
CREATE POLICY work_grade_owner ON collaboration.work_grade
  TO ductus_identity USING (true) WITH CHECK (true);

-- Append-only: a stored row is never changed. Only the orphan sweep removes rows.
CREATE FUNCTION collaboration.work_grade_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'work grade is append-only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER work_grade_append_only
  BEFORE UPDATE ON collaboration.work_grade
  FOR EACH ROW EXECUTE FUNCTION collaboration.work_grade_append_only();

-- The teacher of a graded work, by the same relation and lock order as the publication of its
-- justification (20261222020000): the course teacher of the work, or the open teacher of the
-- seminar group of its student. Anything else is ZD403, the same for an unknown work. Not
-- callable by any runtime role.
CREATE FUNCTION collaboration.work_grade_teacher(p_document_id text)
RETURNS TABLE (institution_id uuid, assignment_id uuid, course_id uuid, owner_id uuid, actor_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_course_id uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  SELECT a.course_id INTO v_course_id FROM institution.assignment a
   WHERE a.id = v_scope.assignment_id AND a.institution_id = v_scope.institution_id
     AND NOT a.is_practice
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF NOT institution.lock_assignment_teacher(v_scope.assignment_id)
     OR NOT institution.actor_course_work(v_scope.assignment_id, v_scope.principal_id) THEN
    IF v_course_id IS NULL OR institution.lock_teacher_role(v_actor.user_id) IS NULL THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    PERFORM 1
      FROM institution.seminar_group_teacher t
      JOIN institution.seminar_group_member m
        ON m.group_id = t.group_id AND m.course_id = t.course_id
       AND m.institution_id = t.institution_id
     WHERE t.institution_id = v_scope.institution_id AND t.course_id = v_course_id
       AND t.user_id = v_actor.user_id AND t.valid_to IS NULL
       AND m.user_id = v_scope.principal_id AND m.valid_to IS NULL
     FOR SHARE OF t, m;
    IF NOT FOUND OR NOT institution.lock_assignment_student(v_scope.assignment_id, v_scope.principal_id)
       OR NOT institution.actor_group_work(v_scope.assignment_id, v_scope.principal_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  IF collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  RETURN QUERY SELECT v_scope.institution_id, v_scope.assignment_id, v_course_id,
                      v_scope.principal_id, v_actor.user_id;
END
$$;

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

-- Extend the shared sweep (as 20261222020000) with the grades of a work that is gone. A grade
-- names a justification of the same work, so it is removed first.
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a
            UNION SELECT g.document_id, g.institution_id FROM collaboration.work_grade g) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id
              UNION SELECT g.owner_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT g.assignment_id FROM collaboration.work_grade g
               WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_grade g
          WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id);
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.work_grade g
     WHERE g.document_id = w.document_id AND g.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.purge_orphan_work_data() RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  w record;
  v_rows bigint := 0;
BEGIN
  FOR w IN
    SELECT k.document_id, k.institution_id
      FROM (SELECT n.document_id, n.institution_id FROM collaboration.work_self_note n
            UNION SELECT s.document_id, s.institution_id FROM collaboration.work_item_seen s
            UNION SELECT m.document_id, m.institution_id FROM collaboration.work_message m
            UNION SELECT t.document_id, t.institution_id FROM collaboration.teacher_note t
            UNION SELECT l.document_id, l.institution_id FROM collaboration.live_state l
            UNION SELECT r.document_id, r.institution_id FROM collaboration.revision_request r
            UNION SELECT c.document_id, c.institution_id FROM collaboration.teacher_working_criterion c
            UNION SELECT e.document_id, e.institution_id FROM collaboration.direct_edit_setting e
            UNION SELECT e.document_id, e.institution_id FROM collaboration.teacher_edit e
            UNION SELECT v.document_id, v.institution_id FROM collaboration.work_review v
            UNION SELECT r.document_id, r.institution_id FROM collaboration.work_rubric_level r
            UNION SELECT p.document_id, p.institution_id FROM collaboration.work_plan p
            UNION SELECT pv.document_id, pv.institution_id FROM collaboration.work_plan_version pv
            UNION SELECT r.document_id, r.institution_id FROM collaboration.exercise_rubric_publication r
            UNION SELECT a.document_id, a.institution_id FROM collaboration.assessment_publication a) k
      LEFT JOIN LATERAL collaboration.document_scope(k.document_id) d ON true
     WHERE d.institution_id IS DISTINCT FROM k.institution_id
     ORDER BY k.institution_id, k.document_id
  LOOP
    -- The document may have appeared since the candidates were read.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM collaboration.document_scope(w.document_id) d WHERE d.institution_id = w.institution_id);
    -- A work under an open legal hold, on itself, a student or an assignment
    -- of its rows, is neither counted nor removed.
    CONTINUE WHEN app.is_on_legal_hold('work', w.document_id) OR EXISTS (
      SELECT 1
        FROM (SELECT n.owner_id FROM collaboration.work_self_note n
               WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id
              UNION SELECT s.viewer_id FROM collaboration.work_item_seen s
               WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id
              UNION SELECT m.owner_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.owner_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.owner_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.owner_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.owner_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.owner_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.owner_id FROM collaboration.work_plan p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id
              UNION SELECT pv.owner_id FROM collaboration.work_plan_version pv
               WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id
              UNION SELECT r.owner_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT a.owner_id FROM collaboration.assessment_publication a
               WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id) o (student_id)
       WHERE app.is_on_legal_hold('student', o.student_id::text)
    ) OR EXISTS (
      SELECT 1
        FROM (SELECT m.assignment_id FROM collaboration.work_message m
               WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id
              UNION SELECT t.assignment_id FROM collaboration.teacher_note t
               WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id
              UNION SELECT l.assignment_id FROM collaboration.live_state l
               WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.revision_request r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT c.assignment_id FROM collaboration.teacher_working_criterion c
               WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.direct_edit_setting e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT e.assignment_id FROM collaboration.teacher_edit e
               WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id
              UNION SELECT v.assignment_id FROM collaboration.work_review v
               WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.work_rubric_level r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT r.assignment_id FROM collaboration.exercise_rubric_publication r
               WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id
              UNION SELECT p.assignment_id FROM collaboration.assessment_publication p
               WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id) a (assignment_id)
       WHERE app.is_on_legal_hold('assignment', a.assignment_id::text)
    );
    v_rows := v_rows
      + (SELECT count(*) FROM collaboration.work_self_note n
          WHERE n.document_id = w.document_id AND n.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_item_seen s
          WHERE s.document_id = w.document_id AND s.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_message m
          WHERE m.document_id = w.document_id AND m.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_note t
          WHERE t.document_id = w.document_id AND t.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.live_state l
          WHERE l.document_id = w.document_id AND l.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_request_version rv
           JOIN collaboration.revision_request r ON r.id = rv.request_id AND r.institution_id = rv.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.revision_response rs
           JOIN collaboration.revision_request r ON r.id = rs.request_id AND r.institution_id = rs.institution_id
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_working_criterion c
          WHERE c.document_id = w.document_id AND c.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.direct_edit_setting_change ec
          WHERE ec.document_id = w.document_id AND ec.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.teacher_edit e
          WHERE e.document_id = w.document_id AND e.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_review v
          WHERE v.document_id = w.document_id AND v.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_rubric_level r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan p
          WHERE p.document_id = w.document_id AND p.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.work_plan_version pv
          WHERE pv.document_id = w.document_id AND pv.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.exercise_rubric_publication r
          WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id)
      + (SELECT count(*) FROM collaboration.assessment_publication a
          WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id);
    PERFORM collaboration.delete_work_self_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_items_seen(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_messages(w.document_id, w.institution_id);
    PERFORM collaboration.delete_teacher_notes(w.document_id, w.institution_id);
    PERFORM collaboration.delete_live_state(w.document_id, w.institution_id);
    PERFORM collaboration.delete_revision_requests(w.document_id, w.institution_id);
    PERFORM collaboration.delete_working_criteria(w.document_id, w.institution_id);
    PERFORM collaboration.delete_direct_edit(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_reviews(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_rubric_levels(w.document_id, w.institution_id);
    PERFORM collaboration.delete_work_plans(w.document_id, w.institution_id);
    DELETE FROM collaboration.exercise_rubric_publication r
     WHERE r.document_id = w.document_id AND r.institution_id = w.institution_id;
    DELETE FROM collaboration.assessment_publication a
     WHERE a.document_id = w.document_id AND a.institution_id = w.institution_id;
  END LOOP;
  RETURN v_rows;
END
$$;

DROP FUNCTION collaboration.read_work_grade(text);
DROP FUNCTION collaboration.read_work_grade_history(text);
DROP FUNCTION collaboration.put_work_grade(text, text, text, boolean);
DROP FUNCTION collaboration.work_grade_chain(text, uuid);
DROP FUNCTION collaboration.work_grade_teacher(text);
DROP TABLE collaboration.work_grade;
DROP FUNCTION collaboration.work_grade_append_only();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
