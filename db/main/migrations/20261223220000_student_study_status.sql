-- migrate:up
-- SRV-MENTOR-PRAVO (Ductus#2071; owner decision of 12 Dec 2026, answer to the
-- block c.7655804752): the request for a mentor is open only to a student in
-- the last year of an undergraduate programme or in a graduate programme. The
-- level and year of study come from the institution's attribute released at
-- the AAI@EduHr login or from ISVU, whichever the institution supplies (both
-- sources, behind adapters). Not a special category of personal data; no
-- DPIA (same decision). No real ISVU adapter yet: the port, the AAI attribute
-- and invented test data.
--
--   identity.student_study_status  at most one row per student account: the
--                   level of the programme (undergraduate, graduate or
--                   integrated), the year of study, the length of the
--                   programme in years and which source gave them, with the
--                   time. Like every identity table, only ductus_identity
--                   holds a privilege on it; forced RLS, the owner's policy
--                   alone. The foreign key does not cascade, as for
--                   student_affiliation.
--   identity.record_login_study_status(token_hash, level, year, years)  the
--                   login callback (ductus_auth) records what the AAI
--                   attribute gave, for the account of the session it has
--                   just opened (named by the hash of its token, never by an
--                   account id). All three values: the row is written with
--                   source aai. Any of them missing, or no student
--                   affiliation on that login: the aai row is removed and an
--                   isvu row stays. Invalid values: ZD422; no live session of
--                   that hash: ZD403.
--   app.actor_mentorship_eligible()  whether the caller (the session's,
--                   never an input) may ask for a mentor: the student
--                   affiliation and a study row of its own institution, with
--                   a graduate programme, or the last year of an
--                   undergraduate or integrated one. Only the boolean leaves
--                   the database. ZD401 without a session. Run by ductus_app.
--
-- Without a row nobody is eligible: an institution that supplies neither
-- source closes the request for a mentor until it does.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.student_study_status (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('aai', 'isvu')),
  study_level text NOT NULL CHECK (study_level IN ('undergraduate', 'graduate', 'integrated')),
  year_of_study smallint NOT NULL CHECK (year_of_study BETWEEN 1 AND 8),
  program_years smallint NOT NULL CHECK (program_years BETWEEN 1 AND 8),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK (year_of_study <= program_years),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE identity.student_study_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.student_study_status FORCE ROW LEVEL SECURITY;
CREATE POLICY student_study_status_owner ON identity.student_study_status TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON identity.student_study_status FROM PUBLIC;

CREATE FUNCTION identity.record_login_study_status(
  p_token_hash bytea,
  p_study_level text,
  p_year_of_study integer,
  p_program_years integer
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM identity.session s
   WHERE s.token_hash = p_token_hash
     AND s.closed_at IS NULL
     AND s.expires_at > pg_catalog.now();
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  IF p_study_level IS NULL OR p_year_of_study IS NULL OR p_program_years IS NULL
     OR NOT EXISTS (SELECT 1 FROM identity.student_affiliation a
                     WHERE a.user_id = v_user AND a.institution_id = v_institution) THEN
    DELETE FROM identity.student_study_status t WHERE t.user_id = v_user AND t.source = 'aai';
    RETURN false;
  END IF;

  IF p_study_level NOT IN ('undergraduate', 'graduate', 'integrated')
     OR p_year_of_study NOT BETWEEN 1 AND 8
     OR p_program_years NOT BETWEEN 1 AND 8
     OR p_year_of_study > p_program_years THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  INSERT INTO identity.student_study_status
    (user_id, institution_id, source, study_level, year_of_study, program_years)
  VALUES (v_user, v_institution, 'aai', p_study_level, p_year_of_study, p_program_years)
  ON CONFLICT (user_id) DO UPDATE
    SET institution_id = EXCLUDED.institution_id, source = EXCLUDED.source,
        study_level = EXCLUDED.study_level, year_of_study = EXCLUDED.year_of_study,
        program_years = EXCLUDED.program_years, recorded_at = pg_catalog.statement_timestamp();
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION identity.record_login_study_status(bytea, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.record_login_study_status(bytea, text, integer, integer) TO ductus_auth;

CREATE FUNCTION app.actor_mentorship_eligible() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'ZD401';
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM identity.student_affiliation a
      JOIN identity.student_study_status t
        ON t.user_id = a.user_id AND t.institution_id = a.institution_id
     WHERE a.user_id = v_actor.user_id AND a.institution_id = v_actor.institution_id
       AND (t.study_level = 'graduate' OR t.year_of_study = t.program_years)
  );
END
$$;
REVOKE ALL ON FUNCTION app.actor_mentorship_eligible() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.actor_mentorship_eligible() TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA identity, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.actor_mentorship_eligible();
DROP FUNCTION identity.record_login_study_status(bytea, text, integer, integer);
DROP TABLE identity.student_study_status;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, app FROM ductus_identity;
