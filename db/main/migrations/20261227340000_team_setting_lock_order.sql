-- migrate:up
-- ARH: one order of locks for the settings of an assignment. The team setting
-- takes the lock of anonymous grading before the assignment row, as
-- collaboration.set_anonymous_grading and app.set_peer_review_round_v2 do, so
-- they wait for each other instead of ending in a deadlock. Same signature,
-- owner, grants and answers.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- As 20261223260000.
CREATE OR REPLACE FUNCTION app.set_assignment_team_setting(p_assignment_id uuid, p_enabled boolean, p_min_size integer,
                                                p_max_size integer, p_formation text, p_document_mode text)
RETURNS TABLE (enabled boolean, min_size integer, max_size integer, formation text, document_mode text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_mode text;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_enabled IS NULL OR p_min_size IS NULL OR p_max_size IS NULL OR p_formation IS NULL
     OR p_min_size NOT BETWEEN 2 AND 6 OR p_max_size NOT BETWEEN 2 AND 6 OR p_min_size > p_max_size
     OR p_formation NOT IN ('student_choice', 'teacher_assigned')
     OR p_document_mode NOT IN ('separate_parts', 'shared_document') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The team lock first, in the same order as app.team_action (which takes it
  -- before its insert locks the assignment row KEY SHARE), so the two never
  -- deadlock. Then, for teams that are on, the lock of anonymous grading, which
  -- the insert below takes too: its other holders take it before the assignment
  -- row. Then the assignment row: an acknowledgment of the notice holds
  -- it FOR SHARE, so it cannot slip in between the check below and the new
  -- version.
  PERFORM institution.work_team_lock(p_assignment_id);
  IF p_enabled THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'anonymous_grading:' || p_assignment_id::text, 0));
  END IF;
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  v_mode := institution.work_team_document_mode_of(p_assignment_id);
  IF p_document_mode IS NOT NULL AND p_document_mode <> v_mode THEN
    -- Once a student has acknowledged the notice, the mode stays.
    IF EXISTS (SELECT 1 FROM institution.notice_acknowledgment n WHERE n.assignment_id = p_assignment_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_mode := p_document_mode;
  END IF;
  -- A setting that would leave a team above the most members is refused.
  IF EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
              GROUP BY m.team_id HAVING count(*) > p_max_size) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_enabled, p_min_size, p_max_size, p_formation, v_mode,
          v_ctx.o_user_id);
  RETURN QUERY SELECT p_enabled, p_min_size, p_max_size, p_formation, v_mode;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward. The body of 20261223260000.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.set_assignment_team_setting(p_assignment_id uuid, p_enabled boolean, p_min_size integer,
                                                p_max_size integer, p_formation text, p_document_mode text)
RETURNS TABLE (enabled boolean, min_size integer, max_size integer, formation text, document_mode text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx record;
  v_mode text;
BEGIN
  SELECT * INTO v_ctx FROM institution.work_team_context(p_assignment_id, 'teacher');
  IF p_enabled IS NULL OR p_min_size IS NULL OR p_max_size IS NULL OR p_formation IS NULL
     OR p_min_size NOT BETWEEN 2 AND 6 OR p_max_size NOT BETWEEN 2 AND 6 OR p_min_size > p_max_size
     OR p_formation NOT IN ('student_choice', 'teacher_assigned')
     OR p_document_mode NOT IN ('separate_parts', 'shared_document') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The team lock first, in the same order as app.team_action (which takes it
  -- before its insert locks the assignment row KEY SHARE), so the two never
  -- deadlock. Then the assignment row: an acknowledgment of the notice holds
  -- it FOR SHARE, so it cannot slip in between the check below and the new
  -- version.
  PERFORM institution.work_team_lock(p_assignment_id);
  PERFORM 1 FROM institution.assignment a WHERE a.id = p_assignment_id FOR UPDATE;
  v_mode := institution.work_team_document_mode_of(p_assignment_id);
  IF p_document_mode IS NOT NULL AND p_document_mode <> v_mode THEN
    -- Once a student has acknowledged the notice, the mode stays.
    IF EXISTS (SELECT 1 FROM institution.notice_acknowledgment n WHERE n.assignment_id = p_assignment_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    v_mode := p_document_mode;
  END IF;
  -- A setting that would leave a team above the most members is refused.
  IF EXISTS (SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
              GROUP BY m.team_id HAVING count(*) > p_max_size) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
  VALUES (v_ctx.o_institution_id, p_assignment_id, p_enabled, p_min_size, p_max_size, p_formation, v_mode,
          v_ctx.o_user_id);
  RETURN QUERY SELECT p_enabled, p_min_size, p_max_size, p_formation, v_mode;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
