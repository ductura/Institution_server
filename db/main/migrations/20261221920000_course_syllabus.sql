-- migrate:up
-- KOL-SILABUS-SRV (Ductus#2064, order "NALOG wnfkol-silabus-srv"): the syllabus of a course, its whole
-- plan of teaching (learning outcomes, content by unit, how it is assessed), not only the link
-- course_profile.syllabus_url. Expand only: one table, one validator, one reader and one writer.
--
--   institution.course_syllabus           one row per course: a summary, the learning outcomes, the
--                   content units (title, week, hours, description), a note on grading (the
--                   structured rules stay in course_assessment, "Kako se polaže"), where it came from
--                   ('teacher' entered by hand; 'isvu_public' is reserved for an import, nothing writes
--                   it yet) and who entered it (a role, never a person) and when. No row: no syllabus.
--   institution.is_course_syllabus(json)  the shape and the limits of what may be written
--   institution.course_syllabus_of(course) the stored syllabus in the shape of the writer's input
--   institution.read_course_syllabus(course) the reader, for the course's students and its teachers
--   institution.set_course_syllabus(course, syllabus) the writer, as set_course_passing_rules
--
-- Who may read and write comes from the relation, never the role alone (C-23). The reader returns the
-- caller's relation ('student' with an open membership, 'teacher' for the holder or the teaching team)
-- and ZD404 for anyone else: another student, another institution, an unknown and a null course are
-- the same. The writer is the writer of the rules (institution.course_rules_role): the open holder or
-- a member of the teaching team, ZD403 for anyone else of the institution, ZD404 for a course outside
-- it. Content that is invalid is ZD422. Errors carry no input: ZD401 no session.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;

SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.course_syllabus (
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  summary text CHECK (institution.is_course_rule_text(summary)),
  grading_note text CHECK (institution.is_course_rule_text(grading_note)),
  -- Arrays in the order entered; their members are checked by institution.is_course_syllabus.
  outcomes jsonb NOT NULL CHECK (jsonb_typeof(outcomes) = 'array' AND jsonb_array_length(outcomes) <= 30),
  units jsonb NOT NULL CHECK (jsonb_typeof(units) = 'array' AND jsonb_array_length(units) <= 60),
  source text NOT NULL CHECK (source IN ('teacher', 'isvu_public')),
  entered_by_role text CHECK (entered_by_role IN ('holder', 'teacher')),
  entered_at timestamptz NOT NULL,
  PRIMARY KEY (institution_id, course_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id)
);
ALTER TABLE institution.course_syllabus ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.course_syllabus FORCE ROW LEVEL SECURITY;
CREATE POLICY course_syllabus_owner ON institution.course_syllabus
  TO ductus_identity USING (true) WITH CHECK (true);

-- Whether p_syllabus is a syllabus a course may have: exactly the four members; every outcome a text
-- of 1 to 500 UTF-16 code units; every unit exactly title, week, hours, description with a title, a
-- week 1 to 60 or null, hours 0 to 2000 with at most two decimals or null, a description or null.
CREATE FUNCTION institution.is_course_syllabus(p_syllabus jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v_outcome jsonb;
  v_unit jsonb;
BEGIN
  IF p_syllabus IS NULL OR jsonb_typeof(p_syllabus) <> 'object'
     OR (SELECT array_agg(k COLLATE "C" ORDER BY k COLLATE "C") FROM jsonb_object_keys(p_syllabus) k)
        IS DISTINCT FROM ARRAY['gradingNote', 'outcomes', 'summary', 'units']
     OR jsonb_typeof(p_syllabus -> 'outcomes') <> 'array'
     OR jsonb_typeof(p_syllabus -> 'units') <> 'array'
     OR jsonb_array_length(p_syllabus -> 'outcomes') > 30
     OR jsonb_array_length(p_syllabus -> 'units') > 60
     OR NOT institution.is_course_rule_string(p_syllabus -> 'summary', false, 2000)
     OR NOT institution.is_course_rule_string(p_syllabus -> 'gradingNote', false, 2000) THEN
    RETURN false;
  END IF;
  FOR v_outcome IN SELECT o FROM jsonb_array_elements(p_syllabus -> 'outcomes') o LOOP
    IF jsonb_typeof(v_outcome) <> 'string'
       OR NOT institution.is_course_rule_string(v_outcome, false, 500) THEN
      RETURN false;
    END IF;
  END LOOP;
  FOR v_unit IN SELECT u FROM jsonb_array_elements(p_syllabus -> 'units') u LOOP
    IF jsonb_typeof(v_unit) <> 'object'
       OR (SELECT array_agg(k COLLATE "C" ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_unit) k)
          IS DISTINCT FROM ARRAY['description', 'hours', 'title', 'week']
       OR jsonb_typeof(v_unit -> 'title') <> 'string'
       OR NOT institution.is_course_rule_string(v_unit -> 'title', true, 200)
       OR NOT institution.is_course_rule_string(v_unit -> 'description', false, 2000)
       OR NOT institution.is_course_rule_amount(v_unit -> 'hours', 2000)
       OR NOT (jsonb_typeof(v_unit -> 'week') = 'null'
               OR (jsonb_typeof(v_unit -> 'week') = 'number'
                   AND (v_unit ->> 'week') ~ '^[0-9]{1,2}$'
                   AND (v_unit ->> 'week')::integer BETWEEN 1 AND 60)) THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION institution.is_course_syllabus(jsonb) FROM PUBLIC;

-- The stored syllabus in the shape of the writer's input, or null when the course has none.
CREATE FUNCTION institution.course_syllabus_of(p_course_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object('summary', s.summary, 'gradingNote', s.grading_note,
                            'outcomes', s.outcomes, 'units', s.units)
    FROM institution.course_syllabus s
   WHERE s.course_id = p_course_id
$$;
REVOKE ALL ON FUNCTION institution.course_syllabus_of(uuid) FROM PUBLIC;

-- The reader. relation is 'student' or 'teacher' (institution.course_page_relation); anyone else, an
-- unknown and a null course are ZD404. has_syllabus false: the course has none (every other column null).
CREATE FUNCTION institution.read_course_syllabus(p_course_id uuid)
RETURNS TABLE (
  relation text,
  has_syllabus boolean,
  summary text,
  grading_note text,
  outcomes jsonb,
  units jsonb,
  source text,
  entered_by_role text,
  entered_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_relation text;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  v_relation := institution.course_page_relation(v_user, p_course_id);
  IF v_relation IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT v_relation, s.course_id IS NOT NULL, s.summary, s.grading_note, s.outcomes, s.units,
         s.source, s.entered_by_role, s.entered_at
    FROM (SELECT 1) one
    LEFT JOIN institution.course_syllabus s ON s.course_id = p_course_id;
END
$$;
REVOKE ALL ON FUNCTION institution.read_course_syllabus(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.read_course_syllabus(uuid) TO ductus_app;

-- Replace the syllabus of the course with p_syllabus. True when it changed. The same syllabus again
-- changes nothing, not even who entered it and when; a syllabus with nothing in it (no outcome, no
-- unit, summary and note null) removes it. Writers of one course take turns.
CREATE FUNCTION institution.set_course_syllabus(p_course_id uuid, p_syllabus jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_role text;
  v_old jsonb;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_role := institution.course_rules_role(v_user, p_course_id);
  IF NOT institution.is_course_syllabus(p_syllabus) THEN
    RAISE EXCEPTION 'invalid syllabus' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.course_syllabus:' || p_course_id, 0));
  v_old := institution.course_syllabus_of(p_course_id);

  IF jsonb_array_length(p_syllabus -> 'outcomes') = 0 AND jsonb_array_length(p_syllabus -> 'units') = 0
     AND jsonb_typeof(p_syllabus -> 'summary') = 'null'
     AND jsonb_typeof(p_syllabus -> 'gradingNote') = 'null' THEN
    DELETE FROM institution.course_syllabus WHERE institution_id = v_institution AND course_id = p_course_id;
    RETURN v_old IS NOT NULL;
  END IF;
  IF v_old = p_syllabus THEN
    RETURN false;
  END IF;
  INSERT INTO institution.course_syllabus (institution_id, course_id, summary, grading_note,
    outcomes, units, source, entered_by_role, entered_at)
  VALUES (v_institution, p_course_id, p_syllabus ->> 'summary', p_syllabus ->> 'gradingNote',
    p_syllabus -> 'outcomes', p_syllabus -> 'units', 'teacher', v_role, statement_timestamp())
  ON CONFLICT (institution_id, course_id) DO UPDATE
    SET summary = EXCLUDED.summary, grading_note = EXCLUDED.grading_note,
        outcomes = EXCLUDED.outcomes, units = EXCLUDED.units, source = EXCLUDED.source,
        entered_by_role = EXCLUDED.entered_by_role, entered_at = EXCLUDED.entered_at;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION institution.set_course_syllabus(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_course_syllabus(uuid, jsonb) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.set_course_syllabus(uuid, jsonb);
DROP FUNCTION institution.read_course_syllabus(uuid);
DROP FUNCTION institution.course_syllabus_of(uuid);
DROP FUNCTION institution.is_course_syllabus(jsonb);
DROP TABLE institution.course_syllabus;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
