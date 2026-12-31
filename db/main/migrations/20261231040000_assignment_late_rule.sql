-- migrate:up
-- 5-M21-SRV (MASTER-5): the rule of an assignment about a submission after its deadline is whether it is
-- allowed (institution.assignment.late_submission_allowed, 20261219160000) and, new here, what follows from it
-- in the teacher's own words. Ductura counts and takes no points (PG-10): the text is shown, never applied.
-- Every value in force is recorded with its time, so later it can be said which rule stood at a deadline.
--
--   institution.assignment.late_submission_consequence   the teacher's text, NULL when there is none
--   institution.assignment_late_rule_change   append only: the rule from set_at until the next row. A trigger on
--                   the assignment writes it, so the boolean set by institution.set_late_submission_allowed and
--                   every way an assignment is made are recorded too. An assignment that existed before this
--                   migration gets one row at the time of the migration: what stood earlier was not recorded.
--
--   institution.set_assignment_late_rule   the teacher of the assignment sets both; the rule in force again
--                   writes nothing and keeps its time
--   app.my_assignment_late_rule            the rule in force, for a student of the assignment
--   app.teacher_assignment_late_rule       the same rule, for the teacher of the assignment
--
-- Who may (C-23, from the relation): as the setter and the reads of the boolean. Errors: ZD401 no session,
-- ZD403 not the teacher of the assignment, ZD422 invalid input; the reads answer not_found.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As collaboration.is_revision_text, and at most 1000 characters.
ALTER TABLE institution.assignment ADD COLUMN late_submission_consequence text
  CHECK (late_submission_consequence IS NULL
         OR (collaboration.is_revision_text(late_submission_consequence)
             AND char_length(late_submission_consequence) <= 1000));

CREATE TABLE institution.assignment_late_rule_change (
  change_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  late_submission_allowed boolean NOT NULL,
  consequence text,
  -- The clock, not the start of the statement: a setter that waited for the row records when it changed it.
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX assignment_late_rule_change_assignment_idx
  ON institution.assignment_late_rule_change (assignment_id, change_seq DESC);
ALTER TABLE institution.assignment_late_rule_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.assignment_late_rule_change FORCE ROW LEVEL SECURITY;
CREATE POLICY assignment_late_rule_change_owner ON institution.assignment_late_rule_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON institution.assignment_late_rule_change FROM PUBLIC, ductus_app;

CREATE FUNCTION institution.reject_assignment_late_rule_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'assignment late rule change is immutable' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER assignment_late_rule_change_immutable BEFORE UPDATE OR DELETE ON institution.assignment_late_rule_change
  FOR EACH ROW EXECUTE FUNCTION institution.reject_assignment_late_rule_change();
CREATE TRIGGER assignment_late_rule_change_no_truncate BEFORE TRUNCATE ON institution.assignment_late_rule_change
  FOR EACH STATEMENT EXECUTE FUNCTION institution.reject_assignment_late_rule_change();

CREATE FUNCTION institution.record_assignment_late_rule() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR (OLD.late_submission_allowed, OLD.late_submission_consequence)
        IS DISTINCT FROM (NEW.late_submission_allowed, NEW.late_submission_consequence) THEN
    INSERT INTO institution.assignment_late_rule_change
      (assignment_id, institution_id, late_submission_allowed, consequence)
    VALUES (NEW.id, NEW.institution_id, NEW.late_submission_allowed, NEW.late_submission_consequence);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER assignment_late_rule_recorded
  AFTER INSERT OR UPDATE OF late_submission_allowed, late_submission_consequence ON institution.assignment
  FOR EACH ROW EXECUTE FUNCTION institution.record_assignment_late_rule();

INSERT INTO institution.assignment_late_rule_change (assignment_id, institution_id, late_submission_allowed)
SELECT a.id, a.institution_id, a.late_submission_allowed FROM institution.assignment a ORDER BY a.created_at, a.id;

CREATE FUNCTION institution.set_assignment_late_rule(p_assignment_id uuid, p_allowed boolean, p_consequence text)
RETURNS TABLE (late_submission_allowed boolean, consequence text, set_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_allowed IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The row first, as institution.set_late_submission_allowed: a submission in progress holds it FOR SHARE.
  PERFORM 1 FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  UPDATE institution.assignment a
     SET late_submission_allowed = p_allowed, late_submission_consequence = p_consequence
   WHERE a.id = p_assignment_id AND a.institution_id = v_institution
     AND (a.late_submission_allowed, a.late_submission_consequence) IS DISTINCT FROM (p_allowed, p_consequence);
  RETURN QUERY
    SELECT c.late_submission_allowed, c.consequence, c.set_at
      FROM institution.assignment_late_rule_change c
     WHERE c.assignment_id = p_assignment_id AND c.institution_id = v_institution
     ORDER BY c.change_seq DESC LIMIT 1;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.my_assignment_late_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, late_submission_allowed boolean, consequence text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR collaboration.actor_role(v_institution, p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'found'::text, c.late_submission_allowed, c.consequence, c.set_at
      FROM institution.assignment_late_rule_change c
     WHERE c.assignment_id = p_assignment_id AND c.institution_id = v_institution
     ORDER BY c.change_seq DESC LIMIT 1;
END
$$;

CREATE FUNCTION app.teacher_assignment_late_rule(p_assignment_id uuid)
RETURNS TABLE (outcome text, late_submission_allowed boolean, consequence text, set_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
    SELECT 'found'::text, c.late_submission_allowed, c.consequence, c.set_at
      FROM institution.assignment_late_rule_change c
     WHERE c.assignment_id = p_assignment_id AND c.institution_id = v_institution
       AND institution.work_relation(v_user, p_assignment_id) = 'teacher'
     ORDER BY c.change_seq DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean, NULL::text, NULL::timestamptz;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION institution.reject_assignment_late_rule_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.record_assignment_late_rule() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.set_assignment_late_rule(uuid, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_assignment_late_rule(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.teacher_assignment_late_rule(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.set_assignment_late_rule(uuid, boolean, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_assignment_late_rule(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.teacher_assignment_late_rule(uuid) TO ductus_app;

-- The institution's exit package gains the table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''institution.assignment_rubric_version'', 9, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION '5-M21-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''institution.assignment_late_rule_change'', 9, ''{}''::text[]),' || E'\n');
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
    '    (''institution.assignment_late_rule_change'', 9, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION app.teacher_assignment_late_rule(uuid);
DROP FUNCTION app.my_assignment_late_rule(uuid);
DROP FUNCTION institution.set_assignment_late_rule(uuid, boolean, text);
DROP TRIGGER assignment_late_rule_recorded ON institution.assignment;
DROP FUNCTION institution.record_assignment_late_rule();
DROP TABLE institution.assignment_late_rule_change;
DROP FUNCTION institution.reject_assignment_late_rule_change();
ALTER TABLE institution.assignment DROP COLUMN late_submission_consequence;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
