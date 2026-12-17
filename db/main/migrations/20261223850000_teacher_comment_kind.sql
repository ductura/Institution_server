-- migrate:up
-- A published teacher comment can carry the same kind as a published draft.
-- Keep the existing revision, text, suggestion and access checks in their RPCs.
-- A failure rolls back the new thread, any linked suggestion and its notification.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.create_typed_comment(
  p_document_id text, p_body text, p_anchor jsonb, p_revision bigint,
  p_kind text, p_suggestion text, p_base_hash text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_thread uuid;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('must', 'sugg', 'q', 'praise')
     OR (p_suggestion IS NULL) <> (p_base_hash IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_suggestion IS NULL THEN
    v_thread := collaboration.create_revision_comment(p_document_id, p_body, p_anchor, p_revision);
  ELSE
    v_thread := collaboration.create_suggestion_comment(
      p_document_id, p_body, p_anchor, p_revision, p_suggestion, p_base_hash);
  END IF;
  -- Only the opening comment of the thread just created; a reply never inherits
  -- its kind. The publication trigger ignores updates to published comments.
  UPDATE collaboration.comment
     SET kind = p_kind
   WHERE thread_id = v_thread AND institution_id = scope.institution_id
     AND position = 1 AND author_role = 'teacher';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN v_thread;
END
$$;
REVOKE ALL ON FUNCTION collaboration.create_typed_comment(text, text, jsonb, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.create_typed_comment(text, text, jsonb, bigint, text, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only. Existing comments retain their kinds in the original column.
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.create_typed_comment(text, text, jsonb, bigint, text, text, text);
RESET ROLE;
