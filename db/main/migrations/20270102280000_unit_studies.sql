-- migrate:up
-- FAK-16-SRV: a student of two faculties of one institution (one AAI account of a university) has a
-- study at each, and at most one open mentorship at each. Decisions O1 and O2 of
-- ductura/.github docs/plan/FAKULTET-AUTOMATSKI.md: the student names the study on the request, the
-- mentor confirms.
--
--   identity.student_unit_study_change   append-only: what an administrator recorded for a student at a
--                                        unit; the newest row of a unit holds, three nulls end the study
--   institution.mentorship.unit_id, institution.mentorship_request.unit_id
--                                        the study the mentorship is at; NULL where nobody recorded one
--
-- With a unit: one open mentorship and one open request per student and unit, of any kind of work.
-- Without one (every earlier row, and a student without a recorded study) the earlier rule holds: one
-- per kind of work. A row without a unit also stands in the way of one of its kind with a unit, and
-- the other way round, since nobody knows which faculty it belongs to.
--
--   app.set_student_unit_study(user, unit, level, year, years)  an administrator records or ends a study
--   app.institution_unit_studies(user)                          what stands for a student, for an administrator
--   app.my_unit_studies()                                       the caller's own, with the open request and mentorship
--   app.request_unit_mentorship(unit, teacher, type)            the request for the study at a unit
--   app.teacher_request_units()                                 the unit of each open request to the caller
--
-- request_mentorship and open_mentorship name no unit: the student's only study is taken, and with
-- several it is ZD409, since the student has to say which. app.actor_mentorship_eligible() reads the
-- recorded studies where there are any, otherwise the status from AAI, ISVU or the institution, as
-- before. The rules and the keeping period of a mentored work follow the unit of its mentorship.
--
-- Access does not change: a mentor sees the work of their own mentorship, so the mentor at one
-- faculty gets nothing of the study at the other.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.student_unit_study_change (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  unit_id text NOT NULL REFERENCES institution.faculty_unit (id),
  study_level text CHECK (study_level IN ('undergraduate', 'graduate', 'integrated')),
  year_of_study smallint CHECK (year_of_study BETWEEN 1 AND 8),
  program_years smallint CHECK (program_years BETWEEN 1 AND 8),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nulls(study_level, year_of_study, program_years) IN (0, 3)),
  CHECK (year_of_study <= program_years),
  CHECK (actor_id <> user_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX student_unit_study_change_user_idx ON identity.student_unit_study_change (user_id, unit_id, id DESC);
CREATE INDEX student_unit_study_change_institution_idx ON identity.student_unit_study_change (institution_id);
CREATE INDEX student_unit_study_change_actor_idx ON identity.student_unit_study_change (actor_id, institution_id);

CREATE TRIGGER student_unit_study_change_append_only BEFORE UPDATE OR DELETE ON identity.student_unit_study_change
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER student_unit_study_change_no_truncate BEFORE TRUNCATE ON identity.student_unit_study_change
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE identity.student_unit_study_change ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.student_unit_study_change FORCE ROW LEVEL SECURITY;
CREATE POLICY student_unit_study_change_owner ON identity.student_unit_study_change
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON identity.student_unit_study_change FROM PUBLIC, ductus_app;

ALTER TABLE institution.mentorship ADD COLUMN unit_id text;
ALTER TABLE institution.mentorship ADD CONSTRAINT mentorship_unit_fkey
  FOREIGN KEY (unit_id) REFERENCES institution.faculty_unit (id) NOT VALID;
ALTER TABLE institution.mentorship_request ADD COLUMN unit_id text;
ALTER TABLE institution.mentorship_request ADD CONSTRAINT mentorship_request_unit_fkey
  FOREIGN KEY (unit_id) REFERENCES institution.faculty_unit (id) NOT VALID;
-- Every row is null, so the checks only read two small tables.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.mentorship VALIDATE CONSTRAINT mentorship_unit_fkey;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE institution.mentorship_request VALIDATE CONSTRAINT mentorship_request_unit_fkey;

-- The new indexes stand before the old ones go, so the rule holds at every moment.
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX mentorship_open_unit_idx ON institution.mentorship (student_id, unit_id)
  WHERE ended_at IS NULL AND unit_id IS NOT NULL;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX mentorship_open_kind_idx ON institution.mentorship (institution_id, student_id, work_type)
  WHERE ended_at IS NULL AND unit_id IS NULL;
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX institution.mentorship_open_idx;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX mentorship_request_open_unit_idx ON institution.mentorship_request (student_id, unit_id)
  WHERE withdrawn_at IS NULL AND approved_at IS NULL AND declined_at IS NULL AND unit_id IS NOT NULL;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX mentorship_request_open_kind_idx ON institution.mentorship_request (institution_id, student_id, work_type)
  WHERE withdrawn_at IS NULL AND approved_at IS NULL AND declined_at IS NULL AND unit_id IS NULL;
-- squawk-ignore require-concurrent-index-deletion
DROP INDEX institution.mentorship_request_open_idx;

-- The studies that stand for a student, and whether each gives the right to ask for a mentor: the
-- rule of app.actor_mentorship_eligible().
CREATE FUNCTION identity.unit_studies(p_user_id uuid)
RETURNS TABLE (unit_id text, study_level text, year_of_study integer, program_years integer, eligible boolean,
               recorded_at timestamptz, recorded_by uuid)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT c.unit_id, c.study_level, c.year_of_study::integer, c.program_years::integer,
         c.study_level = 'graduate' OR c.year_of_study = c.program_years, c.occurred_at, c.actor_id
    FROM (SELECT DISTINCT ON (x.unit_id) x.* FROM identity.student_unit_study_change x
           WHERE x.user_id = p_user_id ORDER BY x.unit_id, x.id DESC) c
   WHERE c.study_level IS NOT NULL
$$;
REVOKE ALL ON FUNCTION identity.unit_studies(uuid) FROM PUBLIC;

-- The unit a mentorship of the student is at when nobody names one: the only study, or NULL without
-- any. Several are ZD409.
CREATE FUNCTION institution.only_study_unit(p_student_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_units text[] := ARRAY(SELECT s.unit_id FROM identity.unit_studies(p_student_id) s);
BEGIN
  IF cardinality(v_units) > 1 THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_units[1];
END
$$;
REVOKE ALL ON FUNCTION institution.only_study_unit(uuid) FROM PUBLIC;

-- ZD409 when an open mentorship (or, for a request, an open request) already takes the place. The
-- caller holds the lock of the student's kind of work; the lock of the unit is taken here, always
-- after it, so two kinds of work at one unit take turns too.
CREATE FUNCTION institution.check_mentorship_free(
  p_student_id uuid, p_work_type text, p_unit_id text, p_requests boolean
) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
BEGIN
  IF p_unit_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('institution.mentorship_unit:' || p_student_id || ':' || p_unit_id, 0));
  END IF;
  IF EXISTS (SELECT 1 FROM institution.mentorship m
              WHERE m.student_id = p_student_id AND m.ended_at IS NULL
                AND (m.unit_id = p_unit_id
                     OR (m.work_type = p_work_type AND (m.unit_id IS NULL OR p_unit_id IS NULL))))
     OR (p_requests AND EXISTS (
          SELECT 1 FROM institution.mentorship_request r
           WHERE r.student_id = p_student_id
             AND r.withdrawn_at IS NULL AND r.approved_at IS NULL AND r.declined_at IS NULL
             AND (r.unit_id = p_unit_id
                  OR (r.work_type = p_work_type AND (r.unit_id IS NULL OR p_unit_id IS NULL))))) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION institution.check_mentorship_free(uuid, text, text, boolean) FROM PUBLIC;

-- The body of institution.request_mentorship (20261224320000) with a unit; NULL takes the only study.
CREATE FUNCTION institution.write_mentorship_request(p_teacher_id uuid, p_work_type text, p_unit_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = ''
AS $$
DECLARE
  actor record;
  v_unit text;
  v_id uuid;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_work_type IS NULL
     OR p_work_type NOT IN ('bachelor_thesis', 'master_thesis', 'specialist_thesis', 'doctoral_thesis') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- Requests and approvals of one student's kind of work take turns, so a request made and approved
  -- while this one runs cannot slip between the check below and the insert. The approval takes the
  -- same lock first.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'institution.mentorship_request:' || actor.institution_id || ':' || actor.user_id || ':' || p_work_type, 0));
  IF p_teacher_id IS NOT DISTINCT FROM actor.user_id
     OR institution.lock_teacher_role(p_teacher_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_unit := coalesce(p_unit_id, institution.only_study_unit(actor.user_id));
  IF v_unit IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM identity.unit_studies(actor.user_id) s WHERE s.unit_id = v_unit AND s.eligible) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM institution.check_mentorship_free(actor.user_id, p_work_type, v_unit, true);
  BEGIN
    WITH requested AS (
      INSERT INTO institution.mentorship_request (institution_id, student_id, teacher_id, work_type, unit_id)
      VALUES (actor.institution_id, actor.user_id, p_teacher_id, p_work_type, v_unit)
      RETURNING id, institution_id, student_id, teacher_id
    ), logged AS (
      INSERT INTO audit.mentorship_event (institution_id, request_id, student_id, teacher_id, kind, actor_id, occurred_at)
      SELECT institution_id, id, student_id, teacher_id, 'requested', actor.user_id, now() FROM requested
    )
    SELECT id INTO v_id FROM requested;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION institution.write_mentorship_request(uuid, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.request_mentorship(p_teacher_id uuid, p_work_type text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN institution.write_mentorship_request(p_teacher_id, p_work_type, NULL);
END
$$;

CREATE OR REPLACE FUNCTION app.actor_mentorship_eligible() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_eligible boolean;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.student_affiliation a
                  WHERE a.user_id = v_actor.user_id AND a.institution_id = v_actor.institution_id) THEN
    RETURN false;
  END IF;
  -- NULL without a recorded study: then the one status of the student decides, as before.
  SELECT bool_or(s.eligible) INTO v_eligible FROM identity.unit_studies(v_actor.user_id) s;
  RETURN coalesce(v_eligible, EXISTS (
    SELECT 1 FROM identity.student_study_status t
     WHERE t.user_id = v_actor.user_id AND t.institution_id = v_actor.institution_id
       AND (t.study_level = 'graduate' OR t.year_of_study = t.program_years)));
END
$$;

-- One statement of each function below changes; everything else stays as it stands.
DO $do$
DECLARE
  v_edit text[];
  v_def text;
BEGIN
  FOREACH v_edit SLICE 1 IN ARRAY ARRAY[
    ['institution.approve_mentorship_request(uuid)',
     '  BEGIN
    INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
    VALUES (req.institution_id, actor.user_id, req.student_id, req.work_type, actor.user_id)
',
     '  PERFORM institution.check_mentorship_free(req.student_id, req.work_type, req.unit_id, false);
  BEGIN
    INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by, unit_id)
    VALUES (req.institution_id, actor.user_id, req.student_id, req.work_type, actor.user_id, req.unit_id)
'],
    ['app.open_mentorship(uuid, text, text)',
     '  v_assignment uuid;
BEGIN
',
     '  v_assignment uuid;
  v_unit text;
BEGIN
'],
    ['app.open_mentorship(uuid, text, text)',
     '  IF EXISTS (SELECT 1 FROM institution.mentorship m
             WHERE m.institution_id = actor.institution_id AND m.student_id = p_student_id
               AND m.work_type = p_work_type AND m.ended_at IS NULL) THEN
    RAISE EXCEPTION ''conflict'' USING ERRCODE = ''ZD409'';
  END IF;
',
     '  v_unit := institution.only_study_unit(p_student_id);
  PERFORM institution.check_mentorship_free(p_student_id, p_work_type, v_unit, false);
'],
    ['app.open_mentorship(uuid, text, text)',
     '  INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by)
  VALUES (actor.institution_id, actor.user_id, p_student_id, p_work_type, actor.user_id)
',
     '  INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type, confirmed_by, unit_id)
  VALUES (actor.institution_id, actor.user_id, p_student_id, p_work_type, actor.user_id, v_unit)
'],
    ['institution.work_rules_of(uuid, uuid)', 'coalesce(c.unit_id, own.id)', 'coalesce(c.unit_id, m.unit_id, own.id)'],
    ['institution.work_rules_of(uuid, uuid)',
     '    LEFT JOIN institution.faculty_unit own ON',
     '    LEFT JOIN institution.mentorship m ON m.id = a.mentorship_id AND m.institution_id = a.institution_id
    LEFT JOIN institution.faculty_unit own ON'],
    ['app.assignment_retention_rule(uuid, integer)',
     '       ELSE (SELECT u.id FROM identity.institution i
               JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
              WHERE i.id = a.institution_id)
',
     '       ELSE coalesce(
         (SELECT m.unit_id FROM institution.mentorship m WHERE m.id = a.mentorship_id),
         (SELECT u.id FROM identity.institution i
            JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org AND NOT u.shares_home_org
           WHERE i.id = a.institution_id))
'],
    -- The institution's exit package gains the new table.
    ['app.institution_exit_sources()',
     '    (''identity.student_study_status'', 4, ''{}''::text[]),
',
     '    (''identity.student_study_status'', 4, ''{}''::text[]),
    (''identity.student_unit_study_change'', 4, ''{}''::text[]),
']
  ]
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_edit[1]::regprocedure);
    IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_edit[2], '')) <> pg_catalog.length(v_edit[2]) THEN
      RAISE EXCEPTION 'FAK-16-SRV: % does not contain the expected text once: %', v_edit[1], v_edit[2];
    END IF;
    EXECUTE pg_catalog.replace(v_def, v_edit[2], v_edit[3]);
  END LOOP;
END
$do$;

-- True when something was written. The three values null end the study at the unit. ZD401 no session,
-- ZD403 no administrator in force or the caller's own study, ZD404 no such student (another
-- institution and a person without a student affiliation read the same), ZD422 invalid input, a unit of
-- another home organisation among it.
CREATE FUNCTION app.set_student_unit_study(
  p_user_id uuid, p_unit_id text, p_study_level text, p_year_of_study integer, p_program_years integer
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  -- Held to the end, so an office taken away meanwhile records nothing.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND OR p_user_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_user_id IS NULL
     OR num_nulls(p_study_level, p_year_of_study, p_program_years) NOT IN (0, 3)
     OR p_study_level NOT IN ('undergraduate', 'graduate', 'integrated')
     OR p_year_of_study NOT BETWEEN 1 AND 8 OR p_program_years NOT BETWEEN 1 AND 8
     OR p_year_of_study > p_program_years
     OR NOT EXISTS (SELECT 1 FROM identity.institution i
                      JOIN institution.faculty_unit u ON u.home_org = i.aai_home_org
                     WHERE i.id = v_actor.institution_id AND u.id = p_unit_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.student_affiliation a
   WHERE a.user_id = p_user_id AND a.institution_id = v_actor.institution_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- One change of a student at a time, so the comparison below is with what stands.
  PERFORM pg_advisory_xact_lock(hashtextextended('identity.student_unit_study:' || p_user_id, 0));
  IF (SELECT ROW(s.study_level, s.year_of_study, s.program_years) FROM identity.unit_studies(p_user_id) s
       WHERE s.unit_id = p_unit_id)
     IS NOT DISTINCT FROM
     (SELECT ROW(p_study_level, p_year_of_study, p_program_years) WHERE p_study_level IS NOT NULL) THEN
    RETURN false;
  END IF;
  INSERT INTO identity.student_unit_study_change
    (institution_id, user_id, unit_id, study_level, year_of_study, program_years, actor_id)
  VALUES (v_actor.institution_id, p_user_id, p_unit_id, p_study_level, p_year_of_study, p_program_years, v_actor.user_id);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.set_student_unit_study(uuid, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_student_unit_study(uuid, text, text, integer, integer) TO ductus_app;

CREATE FUNCTION app.institution_unit_studies(p_user_id uuid)
RETURNS TABLE (unit_id text, unit_name text, study_level text, year_of_study integer, program_years integer,
               recorded_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.student_affiliation a
                  WHERE a.user_id = p_user_id AND a.institution_id = v_actor.institution_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT s.unit_id, u.name, s.study_level, s.year_of_study, s.program_years, s.recorded_at
    FROM identity.unit_studies(p_user_id) s JOIN institution.faculty_unit u ON u.id = s.unit_id
   ORDER BY u.name COLLATE pg_catalog."hr-x-icu", u.id;
END
$$;
REVOKE ALL ON FUNCTION app.institution_unit_studies(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_unit_studies(uuid) TO ductus_app;

CREATE FUNCTION app.my_unit_studies()
RETURNS TABLE (unit_id text, unit_name text, study_level text, year_of_study integer, program_years integer,
               eligible boolean, request_id uuid, mentorship_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  RETURN QUERY
  SELECT s.unit_id, u.name, s.study_level, s.year_of_study, s.program_years, s.eligible, r.id, m.id
    FROM identity.unit_studies(v_actor.user_id) s
    JOIN institution.faculty_unit u ON u.id = s.unit_id
    LEFT JOIN institution.mentorship_request r
      ON r.student_id = v_actor.user_id AND r.unit_id = s.unit_id
     AND r.withdrawn_at IS NULL AND r.approved_at IS NULL AND r.declined_at IS NULL
    LEFT JOIN institution.mentorship m
      ON m.student_id = v_actor.user_id AND m.unit_id = s.unit_id AND m.ended_at IS NULL
   ORDER BY u.name COLLATE pg_catalog."hr-x-icu", u.id;
END
$$;
REVOKE ALL ON FUNCTION app.my_unit_studies() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_unit_studies() TO ductus_app;

-- As institution.request_mentorship, for the caller's study at the unit: ZD403 also for a unit the
-- caller does not study at, or a year that may not ask yet.
CREATE FUNCTION app.request_unit_mentorship(p_unit_id text, p_teacher_id uuid, p_work_type text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_unit_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN institution.write_mentorship_request(p_teacher_id, p_work_type, p_unit_id);
END
$$;
REVOKE ALL ON FUNCTION app.request_unit_mentorship(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_unit_mentorship(text, uuid, text) TO ductus_app;

-- The open requests of app.teacher_mentorship_requests() that name a unit, so the mentor sees at which
-- faculty the work is before confirming.
CREATE FUNCTION app.teacher_request_units()
RETURNS TABLE (request_id uuid, unit_id text, unit_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.id, u.id, u.name
    FROM app.current_actor() a
    JOIN institution.mentorship_request r ON r.institution_id = a.institution_id AND r.teacher_id = a.user_id
    JOIN institution.faculty_unit u ON u.id = r.unit_id
   WHERE r.withdrawn_at IS NULL AND r.approved_at IS NULL AND r.declined_at IS NULL
     AND institution.actor_has_role('teacher')
   ORDER BY r.id
$$;
REVOKE ALL ON FUNCTION app.teacher_request_units() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.teacher_request_units() TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, institution, app FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6), and what was recorded for
-- a student is append-only. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'FAK-16-SRV does not go down; recreate the local database';
END
$$;
