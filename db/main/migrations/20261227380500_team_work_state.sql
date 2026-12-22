-- migrate:up
-- ARH-SRV-7 (docs/contracts/work-team-v1.md, "Zajednički dokument"): the state
-- of an assignment whose work belongs to a team is one rule, asked by every
-- reader of the caller's own assignments.
--   app.my_team_work_state(assignment)
--     a team with its document       the state of that document, for each
--                                   present member alike
--     the holder, teams off          the state of the document they hold
--     the holder, no longer a member not_started
--     anyone else                    NULL: the caller's own work says it
-- in_progress, submitted (a live submission) or returned (the newest one was
-- returned). The caller comes only from the session.
--   app.my_submission_principal(assignment) is the same rule for a
-- submission: under whom the caller's own submission is stored, NULL when the
-- caller reads none. The readers of the caller's own submission ask it and
-- nothing else: my_submission_state, my_submission_confirmation_code,
-- my_submission_history and my_withdrawal_terms.
--   my_submission_principal and work_team_now are building blocks for the
-- owners of the functions here; no session role executes them.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The team a person is in now, whether or not teams are switched on.
CREATE FUNCTION app.work_team_now(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.team_id FROM institution.work_team_members_now(p_assignment_id) m WHERE m.student_id = p_user_id
$$;
REVOKE ALL ON FUNCTION app.work_team_now(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_team_now(uuid, uuid) TO ductus_evidence;

-- Raises ZD401 without a session, as every reader below did.
CREATE FUNCTION app.my_submission_principal(p_assignment_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_principal uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_principal := app.team_submission_principal(p_assignment_id, v_user);
  IF v_principal IS NOT NULL THEN
    RETURN CASE WHEN collaboration.actor_role(v_institution, p_assignment_id, v_principal) = 'student' THEN v_principal END;
  END IF;
  -- Teams are switched off: the holder, still in the team, keeps the document they hold.
  RETURN CASE WHEN app.team_document_team(p_assignment_id, v_user) = app.work_team_now(p_assignment_id, v_user)
                   AND institution.actor_assignment_role(p_assignment_id) = 'student' THEN v_user END;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_principal(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.my_submission_state(p_assignment_id uuid)
 RETURNS TABLE(state text, revision bigint, requested_at timestamp with time zone, receipt_payload text, payload_digest_sha256 text, signature jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::bigint, NULL::timestamptz, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM app.submission_state_of(p_assignment_id, v_principal);
END
$function$;

CREATE OR REPLACE FUNCTION app.my_submission_confirmation_code(p_assignment_id uuid)
 RETURNS TABLE(outcome text, code text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, app.submission_confirmation_code_of(p_assignment_id, v_principal);
END
$function$;

CREATE OR REPLACE FUNCTION app.my_submission_history(p_assignment_id uuid)
 RETURNS TABLE(kind text, event_id uuid, attempt integer, submission_id uuid, revision bigint, at timestamp with time zone, after_deadline boolean, receipt_payload text, payload_digest_sha256 text, signature jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_principal uuid := app.my_submission_principal(p_assignment_id);
BEGIN
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT * FROM app.submission_history_of(p_assignment_id, v_principal);
END
$function$;

-- Read together with the history. While teams are switched off nobody
-- withdraws a team's submission, so its holder is not offered it.
CREATE OR REPLACE FUNCTION app.my_withdrawal_terms(p_assignment_id uuid)
 RETURNS TABLE(outcome text, allowed boolean, due_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF app.my_submission_principal(p_assignment_id) IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text,
                      s.allowed AND app.team_submission_principal(p_assignment_id, v_user) IS NOT NULL,
                      institution.effective_due_at(p_assignment_id, v_user)
    FROM institution.withdrawal_setting_of(p_assignment_id) s;
END
$function$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.my_team_work_state(p_assignment_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH caller AS (
    SELECT a.user_id, a.institution_id, app.shared_document_team_of(p_assignment_id, a.user_id) AS team_id
      FROM app.current_actor() a
     WHERE a.user_id IS NOT NULL AND a.institution_id IS NOT NULL
  ), work AS (
    -- The document of the caller's team, before one the caller holds.
    SELECT t.holder_id, t.institution_id,
           t.team_id IS NOT DISTINCT FROM c.team_id
             OR (c.team_id IS NULL AND t.team_id = app.work_team_now(p_assignment_id, c.user_id)) AS present
      FROM caller c
      JOIN evidence.team_document t
        ON t.assignment_id = p_assignment_id AND t.institution_id = c.institution_id
       AND (t.team_id = c.team_id OR t.holder_id = c.user_id)
     ORDER BY (t.team_id = c.team_id) DESC NULLS LAST
     LIMIT 1
  )
  SELECT CASE
           WHEN w.present IS NOT TRUE THEN 'not_started'
           WHEN EXISTS (SELECT 1 FROM evidence.submission s
                         WHERE s.assignment_id = p_assignment_id AND s.institution_id = w.institution_id
                           AND s.principal_id = w.holder_id AND NOT evidence.submission_withdrawn(s.id)) THEN 'submitted'
           WHEN (SELECT EXISTS (SELECT 1 FROM evidence.submission_return r WHERE r.submission_id = s.id)
                        AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal d WHERE d.submission_id = s.id)
                   FROM evidence.submission s
                   JOIN evidence.submission_request q
                     ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
                  WHERE s.assignment_id = p_assignment_id AND s.institution_id = w.institution_id
                    AND s.principal_id = w.holder_id
                  ORDER BY q.attempt DESC LIMIT 1) THEN 'returned'
           ELSE 'in_progress'
         END
    FROM work w
$$;
REVOKE ALL ON FUNCTION app.my_team_work_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_team_work_state(uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
DO $$
BEGIN
  RAISE EXCEPTION 'forward-only migration: correct it with a new one';
END
$$;
