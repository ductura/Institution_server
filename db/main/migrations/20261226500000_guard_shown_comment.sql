-- migrate:up
-- The versions response can become stale before the teacher sends a comment.
-- Keep both locks to the end of the same withActor transaction as the insert.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.guard_shown_comment(
  p_document_id text, p_revision bigint, p_submitted boolean, p_hash text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_revision < 1 OR p_submitted IS NULL
     OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  -- Same order as a suggestion: document before live state. The document
  -- lock excludes saves, submission, withdrawal and return. A submitted
  -- checkpoint is frozen and must not be checked against the live channel.
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF NOT p_submitted THEN
    PERFORM 1 FROM collaboration.live_state AS l
     WHERE l.document_id = p_document_id AND l.institution_id = scope.institution_id
       AND l.content_hash = p_hash FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  -- Fresh statement snapshot after waiting. Check this revision, never
  -- search older checkpoints for the same body (A -> B -> A).
  IF NOT app.shown_checkpoint_matches(p_document_id, p_revision, p_submitted, p_hash) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION collaboration.guard_shown_comment(text,bigint,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.guard_shown_comment(text,bigint,boolean,text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.guard_shown_comment(text,bigint,boolean,text);
RESET ROLE;
