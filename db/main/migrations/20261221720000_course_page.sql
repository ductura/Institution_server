-- migrate:up
-- KOL-SRV-MODEL (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija", variant b; field list of the
-- Design Studio draft, c.7464143671): what the course page shows besides the course itself. Expand
-- only: five new tables and one reader. Nothing existing changes.
--
-- Every field the source does not state stays null. No column has a default, so nothing is ever
-- invented: an unknown ECTS is null, not 0, and an unknown semester is null, not winter.
--
--   institution.course_profile             the course's metadata: ECTS, semester, mandatory or
--                   elective, the holder's display name, links (syllabus, Merlin, Studomat, exam
--                   terms) and where they came from (ISVU public pages or the teacher) and when
--   institution.course_teaching_hours      hours per form of teaching (P, S, V, and any other the
--                   source names: A, L, K, TJ, field work, clinical exercises), in the source's order
--   institution.course_assessment          how the course is passed: pass threshold, condition for the
--                   signature, condition for the exam, validity of a passed part, who entered it (as a
--                   role) and when; no row means the course has no rules yet
--   institution.course_assessment_element  the parts of the assessment: name, points or share in %,
--                   threshold, week and/or date
--   institution.course_grade_band          the grade scale: the least points for each grade, or only
--                   pass and fail
--   institution.course_page(course)        the reader: the course, its metadata and its rules
--
-- Who may read comes from the relation, never the role alone (C-23): a student with an open
-- membership of the course, its holder or a member of its teaching team (a confirmed teacher of the
-- institution, institution.is_course_team_member), always within the reader's own institution.
-- Anyone else, an unknown and a null course get the same ZD403. Nothing here writes: entering the
-- rules is KOL-SRV-PRAVILA, so the web process has no privilege on the tables at all.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- Free text of a rule (a condition, the validity of a part): 1 to 2000 characters with a non-space,
-- line breaks allowed; no other control, bidirectional or zero-width character.
CREATE FUNCTION institution.is_course_rule_text(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT length(p_text) BETWEEN 1 AND 2000
     AND p_text !~ '[\x0001-\x0009\x000B-\x001F\x007F-\x009F\x00AD\x034F\x061C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\U000E0000-\U000E007F]'
     AND p_text ~ '[^\s\x00A0\x034F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\U000E0000-\U000E0FFF]'
$$;
REVOKE ALL ON FUNCTION institution.is_course_rule_text(text) FROM PUBLIC;

-- A link of the course page: https only, at most 2000 characters, no space or control character.
CREATE FUNCTION institution.is_course_link(p_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT length(p_url) BETWEEN 9 AND 2000
     AND p_url ~ '^https://[^/?#@\s]+'
     AND p_url !~ '[\s\x0001-\x001F\x007F-\x009F\x00AD\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF]'
$$;
REVOKE ALL ON FUNCTION institution.is_course_link(text) FROM PUBLIC;

CREATE TABLE institution.course_profile (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  ects numeric(4, 1) CHECK (ects > 0 AND ects <= 120),
  semester text CHECK (semester IN ('winter', 'summer', 'full_year')),
  course_status text CHECK (course_status IN ('mandatory', 'elective')),
  holder_name text CHECK (institution.is_plain_label(holder_name)),
  syllabus_url text CHECK (institution.is_course_link(syllabus_url)),
  merlin_url text CHECK (institution.is_course_link(merlin_url)),
  studomat_url text CHECK (institution.is_course_link(studomat_url)),
  exam_terms_url text CHECK (institution.is_course_link(exam_terms_url)),
  source text CHECK (source IN ('isvu_public', 'teacher')),
  retrieved_at timestamptz,
  PRIMARY KEY (institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id)
);
ALTER TABLE institution.course_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_profile FORCE ROW LEVEL SECURITY;
CREATE POLICY course_profile_owner ON institution.course_profile
  TO ductus_identity USING (true) WITH CHECK (true);

-- The forms of teaching are not a closed list; the position keeps the source's order.
CREATE TABLE institution.course_teaching_hours (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  form text NOT NULL CHECK (institution.is_plain_label(form) AND length(form) <= 40),
  hours numeric(5, 1) CHECK (hours >= 0 AND hours <= 2000),
  PRIMARY KEY (institution_id, course_id, position),
  UNIQUE (institution_id, course_id, form),
  FOREIGN KEY (institution_id, course_id) REFERENCES institution.course_profile (institution_id, course_id)
);
ALTER TABLE institution.course_teaching_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_teaching_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY course_teaching_hours_owner ON institution.course_teaching_hours
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE institution.course_assessment (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  pass_threshold numeric(6, 2) CHECK (pass_threshold >= 0),
  pass_threshold_unit text CHECK (pass_threshold_unit IN ('points', 'percent')),
  signature_condition text CHECK (institution.is_course_rule_text(signature_condition)),
  exam_condition text CHECK (institution.is_course_rule_text(exam_condition)),
  partial_validity text CHECK (institution.is_course_rule_text(partial_validity)),
  entered_by_role text CHECK (entered_by_role IN ('holder', 'teacher')),
  entered_at timestamptz,
  PRIMARY KEY (institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  -- A threshold is a number with its unit, or nothing.
  CHECK ((pass_threshold IS NULL) = (pass_threshold_unit IS NULL)),
  CHECK (pass_threshold_unit IS DISTINCT FROM 'percent' OR pass_threshold <= 100)
);
ALTER TABLE institution.course_assessment ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_assessment FORCE ROW LEVEL SECURITY;
CREATE POLICY course_assessment_owner ON institution.course_assessment
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE institution.course_assessment_element (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 50),
  name text CHECK (institution.is_plain_label(name)),
  points numeric(6, 2) CHECK (points >= 0),
  share_percent numeric(5, 2) CHECK (share_percent >= 0 AND share_percent <= 100),
  threshold numeric(6, 2) CHECK (threshold >= 0),
  threshold_unit text CHECK (threshold_unit IN ('points', 'percent')),
  week smallint CHECK (week BETWEEN 1 AND 60),
  due_on date CHECK (due_on BETWEEN DATE '2000-01-01' AND DATE '2999-12-31'),
  PRIMARY KEY (institution_id, course_id, position),
  FOREIGN KEY (institution_id, course_id) REFERENCES institution.course_assessment (institution_id, course_id),
  CHECK ((threshold IS NULL) = (threshold_unit IS NULL)),
  CHECK (threshold_unit IS DISTINCT FROM 'percent' OR threshold <= 100)
);
ALTER TABLE institution.course_assessment_element ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_assessment_element FORCE ROW LEVEL SECURITY;
CREATE POLICY course_assessment_element_owner ON institution.course_assessment_element
  TO ductus_identity USING (true) WITH CHECK (true);

-- A grade 1 to 5, or pass and fail alone; each at most once per course.
CREATE TABLE institution.course_grade_band (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  grade text NOT NULL CHECK (grade IN ('1', '2', '3', '4', '5', 'pass', 'fail')),
  min_points numeric(6, 2) CHECK (min_points >= 0),
  PRIMARY KEY (institution_id, course_id, grade),
  FOREIGN KEY (institution_id, course_id) REFERENCES institution.course_assessment (institution_id, course_id)
);
ALTER TABLE institution.course_grade_band ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_grade_band FORCE ROW LEVEL SECURITY;
CREATE POLICY course_grade_band_owner ON institution.course_grade_band
  TO ductus_identity USING (true) WITH CHECK (true);

-- The relation of a user to a course of the user's own institution: 'student', 'teacher' or null.
-- A student is an open student member; a teacher is the open holder or a member of the teaching team,
-- in both cases with a confirmed teacher role (institution.is_confirmed_teacher). The institution is
-- the user's, never a parameter. Called only by the reader below, with the session's user.
CREATE FUNCTION institution.course_page_relation(p_user_id uuid, p_course_id uuid)
RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM institution.course c
                       JOIN identity.user_account u ON u.institution_id = c.institution_id
                      WHERE c.id = p_course_id AND u.id = p_user_id) THEN NULL
    WHEN EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.user_id = p_user_id
                    AND m.role = 'student' AND m.member_to IS NULL) THEN 'student'
    WHEN institution.is_course_team_member(p_user_id, p_course_id)
      OR (institution.is_confirmed_teacher(p_user_id, p_course_id)
          AND EXISTS (SELECT 1 FROM institution.course_holder h
                       WHERE h.course_id = p_course_id AND h.user_id = p_user_id
                         AND h.valid_to IS NULL)) THEN 'teacher'
  END
$$;
REVOKE ALL ON FUNCTION institution.course_page_relation(uuid, uuid) FROM PUBLIC;

-- The course page of a course, for its student, holder or team. One row; the rules are null (every
-- assessment column, elements and grade_scale) when the course has none, the metadata columns are
-- null when the source does not state them. Elements and the grade scale come as JSON arrays in
-- order (position; grade 5 to 1, then pass, fail).
CREATE FUNCTION institution.course_page(p_course_id uuid)
RETURNS TABLE (
  relation text,
  course_id uuid,
  name text,
  academic_year text,
  ects numeric,
  semester text,
  course_status text,
  holder_name text,
  hours jsonb,
  syllabus_url text,
  merlin_url text,
  studomat_url text,
  exam_terms_url text,
  source text,
  retrieved_at timestamptz,
  has_assessment boolean,
  pass_threshold numeric,
  pass_threshold_unit text,
  signature_condition text,
  exam_condition text,
  partial_validity text,
  entered_by_role text,
  entered_at timestamptz,
  elements jsonb,
  grade_scale jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_relation text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_relation := institution.course_page_relation(v_user, p_course_id);
  IF v_relation IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  SELECT v_relation, c.id, c.name, c.academic_year,
    p.ects, p.semester, p.course_status, p.holder_name,
    coalesce((SELECT jsonb_agg(jsonb_build_object('form', h.form, 'hours', h.hours) ORDER BY h.position)
                FROM institution.course_teaching_hours h
               WHERE h.institution_id = c.institution_id AND h.course_id = c.id), '[]'::jsonb),
    p.syllabus_url, p.merlin_url, p.studomat_url, p.exam_terms_url, p.source, p.retrieved_at,
    a.course_id IS NOT NULL,
    a.pass_threshold, a.pass_threshold_unit, a.signature_condition, a.exam_condition,
    a.partial_validity, a.entered_by_role, a.entered_at,
    CASE WHEN a.course_id IS NOT NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'name', e.name, 'points', e.points, 'sharePercent', e.share_percent,
                  'threshold', e.threshold, 'thresholdUnit', e.threshold_unit,
                  'week', e.week, 'dueOn', e.due_on) ORDER BY e.position)
                  FROM institution.course_assessment_element e
                 WHERE e.institution_id = c.institution_id AND e.course_id = c.id), '[]'::jsonb)
    END,
    CASE WHEN a.course_id IS NOT NULL THEN
      coalesce((SELECT jsonb_agg(jsonb_build_object('grade', g.grade, 'minPoints', g.min_points)
                  ORDER BY array_position(ARRAY['5', '4', '3', '2', '1', 'pass', 'fail'], g.grade))
                  FROM institution.course_grade_band g
                 WHERE g.institution_id = c.institution_id AND g.course_id = c.id), '[]'::jsonb)
    END
  FROM institution.course c
  LEFT JOIN institution.course_profile p ON p.institution_id = c.institution_id AND p.course_id = c.id
  LEFT JOIN institution.course_assessment a ON a.institution_id = c.institution_id AND a.course_id = c.id
  WHERE c.id = p_course_id AND c.institution_id = v_institution;
END
$$;
REVOKE ALL ON FUNCTION institution.course_page(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.course_page(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.course_page(uuid);
DROP FUNCTION institution.course_page_relation(uuid, uuid);
DROP TABLE institution.course_grade_band;
DROP TABLE institution.course_assessment_element;
DROP TABLE institution.course_assessment;
DROP TABLE institution.course_teaching_hours;
DROP TABLE institution.course_profile;
DROP FUNCTION institution.is_course_link(text);
DROP FUNCTION institution.is_course_rule_text(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
