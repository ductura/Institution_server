-- migrate:up
-- The shared request key (20261227290000) on two actions of the mentoring studio, where a request sent
-- twice leaves two entries: a new agreement on a work and a new guide for a group.
-- Each function wraps the one without the key, which stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper; both routes declare 409.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The right to agree on a work, as create_work_agreement reads it.
CREATE FUNCTION collaboration.require_work_agreement_author(p_document_id text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- The agreement may have been revised since; a repeat answers with the revision it has now, so the
-- caller's next revision does not start from an old one.
CREATE FUNCTION collaboration.create_work_agreement_with_key(
  p_document_id text, p_request_key uuid, p_body text, p_anchor_before jsonb, p_anchor_after jsonb
) RETURNS TABLE (id uuid, revision integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'teacher.agreement.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM collaboration.require_work_agreement_author(p_document_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('document', p_document_id, 'body', p_body,
      'before', p_anchor_before, 'after', p_anchor_after));
  IF v_key.replayed THEN
    PERFORM collaboration.require_work_agreement_author(p_document_id);
    v_id := v_key.outcome_id;
  ELSE
    v_id := collaboration.create_work_agreement(p_document_id, p_body, p_anchor_before, p_anchor_after);
    PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  END IF;
  RETURN QUERY SELECT a.id, a.revision FROM collaboration.work_agreement a
    WHERE a.id = v_id AND a.document_id = p_document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- The right to publish a guide, as publish_group_guide reads it.
CREATE FUNCTION collaboration.require_group_guide_author(p_assignment_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF NOT EXISTS (SELECT 1 FROM institution.assignment a
                  WHERE a.id = p_assignment_id AND a.institution_id = v_institution)
     OR institution.actor_assignment_role(p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

CREATE FUNCTION collaboration.publish_group_guide_with_key(
  p_assignment_id uuid, p_request_key uuid, p_title text, p_group_name text, p_intro text, p_steps jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.group-guides.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM collaboration.require_group_guide_author(p_assignment_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('assignment', p_assignment_id, 'title', p_title,
      'group', p_group_name, 'intro', p_intro, 'steps', p_steps));
  IF v_key.replayed THEN
    PERFORM collaboration.require_group_guide_author(p_assignment_id);
    RETURN v_key.outcome_id;
  END IF;
  v_id := collaboration.publish_group_guide(p_assignment_id, p_title, p_group_name, p_intro, p_steps);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION collaboration.require_work_agreement_author(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.require_group_guide_author(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.create_work_agreement_with_key(text, uuid, text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION collaboration.publish_group_guide_with_key(uuid, uuid, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.create_work_agreement_with_key(text, uuid, text, jsonb, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION collaboration.publish_group_guide_with_key(uuid, uuid, text, text, text, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.publish_group_guide_with_key(uuid, uuid, text, text, text, jsonb);
DROP FUNCTION collaboration.create_work_agreement_with_key(text, uuid, text, jsonb, jsonb);
DROP FUNCTION collaboration.require_group_guide_author(uuid);
DROP FUNCTION collaboration.require_work_agreement_author(text);
RESET ROLE;
