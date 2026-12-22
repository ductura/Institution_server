-- migrate:up
-- ARH-C1: "reviewed" marks the revision the teacher has seen, not the newest.
--
--   collaboration.mark_work_reviewed_v2   as mark_work_reviewed (20261129100200),
--       for the revision the caller names: 1 <= seen <= current, else ZD409
--
-- The mark never goes back: a seen revision older than the mark leaves the mark
-- and its instant as they are, and the answer is the mark that stands. The
-- relation is the one of mark_work_reviewed (collaboration.actor_role, S8a).
-- mark_work_reviewed stays as it was, for a client that names no revision.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.mark_work_reviewed_v2(p_document_id text, p_reviewed_revision bigint)
RETURNS TABLE (reviewed_revision bigint, reviewed_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  actor record;
  scope record;
  rev record;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO rev FROM collaboration.document_revision(p_document_id);
  IF (p_reviewed_revision BETWEEN 1 AND rev.current_revision) IS NOT TRUE THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- The conflict branch reads the row under its lock, so of two concurrent
  -- marks the later one compares with what the earlier one wrote.
  RETURN QUERY
    INSERT INTO collaboration.work_review AS w
      (institution_id, document_id, teacher_id, assignment_id, owner_id, reviewed_revision)
    VALUES (scope.institution_id, p_document_id, actor.user_id, scope.assignment_id, scope.principal_id, p_reviewed_revision)
    ON CONFLICT (document_id, institution_id, teacher_id)
    DO UPDATE SET reviewed_revision = greatest(w.reviewed_revision, EXCLUDED.reviewed_revision),
                  reviewed_at = CASE WHEN EXCLUDED.reviewed_revision < w.reviewed_revision THEN w.reviewed_at
                                     ELSE greatest(w.reviewed_at, EXCLUDED.reviewed_at) END
    RETURNING w.reviewed_revision, w.reviewed_at;
END
$$;

REVOKE ALL ON FUNCTION collaboration.mark_work_reviewed_v2(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.mark_work_reviewed_v2(text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION collaboration.mark_work_reviewed_v2(text, bigint);
RESET ROLE;
