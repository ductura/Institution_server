-- migrate:up
-- SRV-PRAVILA-FAKULTETA (Ductus#2071, c.7655612767; ED-PRAVILA-FAKULTETA,
-- Daniel 9. 12. 2026.): which rules a student's work follows, and the unit
-- (sastavnica) of the signed-in person.
--
--   institution.work_rules_choice       the student's choice for one work:
--                                       the rules of the own unit (unit), of
--                                       another faculty's Lekta profile
--                                       (other, with its id) or none (free);
--                                       forced RLS, one row per work
--   institution.work_rules_choice_of    the choice of the caller's own work;
--                                       unit while none is stored
--   institution.save_work_rules_choice  the student stores or changes it
--   app.my_lekta_profile                the Lekta profile of the session's
--                                       institution, for the unit of
--                                       GET /api/v1/me
--
-- Only the student of the work (C-23: institution.work_source_access =
-- 'student', the relation of the work itself, a course or a mentored work),
-- never a teacher, mentor or other student: the choice is the student's and
-- a teacher cannot lock it (Daniel 9. 12.). There is no teacher function and
-- no lock column. The institution, the student and the work come from the
-- session and the path, never from a parameter. Errors carry no input: ZD401
-- no session, ZD403 no relation (one answer, also for an unknown or foreign
-- assignment), ZD422 invalid input. Whether a profile id names a profile of
-- the catalogue is the server's check (LEKTA_PROFILE_IDS); the table holds
-- its shape only.
--
-- The unit is never the student's input: it is the institution the AAI@EduHr
-- home organisation chose at login (open_session) and the Lekta profile its
-- administrator set (lekta.profile, SRV-7E), read as a student already reads
-- it (settings.read_institution_values).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.work_rules_choice (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('unit', 'other', 'free')),
  -- The Lekta profile id of the catalogue (server/domain/settings/lekta-profiles.ts).
  profile_id text CHECK (char_length(profile_id) <= 120 AND profile_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (assignment_id, student_id),
  CHECK ((mode = 'other') = (profile_id IS NOT NULL)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX work_rules_choice_student_idx ON institution.work_rules_choice (student_id);

ALTER TABLE institution.work_rules_choice ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_rules_choice FORCE ROW LEVEL SECURITY;
CREATE POLICY work_rules_choice_owner ON institution.work_rules_choice TO ductus_identity
  USING (true) WITH CHECK (true);

CREATE FUNCTION institution.work_rules_choice_of(p_assignment_id uuid)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT a.user_id INTO v_user FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT coalesce(c.mode, 'unit'), c.profile_id
      FROM (SELECT 1) AS one
      LEFT JOIN institution.work_rules_choice c
        ON c.assignment_id = p_assignment_id AND c.student_id = v_user;
END
$$;

CREATE FUNCTION institution.save_work_rules_choice(p_assignment_id uuid, p_mode text, p_profile_id text)
RETURNS TABLE (mode text, profile_id text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM institution.require_actor() a;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD403';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('unit', 'other', 'free')
     OR (p_mode = 'other') IS DISTINCT FROM (p_profile_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_rules_choice AS c (institution_id, assignment_id, student_id, mode, profile_id)
    VALUES (v_institution, p_assignment_id, v_user, p_mode, p_profile_id)
    ON CONFLICT (assignment_id, student_id) DO UPDATE
      SET mode = excluded.mode, profile_id = excluded.profile_id, updated_at = clock_timestamp()
    RETURNING c.mode, c.profile_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

-- The stored value of lekta.profile of the session's institution (a JSON
-- string, or null without one); the server reads it as lektaProfileOf does.
-- SECURITY INVOKER over settings.read_institution_values, so who may see the
-- setting stays that function's rule and no new definer reads the settings
-- tables (131-settings-levels.sql): an account it refuses (ZD403: no course,
-- mentorship or role, such as a network engineer) and a call without a
-- session (ZD401) read null, so GET /api/v1/me answers them with no unit.
CREATE FUNCTION app.my_lekta_profile() RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  RETURN (SELECT r.value FROM settings.read_institution_values() r WHERE r.key = 'lekta.profile');
EXCEPTION WHEN SQLSTATE 'ZD401' OR SQLSTATE 'ZD403' THEN
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION institution.work_rules_choice_of(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.save_work_rules_choice(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_lekta_profile() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.work_rules_choice_of(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.save_work_rules_choice(uuid, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.my_lekta_profile() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.my_lekta_profile();
DROP FUNCTION institution.save_work_rules_choice(uuid, text, text);
DROP FUNCTION institution.work_rules_choice_of(uuid);
DROP TABLE institution.work_rules_choice;
