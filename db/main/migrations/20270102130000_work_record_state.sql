-- migrate:up
-- R-203 (1b): a record that cannot be read shows nothing and holds up nobody.
--
--   app.document_record_state       for one document, what is known about its
--                                   record of origin
--   app.process_summary_record      names no record while that is unreadable, so
--                                   every reader built on it shows none
--   app.fast_path_works             an unreadable record takes away the record of
--                                   that work only: its text and the works of the
--                                   other students stay on the list of the teacher
--   app.read_work_record_state      the student of the work or its reader: the
--                                   state, and from when to when the record of a
--                                   submitted work is not confirmed
--
-- A record is unreadable when the last submission that was checked was found so
-- (evidence.submission_record_check; before it evidence.submission_reconstruction),
-- also after the submission was withdrawn: the segments are the same. A later
-- submission whose record is read in order lifts it. This migration changes no
-- table, row or signed byte.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

-- The caller has checked who asks.
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.document_record_state(p_document_id text)
RETURNS TABLE (state text, affected_from timestamptz, affected_to timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH submitted AS (
    SELECT s.id, s.requested_at, c.affected_from, c.affected_to, evidence.submission_withdrawn(s.id) AS withdrawn,
           coalesce(c.state, CASE b.status WHEN 'verified' THEN 'complete' WHEN 'mismatch' THEN 'unreadable' END) AS state
      FROM evidence.submission_request q
      JOIN evidence.submission s ON s.submission_request_id = q.id AND s.institution_id = q.institution_id
      LEFT JOIN evidence.submission_record_check c ON c.submission_id = s.id AND c.state <> 'unavailable'
      LEFT JOIN evidence.submission_reconstruction b ON b.submission_id = s.id
     WHERE q.document_id = p_document_id),
  checked AS (
    SELECT u.state FROM submitted u WHERE u.state IS NOT NULL ORDER BY u.requested_at DESC, u.id DESC LIMIT 1),
  live AS (
    SELECT u.* FROM submitted u WHERE NOT u.withdrawn ORDER BY u.requested_at DESC, u.id DESC LIMIT 1)
  SELECT v.state,
         CASE WHEN v.state = 'incomplete' THEN live.affected_from END,
         CASE WHEN v.state = 'incomplete' THEN live.affected_to END
    FROM evidence.document d
    LEFT JOIN checked ON true
    LEFT JOIN live ON true
    CROSS JOIN LATERAL (SELECT CASE
      WHEN checked.state = 'unreadable' THEN 'unreadable'
      WHEN live.id IS NULL THEN 'not_submitted'
      ELSE coalesce(live.state, 'checking') END AS state) v
   WHERE d.id = p_document_id
$$;
REVOKE ALL ON FUNCTION app.document_record_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_record_state(text) TO ductus_identity;

DO $patch$
DECLARE
  v_function constant regprocedure := 'app.process_summary_record(text)'::regprocedure;
  v_body text := pg_get_functiondef(v_function);
  v_pair text[];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$   WHERE p.document_id = p_document_id
$old$,
$new$   WHERE p.document_id = p_document_id
     -- Nothing of an unreadable record is shown: it may hold the text of another work.
     AND NOT EXISTS (SELECT 1 FROM app.document_record_state(p_document_id) t WHERE t.state = 'unreadable')
$new$]
  ] LOOP
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_pair[1]), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %', v_function;
    END IF;
    v_body := replace(v_body, v_pair[1], v_pair[2]);
  END LOOP;
  EXECUTE v_body;
END
$patch$;

DO $patch$
DECLARE
  v_function constant regprocedure := 'app.fast_path_works(uuid)'::regprocedure;
  v_body text := pg_get_functiondef(v_function);
  v_pair text[];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$  v_submitted boolean;
BEGIN
$old$,
$new$  v_submitted boolean;
  v_unreadable boolean;
BEGIN
$new$],
    ARRAY[$old$      IF v_count <> 1 OR v_head_hash IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
        RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
      END IF;
      IF v_head_hash IS NULL THEN
$old$,
$new$      v_entry := NULL;
      IF v_count <> 1 OR v_head_hash IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
        NULL; -- This record is not shown; see below.
      ELSIF v_head_hash IS NULL THEN
$new$],
    ARRAY[$old$        IF v_count <> 1 THEN
          RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
        END IF;
        v_entry := pg_catalog.jsonb_build_object('revision', v_revision);
      END IF;
$old$,
$new$        IF v_count = 1 THEN
          v_entry := pg_catalog.jsonb_build_object('revision', v_revision);
        END IF;
      END IF;
      IF v_entry IS NULL THEN
        -- The record of this work cannot be read; the text and the other works can.
        SELECT coalesce(b.revision, d.current_revision), b.revision IS NOT NULL INTO v_revision, v_submitted
          FROM evidence.document d
          LEFT JOIN evidence.submission b
            ON b.assignment_id = p_assignment_id AND b.institution_id = d.institution_id
           AND b.principal_id = d.principal_id AND NOT evidence.submission_withdrawn(b.id)
         WHERE d.id = v_doc.id AND d.institution_id = v_doc.institution_id;
        v_entry := pg_catalog.jsonb_build_object('revision', v_revision, 'unreadable', true);
      END IF;
$new$],
    ARRAY[$old$    IF v_count <> 1 THEN
      RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
    END IF;
    document_id := v_document_id;
$old$,
$new$    -- Asked at every read, not only when the window opened: a record found
    -- unreadable since is not shown any longer.
    v_unreadable := v_count <> 1 OR coalesce((v_entry ->> 'unreadable')::boolean, false)
      OR EXISTS (SELECT 1 FROM app.document_record_state(v_document_id) t WHERE t.state = 'unreadable');
    document_id := v_document_id;
$new$],
    ARRAY[$old$    evidence_package_id := v_package_id;
    IF v_revision = 0 THEN
      segment_hashes$old$,
$new$    IF v_unreadable THEN
      NULL; -- The text only: no package, head or segment of the record.
    ELSIF v_revision = 0 THEN
      evidence_package_id := v_package_id;
      segment_hashes$new$],
    ARRAY[$old$      IF v_head.n <> 1 THEN
        RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
      END IF;
      head_segment_hash := v_head.hash;
      SELECT pg_catalog.array_agg(sg.segment_hash ORDER BY sg.sequence_from) INTO segment_hashes
        FROM evidence.segment sg
       WHERE sg.evidence_package_id = v_package_id AND sg.institution_id = v_actor.institution_id
         AND sg.sequence_from <= v_head.sequence_from;
    END IF;
$old$,
$new$      IF v_head.n = 1 THEN
        evidence_package_id := v_package_id;
        head_segment_hash := v_head.hash;
        SELECT pg_catalog.array_agg(sg.segment_hash ORDER BY sg.sequence_from) INTO segment_hashes
          FROM evidence.segment sg
         WHERE sg.evidence_package_id = v_package_id AND sg.institution_id = v_actor.institution_id
           AND sg.sequence_from <= v_head.sequence_from;
      END IF;
    END IF;
$new$]
  ] LOOP
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_pair[1]), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %', v_function;
    END IF;
    v_body := replace(v_body, v_pair[1], v_pair[2]);
  END LOOP;
  EXECUTE v_body;
END
$patch$;

-- Without a relation to the work it is ZD403, never an empty answer.
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_work_record_state(p_document_id text)
RETURNS TABLE (state text, affected_from timestamptz, affected_to timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT t.state, t.affected_from, t.affected_to FROM app.document_record_state(p_document_id) t;
END
$$;
REVOKE ALL ON FUNCTION app.read_work_record_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_work_record_state(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_work_record_state(text);
SET LOCAL ROLE ductus_evidence;
DO $patch$
DECLARE
  v_function constant regprocedure := 'app.fast_path_works(uuid)'::regprocedure;
  v_body text := pg_get_functiondef(v_function);
  v_pair text[];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$      IF v_head.n = 1 THEN
        evidence_package_id := v_package_id;
        head_segment_hash := v_head.hash;
        SELECT pg_catalog.array_agg(sg.segment_hash ORDER BY sg.sequence_from) INTO segment_hashes
          FROM evidence.segment sg
         WHERE sg.evidence_package_id = v_package_id AND sg.institution_id = v_actor.institution_id
           AND sg.sequence_from <= v_head.sequence_from;
      END IF;
    END IF;
$old$,
$new$      IF v_head.n <> 1 THEN
        RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
      END IF;
      head_segment_hash := v_head.hash;
      SELECT pg_catalog.array_agg(sg.segment_hash ORDER BY sg.sequence_from) INTO segment_hashes
        FROM evidence.segment sg
       WHERE sg.evidence_package_id = v_package_id AND sg.institution_id = v_actor.institution_id
         AND sg.sequence_from <= v_head.sequence_from;
    END IF;
$new$],
    ARRAY[$old$    IF v_unreadable THEN
      NULL; -- The text only: no package, head or segment of the record.
    ELSIF v_revision = 0 THEN
      evidence_package_id := v_package_id;
      segment_hashes$old$,
$new$    evidence_package_id := v_package_id;
    IF v_revision = 0 THEN
      segment_hashes$new$],
    ARRAY[$old$    -- Asked at every read, not only when the window opened: a record found
    -- unreadable since is not shown any longer.
    v_unreadable := v_count <> 1 OR coalesce((v_entry ->> 'unreadable')::boolean, false)
      OR EXISTS (SELECT 1 FROM app.document_record_state(v_document_id) t WHERE t.state = 'unreadable');
    document_id := v_document_id;
$old$,
$new$    IF v_count <> 1 THEN
      RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
    END IF;
    document_id := v_document_id;
$new$],
    ARRAY[$old$        IF v_count = 1 THEN
          v_entry := pg_catalog.jsonb_build_object('revision', v_revision);
        END IF;
      END IF;
      IF v_entry IS NULL THEN
        -- The record of this work cannot be read; the text and the other works can.
        SELECT coalesce(b.revision, d.current_revision), b.revision IS NOT NULL INTO v_revision, v_submitted
          FROM evidence.document d
          LEFT JOIN evidence.submission b
            ON b.assignment_id = p_assignment_id AND b.institution_id = d.institution_id
           AND b.principal_id = d.principal_id AND NOT evidence.submission_withdrawn(b.id)
         WHERE d.id = v_doc.id AND d.institution_id = v_doc.institution_id;
        v_entry := pg_catalog.jsonb_build_object('revision', v_revision, 'unreadable', true);
      END IF;
$old$,
$new$        IF v_count <> 1 THEN
          RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
        END IF;
        v_entry := pg_catalog.jsonb_build_object('revision', v_revision);
      END IF;
$new$],
    ARRAY[$old$      v_entry := NULL;
      IF v_count <> 1 OR v_head_hash IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
        NULL; -- This record is not shown; see below.
      ELSIF v_head_hash IS NULL THEN
$old$,
$new$      IF v_count <> 1 OR v_head_hash IS DISTINCT FROM v_hashes[pg_catalog.cardinality(v_hashes)] THEN
        RAISE EXCEPTION 'work unavailable' USING ERRCODE = 'ZD503';
      END IF;
      IF v_head_hash IS NULL THEN
$new$],
    ARRAY[$old$  v_submitted boolean;
  v_unreadable boolean;
BEGIN
$old$,
$new$  v_submitted boolean;
BEGIN
$new$]
  ] LOOP
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_pair[1]), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %', v_function;
    END IF;
    v_body := replace(v_body, v_pair[1], v_pair[2]);
  END LOOP;
  EXECUTE v_body;
END
$patch$;
DO $patch$
DECLARE
  v_function constant regprocedure := 'app.process_summary_record(text)'::regprocedure;
  v_body text := pg_get_functiondef(v_function);
  v_pair text[];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$   WHERE p.document_id = p_document_id
     -- Nothing of an unreadable record is shown: it may hold the text of another work.
     AND NOT EXISTS (SELECT 1 FROM app.document_record_state(p_document_id) t WHERE t.state = 'unreadable')
$old$,
$new$   WHERE p.document_id = p_document_id
$new$]
  ] LOOP
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_pair[1]), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'unexpected body of %', v_function;
    END IF;
    v_body := replace(v_body, v_pair[1], v_pair[2]);
  END LOOP;
  EXECUTE v_body;
END
$patch$;
DROP FUNCTION app.document_record_state(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
RESET ROLE;
