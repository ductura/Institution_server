-- migrate:up
-- A current member may complete a shared submission. Read only the fields
-- for the receipt of the recorded request, never the holder's private row.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.recorded_submission_for_receipt(p_request_id uuid, p_submission_id uuid)
RETURNS TABLE (
  id uuid, assignment_id uuid, assignment_version integer, revision bigint, artifact_hash text,
  requested_at timestamptz, due_at timestamptz, after_deadline boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id, s.assignment_id, s.assignment_version, s.revision, s.artifact_hash,
         s.requested_at, s.due_at, s.after_deadline
    FROM app.current_actor() a
    JOIN evidence.submission s ON s.institution_id = a.institution_id
    LEFT JOIN evidence.team_submission_request q ON q.request_id = s.submission_request_id
    LEFT JOIN evidence.team_submission t ON t.submission_id = s.id
   WHERE s.id = p_submission_id AND s.submission_request_id = p_request_id
     AND NOT evidence.submission_withdrawn(s.id)
     AND app.team_submission_acts_for(s.assignment_id, s.principal_id, a.user_id)
     AND CASE WHEN q.request_id IS NULL AND t.submission_id IS NULL THEN s.principal_id = a.user_id
              ELSE q.institution_id = s.institution_id AND q.principal_id = s.principal_id
               AND t.institution_id = s.institution_id AND t.assignment_id = s.assignment_id
               AND t.team_id = q.team_id AND t.team_id = app.shared_document_team_of(s.assignment_id, a.user_id)
               AND a.user_id = ANY(q.member_ids)
               AND EXISTS (SELECT 1 FROM evidence.team_submission_member m
                            WHERE m.submission_id = s.id AND m.member_id = a.user_id
                              AND m.institution_id = s.institution_id)
         END
$$;
REVOKE ALL ON FUNCTION app.recorded_submission_for_receipt(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.recorded_submission_for_receipt(uuid, uuid) TO ductus_app;

-- Keep the existing signatures, grants and lock order. Recheck after the
-- membership lock for preparation and the submission lock for attachment.
DO $change$
DECLARE
  v record;
  body text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.prepare_submission_receipt(uuid,text,text)', $p$  SELECT * INTO v_record FROM app.read_submission_record(v_submission.submission_request_id);$p$,
     $p$  IF NOT EXISTS (SELECT 1 FROM app.recorded_submission_for_receipt(
      v_submission.submission_request_id, v_submission.id)) THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
$p$),
    ('app.attach_submission_receipt(uuid,text,jsonb)', $p$  -- Held until commit, so a revocation waits for this bind.$p$,
     $p$  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
    WHERE s.id = v_issuance.submission_id
  ) THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
$p$)
  ) AS edits(fn, anchor, guard) LOOP
    body := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(body, v.anchor), 1) <> 2 THEN
      RAISE EXCEPTION 'unexpected definition of %', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(body, v.anchor, v.guard || v.anchor);
  END LOOP;
END
$change$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;
-- Keep the existing signatures, grants and lock order. Recheck after the
-- membership lock for preparation and the submission lock for attachment.
DO $change$
DECLARE
  v record;
  body text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.prepare_submission_receipt(uuid,text,text)', $p$  SELECT * INTO v_record FROM app.read_submission_record(v_submission.submission_request_id);$p$,
     $p$  IF NOT EXISTS (SELECT 1 FROM app.recorded_submission_for_receipt(
      v_submission.submission_request_id, v_submission.id)) THEN
    RETURN QUERY SELECT 'unauthorized'::text,NULL::uuid,NULL::text,NULL::text; RETURN;
  END IF;
$p$),
    ('app.attach_submission_receipt(uuid,text,jsonb)', $p$  -- Held until commit, so a revocation waits for this bind.$p$,
     $p$  IF NOT EXISTS (
    SELECT 1 FROM evidence.submission s
    CROSS JOIN LATERAL app.recorded_submission_for_receipt(s.submission_request_id, s.id) r
    WHERE s.id = v_issuance.submission_id
  ) THEN
    RETURN QUERY SELECT 'not_found'::text,NULL::text,NULL::text,NULL::jsonb; RETURN;
  END IF;
$p$)
  ) AS edits(fn, anchor, guard) LOOP
    body := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(body, v.guard || v.anchor), 1) <> 2 THEN
      RAISE EXCEPTION 'unexpected definition of %', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(body, v.guard || v.anchor, v.anchor);
  END LOOP;
END
$change$;

DROP FUNCTION app.recorded_submission_for_receipt(uuid, uuid);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
