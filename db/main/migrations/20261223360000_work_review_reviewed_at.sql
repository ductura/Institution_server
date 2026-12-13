-- migrate:up
-- SRV-V21-REVIEWEDAT (part 1 of SRV-V21-PREGLED-UGOVOR, Ductus#2071): the
-- instant of the caller's last review next to the reviewed and the current
-- revision, so work.changes-since-review(-structured).get can say when the
-- teacher last reviewed the work.
--
-- collaboration.get_work_review (20261129100200) returns (reviewed_revision,
-- current_revision). The instant is already in collaboration.work_review
-- (reviewed_at, written by mark_work_reviewed); only the reading leaves it out.
-- Changing the return type of get_work_review would mean DROP and CREATE of a
-- function the running server calls, so this adds get_work_review_v2 beside it
-- and leaves get_work_review as it is.
--
-- The rights do not widen: the body is get_work_review's, decided on every
-- call from the relation (C-23, collaboration.actor_role): only a teacher of
-- the work reads, and only the caller's own mark (teacher_id = the session's
-- user). Every other caller, a missing work included, gets ZD403 as before.
-- The student never reads the mark (N-05, D-130). The function has the same
-- owner (the identity role), SECURITY DEFINER, an empty search_path and the
-- same single grantee (ductus_app); it reads the table only, writes nothing.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;

SET LOCAL ROLE ductus_identity;

-- The caller's last reviewed revision and its instant (both null: never) and
-- the current revision.
CREATE FUNCTION collaboration.get_work_review_v2(p_document_id text)
RETURNS TABLE (reviewed_revision bigint, reviewed_at timestamptz, current_revision bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  rev record;
  mark record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO rev FROM collaboration.document_revision(p_document_id);
  SELECT w.reviewed_revision, w.reviewed_at INTO mark FROM collaboration.work_review w
   WHERE w.document_id = p_document_id AND w.institution_id = scope.institution_id AND w.teacher_id = actor.user_id;
  RETURN QUERY SELECT mark.reviewed_revision, mark.reviewed_at, rev.current_revision;
END
$$;

REVOKE ALL ON FUNCTION collaboration.get_work_review_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.get_work_review_v2(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.get_work_review_v2(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
