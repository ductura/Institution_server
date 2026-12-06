-- migrate:up
-- KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026, "Stranica kolegija", variant b):
-- the teacher enters and changes how a course is passed ("Kako se polaže"), the rules of
-- KOL-SRV-MODEL (20261221720000). Expand only: helpers and two definers; no table changes.
--
--   institution.course_rules_editor(course)            the caller's writing role for the course,
--                   'holder' or 'teacher' (a member of its teaching team), or a refusal
--   institution.set_course_passing_rules(course, rules) replaces the rules of the course with the
--                   given ones, all at once; the same rules again change nothing (idempotent), and
--                   rules with nothing in them remove the rules (the course has none again)
--
-- Who may write comes from the relation, never the role alone (C-23): the open holder of the
-- course or an open teacher of the course itself (institution.is_course_team_teacher), both with a
-- confirmed teacher role, within the caller's own institution. A course that is not in the caller's
-- institution, an unknown and a null course are ZD404; anyone else of the institution (a student, a
-- teacher of only a seminar group of the course, a teacher of another course, an administrator) is
-- ZD403. The narrower choice follows the management of groups (20261119170000).
--
-- The rules (ZD422 when broken): every share 0 to 100 and, when every element has a share, their
-- sum at most 100; a threshold in points at most the points of its element, the threshold for
-- passing in points at most the sum of the points when every element has points; a percent at
-- most 100; the grade scale rising (more points for a better grade, more for pass than fail), each
-- grade once, grades 1 to 5 or pass and fail, never both; at most two decimals. A text is counted
-- twice: at most its limit in characters (is_plain_label, is_course_rule_text) and at most the
-- same number of UTF-16 code units, the unit of the contract's maxLength, so a text with
-- characters outside the BMP that the database would keep can never break the readers' contract.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD404 no such course, ZD422 rules.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- The length of a text in UTF-16 code units: a character outside the BMP counts twice.
CREATE FUNCTION institution.utf16_length(p_text text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT length(p_text) + length(regexp_replace(p_text, '[^\U00010000-\U0010FFFF]', '', 'g'))
$$;
REVOKE ALL ON FUNCTION institution.utf16_length(text) FROM PUBLIC;

-- An amount of the rules: a JSON number from 0 to p_max with at most two decimals, or JSON null.
CREATE FUNCTION institution.is_course_rule_amount(p_value jsonb, p_max numeric) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_value IS NOT NULL AND (jsonb_typeof(p_value) = 'null'
    OR (jsonb_typeof(p_value) = 'number'
        AND (p_value #>> '{}')::numeric BETWEEN 0 AND p_max
        AND (p_value #>> '{}')::numeric * 100 = trunc((p_value #>> '{}')::numeric * 100)))
$$;
REVOKE ALL ON FUNCTION institution.is_course_rule_amount(jsonb, numeric) FROM PUBLIC;

-- A threshold of the rules, a value with its unit: both JSON null, or a number with the unit points
-- or percent (at most 100).
CREATE FUNCTION institution.is_course_rule_threshold(p_value jsonb, p_unit jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_value IS NOT NULL AND p_unit IS NOT NULL
    AND ((jsonb_typeof(p_value) = 'null' AND jsonb_typeof(p_unit) = 'null')
      OR (jsonb_typeof(p_value) = 'number'
          AND jsonb_typeof(p_unit) = 'string' AND p_unit #>> '{}' IN ('points', 'percent')
          AND institution.is_course_rule_amount(p_value,
                CASE p_unit #>> '{}' WHEN 'percent' THEN 100 ELSE 9999.99 END)))
$$;
REVOKE ALL ON FUNCTION institution.is_course_rule_threshold(jsonb, jsonb) FROM PUBLIC;

-- A text of the rules: null, or a JSON string that passes p_rule text and has at most p_max UTF-16
-- code units (the database counts characters, the contract code units; both must hold).
CREATE FUNCTION institution.is_course_rule_string(p_value jsonb, p_label boolean, p_max integer)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT p_value IS NOT NULL AND (jsonb_typeof(p_value) = 'null'
    OR (jsonb_typeof(p_value) = 'string'
        AND institution.utf16_length(p_value #>> '{}') <= p_max
        AND coalesce(CASE WHEN p_label THEN institution.is_plain_label(p_value #>> '{}')
                          ELSE institution.is_course_rule_text(p_value #>> '{}') END, false)))
$$;
REVOKE ALL ON FUNCTION institution.is_course_rule_string(jsonb, boolean, integer) FROM PUBLIC;

-- Whether p_rules are rules the course may have (the rules in the header). The shape is the
-- contract's: exactly the seven members, elements and gradeScale arrays, every other member null
-- or its value; a threshold is a value and its unit side by side (threshold and thresholdUnit,
-- passThreshold and passThresholdUnit), as in the tables.
CREATE FUNCTION institution.is_course_passing_rules(p_rules jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_element jsonb;
  v_band jsonb;
  v_share_sum numeric := 0;
  v_all_shares boolean := true;
  v_points_sum numeric := 0;
  v_all_points boolean := true;
  v_numeric_grades integer := 0;
  v_pass_grades integer := 0;
  v_last numeric;
  v_pass numeric;
  v_fail numeric;
BEGIN
  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'object'
     OR (SELECT array_agg(k COLLATE "C" ORDER BY k COLLATE "C") FROM jsonb_object_keys(p_rules) k)
        IS DISTINCT FROM ARRAY['elements', 'examCondition', 'gradeScale', 'partialValidity',
                               'passThreshold', 'passThresholdUnit', 'signatureCondition']
     OR jsonb_typeof(p_rules -> 'elements') <> 'array'
     OR jsonb_typeof(p_rules -> 'gradeScale') <> 'array'
     OR jsonb_array_length(p_rules -> 'elements') > 50
     OR jsonb_array_length(p_rules -> 'gradeScale') > 7
     OR NOT institution.is_course_rule_threshold(p_rules -> 'passThreshold', p_rules -> 'passThresholdUnit')
     OR NOT institution.is_course_rule_string(p_rules -> 'signatureCondition', false, 2000)
     OR NOT institution.is_course_rule_string(p_rules -> 'examCondition', false, 2000)
     OR NOT institution.is_course_rule_string(p_rules -> 'partialValidity', false, 2000) THEN
    RETURN false;
  END IF;

  FOR v_element IN SELECT e FROM jsonb_array_elements(p_rules -> 'elements') e LOOP
    IF jsonb_typeof(v_element) <> 'object'
       OR (SELECT array_agg(k COLLATE "C" ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_element) k)
          IS DISTINCT FROM ARRAY['date', 'name', 'points', 'sharePercent', 'threshold', 'thresholdUnit', 'week']
       OR NOT institution.is_course_rule_string(v_element -> 'name', true, 200)
       OR NOT institution.is_course_rule_amount(v_element -> 'points', 9999.99)
       OR NOT institution.is_course_rule_amount(v_element -> 'sharePercent', 100)
       OR NOT institution.is_course_rule_threshold(v_element -> 'threshold', v_element -> 'thresholdUnit')
       OR NOT (jsonb_typeof(v_element -> 'week') = 'null'
               OR (jsonb_typeof(v_element -> 'week') = 'number'
                   AND (v_element ->> 'week') ~ '^[0-9]{1,2}$'
                   AND (v_element ->> 'week')::integer BETWEEN 1 AND 60))
       OR NOT (jsonb_typeof(v_element -> 'date') = 'null'
               OR (jsonb_typeof(v_element -> 'date') = 'string'
                   AND (v_element ->> 'date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')) THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(v_element -> 'date') = 'string' THEN
      BEGIN
        IF to_char((v_element ->> 'date')::date, 'YYYY-MM-DD') <> v_element ->> 'date'
           OR (v_element ->> 'date')::date NOT BETWEEN DATE '2000-01-01' AND DATE '2999-12-31' THEN
          RETURN false;
        END IF;
      EXCEPTION WHEN data_exception THEN
        RETURN false;
      END;
    END IF;
    -- A threshold in points is at most the element's points.
    IF v_element ->> 'thresholdUnit' = 'points' AND jsonb_typeof(v_element -> 'points') = 'number'
       AND (v_element ->> 'threshold')::numeric > (v_element ->> 'points')::numeric THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(v_element -> 'sharePercent') = 'number' THEN
      v_share_sum := v_share_sum + (v_element ->> 'sharePercent')::numeric;
    ELSE
      v_all_shares := false;
    END IF;
    IF jsonb_typeof(v_element -> 'points') = 'number' THEN
      v_points_sum := v_points_sum + (v_element ->> 'points')::numeric;
    ELSE
      v_all_points := false;
    END IF;
  END LOOP;
  IF jsonb_array_length(p_rules -> 'elements') > 0 THEN
    -- When every element states its share, the shares add up to at most 100.
    IF v_all_shares AND v_share_sum > 100 THEN
      RETURN false;
    END IF;
    -- When every element states its points, the threshold for passing in points is at most their sum.
    IF v_all_points AND p_rules ->> 'passThresholdUnit' = 'points'
       AND (p_rules ->> 'passThreshold')::numeric > v_points_sum THEN
      RETURN false;
    END IF;
  END IF;

  FOR v_band IN SELECT b FROM jsonb_array_elements(p_rules -> 'gradeScale') b LOOP
    IF jsonb_typeof(v_band) <> 'object'
       OR (SELECT array_agg(k COLLATE "C" ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_band) k)
          IS DISTINCT FROM ARRAY['grade', 'minPoints']
       OR jsonb_typeof(v_band -> 'grade') <> 'string'
       OR v_band ->> 'grade' NOT IN ('1', '2', '3', '4', '5', 'pass', 'fail')
       OR NOT institution.is_course_rule_amount(v_band -> 'minPoints', 9999.99) THEN
      RETURN false;
    END IF;
    IF v_band ->> 'grade' IN ('pass', 'fail') THEN
      v_pass_grades := v_pass_grades + 1;
    ELSE
      v_numeric_grades := v_numeric_grades + 1;
    END IF;
  END LOOP;
  -- Each grade once; grades 1 to 5 or pass and fail, never both.
  IF (SELECT count(DISTINCT b ->> 'grade') FROM jsonb_array_elements(p_rules -> 'gradeScale') b)
       <> jsonb_array_length(p_rules -> 'gradeScale')
     OR (v_numeric_grades > 0 AND v_pass_grades > 0) THEN
    RETURN false;
  END IF;
  -- The scale rises: a better grade needs more points than every worse grade that states them.
  v_last := NULL;
  FOR v_band IN
    SELECT b FROM jsonb_array_elements(p_rules -> 'gradeScale') b
     WHERE b ->> 'grade' IN ('1', '2', '3', '4', '5') AND jsonb_typeof(b -> 'minPoints') = 'number'
     ORDER BY b ->> 'grade'
  LOOP
    IF v_last IS NOT NULL AND (v_band ->> 'minPoints')::numeric <= v_last THEN
      RETURN false;
    END IF;
    v_last := (v_band ->> 'minPoints')::numeric;
  END LOOP;
  SELECT (b ->> 'minPoints')::numeric INTO v_pass FROM jsonb_array_elements(p_rules -> 'gradeScale') b
   WHERE b ->> 'grade' = 'pass' AND jsonb_typeof(b -> 'minPoints') = 'number';
  SELECT (b ->> 'minPoints')::numeric INTO v_fail FROM jsonb_array_elements(p_rules -> 'gradeScale') b
   WHERE b ->> 'grade' = 'fail' AND jsonb_typeof(b -> 'minPoints') = 'number';
  IF v_pass IS NOT NULL AND v_fail IS NOT NULL AND v_pass <= v_fail THEN
    RETURN false;
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION institution.is_course_passing_rules(jsonb) FROM PUBLIC;

-- The writing role of a user for a course of the user's institution: 'holder' for the open holder,
-- 'teacher' for an open teacher of the course itself (institution.is_course_team_teacher). ZD404 when the course is not one of the user's
-- institution (unknown, null or another institution's), ZD403 for anyone else. The institution is
-- the user's, never a parameter.
CREATE FUNCTION institution.course_rules_role(p_user_id uuid, p_course_id uuid)
RETURNS text
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  IF p_course_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.course c
         JOIN identity.user_account u ON u.institution_id = c.institution_id
        WHERE c.id = p_course_id AND u.id = p_user_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF institution.course_page_relation(p_user_id, p_course_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.course_holder h
              WHERE h.course_id = p_course_id AND h.user_id = p_user_id AND h.valid_to IS NULL) THEN
    RETURN 'holder';
  END IF;
  -- A teacher of only a seminar group reads the course page but never writes its rules, as a
  -- collaborator never manages its groups (20261119170000).
  IF NOT institution.is_course_team_teacher(p_user_id, p_course_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN 'teacher';
END
$$;
REVOKE ALL ON FUNCTION institution.course_rules_role(uuid, uuid) FROM PUBLIC;

-- The rules of a course as they were entered, in the shape of set_course_passing_rules' input, or
-- null when the course has none. Used to tell whether a write changes anything.
CREATE FUNCTION institution.course_passing_rules_of(p_course_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'passThreshold', a.pass_threshold,
    'passThresholdUnit', a.pass_threshold_unit,
    'signatureCondition', a.signature_condition,
    'examCondition', a.exam_condition,
    'partialValidity', a.partial_validity,
    'elements', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'name', e.name, 'points', e.points, 'sharePercent', e.share_percent,
        'threshold', e.threshold, 'thresholdUnit', e.threshold_unit,
        'week', e.week, 'date', e.due_on) ORDER BY e.position)
        FROM institution.course_assessment_element e
       WHERE e.institution_id = a.institution_id AND e.course_id = a.course_id), '[]'::jsonb),
    'gradeScale', coalesce((SELECT jsonb_agg(jsonb_build_object('grade', g.grade, 'minPoints', g.min_points)
        ORDER BY array_position(ARRAY['5', '4', '3', '2', '1', 'pass', 'fail'], g.grade))
        FROM institution.course_grade_band g
       WHERE g.institution_id = a.institution_id AND g.course_id = a.course_id), '[]'::jsonb))
  FROM institution.course_assessment a
  WHERE a.course_id = p_course_id
$$;
REVOKE ALL ON FUNCTION institution.course_passing_rules_of(uuid) FROM PUBLIC;

-- The caller's writing role for the course ('holder' or 'teacher'); the gate of the teacher's read.
CREATE FUNCTION institution.course_rules_editor(p_course_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  RETURN institution.course_rules_role(v_user, p_course_id);
END
$$;
REVOKE ALL ON FUNCTION institution.course_rules_editor(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.course_rules_editor(uuid) TO ductus_app;

-- Replace the rules of the course with p_rules. True when the rules changed. The same rules again
-- change nothing, not even who entered them and when; rules with nothing in them (no element, no
-- grade, every other member null) remove the rules. The caller's role is recorded as a role, never
-- as a person. Writers of one course take turns.
CREATE FUNCTION institution.set_course_passing_rules(p_course_id uuid, p_rules jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_role text;
  v_old jsonb;
  v_new jsonb;
  v_old_role text;
  v_old_at timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_role := institution.course_rules_role(v_user, p_course_id);
  IF NOT institution.is_course_passing_rules(p_rules) THEN
    RAISE EXCEPTION 'invalid rules' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.course_assessment:' || p_course_id, 0));

  v_old := institution.course_passing_rules_of(p_course_id);
  SELECT a.entered_by_role, a.entered_at INTO v_old_role, v_old_at
    FROM institution.course_assessment a
   WHERE a.institution_id = v_institution AND a.course_id = p_course_id;
  DELETE FROM institution.course_grade_band WHERE institution_id = v_institution AND course_id = p_course_id;
  DELETE FROM institution.course_assessment_element WHERE institution_id = v_institution AND course_id = p_course_id;
  DELETE FROM institution.course_assessment WHERE institution_id = v_institution AND course_id = p_course_id;

  IF jsonb_array_length(p_rules -> 'elements') = 0 AND jsonb_array_length(p_rules -> 'gradeScale') = 0
     AND jsonb_typeof(p_rules -> 'passThreshold') = 'null'
     AND jsonb_typeof(p_rules -> 'passThresholdUnit') = 'null'
     AND jsonb_typeof(p_rules -> 'signatureCondition') = 'null'
     AND jsonb_typeof(p_rules -> 'examCondition') = 'null'
     AND jsonb_typeof(p_rules -> 'partialValidity') = 'null' THEN
    RETURN v_old IS NOT NULL;
  END IF;

  INSERT INTO institution.course_assessment (institution_id, course_id, pass_threshold,
    pass_threshold_unit, signature_condition, exam_condition, partial_validity, entered_by_role, entered_at)
  VALUES (v_institution, p_course_id, (p_rules ->> 'passThreshold')::numeric,
    p_rules ->> 'passThresholdUnit', p_rules ->> 'signatureCondition', p_rules ->> 'examCondition',
    p_rules ->> 'partialValidity', v_role, statement_timestamp());
  INSERT INTO institution.course_assessment_element (institution_id, course_id, position, name, points,
    share_percent, threshold, threshold_unit, week, due_on)
  SELECT v_institution, p_course_id, e.n, e.v ->> 'name', (e.v ->> 'points')::numeric,
         (e.v ->> 'sharePercent')::numeric, (e.v ->> 'threshold')::numeric,
         e.v ->> 'thresholdUnit', (e.v ->> 'week')::smallint, (e.v ->> 'date')::date
    FROM jsonb_array_elements(p_rules -> 'elements') WITH ORDINALITY AS e (v, n);
  INSERT INTO institution.course_grade_band (institution_id, course_id, grade, min_points)
  SELECT v_institution, p_course_id, b ->> 'grade', (b ->> 'minPoints')::numeric
    FROM jsonb_array_elements(p_rules -> 'gradeScale') b;

  v_new := institution.course_passing_rules_of(p_course_id);
  IF v_new = v_old THEN
    UPDATE institution.course_assessment SET entered_by_role = v_old_role, entered_at = v_old_at
     WHERE institution_id = v_institution AND course_id = p_course_id;
    RETURN false;
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION institution.set_course_passing_rules(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_course_passing_rules(uuid, jsonb) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.set_course_passing_rules(uuid, jsonb);
DROP FUNCTION institution.course_rules_editor(uuid);
DROP FUNCTION institution.course_passing_rules_of(uuid);
DROP FUNCTION institution.course_rules_role(uuid, uuid);
DROP FUNCTION institution.is_course_passing_rules(jsonb);
DROP FUNCTION institution.is_course_rule_string(jsonb, boolean, integer);
DROP FUNCTION institution.is_course_rule_threshold(jsonb, jsonb);
DROP FUNCTION institution.is_course_rule_amount(jsonb, numeric);
DROP FUNCTION institution.utf16_length(text);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
