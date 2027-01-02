-- migrate:up
-- OC-9 and OC-45 (Daniel, 2 January 2027): two settings of an assignment, both off until its teacher turns them on.
--   sum_points       the teacher reads the sum of the points of the levels they marked in the rubric
--   late deduction   a percentage for a late submission, for every started day or once past a number of hours;
--                    the students read it before they submit
-- Both only show a calculation to the teacher. Nothing here writes a grade: the teacher enters and publishes it
-- (collaboration.work_grade_*), and a grade already entered or published is not touched.
--
--   institution.assignment_points_rule_change   append only: the settings from set_at until the next row; no row
--                   is both off. late_deduction_set_at is the time since which the deduction alone stands.
--   institution.set_assignment_points_rule      the teacher of the assignment sets both; the same ones again write nothing
--   app.teacher_assignment_points_rule          both, for the teacher of the assignment
--   app.my_assignment_points_rule               the deduction only, for a student of the assignment
--   app.teacher_work_points                     the caller's own levels with the points of each, for one work
--   app.teacher_work_late_deductions            the late submissions of one work with the deduction that stood at the
--                   deadline of each. One set after that deadline is never given as the rule (the students did not
--                   see it in time), and none is given while the names of the assignment are hidden.
--
-- Who may (C-23, from the relation): as 20261231040000 for an assignment and collaboration.list_work_rubric for a
-- work. Errors: ZD401 no session, ZD403 no relation, ZD422 invalid input; the reads of the settings answer not_found.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.assignment_points_rule_change (
  change_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  sum_points boolean NOT NULL,
  late_deduction_kind text CHECK (late_deduction_kind IN ('per_day', 'threshold')),
  late_deduction_percent smallint CHECK (late_deduction_percent BETWEEN 1 AND 100),
  late_deduction_after_hours smallint CHECK (late_deduction_after_hours BETWEEN 0 AND 720),
  -- NULL while no deduction was ever set.
  late_deduction_set_at timestamptz,
  -- The clock, not the start of the statement, as institution.assignment_late_rule_change.
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((late_deduction_kind IS NULL) = (late_deduction_percent IS NULL)),
  CHECK ((late_deduction_kind IS NOT DISTINCT FROM 'threshold') = (late_deduction_after_hours IS NOT NULL)),
  CHECK (late_deduction_kind IS NULL OR late_deduction_set_at IS NOT NULL),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assignment_points_rule_change_assignment_idx
  ON institution.assignment_points_rule_change (assignment_id, change_seq DESC);
ALTER TABLE institution.assignment_points_rule_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_points_rule_change FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_points_rule_change_owner ON institution.assignment_points_rule_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_points_rule_change FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_assignment_points_rule_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment points rule change is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_points_rule_change_immutable BEFORE UPDATE OR DELETE ON institution.assignment_points_rule_change
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_points_rule_change();
CREATE TRIGGER assignment_points_rule_change_no_truncate BEFORE TRUNCATE ON institution.assignment_points_rule_change
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_assignment_points_rule_change();

CREATE FUNCTION institution.set_assignment_points_rule(
  p_assignment_id uuid, p_sum_points boolean, p_kind text, p_percent integer, p_after_hours integer
) RETURNS TABLE (sum_points boolean, kind text, percent integer, after_hours integer, deduction_set_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_practice boolean;
  v_last institution.assignment_points_rule_change%ROWTYPE;
  v_same boolean;
  v_now timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One change at a time, as institution.set_assignment_late_rule.
  SELECT a.is_practice INTO v_practice FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_sum_points IS NULL
     OR (p_kind IS NULL AND (p_percent IS NOT NULL OR p_after_hours IS NOT NULL))
     OR (p_kind IS NOT NULL AND (p_kind NOT IN ('per_day', 'threshold')
                                 OR p_percent IS NULL OR p_percent NOT BETWEEN 1 AND 100
                                 OR (p_kind = 'threshold') <> (p_after_hours IS NOT NULL)
                                 OR p_after_hours NOT BETWEEN 0 AND 720))
     -- A practice work has no points and no grade.
     OR (v_practice AND (p_sum_points OR p_kind IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT c.* INTO v_last FROM institution.assignment_points_rule_change c
   WHERE c.assignment_id = p_assignment_id AND c.institution_id = v_institution
   ORDER BY c.change_seq DESC LIMIT 1;
  v_same := (v_last.late_deduction_kind, v_last.late_deduction_percent::integer, v_last.late_deduction_after_hours::integer)
            IS NOT DISTINCT FROM (p_kind, p_percent, p_after_hours);
  IF NOT v_same OR coalesce(v_last.sum_points, false) <> p_sum_points THEN
    v_now := clock_timestamp();
    INSERT INTO institution.assignment_points_rule_change AS c
      (assignment_id, institution_id, sum_points, late_deduction_kind, late_deduction_percent,
       late_deduction_after_hours, late_deduction_set_at, set_at)
    VALUES (p_assignment_id, v_institution, p_sum_points, p_kind, p_percent, p_after_hours,
            CASE WHEN v_same THEN v_last.late_deduction_set_at ELSE v_now END, v_now)
    RETURNING c.* INTO v_last;
  END IF;
  RETURN QUERY SELECT coalesce(v_last.sum_points, false), v_last.late_deduction_kind,
                      v_last.late_deduction_percent::integer, v_last.late_deduction_after_hours::integer,
                      v_last.late_deduction_set_at;
END
$$;

-- No access check: only the readers below, which check first, call it. One row, both off without a record.
CREATE FUNCTION institution.assignment_points_rule(p_assignment_id uuid)
RETURNS TABLE (sum_points boolean, kind text, percent integer, after_hours integer, deduction_set_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(c.sum_points, false), c.late_deduction_kind, c.late_deduction_percent::integer,
         c.late_deduction_after_hours::integer, c.late_deduction_set_at
    FROM (VALUES (1)) one (n)
    LEFT JOIN LATERAL (
      SELECT r.* FROM institution.assignment_points_rule_change r
       WHERE r.assignment_id = p_assignment_id
       ORDER BY r.change_seq DESC LIMIT 1) c ON true
$$;

CREATE FUNCTION app.teacher_assignment_points_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, sum_points boolean, kind text, percent integer, after_hours integer,
               deduction_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean, NULL::text, NULL::integer, NULL::integer, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, r.* FROM institution.assignment_points_rule(p_assignment_id) r;
END
$$;

CREATE FUNCTION app.my_assignment_points_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, kind text, percent integer, after_hours integer, deduction_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::integer, NULL::integer, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, r.kind, r.percent, r.after_hours, r.deduction_set_at
                 FROM institution.assignment_points_rule(p_assignment_id) r;
END
$$;

-- criteria: [{id, level, points}] in the order of the rubric, level the caller's own mark or null, points the three
-- of its levels or null. NULL while the sum is off. late_withheld: the names of the assignment are hidden.
CREATE FUNCTION app.teacher_work_points(p_document_id text)
RETURNS TABLE (sum_points boolean, rubric_version integer, criteria jsonb, late_withheld boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_sum boolean;
  v_version integer;
  v_criteria jsonb;
BEGIN
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  -- The caller's levels; it raises for everyone who may not read them.
  SELECT max(m.rubric_version), jsonb_agg(jsonb_build_object('id', m.criterion_id, 'level', m.level,
           'points', (SELECT s.e -> 'points' FROM institution.assignment_rubric_version v
                       CROSS JOIN LATERAL jsonb_array_elements(v.scale) s (e)
                      WHERE v.assignment_id = v_scope.assignment_id AND v.institution_id = v_scope.institution_id
                        AND v.version = m.rubric_version AND s.e ->> 'id' = m.criterion_id)) ORDER BY m.ord)
    INTO v_version, v_criteria
    FROM collaboration.list_work_rubric(p_document_id) WITH ORDINALITY m (rubric_version, criterion_id, level, note, ord);
  SELECT r.sum_points INTO v_sum
    FROM institution.assignment_points_rule(v_scope.assignment_id) r;
  RETURN QUERY SELECT v_sum, CASE WHEN v_sum THEN v_version END, CASE WHEN v_sum THEN v_criteria END,
                      collaboration.work_refs_hide(v_scope.assignment_id);
END
$$;

CREATE FUNCTION app.teacher_work_late_deductions(p_document_id text)
RETURNS TABLE (submission_id uuid, attempt integer, requested_at timestamptz, due_at timestamptz,
               kind text, percent integer, after_hours integer, deduction_set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  -- The one check of a teacher of the work: it raises for everyone else.
  PERFORM 1 FROM collaboration.list_work_rubric(p_document_id);
  IF collaboration.work_refs_hide(v_scope.assignment_id) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT l.submission_id, l.attempt, l.requested_at, l.due_at, r.late_deduction_kind,
           r.late_deduction_percent::integer, r.late_deduction_after_hours::integer, r.late_deduction_set_at
      FROM app.late_submissions_of(v_scope.assignment_id, v_scope.principal_id) l
      LEFT JOIN LATERAL (
        SELECT c.* FROM institution.assignment_points_rule_change c
         WHERE c.assignment_id = v_scope.assignment_id AND c.institution_id = v_scope.institution_id
           AND c.set_at <= l.due_at
         ORDER BY c.change_seq DESC LIMIT 1) r ON r.late_deduction_kind IS NOT NULL
     ORDER BY l.attempt;
END
$$;

REVOKE ALL ON FUNCTION institution.reject_assignment_points_rule_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.assignment_points_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_assignment_points_rule(uuid, boolean, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_assignment_points_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_assignment_points_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_work_points(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_work_late_deductions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_assignment_points_rule(uuid, boolean, text, integer, integer) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_assignment_points_rule(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_assignment_points_rule(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_work_points(text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_work_late_deductions(text) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_late_rule_change'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'OC-45: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_points_rule_change'', 9, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.assignment_points_rule_change'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.teacher_work_late_deductions(text);
DROP FUNCTION app.teacher_work_points(text);
DROP FUNCTION app.my_assignment_points_rule(uuid);
DROP FUNCTION app.teacher_assignment_points_rule(uuid);
DROP FUNCTION institution.assignment_points_rule(uuid);
DROP FUNCTION institution.set_assignment_points_rule(uuid, boolean, text, integer, integer);
DROP TABLE institution.assignment_points_rule_change;
DROP FUNCTION institution.reject_assignment_points_rule_change();
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
