-- migrate:up
-- ARH-E5 (D-332): the citation style of every submission, not only of the one
-- that holds. A returned, withdrawn or older submission keeps the style of its
-- own moment: the style of the assignment's template as it was at requested_at,
-- then the institution's as it was then, fpzg when neither named one.
--
-- Two readers, admitted as the readers of the frozen style of a work
-- (20261227380700): the student of the assignment for the own submissions, the
-- teacher or mentor for one work. The time of a submission does not leave.
-- No existing function is changed and there is no new table.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

-- Every submission, a withdrawn one too: unlike app.live_submission_requested_at.
CREATE FUNCTION app.submission_moments(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid
) RETURNS TABLE (submission_id uuid, requested_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.requested_at
    FROM evidence.submission s
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
$$;
REVOKE ALL ON FUNCTION app.submission_moments(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submission_moments(uuid, uuid, uuid) TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The time is only for the readers' order.
CREATE FUNCTION app.submission_citation_styles_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid
) RETURNS TABLE (submission_id uuid, requested_at timestamptz, citation_style text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.submission_id, m.requested_at,
         coalesce(
           institution.assignment_template_style(p_institution_id, p_assignment_id, m.requested_at),
           settings.institution_citation_style(p_institution_id, m.requested_at))
    FROM app.submission_moments(p_institution_id, p_assignment_id, p_principal_id) m
$$;
REVOKE ALL ON FUNCTION app.submission_citation_styles_of(uuid, uuid, uuid) FROM PUBLIC;

-- The caller's own submissions, of a team those of the team, oldest first.
CREATE FUNCTION app.my_submission_citation_styles(p_assignment_id uuid)
RETURNS TABLE (submission_id uuid, citation_style text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.submission_id, s.citation_style
      FROM app.submission_citation_styles_of(v_actor.institution_id, p_assignment_id,
             app.my_submission_principal(p_assignment_id)) s
     ORDER BY s.requested_at, s.submission_id;
END
$$;
REVOKE ALL ON FUNCTION app.my_submission_citation_styles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_submission_citation_styles(uuid) TO ductus_app;

-- The submissions of one work, oldest first. No row: the caller may not read
-- the work. One row without a submission: a readable work that has none. The
-- assignment is for the server, which shows a submission under its label.
CREATE FUNCTION app.work_submission_citation_styles(p_document_id text)
RETURNS TABLE (assignment_id uuid, submission_id uuid, citation_style text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.assignment_id IS NULL
     OR audit.reader_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT w.assignment_id, s.submission_id, s.citation_style
      FROM (SELECT v_scope.assignment_id AS assignment_id) w
      LEFT JOIN app.submission_citation_styles_of(
             v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) s ON true
     ORDER BY s.requested_at, s.submission_id;
END
$$;
REVOKE ALL ON FUNCTION app.work_submission_citation_styles(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_submission_citation_styles(text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_submission_citation_styles(text);
DROP FUNCTION app.my_submission_citation_styles(uuid);
DROP FUNCTION app.submission_citation_styles_of(uuid, uuid, uuid);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.submission_moments(uuid, uuid, uuid);
RESET ROLE;
