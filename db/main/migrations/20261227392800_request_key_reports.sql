-- migrate:up
-- The shared request key (20261227380000) on the two routes that send a problem report and on the
-- request for a faculty's formatting rules, where a request sent twice leaves two entries and counts
-- twice towards the caller's limit.
-- Each function wraps the one without the key, which stays as it is for a caller that sends none:
--   the caller's right to the action, on a repeat too and again after the wait for the key;
--   the key; a repeat answers from what is stored, before any limit is counted;
--   the action itself, unchanged; the id of what it wrote, recorded with the key.
-- The two report routes keep separate keys, so each has its own function and the application names no
-- action. The same key with other content is ZD409 from the helper. None of the functions raises ZD409
-- itself, so the application can answer it as each route's contract allows.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, identity TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The course a course report may name, as submit_course_problem_report reads it.
CREATE FUNCTION identity.require_problem_report_course(p_course_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT (EXISTS (SELECT 1 FROM institution.course_member m
                   WHERE m.course_id = p_course_id AND m.institution_id = v_institution
                     AND m.user_id = v_user AND m.member_to IS NULL)
          OR (EXISTS (SELECT 1 FROM institution.course c
                       WHERE c.id = p_course_id AND c.institution_id = v_institution)
              AND institution.is_course_team_member(v_user, p_course_id))) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
END
$$;

-- What both routes do; p_course_id NULL is a report without a course. The key remembers the id of the
-- report, and the answer is its reference.
CREATE FUNCTION identity.take_problem_report(
  p_action text, p_request_key uuid, p_course_id uuid, p_category text, p_description text, p_route text,
  p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_key record;
  v_id uuid;
  v_reference text;
BEGIN
  SELECT r.user_id INTO v_user FROM institution.require_actor() r;
  IF p_course_id IS NOT NULL THEN
    PERFORM identity.require_problem_report_course(p_course_id);
  END IF;
  SELECT * INTO v_key FROM institution.take_request_key(p_action, p_request_key,
    pg_catalog.jsonb_build_object('course', p_course_id, 'category', p_category,
      'description', p_description, 'route', p_route, 'version', p_app_version,
      'family', p_browser_family, 'major', p_browser_major, 'sync', p_sync_state));
  IF v_key.replayed THEN
    IF p_course_id IS NOT NULL THEN
      PERFORM identity.require_problem_report_course(p_course_id);
    END IF;
    SELECT r.reference INTO v_reference FROM identity.problem_report r
     WHERE r.id = v_key.outcome_id AND r.user_id = v_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN v_reference;
  END IF;
  IF p_course_id IS NULL THEN
    v_reference := identity.submit_problem_report(p_category, p_description, p_route, p_app_version,
      p_browser_family, p_browser_major, p_sync_state);
  ELSE
    v_reference := identity.submit_course_problem_report(p_course_id, p_description, p_route,
      p_app_version, p_browser_family, p_browser_major, p_sync_state);
  END IF;
  SELECT r.id INTO STRICT v_id FROM identity.problem_report r
   WHERE r.reference = v_reference AND r.user_id = v_user;
  PERFORM institution.record_request_key(p_action, p_request_key, v_id);
  RETURN v_reference;
END
$$;

CREATE FUNCTION identity.submit_support_problem_report_with_key(
  p_request_key uuid, p_category text, p_description text, p_route text,
  p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN identity.take_problem_report('support.problem-report.post', p_request_key, NULL,
    p_category, p_description, p_route, p_app_version,
    p_browser_family, p_browser_major, p_sync_state);
END
$$;

CREATE FUNCTION identity.submit_problem_report_with_key(
  p_request_key uuid, p_course_id uuid, p_category text, p_description text, p_route text,
  p_app_version text, p_browser_family text, p_browser_major integer, p_sync_state text
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN identity.take_problem_report('support.problem-reports.post', p_request_key, p_course_id,
    p_category, p_description, p_route, p_app_version,
    p_browser_family, p_browser_major, p_sync_state);
END
$$;

-- The request is stored without its sender (20261223340000). The key belongs to the sender, and a
-- digest of a name from a short public list can be guessed, so the names are not part of the content:
-- the key with other names answers as the first time and stores nothing.
CREATE FUNCTION institution.submit_lekta_faculty_request_with_key(
  p_request_key uuid, p_faculty_name text, p_study_name text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'lekta.faculty-requests.post';
  v_key record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_key FROM institution.take_request_key(c_action, p_request_key, '{}'::jsonb);
  IF v_key.replayed THEN
    RETURN;
  END IF;
  PERFORM institution.submit_lekta_faculty_request(p_faculty_name, p_study_name);
  PERFORM institution.record_request_key(c_action, p_request_key, NULL);
END
$$;

REVOKE ALL ON FUNCTION identity.require_problem_report_course(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.take_problem_report(text, uuid, uuid, text, text, text, text, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.submit_support_problem_report_with_key(uuid, text, text, text, text, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.submit_problem_report_with_key(uuid, uuid, text, text, text, text, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.submit_lekta_faculty_request_with_key(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.submit_support_problem_report_with_key(uuid, text, text, text, text, text, integer, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION identity.submit_problem_report_with_key(uuid, uuid, text, text, text, text, text, integer, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.submit_lekta_faculty_request_with_key(uuid, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, identity FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.submit_lekta_faculty_request_with_key(uuid, text, text);
DROP FUNCTION identity.submit_problem_report_with_key(uuid, uuid, text, text, text, text, text, integer, text);
DROP FUNCTION identity.submit_support_problem_report_with_key(uuid, text, text, text, text, text, integer, text);
DROP FUNCTION identity.take_problem_report(text, uuid, uuid, text, text, text, text, text, integer, text);
DROP FUNCTION identity.require_problem_report_course(uuid);
RESET ROLE;
