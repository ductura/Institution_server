-- migrate:up
-- ED-NOV-05-SRV: what a student may compare the text of a work with: one own work submitted earlier.
--
--   app.read_own_reuse_sources   the record of the caller's work and of the caller's earlier work, both or neither
--
-- Who may (C-23, from the relation): only the student both works belong to, in the own institution. No role opens
-- it: a teacher, a mentor, an administrator and another student read the same not_found as for a work that does not
-- exist. A document a team writes (evidence.team_document) holds the words of others, so it is not_found on either
-- side. The earlier work has a submission that stands (not withdrawn, not returned) and was asked for before the
-- submission of the other work, when that one has one. Everything is decided before a record is read.
--
-- Outcomes: found, not_found, not_text (slides or a spreadsheet on either side, said only to the owner of both) and
-- unavailable (a record that does not end at its head, as app.read_replay_source). ZD401: no session. The records
-- are those of app.process_summary_record: to the submitted revision, or to the head when nothing is submitted.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION app.read_own_reuse_sources(p_document_id text, p_earlier_document_id text)
RETURNS TABLE (outcome text, institution_id uuid, evidence_package_id text, segment_hashes text[],
               earlier_package_id text, earlier_segment_hashes text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_kinds text[];
  v_submitted timestamptz;
  v_earlier timestamptz;
  v_records integer;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM app.current_actor() r;
  IF v_actor.user_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  SELECT pg_catalog.array_agg(d.document_kind) INTO v_kinds
    FROM evidence.document d
   WHERE d.id IN (p_document_id, p_earlier_document_id)
     AND d.principal_id = v_actor.user_id AND d.institution_id = v_actor.institution_id
     AND NOT EXISTS (SELECT 1 FROM evidence.team_document t WHERE t.document_id = d.id);
  SELECT max(s.requested_at) FILTER (WHERE q.document_id = p_document_id),
         max(s.requested_at) FILTER (WHERE q.document_id = p_earlier_document_id)
    INTO v_submitted, v_earlier
    FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
   WHERE q.document_id IN (p_document_id, p_earlier_document_id)
     AND s.institution_id = v_actor.institution_id AND s.principal_id = v_actor.user_id
     AND NOT evidence.submission_withdrawn(s.id);
  -- Two ids of one work give one row, so a work is never compared with itself.
  IF pg_catalog.cardinality(v_kinds) IS DISTINCT FROM 2 OR v_earlier IS NULL OR v_submitted <= v_earlier THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text[], NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF v_kinds <> ARRAY['text', 'text'] THEN
    RETURN QUERY SELECT 'not_text'::text, NULL::uuid, NULL::text, NULL::text[], NULL::text, NULL::text[];
    RETURN;
  END IF;
  -- One record on each side, each ending at its head.
  RETURN QUERY
    SELECT 'found'::text, v_actor.institution_id, a.evidence_package_id, a.segment_hashes,
           b.evidence_package_id, b.segment_hashes
      FROM app.process_summary_record(p_document_id) a
      CROSS JOIN app.process_summary_record(p_earlier_document_id) b
     WHERE a.head_segment_hash IS NOT DISTINCT FROM a.segment_hashes[pg_catalog.cardinality(a.segment_hashes)]
       AND b.head_segment_hash IS NOT DISTINCT FROM b.segment_hashes[pg_catalog.cardinality(b.segment_hashes)];
  GET DIAGNOSTICS v_records = ROW_COUNT;
  IF v_records = 0 THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::text, NULL::text[], NULL::text, NULL::text[];
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.read_own_reuse_sources(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_own_reuse_sources(text, text) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.read_own_reuse_sources(text, text);
SET LOCAL ROLE ductus_migrator;
