-- migrate:up
-- The shared request key (20261227380000) on a step of the revision plan (20261223420000). Without it
-- an answer sent again after a lost response is written a second time once the teacher has returned the
-- item in between: the plan then shows an answer the student never gave to that return, and a step is
-- never changed or removed. The same holds for a decision sent again after a further answer. The
-- function wraps the one without the key, which stays as it is for a caller that sends none:
--   the relation and the side that may write this kind, on a repeat too and again after the wait for
--   the key, in the order of the function without the key;
--   the key; a repeat answers the number and the minute of the step it wrote the first time;
--   the action itself, unchanged. A step it refuses rolls the key back with it.
-- The same key with other content is ZD409 from the helper, as an out of order step is.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.add_revision_plan_step_with_key(
  p_document_id text, p_request_key uuid, p_plan_id uuid, p_item_id uuid, p_kind text, p_state text, p_body text
) RETURNS TABLE (step_seq smallint, step_minute timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.revision-plan-steps.post';
  c_side CONSTANT text := CASE p_kind WHEN 'response' THEN 'student' WHEN 'decision' THEN 'teacher' END;
  rel record;
  v_key record;
  v_seq smallint;
  v_at timestamptz;
BEGIN
  SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
  IF c_side IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF rel.role IS DISTINCT FROM c_side THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'plan', p_plan_id, 'item', p_item_id,
                                  'kind', p_kind, 'state', p_state, 'body', p_body));
  IF v_key.replayed THEN
    -- A relation that ended while this waited must not learn from the key.
    SELECT * INTO rel FROM collaboration.consultation_relation(p_document_id);
    IF rel.role IS DISTINCT FROM c_side THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY SELECT s.seq, pg_catalog.date_trunc('minute', s.created_at, 'UTC')
      FROM collaboration.revision_plan_step s
     WHERE s.id = v_key.outcome_id AND s.institution_id = rel.institution_id;
    RETURN;
  END IF;
  SELECT a.step_seq, a.step_minute INTO v_seq, v_at
    FROM collaboration.add_revision_plan_step(p_document_id, p_plan_id, p_item_id, p_kind, p_state, p_body) a;
  PERFORM institution.record_request_key(c_action, p_request_key,
    (SELECT s.id FROM collaboration.revision_plan_step s WHERE s.item_id = p_item_id AND s.seq = v_seq));
  RETURN QUERY SELECT v_seq, v_at;
END
$$;

REVOKE ALL ON FUNCTION collaboration.add_revision_plan_step_with_key(text, uuid, uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.add_revision_plan_step_with_key(text, uuid, uuid, uuid, text, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION collaboration.add_revision_plan_step_with_key(text, uuid, uuid, uuid, text, text, text);
