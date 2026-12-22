-- migrate:up
-- The shared request key (20261227290000) on two actions of a course, where a request sent twice
-- leaves two entries: a material of a week and a questionnaire.
-- Each function wraps the one without the key, which stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper. Neither function raises ZD409 itself, so
-- the application can answer it as each route's contract allows.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- p_storage_ref is not part of the content: the server draws it for each request. replayed tells the
-- server that the bytes of the first request are the stored ones, so it stores none again.
CREATE FUNCTION institution.add_course_week_material_with_key(
  p_course_id uuid, p_request_key uuid, p_week_number integer, p_kind text, p_title text,
  p_file_name text, p_media_type text, p_byte_size integer, p_sha256 text, p_storage_ref text,
  p_link_url text
) RETURNS TABLE (id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'teacher.course-week-materials.post';
  v_user uuid;
  v_key record;
  v_id uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  PERFORM institution.course_rules_role(v_user, p_course_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('course', p_course_id, 'week', p_week_number, 'kind', p_kind,
      'title', p_title, 'file', p_file_name, 'type', p_media_type, 'size', p_byte_size,
      'sha256', p_sha256, 'url', p_link_url));
  IF v_key.replayed THEN
    PERFORM institution.course_rules_role(v_user, p_course_id);
    RETURN QUERY SELECT v_key.outcome_id, true;
    RETURN;
  END IF;
  v_id := institution.add_course_week_material(p_course_id, p_week_number, p_kind, p_title,
    p_file_name, p_media_type, p_byte_size, p_sha256, p_storage_ref, p_link_url);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN QUERY SELECT v_id, false;
END
$$;

CREATE FUNCTION app.create_questionnaire_with_key(
  p_course_id uuid, p_request_key uuid, p_title text, p_questions jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.questionnaires.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.questionnaire_course_context(p_course_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key,
    pg_catalog.jsonb_build_object('course', p_course_id, 'title', p_title, 'questions', p_questions));
  IF v_key.replayed THEN
    PERFORM institution.questionnaire_course_context(p_course_id);
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.create_questionnaire(p_course_id, p_title, p_questions);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION institution.add_course_week_material_with_key(uuid, uuid, integer, text, text, text, text, integer, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_questionnaire_with_key(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_course_week_material_with_key(uuid, uuid, integer, text, text, text, text, integer, text, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.create_questionnaire_with_key(uuid, uuid, text, jsonb) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.create_questionnaire_with_key(uuid, uuid, text, jsonb);
DROP FUNCTION institution.add_course_week_material_with_key(uuid, uuid, integer, text, text, text, text, integer, text, text, text);
RESET ROLE;
