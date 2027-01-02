-- migrate:up
-- R-117: what is kept for a student's objection is not deleted when its period ends. A work with
-- an open objection (collaboration.assessment_objection without an answer) keeps its records
-- until the answer; then its period counts again. The objection names the document, so every
-- member of a group keeps the shared work.
--
--   app.work_has_open_objection        whether the work has an objection without an answer; for the
--                                      two owners only
--   app.access_log_under_objection     the same for the work of one row of the access log, in turn
--                                      with an objection being filed
--   app.erasure_append                 retention_expired: a row of such a work is skipped, the
--                                      answer is NULL and there is no tombstone. erasure_request
--                                      is another basis and stays as it was
--   app.retention_evidence_candidates, app.retention_candidates
--                                      the dry run does not count live state, versions and
--                                      accesses of such a work
--   app.own_retention_works            such a work has no date of deletion, so no warning
--
-- No period is set here (D-30 stays open) and nothing is deleted. The bodies are those in
-- force; only the named condition is added. The grants stay as they are.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.work_has_open_objection(p_document_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- evidence.document(id) is the primary key, so the work names its institution.
  SELECT EXISTS (
    SELECT 1 FROM collaboration.assessment_objection o
     WHERE o.document_id = p_document_id
       AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer n
                        WHERE n.objection_id = o.id AND n.institution_id = o.institution_id))
$$;

CREATE FUNCTION app.access_log_under_objection(p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row record;
BEGIN
  SELECT l.institution_id, l.document_id INTO v_row FROM audit.access_log l WHERE l.id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  -- The lock of collaboration.post_assessment_objection.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'collaboration.assessment_objection:' || v_row.institution_id || ':' || v_row.document_id, 0));
  -- A statement of its own, so that it reads what the lock waited for.
  RETURN app.work_has_open_objection(v_row.document_id);
END
$$;
REVOKE ALL ON FUNCTION app.work_has_open_objection(text), app.access_log_under_objection(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_has_open_objection(text), app.access_log_under_objection(uuid) TO ductus_evidence;

CREATE OR REPLACE FUNCTION app.retention_candidates()
 RETURNS TABLE(class_key text, candidates bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- Only the institution of the session, and only for its administrator.
  IF NOT EXISTS (
       SELECT 1 FROM institution.institution_role r
        WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
          AND r.role = 'admin' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH e AS (
    SELECT * FROM app.retention_evidence_candidates()
  )
  SELECT 'sessions', (
           SELECT pg_catalog.count(*) FROM identity.session s
            WHERE s.institution_id = v_actor.institution_id
              AND LEAST(s.closed_at, s.expires_at, s.last_seen_at + interval '2 hours')
                  < pg_catalog.now() - interval '30 days')
  UNION ALL
  SELECT 'live-state', (
           SELECT pg_catalog.count(*) FROM collaboration.live_state l
            WHERE l.institution_id = v_actor.institution_id
              AND EXISTS (SELECT 1 FROM e WHERE e.assignment_id = l.assignment_id
                                            AND e.principal_id = l.owner_id))
  UNION ALL
  SELECT 'versions', (SELECT coalesce(sum(e.versions), 0)::bigint FROM e)
  UNION ALL
  SELECT 'change-times', NULL::bigint
  UNION ALL
  SELECT 'access-log', (
           SELECT pg_catalog.count(*) FROM audit.access_log a
            WHERE a.institution_id = v_actor.institution_id
              AND NOT app.work_has_open_objection(a.document_id));
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.retention_evidence_candidates()
 RETURNS TABLE(assignment_id uuid, principal_id uuid, versions bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  WITH a AS (SELECT c.institution_id FROM app.current_actor() c)
  SELECT s.assignment_id, s.principal_id,
         (SELECT pg_catalog.count(*) FROM evidence.document_revision r
           WHERE r.document_id = q.document_id AND r.institution_id = s.institution_id
             AND r.revision <> s.revision)
       + (SELECT pg_catalog.count(*) FROM evidence.document_checkpoint c
           WHERE c.document_id = q.document_id AND c.institution_id = s.institution_id
             AND c.revision <> s.revision)
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE s.institution_id = (SELECT a.institution_id FROM a)
     AND NOT app.work_has_open_objection(q.document_id)
$$;

CREATE OR REPLACE FUNCTION app.own_retention_works()
 RETURNS TABLE(assignment_id uuid, document_id text, deletes_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The works of app.student_workspace(). The date runs from the last live submission of the work.
  RETURN QUERY
  SELECT DISTINCT ON (w.assignment_id) w.assignment_id, w.document_id, w.submitted_at + make_interval(days => app.work_retention_days())
    FROM app.my_workspace_works() w
   WHERE w.submitted_at IS NOT NULL AND app.work_retention_days() IS NOT NULL
     AND NOT app.work_has_open_objection(w.document_id)
   ORDER BY w.assignment_id, w.document_id;
END
$$;

CREATE OR REPLACE FUNCTION app.erasure_append(p_data_class text, p_subject_id text, p_reason text, p_job_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_subject record;
  v_id uuid;
BEGIN
  IF p_data_class IS DISTINCT FROM 'access_log'
     OR p_reason IS NULL OR p_reason NOT IN ('retention_expired', 'erasure_request')
     OR p_subject_id IS NULL
     OR p_subject_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.erasure e WHERE e.data_class = p_data_class AND e.subject_id = p_subject_id) THEN
    RAISE EXCEPTION 'already erased' USING ERRCODE = 'ZD409';
  END IF;

  -- Before the row is locked, so that an objection filed meanwhile is seen or waits.
  IF p_reason = 'retention_expired' AND app.access_log_under_objection(p_subject_id::uuid) THEN
    RETURN NULL;
  END IF;

  SELECT h.institution_id, h.content_sha256 INTO v_subject FROM app.access_log_hash(p_subject_id::uuid) h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO evidence.erasure (institution_id, data_class, subject_id, content_sha256, reason, job_id, erased_at)
  VALUES (v_subject.institution_id, p_data_class, p_subject_id, v_subject.content_sha256, p_reason, p_job_id, now())
  RETURNING id INTO v_id;
  IF app.access_log_erase(p_subject_id::uuid) <> 1 THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_id;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.retention_evidence_candidates()
 RETURNS TABLE(assignment_id uuid, principal_id uuid, versions bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  WITH a AS (SELECT c.institution_id FROM app.current_actor() c)
  SELECT s.assignment_id, s.principal_id,
         (SELECT pg_catalog.count(*) FROM evidence.document_revision r
           WHERE r.document_id = q.document_id AND r.institution_id = s.institution_id
             AND r.revision <> s.revision)
       + (SELECT pg_catalog.count(*) FROM evidence.document_checkpoint c
           WHERE c.document_id = q.document_id AND c.institution_id = s.institution_id
             AND c.revision <> s.revision)
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE s.institution_id = (SELECT a.institution_id FROM a)
$$;

CREATE OR REPLACE FUNCTION app.own_retention_works()
 RETURNS TABLE(assignment_id uuid, document_id text, deletes_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- The works of app.student_workspace(). The date runs from the last live submission of the work.
  RETURN QUERY
  SELECT DISTINCT ON (w.assignment_id) w.assignment_id, w.document_id, w.submitted_at + make_interval(days => app.work_retention_days())
    FROM app.my_workspace_works() w
   WHERE w.submitted_at IS NOT NULL AND app.work_retention_days() IS NOT NULL
   ORDER BY w.assignment_id, w.document_id;
END
$$;

CREATE OR REPLACE FUNCTION app.erasure_append(p_data_class text, p_subject_id text, p_reason text, p_job_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_subject record;
  v_id uuid;
BEGIN
  IF p_data_class IS DISTINCT FROM 'access_log'
     OR p_reason IS NULL OR p_reason NOT IN ('retention_expired', 'erasure_request')
     OR p_subject_id IS NULL
     OR p_subject_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.erasure e WHERE e.data_class = p_data_class AND e.subject_id = p_subject_id) THEN
    RAISE EXCEPTION 'already erased' USING ERRCODE = 'ZD409';
  END IF;

  SELECT h.institution_id, h.content_sha256 INTO v_subject FROM app.access_log_hash(p_subject_id::uuid) h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO evidence.erasure (institution_id, data_class, subject_id, content_sha256, reason, job_id, erased_at)
  VALUES (v_subject.institution_id, p_data_class, p_subject_id, v_subject.content_sha256, p_reason, p_job_id, now())
  RETURNING id INTO v_id;
  IF app.access_log_erase(p_subject_id::uuid) <> 1 THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_id;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.retention_candidates()
 RETURNS TABLE(class_key text, candidates bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  -- Only the institution of the session, and only for its administrator.
  IF NOT EXISTS (
       SELECT 1 FROM institution.institution_role r
        WHERE r.institution_id = v_actor.institution_id AND r.user_id = v_actor.user_id
          AND r.role = 'admin' AND institution.role_in_force(r)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
  WITH e AS (
    SELECT * FROM app.retention_evidence_candidates()
  )
  SELECT 'sessions', (
           SELECT pg_catalog.count(*) FROM identity.session s
            WHERE s.institution_id = v_actor.institution_id
              AND LEAST(s.closed_at, s.expires_at, s.last_seen_at + interval '2 hours')
                  < pg_catalog.now() - interval '30 days')
  UNION ALL
  SELECT 'live-state', (
           SELECT pg_catalog.count(*) FROM collaboration.live_state l
            WHERE l.institution_id = v_actor.institution_id
              AND EXISTS (SELECT 1 FROM e WHERE e.assignment_id = l.assignment_id
                                            AND e.principal_id = l.owner_id))
  UNION ALL
  SELECT 'versions', (SELECT coalesce(sum(e.versions), 0)::bigint FROM e)
  UNION ALL
  SELECT 'change-times', NULL::bigint
  UNION ALL
  SELECT 'access-log', (
           SELECT pg_catalog.count(*) FROM audit.access_log a
            WHERE a.institution_id = v_actor.institution_id);
END
$$;

DROP FUNCTION app.access_log_under_objection(uuid);
DROP FUNCTION app.work_has_open_objection(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
