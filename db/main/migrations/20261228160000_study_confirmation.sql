-- migrate:up
-- IDN-1-SRV (ductura/.github, PLAN-PRIJAVA-ISVU; owner decision of 26. 12. 2026.): a third source of
-- the study status beside AAI and ISVU, the institution itself. While neither source gives a
-- student's level, year and length of study, a confirmed administrator of the student's own
-- institution confirms them. The rule of who may ask for a mentor does not change:
-- app.actor_mentorship_eligible() reads the same row, whatever its source.
--
--   identity.student_study_status.source    also 'institution'
--   audit.study_confirmation_event
--       one append-only row per confirmation, owner-only and forced RLS: who confirmed, when, for
--       whom and the three values.
--   app.confirm_study_status(user, level, year, years)
--       writes the row with source institution, over a missing row or an earlier confirmation only.
--       Answers false when the row already stood so (nothing written).
--   app.institution_study_status(user)
--       the row as it stands, its source and, for a confirmation, who gave it. One row; all of its
--       columns are null for a student without a status.
--
-- What AAI or ISVU sends applies at once and by itself: their write replaces the row of the
-- institution (identity.record_login_study_status, 20261223290000, is unchanged, and a login
-- without the attribute removes only an aai row). Over an aai or isvu row a confirmation is ZD409,
-- also when that row arrives while the confirmation is under way.
--
-- Who may: the caller and the institution come only from the session; the caller's own
-- administrator row in force is held FOR SHARE. Nobody confirms their own study (ZD403). A person
-- of another institution, one who does not exist and one whose last login released no student
-- affiliation all read the same ZD404.
--
-- Errors carry no input: ZD401 no session, ZD403 refused, ZD404 no such student, ZD409 AAI or ISVU
-- has given the status, ZD422 invalid input, 25000 a level other than READ COMMITTED.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA audit, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The list of sources only grows, so no row and no client loses anything.
-- squawk-ignore ban-drop-constraint
ALTER TABLE identity.student_study_status DROP CONSTRAINT student_study_status_source_check;
ALTER TABLE identity.student_study_status ADD CONSTRAINT student_study_status_source_check
  CHECK (source IN ('aai', 'isvu', 'institution')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE identity.student_study_status VALIDATE CONSTRAINT student_study_status_source_check;

CREATE TABLE audit.study_confirmation_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  study_level text NOT NULL CHECK (study_level IN ('undergraduate', 'graduate', 'integrated')),
  year_of_study smallint NOT NULL CHECK (year_of_study BETWEEN 1 AND 8),
  program_years smallint NOT NULL CHECK (program_years BETWEEN 1 AND 8),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  CHECK (year_of_study <= program_years),
  CHECK (actor_id <> user_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX study_confirmation_event_institution_idx ON audit.study_confirmation_event (institution_id, occurred_at);
CREATE INDEX study_confirmation_event_user_idx ON audit.study_confirmation_event (user_id, institution_id, occurred_at);
CREATE INDEX study_confirmation_event_actor_idx ON audit.study_confirmation_event (actor_id, institution_id);

CREATE TRIGGER study_confirmation_event_append_only BEFORE UPDATE OR DELETE ON audit.study_confirmation_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER study_confirmation_event_no_truncate BEFORE TRUNCATE ON audit.study_confirmation_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

ALTER TABLE audit.study_confirmation_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.study_confirmation_event FORCE ROW LEVEL SECURITY;
CREATE POLICY study_confirmation_event_owner ON audit.study_confirmation_event
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON audit.study_confirmation_event FROM PUBLIC, ductus_app;

CREATE FUNCTION app.confirm_study_status(
  p_user_id uuid, p_study_level text, p_year_of_study integer, p_program_years integer
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_now timestamptz;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25000';
  END IF;
  SELECT * INTO v_actor FROM institution.require_actor();
  -- Held to the end, so an office taken away meanwhile confirms nothing.
  PERFORM 1 FROM institution.institution_role r
   WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
     AND r.role = 'admin' AND institution.role_in_force(r)
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_user_id IS NULL OR p_study_level IS NULL OR p_year_of_study IS NULL OR p_program_years IS NULL
     OR p_study_level NOT IN ('undergraduate', 'graduate', 'integrated')
     OR p_year_of_study NOT BETWEEN 1 AND 8
     OR p_program_years NOT BETWEEN 1 AND 8
     OR p_year_of_study > p_program_years THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_user_id = v_actor.user_id THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM identity.student_affiliation a
   WHERE a.user_id = p_user_id AND a.institution_id = v_actor.institution_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;

  PERFORM 1 FROM identity.student_study_status t
   WHERE t.user_id = p_user_id AND t.institution_id = v_actor.institution_id AND t.source = 'institution'
     AND t.study_level = p_study_level AND t.year_of_study = p_year_of_study AND t.program_years = p_program_years
   FOR SHARE;
  IF FOUND THEN
    RETURN false;
  END IF;
  v_now := pg_catalog.clock_timestamp();
  -- The condition is on the row as it stands at the write, so a status AAI or ISVU has given
  -- meanwhile is never replaced.
  INSERT INTO identity.student_study_status AS t
    (user_id, institution_id, source, study_level, year_of_study, program_years, recorded_at)
  VALUES (p_user_id, v_actor.institution_id, 'institution', p_study_level, p_year_of_study, p_program_years, v_now)
  ON CONFLICT (user_id) DO UPDATE
    SET study_level = EXCLUDED.study_level, year_of_study = EXCLUDED.year_of_study,
        program_years = EXCLUDED.program_years, recorded_at = EXCLUDED.recorded_at
    WHERE t.source = 'institution' AND t.institution_id = EXCLUDED.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO audit.study_confirmation_event
    (institution_id, user_id, study_level, year_of_study, program_years, actor_id, occurred_at)
  VALUES (v_actor.institution_id, p_user_id, p_study_level, p_year_of_study, p_program_years,
          v_actor.user_id, v_now);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION app.confirm_study_status(uuid, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_study_status(uuid, text, integer, integer) TO ductus_app;

CREATE FUNCTION app.institution_study_status(p_user_id uuid)
RETURNS TABLE (source text, study_level text, year_of_study integer, program_years integer,
               recorded_at timestamptz, confirmed_by uuid, given_name text, family_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM identity.student_affiliation a
   WHERE a.user_id = p_user_id AND a.institution_id = v_actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
  SELECT t.source, t.study_level, t.year_of_study::integer, t.program_years::integer, t.recorded_at,
         e.actor_id, n.given_name, n.family_name
    FROM (SELECT p_user_id AS user_id) x
    LEFT JOIN identity.student_study_status t
      ON t.user_id = x.user_id AND t.institution_id = v_actor.institution_id
    -- The confirmation the row comes from, found by its time: when two administrators confirm at
    -- once, the newest event need not be the one whose values the row kept.
    LEFT JOIN LATERAL (
      SELECT c.actor_id FROM audit.study_confirmation_event c
       WHERE t.source = 'institution' AND c.user_id = t.user_id AND c.institution_id = t.institution_id
         AND c.occurred_at = t.recorded_at
       LIMIT 1
    ) e ON true
    LEFT JOIN identity.person_name n
      ON n.user_id = e.actor_id AND n.institution_id = v_actor.institution_id;
END
$$;
REVOKE ALL ON FUNCTION app.institution_study_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_study_status(uuid) TO ductus_app;

-- The institution's exit package gains the new table; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''audit.shared_admin_action'', 26, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'IDN-1-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line || '    (''audit.study_confirmation_event'', 26, ''{}''::text[]),' || E'\n');
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA audit, app FROM ductus_identity;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6), and the trail of
-- confirmations is append-only. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'IDN-1-SRV does not go down; recreate the local database';
END
$$;
