-- migrate:up
-- The shared request key (20261227380000) on the publication of the closing review that names the
-- submission the teacher was shown (20261227350000). The request carries no text: it
-- publishes the draft as it is when it arrives. So a request sent again after a lost response, once
-- the teacher has gone on writing, shows the student a draft nobody asked to publish, and a
-- publication is never changed or removed. The function wraps the one without the key, which stays as
-- it is for a caller that sends none:
--   the relation of the teacher to the work, on a repeat too;
--   the key; a repeat publishes nothing and answers what the teacher reads now, the own draft and the
--   latest publication, from the reading function, which checks the relation again after the wait;
--   the publication itself, unchanged. One it refuses rolls the key back with it.
-- The same key with another submission or another work is ZD409 from the helper.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.publish_work_conclusion_for_submission_with_key(
  p_document_id text, p_request_key uuid, p_expected_submission_id uuid
) RETURNS TABLE (draft_body text, draft_updated_at timestamptz, published_body text, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.work-conclusion-publish-for-submission.post';
  v_key record;
BEGIN
  PERFORM collaboration.work_conclusion_teacher_scope(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'submission', p_expected_submission_id));
  IF v_key.replayed THEN
    RETURN QUERY SELECT * FROM collaboration.teacher_work_conclusion(p_document_id);
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM collaboration.publish_work_conclusion_for_submission(
    p_document_id, p_expected_submission_id);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
END
$$;

REVOKE ALL ON FUNCTION collaboration.publish_work_conclusion_for_submission_with_key(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.publish_work_conclusion_for_submission_with_key(text, uuid, uuid) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION collaboration.publish_work_conclusion_for_submission_with_key(text, uuid, uuid);
