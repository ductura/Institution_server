-- migrate:up
-- Anonymous grading of an assignment is refused while it has a team with members or a shared
-- work, not only while its team setting is on. The rest of the function is unchanged.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.set_anonymous_grading(p_assignment_id uuid, p_enabled boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_rel record;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF p_assignment_id IS NULL OR p_enabled IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS DISTINCT FROM 'course' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'anonymous_grading:' || p_assignment_id::text, 0));
  v_latest := collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id);
  IF v_latest.kind = 'revealed' THEN
    RAISE EXCEPTION 'revealed' USING ERRCODE = 'ZD409';
  END IF;
  IF coalesce(v_latest.kind = 'enabled', false) = p_enabled THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM app.assignment_submissions(p_assignment_id) s WHERE s.submitted) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD409';
  END IF;
  -- A team assignment is never graded anonymously: the teacher's list of its teams
  -- (teacher.work-teams.get) names every member and the names may not be null there.
  IF p_enabled AND (institution.work_team_setting_of(p_assignment_id)).o_enabled THEN
    RAISE EXCEPTION 'teams' USING ERRCODE = 'ZD409';
  END IF;
  -- Turning teams off keeps the teams and their shared work, and with them the names. This
  -- is a later statement than the one above on purpose: a member joins and a shared work
  -- starts only while teams are on, under the lock that turning them off also takes, so once
  -- the setting reads off everything it allowed is committed and seen here.
  IF p_enabled AND (EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id))
                    OR EXISTS (SELECT 1 FROM institution.work_team_document d
                                WHERE d.assignment_id = p_assignment_id
                                  AND d.institution_id = v_rel.institution_id)
                    OR EXISTS (SELECT 1 FROM collaboration.team_document_works(
                                 v_rel.institution_id, p_assignment_id))) THEN
    RAISE EXCEPTION 'teams' USING ERRCODE = 'ZD409';
  END IF;
  -- Nor one with a round of peer review: the teacher's overview of the round
  -- (peer-review.teacher-overview.get) names every author and the names may not be null there.
  IF p_enabled AND EXISTS (SELECT 1 FROM institution.peer_review_round r
                            WHERE r.assignment_id = p_assignment_id
                              AND r.institution_id = v_rel.institution_id) THEN
    RAISE EXCEPTION 'peer review' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
  VALUES (v_rel.institution_id, p_assignment_id,
          CASE WHEN p_enabled THEN 'enabled' ELSE 'disabled' END, v_rel.actor_id);
  RETURN true;
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.set_anonymous_grading(p_assignment_id uuid, p_enabled boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_rel record;
  v_latest collaboration.anonymous_grading_event;
BEGIN
  IF p_assignment_id IS NULL OR p_enabled IS NULL THEN
    PERFORM institution.require_actor();
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS DISTINCT FROM 'course' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'anonymous_grading:' || p_assignment_id::text, 0));
  v_latest := collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id);
  IF v_latest.kind = 'revealed' THEN
    RAISE EXCEPTION 'revealed' USING ERRCODE = 'ZD409';
  END IF;
  IF coalesce(v_latest.kind = 'enabled', false) = p_enabled THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM app.assignment_submissions(p_assignment_id) s WHERE s.submitted) THEN
    RAISE EXCEPTION 'submitted' USING ERRCODE = 'ZD409';
  END IF;
  -- A team assignment is never graded anonymously: the teacher's list of its teams
  -- (teacher.work-teams.get) names every member and the names may not be null there.
  IF p_enabled AND (institution.work_team_setting_of(p_assignment_id)).o_enabled THEN
    RAISE EXCEPTION 'teams' USING ERRCODE = 'ZD409';
  END IF;
  -- Nor one with a round of peer review: the teacher's overview of the round
  -- (peer-review.teacher-overview.get) names every author and the names may not be null there.
  IF p_enabled AND EXISTS (SELECT 1 FROM institution.peer_review_round r
                            WHERE r.assignment_id = p_assignment_id
                              AND r.institution_id = v_rel.institution_id) THEN
    RAISE EXCEPTION 'peer review' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
  VALUES (v_rel.institution_id, p_assignment_id,
          CASE WHEN p_enabled THEN 'enabled' ELSE 'disabled' END, v_rel.actor_id);
  RETURN true;
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
