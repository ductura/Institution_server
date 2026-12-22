-- migrate:up
-- The shared request key (20261227380000) on eight records of teachers, administrators and operators,
-- where a request sent twice leaves a second record. Each function wraps the one without the key,
-- which stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit or closed state is looked at;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The same key with other content is ZD409 from the helper. place_legal_hold, open_practice_placement
-- and operator_ops_incident_open never raise ZD409 themselves, so there it only means the key.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.place_legal_hold_with_key(
  p_request_key uuid, p_subject_type text, p_subject_id text, p_case_reference text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'institution.legal-holds.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_legal_hold_admin();
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'subjectType', p_subject_type, 'subject', p_subject_id, 'case', p_case_reference));
  IF v_key.replayed THEN
    -- A role that ended while this waited must not learn from the key.
    PERFORM institution.require_legal_hold_admin();
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.place_legal_hold(p_subject_type, p_subject_id, p_case_reference);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- A form has no id: its key is the institution, the code and the version. The code is in the content of
-- the key, so the outcome carries the version alone, as the digits of a uuid.
CREATE FUNCTION app.publish_thesis_form_with_key(
  p_request_key uuid, p_code text, p_title text, p_work_types text[], p_active boolean
) RETURNS TABLE (code text, version integer, title text, work_types text[], active boolean, published_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'institution.thesis-forms.post';
  v_institution uuid;
  v_key record;
  v_new record;
BEGIN
  SELECT r.institution_id INTO v_institution FROM institution.require_actor() r;
  IF NOT institution.actor_has_role('admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'code', p_code, 'title', p_title, 'active', p_active,
    'workTypes', ARRAY(SELECT t FROM pg_catalog.unnest(p_work_types) t ORDER BY t)));
  IF v_key.replayed THEN
    IF NOT institution.actor_has_role('admin') THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
    RETURN QUERY
      SELECT f.code, f.version, f.title, f.work_types, f.active, f.created_at FROM institution.thesis_form f
       WHERE f.institution_id = v_institution AND f.code = p_code
         AND f.version = pg_catalog.replace(v_key.outcome_id::text, '-', '')::integer;
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new FROM app.publish_thesis_form(p_code, p_title, p_work_types, p_active);
  PERFORM institution.record_request_key(
    c_action, p_request_key, pg_catalog.lpad(v_new.version::text, 32, '0')::uuid);
  RETURN QUERY SELECT v_new.code, v_new.version, v_new.title, v_new.work_types, v_new.active, v_new.published_at;
END
$$;

-- The right to open a practice, as open_practice_placement reads it.
CREATE FUNCTION institution.require_open_mentorship(p_mentorship_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT EXISTS (SELECT 1 FROM institution.mentorship m
                  WHERE m.id = p_mentorship_id AND m.institution_id = v_institution
                    AND m.mentor_id = v_user AND m.ended_at IS NULL)
     OR institution.lock_teacher_role(v_user) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

CREATE FUNCTION app.open_practice_placement_with_key(
  p_mentorship_id uuid, p_request_key uuid, p_organisation_name text, p_starts_on date, p_ends_on date
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'practice.placements.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_open_mentorship(p_mentorship_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'mentorship', p_mentorship_id, 'organisation', p_organisation_name, 'startsOn', p_starts_on,
    'endsOn', p_ends_on));
  IF v_key.replayed THEN
    PERFORM institution.require_open_mentorship(p_mentorship_id);
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.open_practice_placement(p_mentorship_id, p_organisation_name, p_starts_on, p_ends_on);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- The right to write in a practice journal, as add_practice_entry reads it.
CREATE FUNCTION institution.require_practice_student(p_placement_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_part text;
BEGIN
  SELECT c.o_part INTO v_part FROM institution.practice_context(p_placement_id) c;
  IF v_part IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- An entry that was written is still answered after the practice closed.
CREATE FUNCTION app.add_practice_entry_with_key(
  p_placement_id uuid, p_request_key uuid, p_entry_date date, p_hours numeric, p_body text,
  p_corrects_entry_id uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'practice.entries.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.require_practice_student(p_placement_id);
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'placement', p_placement_id, 'date', p_entry_date, 'hours', pg_catalog.trim_scale(p_hours),
    'text', p_body, 'corrects', p_corrects_entry_id));
  IF v_key.replayed THEN
    PERFORM institution.require_practice_student(p_placement_id);
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.add_practice_entry(p_placement_id, p_entry_date, p_hours, p_body, p_corrects_entry_id);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- The outcome is the questionnaire, never the response: a response is kept without a trace of who
-- entered it, and the key names its user.
CREATE FUNCTION app.manual_questionnaire_response_with_key(p_id uuid, p_request_key uuid, p_answers jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'teacher.questionnaire-manual-responses.post';
  v_key record;
BEGIN
  PERFORM institution.questionnaire_context(p_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'questionnaire', p_id, 'answers', p_answers));
  IF v_key.replayed THEN
    PERFORM institution.questionnaire_context(p_id, 'teacher');
    RETURN;
  END IF;
  PERFORM app.manual_questionnaire_response(p_id, p_answers);
  PERFORM institution.record_request_key(c_action, p_request_key, p_id);
END
$$;

CREATE FUNCTION app.add_peer_review_calibration_sample_with_key(
  p_assignment_id uuid, p_request_key uuid, p_title text, p_body text, p_levels jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'peer-review.calibration-sample.post';
  v_key record;
  v_id uuid;
BEGIN
  PERFORM institution.peer_review_context(p_assignment_id, 'teacher');
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'assignment', p_assignment_id, 'title', p_title, 'text', p_body, 'levels', p_levels));
  IF v_key.replayed THEN
    PERFORM institution.peer_review_context(p_assignment_id, 'teacher');
    RETURN v_key.outcome_id;
  END IF;
  v_id := app.add_peer_review_calibration_sample(p_assignment_id, p_title, p_body, p_levels);
  PERFORM institution.record_request_key(c_action, p_request_key, v_id);
  RETURN v_id;
END
$$;

-- An incident as it stands now, for a repeat: it may have moved on since the first request.
CREATE FUNCTION institution.ops_incident_of_key(p_incident_id uuid, p_operator_id uuid)
RETURNS TABLE (
  incident_id uuid, institution_id uuid, alarm_id uuid, state text, public_message text,
  opened_at timestamptz, updated_at timestamptz, resolved_at timestamptz, operator_id uuid, replayed boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT i.id, i.institution_id, i.alarm_id, i.state, i.public_message,
         pg_catalog.date_trunc('milliseconds', i.opened_at),
         pg_catalog.date_trunc('milliseconds', i.updated_at),
         pg_catalog.date_trunc('milliseconds', i.resolved_at), p_operator_id, true
    FROM identity.ops_incident i
   WHERE i.id = p_incident_id;
$$;

CREATE FUNCTION app.operator_ops_incident_open_with_key(
  p_request_key uuid, p_audience uuid, p_alarm_id uuid, p_state text, p_note text, p_public_message text
) RETURNS TABLE (
  incident_id uuid, institution_id uuid, alarm_id uuid, state text, public_message text,
  opened_at timestamptz, updated_at timestamptz, resolved_at timestamptz, operator_id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'ops.incidents.post';
  v_key record;
  v_new record;
BEGIN
  PERFORM identity.infrastructure_operator();
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'audience', p_audience, 'alarm', p_alarm_id, 'state', p_state, 'note', p_note,
    'publicMessage', p_public_message));
  IF v_key.replayed THEN
    RETURN QUERY SELECT * FROM institution.ops_incident_of_key(v_key.outcome_id, identity.infrastructure_operator());
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM app.operator_ops_incident_open(p_audience, p_alarm_id, p_state, p_note, p_public_message);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.incident_id);
  RETURN QUERY SELECT v_new.incident_id, v_new.institution_id, v_new.alarm_id, v_new.state, v_new.public_message,
                      v_new.opened_at, v_new.updated_at, v_new.resolved_at, v_new.operator_id, false;
END
$$;

CREATE FUNCTION app.operator_ops_incident_update_with_key(
  p_incident_id uuid, p_request_key uuid, p_state text, p_note text, p_public_message text
) RETURNS TABLE (
  incident_id uuid, institution_id uuid, alarm_id uuid, state text, public_message text,
  opened_at timestamptz, updated_at timestamptz, resolved_at timestamptz, operator_id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'ops.incident-updates.post';
  v_key record;
  v_new record;
BEGIN
  PERFORM identity.infrastructure_operator();
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, pg_catalog.jsonb_build_object(
    'incident', p_incident_id, 'state', p_state, 'note', p_note, 'publicMessage', p_public_message));
  IF v_key.replayed THEN
    RETURN QUERY SELECT * FROM institution.ops_incident_of_key(v_key.outcome_id, identity.infrastructure_operator());
    RETURN;
  END IF;
  SELECT * INTO STRICT v_new
    FROM app.operator_ops_incident_update(p_incident_id, p_state, p_note, p_public_message);
  PERFORM institution.record_request_key(c_action, p_request_key, v_new.incident_id);
  RETURN QUERY SELECT v_new.incident_id, v_new.institution_id, v_new.alarm_id, v_new.state, v_new.public_message,
                      v_new.opened_at, v_new.updated_at, v_new.resolved_at, v_new.operator_id, false;
END
$$;

REVOKE ALL ON FUNCTION
  app.place_legal_hold_with_key(uuid, text, text, text),
  app.publish_thesis_form_with_key(uuid, text, text, text[], boolean),
  institution.require_open_mentorship(uuid),
  app.open_practice_placement_with_key(uuid, uuid, text, date, date),
  institution.require_practice_student(uuid),
  app.add_practice_entry_with_key(uuid, uuid, date, numeric, text, uuid),
  app.manual_questionnaire_response_with_key(uuid, uuid, jsonb),
  app.add_peer_review_calibration_sample_with_key(uuid, uuid, text, text, jsonb),
  institution.ops_incident_of_key(uuid, uuid),
  app.operator_ops_incident_open_with_key(uuid, uuid, uuid, text, text, text),
  app.operator_ops_incident_update_with_key(uuid, uuid, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.place_legal_hold_with_key(uuid, text, text, text),
  app.publish_thesis_form_with_key(uuid, text, text, text[], boolean),
  app.open_practice_placement_with_key(uuid, uuid, text, date, date),
  app.add_practice_entry_with_key(uuid, uuid, date, numeric, text, uuid),
  app.manual_questionnaire_response_with_key(uuid, uuid, jsonb),
  app.add_peer_review_calibration_sample_with_key(uuid, uuid, text, text, jsonb),
  app.operator_ops_incident_open_with_key(uuid, uuid, uuid, text, text, text),
  app.operator_ops_incident_update_with_key(uuid, uuid, text, text, text)
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, institution FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.operator_ops_incident_update_with_key(uuid, uuid, text, text, text);
DROP FUNCTION app.operator_ops_incident_open_with_key(uuid, uuid, uuid, text, text, text);
DROP FUNCTION institution.ops_incident_of_key(uuid, uuid);
DROP FUNCTION app.add_peer_review_calibration_sample_with_key(uuid, uuid, text, text, jsonb);
DROP FUNCTION app.manual_questionnaire_response_with_key(uuid, uuid, jsonb);
DROP FUNCTION app.add_practice_entry_with_key(uuid, uuid, date, numeric, text, uuid);
DROP FUNCTION institution.require_practice_student(uuid);
DROP FUNCTION app.open_practice_placement_with_key(uuid, uuid, text, date, date);
DROP FUNCTION institution.require_open_mentorship(uuid);
DROP FUNCTION app.publish_thesis_form_with_key(uuid, text, text, text[], boolean);
DROP FUNCTION app.place_legal_hold_with_key(uuid, text, text, text);
RESET ROLE;
