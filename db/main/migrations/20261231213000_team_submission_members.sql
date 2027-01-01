-- migrate:up
-- GR-23-SRV (Ductus#2071; docs/contracts/work-team-v1.md, "Zajednički dokument"): who submitted a team's work and
-- when each member's confirmation was recorded, for the submission history of its members.
--
--   app.work_team_member_names       names of people who are or were in a team of the assignment; only for the function below
--   app.my_team_submission_members   the members of each submission of the caller's team, with the one who submitted it
--
-- Who may (C-23, from the relation): a current member of the team whose document was submitted, as
-- app.my_team_submission_confirmations. A member who left, another team, a teacher and an administrator get no row;
-- a submission of one's own work has none. Nothing is recorded anew: both facts are in evidence.team_submission and
-- evidence.team_submission_member since 20261224040000, as they were at the click that asked to submit, so somebody
-- who left the team later is still named on what they confirmed.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_team_member_names(p_assignment_id uuid)
RETURNS TABLE (member_id uuid, given_name text, family_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT e.student_id, n.given_name, n.family_name
    FROM app.current_actor() a
    JOIN institution.work_team_member_event e
      ON e.assignment_id = p_assignment_id AND e.institution_id = a.institution_id
    JOIN identity.person_name n ON n.user_id = e.student_id AND n.institution_id = e.institution_id
$$;
REVOKE ALL ON FUNCTION app.work_team_member_names(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_team_member_names(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.my_team_submission_members(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, given_name text, family_name text, submitted boolean, confirmed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.submission_id, n.given_name, n.family_name, m.member_id = t.submitted_by, m.confirmed_at
    FROM app.current_actor() a
    JOIN evidence.team_submission t ON t.assignment_id = p_assignment_id AND t.institution_id = a.institution_id
    JOIN evidence.submission s ON s.id = t.submission_id AND s.institution_id = t.institution_id
    JOIN evidence.team_submission_member m ON m.submission_id = t.submission_id AND m.institution_id = t.institution_id
    LEFT JOIN app.work_team_member_names(p_assignment_id) n ON n.member_id = m.member_id
   WHERE app.team_submission_acts_for(s.assignment_id, s.principal_id, a.user_id)
   ORDER BY t.submission_id, n.family_name, n.given_name, m.member_id
$$;
REVOKE ALL ON FUNCTION app.my_team_submission_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_team_submission_members(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.my_team_submission_members(uuid);
RESET ROLE;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_team_member_names(uuid);
SET LOCAL ROLE ductus_migrator;
