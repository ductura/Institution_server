-- migrate:up
-- KONZ-CITANJE-SRV: who may read which part of the action record of the logs
-- database (public.action_record, logs 20261118040000), from the caller's own
-- relations only (Constitution C-23): the logs database knows no account,
-- institution, course or work, so the server first asks this database for
-- the scope of the caller and then passes it to public.scoped_action_records
-- (logs 20261118110000), which decides there what each view shows.
--
-- app.action_log_scope(p_view, p_course_id): one row, or an error. ZD401
-- without a session before anything; ZD422 for an unknown view.
--   institution  a confirmed administrator of the own institution (ZD403
--                otherwise): the institution, every account of it.
--   operator     an operator of the own institution (identity.platform_operator,
--                not revoked; ZD403 otherwise): the same scope as institution.
--   course       a teacher of that course of the own institution
--                (institution.actor_course_role = 'teacher'); a course of
--                another institution, one the caller does not teach and no
--                course at all are the same ZD404. Subjects: the course, its
--                assignments and the works of them (evidence.document ids).
--   own          any account: itself, the ids of its sessions and of its works.
-- No institution, course or account is ever taken from the caller beyond the
-- one course it names, and that one only through its own relation.
--
-- app.action_log_actor_names(p_ids): the given and family name of those of
-- the accounts that are staff of the caller's own institution (a role of the
-- institution, confirmed or not, revoked or not, or an operator row), never
-- of a student only; at most 1000 ids (ZD422), ZD401 without a session.
--
-- collaboration.action_log_documents(...): the evidence role's helper: the
-- ids of the documents of one principal, or of the given assignments, in one
-- institution, only those shaped as a lowercase UUID (gen_random_uuid()::text,
-- the subject id the action record takes). Executed only by ductus_identity.

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION collaboration.action_log_documents(
  p_institution_id uuid, p_principal_id uuid, p_assignment_ids uuid[])
RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id FROM evidence.document d
    JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id
     AND p.principal_id = d.principal_id
   WHERE d.institution_id = p_institution_id
     AND (p_principal_id IS NOT NULL OR p_assignment_ids IS NOT NULL)
     AND (p_principal_id IS NULL OR d.principal_id = p_principal_id)
     AND (p_assignment_ids IS NULL OR p.assignment_id = ANY (p_assignment_ids))
     AND d.id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   ORDER BY d.id
$$;
REVOKE ALL ON FUNCTION collaboration.action_log_documents(uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.action_log_documents(uuid, uuid, uuid[]) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.action_log_scope(p_view text, p_course_id uuid)
RETURNS TABLE (viewer_id uuid, viewer_role text, institution_id uuid, accounts uuid[], subjects text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_view IS NULL OR p_view NOT IN ('institution', 'operator', 'course', 'own') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_view = 'institution' AND NOT institution.actor_has_role('admin')
     OR p_view = 'operator' AND NOT EXISTS (
       SELECT 1 FROM identity.platform_operator o
        WHERE o.user_id = v_user AND o.institution_id = v_institution
          AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_view IN ('institution', 'operator') THEN
    RETURN QUERY SELECT v_user,
      CASE p_view WHEN 'institution' THEN 'institution_admin' ELSE 'operator' END,
      v_institution,
      ARRAY(SELECT u.id FROM identity.user_account u WHERE u.institution_id = v_institution ORDER BY u.id),
      ARRAY[v_institution::text];
    RETURN;
  END IF;
  IF p_view = 'course' THEN
    IF p_course_id IS NULL OR institution.actor_course_role(p_course_id) IS DISTINCT FROM 'teacher'
       OR NOT EXISTS (SELECT 1 FROM institution.course c
                       WHERE c.id = p_course_id AND c.institution_id = v_institution) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    RETURN QUERY SELECT v_user, 'teacher'::text, v_institution, ARRAY[]::uuid[],
      ARRAY[p_course_id::text]
      || ARRAY(SELECT s.id::text FROM institution.assignment s
                WHERE s.course_id = p_course_id AND s.institution_id = v_institution ORDER BY s.id)
      || ARRAY(
        SELECT x FROM collaboration.action_log_documents(v_institution, NULL,
          ARRAY(SELECT s.id FROM institution.assignment s
                 WHERE s.course_id = p_course_id AND s.institution_id = v_institution)) x);
    RETURN;
  END IF;
  RETURN QUERY SELECT v_user, 'own'::text, v_institution, ARRAY[v_user],
    ARRAY(SELECT s.id::text FROM identity.session s
           WHERE s.user_id = v_user AND s.institution_id = v_institution ORDER BY s.id)
    || ARRAY(SELECT x FROM collaboration.action_log_documents(v_institution, v_user, NULL) x);
END
$$;
REVOKE ALL ON FUNCTION app.action_log_scope(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.action_log_scope(text, uuid) TO ductus_app;

CREATE FUNCTION app.action_log_actor_names(p_ids uuid[])
RETURNS TABLE (user_id uuid, given_name text, family_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR v_institution IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) > 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
  SELECT n.user_id, n.given_name, n.family_name
    FROM identity.person_name n
   WHERE n.user_id = ANY (p_ids) AND n.institution_id = v_institution
     AND (EXISTS (SELECT 1 FROM institution.institution_role r
                   WHERE r.user_id = n.user_id AND r.institution_id = v_institution)
          OR EXISTS (SELECT 1 FROM identity.platform_operator o
                      WHERE o.user_id = n.user_id AND o.institution_id = v_institution))
   ORDER BY n.user_id;
END
$$;
REVOKE ALL ON FUNCTION app.action_log_actor_names(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.action_log_actor_names(uuid[]) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.action_log_actor_names(uuid[]);
DROP FUNCTION app.action_log_scope(text, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
DROP FUNCTION collaboration.action_log_documents(uuid, uuid, uuid[]);
RESET ROLE;
