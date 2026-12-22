-- migrate:up
-- ARH-S8d (plan ARHITEKTURA-ULOGA, Constitution C-23), after 20261227210000:
-- the list of teams and the end of a grant follow the relation to the work,
-- institution.actor_student_work, as the other functions of a work do.
--   app.teacher_teams               a team by the works of the team, as its change
--                                   (app.teacher_team_member) asks; a student
--                                   without a team by their work. Others are absent.
--   institution.revoke_work_access  the one who granted, or a teacher with the
--                                   relation to the work; otherwise ZD403.
-- The shape of the answers, signatures, owners and grants stay.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.teacher_teams(p_assignment_id uuid)
 RETURNS TABLE(team_id uuid, student_id uuid, given_name text, family_name text, work_state text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_ctx record;
  v_course uuid;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  SELECT a.course_id INTO v_course FROM institution.assignment a
   WHERE a.id = p_assignment_id AND a.institution_id = v_ctx.o_institution_id;
  RETURN QUERY
    WITH now_in AS (
      SELECT m.team_id, m.student_id FROM institution.work_team_members_now(p_assignment_id) m
    ),
    people AS (
      SELECT t.id AS team_id, m.student_id
        FROM institution.work_team t
        LEFT JOIN now_in m ON m.team_id = t.id
       WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_ctx.o_institution_id
         AND institution.actor_team_work(p_assignment_id, t.id)
      UNION ALL
      SELECT NULL::uuid, cm.user_id
        FROM institution.course_member cm
       WHERE cm.course_id = v_course AND cm.institution_id = v_ctx.o_institution_id
         AND cm.role = 'student' AND cm.member_to IS NULL
         AND NOT EXISTS (SELECT 1 FROM now_in m WHERE m.student_id = cm.user_id)
         AND institution.actor_student_work(p_assignment_id, cm.user_id)
    ),
    named AS (
      SELECT p.team_id, p.student_id, n.given_name, n.family_name
        FROM people p
        LEFT JOIN identity.person_name n ON n.user_id = p.student_id AND n.institution_id = v_ctx.o_institution_id
    ),
    states AS (
      SELECT s.student_id, s.work_state
        FROM app.work_team_part_states(p_assignment_id,
               (SELECT coalesce(array_agg(DISTINCT x.student_id), ARRAY[]::uuid[]) FROM named x
                 WHERE x.student_id IS NOT NULL)) s
    ),
    first_member AS (
      SELECT d.team_id, row_number() OVER (ORDER BY d.family_name NULLS LAST, d.given_name NULLS LAST,
                                                    d.student_id NULLS LAST, d.team_id) AS team_rank
        FROM (SELECT DISTINCT ON (x.team_id) x.team_id, x.family_name, x.given_name, x.student_id
                FROM named x WHERE x.team_id IS NOT NULL
               ORDER BY x.team_id, x.family_name, x.given_name, x.student_id) d
    )
    SELECT x.team_id, x.student_id, x.given_name, x.family_name, st.work_state
      FROM named x
      LEFT JOIN states st ON st.student_id = x.student_id
      LEFT JOIN first_member f ON f.team_id = x.team_id
     ORDER BY (x.team_id IS NULL), f.team_rank, x.family_name, x.given_name, x.student_id;
END
$$;

CREATE OR REPLACE FUNCTION institution.revoke_work_access(p_grant_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  actor record;
  g record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();

  SELECT w.assignment_id, w.student_id, w.granted_by, w.revoked_at INTO g
  FROM institution.work_grant w
  WHERE w.id = p_grant_id AND w.institution_id = actor.institution_id
  FOR UPDATE;
  IF NOT FOUND
     OR (g.granted_by <> actor.user_id
         AND (institution.work_relation(actor.user_id, g.assignment_id)
                IS DISTINCT FROM 'teacher'
              OR NOT coalesce(institution.actor_student_work(g.assignment_id, g.student_id), false))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'ZD403';
  END IF;

  IF g.revoked_at IS NOT NULL THEN
    RETURN false;
  END IF;

  UPDATE institution.work_grant
  SET revoked_at = statement_timestamp(), revoked_by = actor.user_id
  WHERE id = p_grant_id;
  RETURN true;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Forward only, as 20261227210000.
DO $$
BEGIN
  RAISE EXCEPTION 'ARH-S8d (20261227345000) does not go down; recreate the local database';
END
$$;
