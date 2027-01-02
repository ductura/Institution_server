-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.work_reviewed_submission(p_document_id text, p_revision bigint DEFAULT NULL)
RETURNS TABLE (submission_id uuid, revision bigint, artifact_hash text, attempt integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.revision, s.artifact_hash, q.attempt
    FROM app.current_actor() a
    JOIN evidence.submission_request q ON q.institution_id = a.institution_id
    JOIN evidence.submission s ON s.submission_request_id = q.id AND s.institution_id = q.institution_id
     AND s.principal_id = q.principal_id
   WHERE q.document_id = p_document_id AND (p_revision IS NULL OR s.revision = p_revision)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = s.id)
   ORDER BY q.attempt DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.work_reviewed_submission(text,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_reviewed_submission(text,bigint) TO ductus_identity;

CREATE FUNCTION app.work_reviewed_document_text(p_document_id text)
RETURNS TABLE (content_hash text, body text, revision bigint, attempt integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT r.artifact_hash, c.body, r.revision, r.attempt
    FROM app.current_actor() a
    CROSS JOIN app.work_reviewed_submission(p_document_id) r
    LEFT JOIN evidence.document_checkpoint c ON c.document_id = p_document_id
     AND c.institution_id = a.institution_id AND c.revision = r.revision AND c.content_hash = r.artifact_hash
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = r.artifact_hash
$$;
REVOKE ALL ON FUNCTION app.work_reviewed_document_text(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_reviewed_document_text(text) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.work_teacher_review_limit(p_document_id text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN collaboration.actor_role(s.institution_id,s.assignment_id,s.principal_id) = 'teacher'
              THEN coalesce((SELECT r.revision FROM app.work_reviewed_submission(p_document_id) r),0) END
    FROM collaboration.document_scope(p_document_id) s
$$;
REVOKE ALL ON FUNCTION app.work_teacher_review_limit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_teacher_review_limit(text) TO ductus_evidence;

CREATE FUNCTION collaboration.read_teacher_live_state(p_document_id text, p_known_hash text)
RETURNS TABLE (outcome text, content_hash text, body text, revision bigint, attempt integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  shown record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id)
       IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_known_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.* INTO shown FROM app.work_reviewed_document_text(p_document_id) t;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text, NULL::bigint, NULL::integer;
    RETURN;
  END IF;
  IF shown.body IS NULL THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text, NULL::bigint, NULL::integer;
    RETURN;
  END IF;
  PERFORM audit.record_work_opening(scope.institution_id, p_document_id, scope.assignment_id,
                                    scope.principal_id, 'submitted_text');
  RETURN QUERY SELECT 'submitted'::text, shown.content_hash,
    CASE WHEN shown.content_hash = p_known_hash THEN NULL::text ELSE shown.body END,
    shown.revision, shown.attempt;
END
$$;
REVOKE ALL ON FUNCTION collaboration.read_teacher_live_state(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_teacher_live_state(text,text) TO ductus_app;

CREATE OR REPLACE FUNCTION collaboration.read_live_state(p_document_id text, p_known_hash text)
RETURNS TABLE (outcome text, content_hash text, body text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_role text;
  v_current record;
  v_submitted record;
  v_is_submitted boolean;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_known_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_role = 'teacher' THEN
    SELECT t.content_hash, t.body INTO v_submitted FROM app.work_reviewed_document_text(p_document_id) t;
    v_is_submitted := FOUND;
    PERFORM audit.record_work_opening(scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id,
                                      CASE WHEN v_is_submitted THEN 'submitted_text' ELSE 'live_view' END);
    IF NOT v_is_submitted THEN
      RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text;
    ELSIF v_submitted.body IS NULL THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text;
    ELSE
      RETURN QUERY SELECT 'submitted'::text, v_submitted.content_hash,
        CASE WHEN v_submitted.content_hash = p_known_hash THEN NULL::text ELSE v_submitted.body END;
    END IF;
    RETURN;
  END IF;
  SELECT t.content_hash, t.body INTO v_submitted FROM app.submitted_document_text(p_document_id) t;
  v_is_submitted := FOUND;
  IF v_is_submitted THEN
    IF v_submitted.body IS NULL THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text;
    ELSIF v_submitted.content_hash = p_known_hash THEN
      RETURN QUERY SELECT 'submitted'::text, v_submitted.content_hash, NULL::text;
    ELSE
      RETURN QUERY SELECT 'submitted'::text, v_submitted.content_hash, v_submitted.body;
    END IF;
    RETURN;
  END IF;
  SELECT l.content_hash, l.body INTO v_current FROM collaboration.live_state l
  WHERE l.document_id = p_document_id AND l.institution_id = scope.institution_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text;
  ELSIF v_current.content_hash = p_known_hash THEN
    RETURN QUERY SELECT 'unchanged'::text, v_current.content_hash, NULL::text;
  ELSE
    RETURN QUERY SELECT 'state'::text, v_current.content_hash, v_current.body;
  END IF;
END
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.replay_document_checkpoints(p_document_id text, p_content_hashes text[])
RETURNS TABLE(content_hash text, body text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT ON (c.content_hash) c.content_hash, c.body
    FROM app.current_actor() a
    JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
   WHERE c.document_id = p_document_id
     AND c.revision <= coalesce(app.work_teacher_review_limit(p_document_id), c.revision)
     AND c.content_hash = ANY (p_content_hashes)
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
     AND NOT EXISTS (
       SELECT 1
         FROM evidence.submission s
         JOIN evidence.submission_request r ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
        WHERE r.document_id = c.document_id AND r.institution_id = c.institution_id
          AND c.revision > s.revision AND NOT evidence.submission_withdrawn(s.id))
   ORDER BY c.content_hash, c.revision
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_version_rows(p_document_id text, p_before bigint)
RETURNS TABLE(kind text, revision bigint, saved_minute timestamptz, after_deadline boolean,
              restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.revision, s.requested_at, s.after_deadline
      FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
      JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
     WHERE r.document_id = p_document_id
       AND NOT evidence.submission_withdrawn(s.id)
       AND (app.work_teacher_review_limit(p_document_id) IS NULL
            OR s.id = (SELECT t.submission_id FROM app.work_reviewed_submission(p_document_id) t))
  )
  SELECT v.kind, v.revision, v.saved_minute, v.after_deadline, v.restored_from_revision
    FROM (
      SELECT 'submission'::text AS kind, s.revision,
             pg_catalog.date_trunc('minute', s.requested_at, 'UTC') AS saved_minute, s.after_deadline,
             NULL::bigint AS restored_from_revision, 0 AS rank
        FROM submitted s
      UNION ALL
      SELECT 'checkpoint', c.revision, pg_catalog.date_trunc('minute', c.created_at, 'UTC'), NULL,
             x.restored_from_revision, 1
        FROM app.current_actor() a
        JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
        LEFT JOIN evidence.revision_restore x
          ON x.document_id = c.document_id AND x.institution_id = c.institution_id AND x.revision = c.revision
       WHERE c.document_id = p_document_id AND c.revision > 0
         AND c.revision <= coalesce(app.work_teacher_review_limit(p_document_id),c.revision)
         AND NOT EXISTS (SELECT 1 FROM submitted s WHERE c.revision > s.revision)
    ) v
   WHERE p_before IS NULL OR v.revision < p_before
   ORDER BY v.revision DESC, v.rank
   LIMIT 201
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_version_point_rows(p_document_id text, p_revisions bigint[])
RETURNS TABLE(revision bigint, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.revision
      FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
      JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
     WHERE r.document_id = p_document_id
       AND NOT evidence.submission_withdrawn(s.id)
  )
  SELECT p.revision, p.name
    FROM app.current_actor() a
    JOIN evidence.revision_point p ON p.institution_id = a.institution_id
   WHERE p.document_id = p_document_id AND p.revision = ANY (p_revisions)
     AND p.revision <= coalesce(app.work_teacher_review_limit(p_document_id),p.revision)
     AND NOT EXISTS (SELECT 1 FROM submitted s WHERE p.revision > s.revision)
   ORDER BY p.revision DESC
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_export_rows(p_document_id text, p_revision bigint)
RETURNS TABLE(revision bigint, kind text, body text, saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.revision,
         CASE WHEN EXISTS (
           SELECT 1 FROM evidence.submission_request r
             JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
            WHERE r.institution_id = c.institution_id AND r.document_id = c.document_id AND s.revision = c.revision
              AND NOT evidence.submission_withdrawn(s.id)
         ) THEN 'submitted' ELSE 'saved' END,
         c.body, c.created_at
    FROM app.current_actor() a
    JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
   WHERE c.document_id = p_document_id AND c.revision > 0
     AND (p_revision IS NULL OR c.revision = p_revision)
     AND CASE WHEN app.work_teacher_review_limit(p_document_id) IS NOT NULL THEN EXISTS (
       SELECT 1 FROM app.work_reviewed_submission(p_document_id,c.revision) r
        WHERE r.artifact_hash = c.content_hash
     ) ELSE NOT EXISTS (
       SELECT 1 FROM evidence.submission_request r
         JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
        WHERE r.institution_id = c.institution_id AND r.document_id = c.document_id AND c.revision > s.revision
          AND NOT evidence.submission_withdrawn(s.id)
     ) END
   ORDER BY c.revision DESC
   LIMIT 1
$$;
-- Rules and rules-state must follow the same submitted checkpoint a teacher can export.
CREATE OR REPLACE FUNCTION app.submission_rules_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_document_id text, p_revision bigint
) RETURNS TABLE (submission_id uuid, rules_source text, lekta_release text, profile_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH reader AS MATERIALIZED (
    SELECT app.work_teacher_review_limit(p_document_id) IS NOT NULL AS teacher
  ), reviewed AS (
    SELECT allowed.submission_id
      FROM reader
      CROSS JOIN LATERAL app.work_export_rows(p_document_id, p_revision) exported
      CROSS JOIN LATERAL app.work_reviewed_submission(p_document_id, exported.revision) allowed
     WHERE reader.teacher
  )
  SELECT s.id, r.rules_source, r.lekta_release, r.rules_profile_id
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   CROSS JOIN LATERAL (
     SELECT coalesce(r.document_id = p_document_id AND s.revision = p_revision, false) AS asked) v
   CROSS JOIN reader
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND CASE WHEN reader.teacher THEN s.id = (SELECT reviewed.submission_id FROM reviewed)
              ELSE v.asked OR NOT evidence.submission_withdrawn(s.id) END
   ORDER BY v.asked DESC, s.requested_at DESC, s.id DESC
   LIMIT 1
$$;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.read_process_summary_source(p_document_id text)
 RETURNS TABLE(outcome text, institution_id uuid, evidence_package_id text, segment_hashes text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' AND app.work_teacher_review_limit(p_document_id) = 0 THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'process_summary');
  END IF;

  FOR v_record IN
    SELECT r.evidence_package_id, r.head_segment_hash, r.segment_hashes
      FROM app.process_summary_record(p_document_id) r
  LOOP
    v_packages := v_packages + 1;
    IF v_packages > 1 THEN
      EXIT;
    END IF;
    evidence_package_id := v_record.evidence_package_id;
    v_head := v_record.head_segment_hash;
    segment_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1
     OR v_head IS DISTINCT FROM segment_hashes[pg_catalog.cardinality(segment_hashes)] THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_scope.institution_id::uuid, evidence_package_id, segment_hashes;
END
$function$;

CREATE OR REPLACE FUNCTION app.read_replay_source(p_document_id text)
RETURNS TABLE (outcome text, institution_id uuid, evidence_package_id text, segment_hashes text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' AND app.work_teacher_review_limit(p_document_id) = 0 THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;

  FOR v_record IN
    SELECT r.evidence_package_id, r.head_segment_hash, r.segment_hashes
      FROM app.process_summary_record(p_document_id) r
  LOOP
    v_packages := v_packages + 1;
    IF v_packages > 1 THEN
      EXIT;
    END IF;
    evidence_package_id := v_record.evidence_package_id;
    v_head := v_record.head_segment_hash;
    segment_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1
     OR v_head IS DISTINCT FROM segment_hashes[pg_catalog.cardinality(segment_hashes)] THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_scope.institution_id::uuid, evidence_package_id, segment_hashes;
END
$$;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.read_replay_checkpoints(p_document_id text, p_content_hashes text[])
RETURNS TABLE (content_hash text, body text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
BEGIN
  PERFORM institution.require_actor();
  IF p_content_hashes IS NULL OR pg_catalog.cardinality(p_content_hashes) NOT BETWEEN 1 AND 512
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_content_hashes) AS h (hash)
                 WHERE h.hash IS NULL OR h.hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' AND app.work_teacher_review_limit(p_document_id) = 0 THEN RETURN; END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY SELECT c.content_hash, c.body FROM app.replay_document_checkpoints(p_document_id, p_content_hashes) c;
END
$$;
SET LOCAL ROLE ductus_evidence;
DO $patch$
DECLARE
  pair text[];
  target constant regprocedure := 'app.process_summary_record(text)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$      SELECT s.revision
        FROM evidence.submission s$old$, $new$      SELECT coalesce(app.work_teacher_review_limit(p_document_id), (SELECT s.revision
        FROM evidence.submission s$new$],
    ARRAY[$old$         AND NOT evidence.submission_withdrawn(s.id)
    ) sub$old$, $new$         AND NOT evidence.submission_withdrawn(s.id))) AS revision
    ) sub$new$],
    ARRAY[$old$AND (sub.revision IS NULL OR cut.sequence_from IS NULL OR s.sequence_from <= cut.sequence_from)$old$, $new$AND (sub.revision IS NULL OR (cut.sequence_from IS NOT NULL AND s.sequence_from <= cut.sequence_from)
                   OR (cut.sequence_from IS NULL AND app.work_teacher_review_limit(p_document_id) IS NULL))$new$],
    ARRAY[$old$   WHERE p.document_id = p_document_id
$old$, $new$   WHERE p.document_id = p_document_id
     AND app.work_teacher_review_limit(p_document_id) IS DISTINCT FROM 0
$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,pair[1])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %',target;
    END IF;
    definition := pg_catalog.replace(definition,pair[1],pair[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;
DO $patch$
DECLARE
  pair text[];
  target constant regprocedure := 'app.fast_path_works(uuid)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$    v_revision := (v_entry ->> 'revision')::bigint;$old$, $new$    SELECT t.revision, t.body INTO v_revision, body FROM app.work_reviewed_document_text(v_document_id) t;
    IF NOT FOUND THEN
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF body IS NULL THEN
      RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
    END IF;
    IF v_revision IS DISTINCT FROM (v_entry ->> 'revision')::bigint
       OR NOT coalesce((v_entry ->> 'submitted')::boolean,false) THEN
      document_id := v_document_id;
      revision := v_revision;
      submitted := true;
      PERFORM app.record_fast_path_opening(v_document_id);
      RETURN NEXT;
      CONTINUE;
    END IF;$new$],
    ARRAY[$old$        SELECT coalesce(b.revision, d.current_revision), b.revision IS NOT NULL INTO v_revision, v_submitted$old$, $new$        SELECT coalesce(app.work_teacher_review_limit(v_doc.id), 0), app.work_teacher_review_limit(v_doc.id) > 0 INTO v_revision, v_submitted$new$],
    ARRAY[$old$    SELECT c.body INTO body FROM evidence.document_checkpoint c
     WHERE c.document_id = v_document_id AND c.institution_id = v_actor.institution_id
       AND c.revision = v_revision;$old$, $new$    SELECT t.body INTO body FROM app.work_reviewed_document_text(v_document_id) t WHERE t.revision = v_revision AND t.body IS NOT NULL;$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,pair[1])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %',target;
    END IF;
    definition := pg_catalog.replace(definition,pair[1],pair[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION collaboration.comment_revision_visible(p_document_id text, p_institution_id uuid, p_revision bigint, p_role text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(p_revision >= 1, false)
     AND p_role IN ('teacher', 'student')
     AND EXISTS (
       SELECT 1 FROM evidence.document_revision r
        WHERE r.document_id = p_document_id AND r.institution_id = p_institution_id AND r.revision = p_revision)
     AND (p_role = 'student' OR EXISTS (
       SELECT 1 FROM app.work_reviewed_submission(p_document_id) s WHERE s.revision = p_revision))
$$;

CREATE OR REPLACE FUNCTION app.shown_checkpoint_matches(p_document_id text, p_revision bigint, p_submitted boolean, p_hash text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.document d ON d.id = p_document_id AND d.institution_id = a.institution_id
      JOIN evidence.document_checkpoint c
        ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = p_revision
     WHERE c.content_hash = p_hash AND c.revision > 0
       AND CASE WHEN p_submitted THEN EXISTS (
         SELECT 1 FROM app.work_reviewed_submission(p_document_id) s
          WHERE s.revision = c.revision AND s.artifact_hash = p_hash
       ) ELSE app.work_teacher_review_limit(p_document_id) IS NULL
              AND d.current_revision = c.revision AND d.current_content_hash = p_hash
              AND NOT app.document_submitted(p_document_id) END
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = p_hash
  )
$$;

SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.guard_shown_comment(
  p_document_id text, p_revision bigint, p_submitted boolean, p_hash text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  shown_id uuid;
  was_submitted boolean;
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

  -- A named share has its own recipient-bound comment path. The general
  -- teacher route may confirm only a recorded submission, never live state.
  IF NOT p_submitted THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- Keep the exact attempt and its return state across the lock. A return
  -- already visible when this request began still permits review of P1.
  SELECT r.submission_id, app.document_submitted(p_document_id)
    INTO shown_id, was_submitted FROM app.work_reviewed_submission(p_document_id) r;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF shown_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.work_reviewed_submission(p_document_id) r
     WHERE r.submission_id = shown_id AND app.document_submitted(p_document_id) = was_submitted) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  -- Fresh statement snapshot after waiting. Check this revision, never
  -- search older checkpoints for the same body (A -> B -> A).
  IF NOT app.shown_checkpoint_matches(p_document_id, p_revision, p_submitted, p_hash) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN true;
END
$$;

SET LOCAL ROLE ductus_migrator;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;

SET LOCAL ROLE ductus_migrator;
GRANT USAGE, CREATE ON SCHEMA collaboration TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION collaboration.comment_revision_visible(p_document_id text, p_institution_id uuid, p_revision bigint, p_role text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(p_revision >= 1, false)
     AND p_role IN ('teacher', 'student')
     AND EXISTS (
       SELECT 1 FROM evidence.document_revision r
        WHERE r.document_id = p_document_id AND r.institution_id = p_institution_id AND r.revision = p_revision)
     AND (p_role = 'student' OR p_revision <= coalesce(
       (SELECT max(s.revision) FROM evidence.submission_request q
          JOIN evidence.submission s ON s.submission_request_id = q.id AND s.institution_id = q.institution_id
         WHERE q.document_id = p_document_id AND q.institution_id = p_institution_id
           AND NOT evidence.submission_withdrawn(s.id)),
       (SELECT d.current_revision FROM evidence.document d
         WHERE d.id = p_document_id AND d.institution_id = p_institution_id)))
$$;

CREATE OR REPLACE FUNCTION app.shown_checkpoint_matches(p_document_id text, p_revision bigint, p_submitted boolean, p_hash text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM app.current_actor() a
      JOIN evidence.document d ON d.id = p_document_id AND d.institution_id = a.institution_id
      JOIN evidence.document_checkpoint c
        ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = p_revision
     WHERE c.content_hash = p_hash AND c.revision > 0
       AND CASE WHEN p_submitted THEN EXISTS (
         SELECT 1 FROM evidence.submission_request r
         JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
         WHERE r.document_id = d.id AND r.institution_id = d.institution_id
           AND s.revision = c.revision AND s.artifact_hash = p_hash AND NOT evidence.submission_withdrawn(s.id)
       ) ELSE d.current_revision = c.revision AND d.current_content_hash = p_hash
              AND NOT app.document_submitted(p_document_id) END
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = p_hash
  )
$$;

SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.guard_shown_comment(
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

SET LOCAL ROLE ductus_migrator;
REVOKE USAGE, CREATE ON SCHEMA collaboration FROM ductus_evidence;
SET LOCAL ROLE ductus_evidence;
DO $patch$
DECLARE
  pair text[];
  target constant regprocedure := 'app.fast_path_works(uuid)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$    SELECT t.body INTO body FROM app.work_reviewed_document_text(v_document_id) t WHERE t.revision = v_revision AND t.body IS NOT NULL;$old$, $new$    SELECT c.body INTO body FROM evidence.document_checkpoint c
     WHERE c.document_id = v_document_id AND c.institution_id = v_actor.institution_id
       AND c.revision = v_revision;$new$],
    ARRAY[$old$        SELECT coalesce(app.work_teacher_review_limit(v_doc.id), 0), app.work_teacher_review_limit(v_doc.id) > 0 INTO v_revision, v_submitted$old$, $new$        SELECT coalesce(b.revision, d.current_revision), b.revision IS NOT NULL INTO v_revision, v_submitted$new$],
    ARRAY[$old$    SELECT t.revision, t.body INTO v_revision, body FROM app.work_reviewed_document_text(v_document_id) t;
    IF NOT FOUND THEN
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF body IS NULL THEN
      RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
    END IF;
    IF v_revision IS DISTINCT FROM (v_entry ->> 'revision')::bigint
       OR NOT coalesce((v_entry ->> 'submitted')::boolean,false) THEN
      document_id := v_document_id;
      revision := v_revision;
      submitted := true;
      PERFORM app.record_fast_path_opening(v_document_id);
      RETURN NEXT;
      CONTINUE;
    END IF;$old$, $new$    v_revision := (v_entry ->> 'revision')::bigint;$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,pair[1])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %',target;
    END IF;
    definition := pg_catalog.replace(definition,pair[1],pair[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;
DO $patch$
DECLARE
  pair text[];
  target constant regprocedure := 'app.process_summary_record(text)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$   WHERE p.document_id = p_document_id
     AND app.work_teacher_review_limit(p_document_id) IS DISTINCT FROM 0
$old$, $new$   WHERE p.document_id = p_document_id
$new$],
    ARRAY[$old$AND (sub.revision IS NULL OR (cut.sequence_from IS NOT NULL AND s.sequence_from <= cut.sequence_from)
                   OR (cut.sequence_from IS NULL AND app.work_teacher_review_limit(p_document_id) IS NULL))$old$, $new$AND (sub.revision IS NULL OR cut.sequence_from IS NULL OR s.sequence_from <= cut.sequence_from)$new$],
    ARRAY[$old$         AND NOT evidence.submission_withdrawn(s.id))) AS revision
    ) sub$old$, $new$         AND NOT evidence.submission_withdrawn(s.id)
    ) sub$new$],
    ARRAY[$old$      SELECT coalesce(app.work_teacher_review_limit(p_document_id), (SELECT s.revision
        FROM evidence.submission s$old$, $new$      SELECT s.revision
        FROM evidence.submission s$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,pair[1])) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %',target;
    END IF;
    definition := pg_catalog.replace(definition,pair[1],pair[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.read_replay_checkpoints(p_document_id text, p_content_hashes text[])
RETURNS TABLE (content_hash text, body text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
BEGIN
  PERFORM institution.require_actor();
  IF p_content_hashes IS NULL OR pg_catalog.cardinality(p_content_hashes) NOT BETWEEN 1 AND 512
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_content_hashes) AS h (hash)
                 WHERE h.hash IS NULL OR h.hash !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;
  RETURN QUERY SELECT c.content_hash, c.body FROM app.replay_document_checkpoints(p_document_id, p_content_hashes) c;
END
$$;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION app.read_process_summary_source(p_document_id text)
 RETURNS TABLE(outcome text, institution_id uuid, evidence_package_id text, segment_hashes text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'process_summary');
  END IF;

  FOR v_record IN
    SELECT r.evidence_package_id, r.head_segment_hash, r.segment_hashes
      FROM app.process_summary_record(p_document_id) r
  LOOP
    v_packages := v_packages + 1;
    IF v_packages > 1 THEN
      EXIT;
    END IF;
    evidence_package_id := v_record.evidence_package_id;
    v_head := v_record.head_segment_hash;
    segment_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1
     OR v_head IS DISTINCT FROM segment_hashes[pg_catalog.cardinality(segment_hashes)] THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_scope.institution_id::uuid, evidence_package_id, segment_hashes;
END
$function$;

CREATE OR REPLACE FUNCTION app.read_replay_source(p_document_id text)
RETURNS TABLE (outcome text, institution_id uuid, evidence_package_id text, segment_hashes text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_role text;
  v_record record;
  v_head text;
  v_packages integer := 0;
BEGIN
  -- The session first, before the input: no session is ZD401 whatever is asked.
  PERFORM institution.require_actor();
  IF p_document_id IS NULL OR length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]' OR p_document_id <> pg_catalog.btrim(p_document_id) THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id);
  IF v_scope.institution_id IS NULL OR v_role IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(v_scope.institution_id, p_document_id, v_scope.assignment_id,
                                      v_scope.principal_id, 'replay');
  END IF;

  FOR v_record IN
    SELECT r.evidence_package_id, r.head_segment_hash, r.segment_hashes
      FROM app.process_summary_record(p_document_id) r
  LOOP
    v_packages := v_packages + 1;
    IF v_packages > 1 THEN
      EXIT;
    END IF;
    evidence_package_id := v_record.evidence_package_id;
    v_head := v_record.head_segment_hash;
    segment_hashes := v_record.segment_hashes;
  END LOOP;
  IF v_packages <> 1
     OR v_head IS DISTINCT FROM segment_hashes[pg_catalog.cardinality(segment_hashes)] THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT 'found'::text, v_scope.institution_id::uuid, evidence_package_id, segment_hashes;
END
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_export_rows(p_document_id text, p_revision bigint)
RETURNS TABLE(revision bigint, kind text, body text, saved_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.revision,
         CASE WHEN EXISTS (
           SELECT 1 FROM evidence.submission_request r
             JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
            WHERE r.institution_id = c.institution_id AND r.document_id = c.document_id AND s.revision = c.revision
              AND NOT evidence.submission_withdrawn(s.id)
         ) THEN 'submitted' ELSE 'saved' END,
         c.body, c.created_at
    FROM app.current_actor() a
    JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
   WHERE c.document_id = p_document_id AND c.revision > 0
     AND (p_revision IS NULL OR c.revision = p_revision)
     AND NOT EXISTS (
       SELECT 1 FROM evidence.submission_request r
         JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
        WHERE r.institution_id = c.institution_id AND r.document_id = c.document_id AND c.revision > s.revision
          AND NOT evidence.submission_withdrawn(s.id)
     )
   ORDER BY c.revision DESC
   LIMIT 1
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_version_point_rows(p_document_id text, p_revisions bigint[])
RETURNS TABLE(revision bigint, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.revision
      FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
      JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
     WHERE r.document_id = p_document_id
       AND NOT evidence.submission_withdrawn(s.id)
  )
  SELECT p.revision, p.name
    FROM app.current_actor() a
    JOIN evidence.revision_point p ON p.institution_id = a.institution_id
   WHERE p.document_id = p_document_id AND p.revision = ANY (p_revisions)
     AND NOT EXISTS (SELECT 1 FROM submitted s WHERE p.revision > s.revision)
   ORDER BY p.revision DESC
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.work_version_rows(p_document_id text, p_before bigint)
RETURNS TABLE(kind text, revision bigint, saved_minute timestamptz, after_deadline boolean,
              restored_from_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.revision, s.requested_at, s.after_deadline
      FROM app.current_actor() a
      JOIN evidence.submission_request r ON r.institution_id = a.institution_id
      JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
     WHERE r.document_id = p_document_id
       AND NOT evidence.submission_withdrawn(s.id)
  )
  SELECT v.kind, v.revision, v.saved_minute, v.after_deadline, v.restored_from_revision
    FROM (
      SELECT 'submission'::text AS kind, s.revision,
             pg_catalog.date_trunc('minute', s.requested_at, 'UTC') AS saved_minute, s.after_deadline,
             NULL::bigint AS restored_from_revision, 0 AS rank
        FROM submitted s
      UNION ALL
      SELECT 'checkpoint', c.revision, pg_catalog.date_trunc('minute', c.created_at, 'UTC'), NULL,
             x.restored_from_revision, 1
        FROM app.current_actor() a
        JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
        LEFT JOIN evidence.revision_restore x
          ON x.document_id = c.document_id AND x.institution_id = c.institution_id AND x.revision = c.revision
       WHERE c.document_id = p_document_id AND c.revision > 0
         AND NOT EXISTS (SELECT 1 FROM submitted s WHERE c.revision > s.revision)
    ) v
   WHERE p_before IS NULL OR v.revision < p_before
   ORDER BY v.revision DESC, v.rank
   LIMIT 201
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.replay_document_checkpoints(p_document_id text, p_content_hashes text[])
RETURNS TABLE(content_hash text, body text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT DISTINCT ON (c.content_hash) c.content_hash, c.body
    FROM app.current_actor() a
    JOIN evidence.document_checkpoint c ON c.institution_id = a.institution_id
   WHERE c.document_id = p_document_id
     AND c.content_hash = ANY (p_content_hashes)
     AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex') = c.content_hash
     AND NOT EXISTS (
       SELECT 1
         FROM evidence.submission s
         JOIN evidence.submission_request r ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
        WHERE r.document_id = c.document_id AND r.institution_id = c.institution_id
          AND c.revision > s.revision AND NOT evidence.submission_withdrawn(s.id))
   ORDER BY c.content_hash, c.revision
$$;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.read_live_state(p_document_id text, p_known_hash text)
RETURNS TABLE (outcome text, content_hash text, body text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_role text;
  v_current record;
  v_submitted record;
  v_is_submitted boolean;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  v_role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_known_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.content_hash, t.body INTO v_submitted FROM app.submitted_document_text(p_document_id) t;
  v_is_submitted := FOUND;
  IF v_role = 'teacher' THEN
    PERFORM audit.record_work_opening(scope.institution_id, p_document_id, scope.assignment_id, scope.principal_id,
                                      CASE WHEN v_is_submitted THEN 'submitted_text' ELSE 'live_view' END);
  END IF;
  IF v_is_submitted THEN
    IF v_submitted.body IS NULL THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::text, NULL::text;
    ELSIF v_submitted.content_hash = p_known_hash THEN
      RETURN QUERY SELECT 'submitted'::text, v_submitted.content_hash, NULL::text;
    ELSE
      RETURN QUERY SELECT 'submitted'::text, v_submitted.content_hash, v_submitted.body;
    END IF;
    RETURN;
  END IF;
  SELECT l.content_hash, l.body INTO v_current FROM collaboration.live_state l
  WHERE l.document_id = p_document_id AND l.institution_id = scope.institution_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'empty'::text, NULL::text, NULL::text;
  ELSIF v_current.content_hash = p_known_hash THEN
    RETURN QUERY SELECT 'unchanged'::text, v_current.content_hash, NULL::text;
  ELSE
    RETURN QUERY SELECT 'state'::text, v_current.content_hash, v_current.body;
  END IF;
END
$$;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.submission_rules_of(
  p_institution_id uuid, p_assignment_id uuid, p_principal_id uuid, p_document_id text, p_revision bigint
) RETURNS TABLE (submission_id uuid, rules_source text, lekta_release text, profile_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, r.rules_source, r.lekta_release, r.rules_profile_id
    FROM evidence.submission s
    JOIN evidence.submission_request r
      ON r.id = s.submission_request_id AND r.institution_id = s.institution_id
   CROSS JOIN LATERAL (
     SELECT coalesce(r.document_id = p_document_id AND s.revision = p_revision, false) AS asked) v
   WHERE s.institution_id = p_institution_id
     AND s.assignment_id = p_assignment_id
     AND s.principal_id = p_principal_id
     AND (v.asked OR NOT evidence.submission_withdrawn(s.id))
   ORDER BY v.asked DESC, s.requested_at DESC, s.id DESC
   LIMIT 1
$$;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_teacher_live_state(text,text);
DROP FUNCTION app.work_teacher_review_limit(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.work_reviewed_document_text(text);
DROP FUNCTION app.work_reviewed_submission(text,bigint);
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
