-- migrate:up
-- ED-NEMOGUC-UNOS-SRV (Daniel 10 Dec 2026): the server checks a coarse bound on
-- the ranges a client declares as typed, so that a changed client cannot record
-- a text it could not have typed as typing.
--
-- The check, per recorded revision N of a work:
-- * T(N) is the length, in code points, of the ranges of N declared typed.
-- * M(k) is the highest total of stored typed ranges over the recorded
--   revisions up to k. Ranges stored as unknown_input never raise it.
-- * N is consistent with an earlier recorded revision k when
--   T(N) - M(k) <= bound * seconds(created_at(N) - created_at(k)) + reserve,
--   the seconds from the server clock of the saved revisions, never below 0.
-- * N and the recorded revisions before it form a run: N belongs to it when
--   it is less than reserve / bound seconds after the latest recorded
--   revision, and an earlier revision belongs to the run of the one after it
--   when they are less than reserve / bound seconds apart, or when the later
--   one's own check passed only against an earlier baseline (replayed) or
--   failed (inconsistent). The baseline is the recorded revision before the
--   start of the run (the start itself when there is none, the latest
--   recorded revision when N is alone). N must be consistent with the
--   baseline, so revisions sent close together share one reserve, and work
--   done offline and sent at once still passes.
-- * N is marked consistent when it is also consistent with the recorded
--   revision just before it, replayed when only with the baseline.
-- * When N is not consistent with the baseline, the ranges of N declared
--   typed are stored as unknown_input and N is marked inconsistent. Earlier
--   revisions never change; the answer to the client stays the same.
-- * Without an earlier recorded revision the baseline is the earliest saved
--   revision of the work, with nothing typed, so a changed client that records
--   only its last revision is checked over the whole time of the work.
-- * Only when the server has no bound (both settings unset) are the ranges
--   stored as declared and N marked unverifiable.
--
-- The time comes from the server clock only: D-316 (Ductus docs/DECISIONS.md),
-- an exception to PRODUCT §5 rule 4. The result is only the kind unknown_input,
-- no measure is stored, nothing per student, the bounds come from the
-- environment, and earlier revisions never change.
--
-- The bound and the reserve come from the server's settings
-- (server/settings/origin-typed-bound.ts) and are parameters, never stored.
-- Nothing is stored per student and nothing is a speed: the mark is one of
-- four words on the ranges of a revision, and no reader returns it.
--
-- New signatures: app.origin_segments_add and app.work_origin_segments_record
-- each take the bound and the reserve. The old signatures are dropped, so no
-- path records ranges without the check, and the grants are made again.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;

ALTER TABLE evidence.origin_segment ADD COLUMN typed_check text
  CHECK (typed_check IN ('consistent', 'replayed', 'inconsistent', 'unverifiable'));

-- squawk-ignore ban-drop-function
DROP FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb);

CREATE FUNCTION app.origin_segments_add(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                        p_student_id uuid, p_segments jsonb, p_bound integer, p_reserve integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_element jsonb;
  v_ord bigint;
  v_block text;
  v_start numeric;
  v_end numeric;
  v_kind text;
  v_ref text;
  v_change uuid;
  v_change_kind text;
  v_at timestamptz;
  v_typed numeric;
  v_check text;
  v_row record;
  v_first boolean := true;
  v_head_at timestamptz;
  v_head_max bigint;
  v_linked boolean;
  v_direct boolean;
  v_gap numeric;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.created_at INTO v_at FROM evidence.document_revision r
   WHERE r.document_id = p_document_id AND r.institution_id = v_institution
     AND r.revision = p_revision AND r.principal_id = p_student_id;
  IF p_revision IS NULL OR p_segments IS NULL OR jsonb_typeof(p_segments) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_segments) NOT BETWEEN 1 AND 10000 OR v_at IS NULL
     OR (p_bound IS NULL) <> (p_reserve IS NULL)
     OR p_bound NOT BETWEEN 1 AND 100000 OR p_reserve NOT BETWEEN 1 AND 1000000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One recording of a work at a time: the check reads the revisions before it.
  PERFORM pg_advisory_xact_lock(hashtextextended('origin_segment:' || v_institution::text || ':' || p_document_id, 0));
  IF EXISTS (SELECT 1 FROM evidence.origin_segment s
              WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = p_revision) THEN
    RAISE EXCEPTION 'already recorded' USING ERRCODE = 'ZD409';
  END IF;

  -- The typed length declared for this revision. An element that is not valid
  -- is refused by the loop below, which ends the transaction.
  SELECT coalesce(sum((e ->> 'end')::numeric - (e ->> 'start')::numeric), 0) INTO v_typed
    FROM jsonb_array_elements(p_segments) e
   WHERE jsonb_typeof(e) = 'object' AND e ->> 'kind' = 'typed'
     AND jsonb_typeof(e -> 'start') = 'number' AND jsonb_typeof(e -> 'end') = 'number';

  IF p_bound IS NULL THEN
    v_check := 'unverifiable';
  ELSE
    -- The recorded revisions before this one, latest first, each with its
    -- time, its mark, the highest stored typed total up to it, and the time
    -- of the recorded revision before it.
    FOR v_row IN
      SELECT x.revision, x.created_at, x.typed_check, x.running_max,
             lead(x.created_at) OVER (ORDER BY x.revision DESC) AS previous_at,
             lead(x.running_max) OVER (ORDER BY x.revision DESC) AS previous_max
        FROM (
          SELECT y.revision, y.created_at, y.typed_check,
                 max(y.typed_total) OVER (ORDER BY y.revision) AS running_max
            FROM (
              SELECT s.revision, r.created_at, max(s.typed_check) AS typed_check,
                     coalesce(sum(s.end_at - s.start_at) FILTER (WHERE s.kind = 'typed'), 0) AS typed_total
                FROM evidence.origin_segment s
                JOIN evidence.document_revision r
                  ON r.document_id = s.document_id AND r.institution_id = s.institution_id AND r.revision = s.revision
               WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision < p_revision
               GROUP BY s.revision, r.created_at) y) x
       ORDER BY x.revision DESC
    LOOP
      IF v_first THEN
        v_first := false;
        v_direct := v_typed - v_row.running_max
                    <= p_bound * greatest(0, extract(epoch FROM v_at - v_row.created_at)) + p_reserve;
        -- N far from the latest recorded revision: the latest is the baseline.
        v_head_at := v_row.created_at;
        v_head_max := v_row.running_max;
        EXIT WHEN extract(epoch FROM v_at - v_row.created_at) * p_bound >= p_reserve;
      END IF;
      -- Walk back over the run; the baseline is the recorded revision before
      -- its start, or its start when it has none.
      v_head_at := coalesce(v_row.previous_at, v_row.created_at);
      v_head_max := coalesce(v_row.previous_max, v_row.running_max);
      EXIT WHEN v_row.previous_at IS NULL;
      v_gap := extract(epoch FROM v_row.created_at - v_row.previous_at);
      -- Ranges recorded before this check have no mark.
      v_linked := coalesce(v_row.typed_check IN ('replayed', 'inconsistent'), false) OR v_gap * p_bound < p_reserve;
      EXIT WHEN NOT v_linked;
    END LOOP;
    IF v_first THEN
      -- No recorded revision before N: the baseline is the earliest saved
      -- revision of the work, with nothing typed. A client that records
      -- nothing before N gains no way around the bound.
      SELECT min(r.created_at) INTO v_head_at FROM evidence.document_revision r
       WHERE r.document_id = p_document_id AND r.institution_id = v_institution;
      v_head_max := 0;
      v_direct := true;
    END IF;
    IF v_typed - v_head_max > p_bound * greatest(0, extract(epoch FROM v_at - v_head_at)) + p_reserve THEN
      v_check := 'inconsistent';
    ELSIF v_direct THEN
      v_check := 'consistent';
    ELSE
      v_check := 'replayed';
    END IF;
  END IF;

  FOR v_element, v_ord IN SELECT e, o FROM jsonb_array_elements(p_segments) WITH ORDINALITY AS t (e, o) LOOP
    IF jsonb_typeof(v_element) IS DISTINCT FROM 'object'
       OR NOT v_element ?& ARRAY['blockId', 'start', 'end', 'kind']
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_element) k
                   WHERE k NOT IN ('blockId', 'start', 'end', 'kind', 'segmentRef', 'changeId'))
       OR jsonb_typeof(v_element -> 'blockId') <> 'string' OR jsonb_typeof(v_element -> 'start') <> 'number'
       OR jsonb_typeof(v_element -> 'end') <> 'number' OR jsonb_typeof(v_element -> 'kind') <> 'string'
       OR jsonb_typeof(coalesce(v_element -> 'segmentRef', '""')) <> 'string'
       OR jsonb_typeof(coalesce(v_element -> 'changeId', '""')) <> 'string' THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_block := v_element ->> 'blockId';
    v_start := (v_element ->> 'start')::numeric;
    v_end := (v_element ->> 'end')::numeric;
    v_kind := v_element ->> 'kind';
    v_ref := v_element ->> 'segmentRef';
    IF v_block !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR v_start <> trunc(v_start) OR v_end <> trunc(v_end)
       OR v_start NOT BETWEEN 0 AND 9999999 OR v_end NOT BETWEEN 1 AND 10000000 OR v_end <= v_start
       OR v_kind NOT IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known', 'pasted_unknown',
                         'unknown_input')
       OR (v_ref IS NOT NULL AND (char_length(v_ref) NOT BETWEEN 1 AND 128 OR v_ref ~ '[[:cntrl:]]'))
       OR (v_element ? 'changeId'
           AND (v_element ->> 'changeId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_change := (v_element ->> 'changeId')::uuid;
    IF v_change IS NULL THEN
      -- As app.work_origin_record: a paste is known only through its explanation.
      IF v_kind = 'pasted_known' THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
    ELSE
      -- The change must be one of this work, of the same kind as the range says.
      SELECT c.kind INTO v_change_kind FROM evidence.origin_change c
       WHERE c.id = v_change AND c.institution_id = v_institution
         AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id;
      IF v_change_kind IS DISTINCT FROM v_kind THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
    END IF;
    -- A typed range of an inconsistent revision is stored as unknown input.
    IF v_check = 'inconsistent' AND v_kind = 'typed' THEN
      v_kind := 'unknown_input';
    END IF;
    INSERT INTO evidence.origin_segment
      (document_id, institution_id, revision, ord, block_id, start_at, end_at, kind, change_id, segment_ref, typed_check)
    VALUES (p_document_id, v_institution, p_revision, v_ord::integer, lower(v_block), v_start::integer,
            v_end::integer, v_kind, v_change, v_ref, v_check);
  END LOOP;
  -- Ranges of one block do not overlap.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT s.start_at, lag(s.end_at) OVER (PARTITION BY s.block_id ORDER BY s.start_at, s.ord) AS previous_end
        FROM evidence.origin_segment s
       WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = p_revision) x
     WHERE x.previous_end > x.start_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN jsonb_array_length(p_segments);
END
$$;

REVOKE ALL ON FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb, integer, integer) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- squawk-ignore ban-drop-function
DROP FUNCTION app.work_origin_segments_record(text, bigint, jsonb);

CREATE FUNCTION app.work_origin_segments_record(p_document_id text, p_revision bigint, p_segments jsonb,
                                                p_bound integer, p_reserve integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  RETURN app.origin_segments_add(p_document_id, p_revision, v_access.assignment_id, v_access.student_id, p_segments,
                                 p_bound, p_reserve);
END
$$;

REVOKE ALL ON FUNCTION app.work_origin_segments_record(text, bigint, jsonb, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_segments_record(text, bigint, jsonb, integer, integer) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Forward only, as 20261221810000: a database with a marked range cannot go
-- back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'ED-NEMOGUC-UNOS-SRV (20261222190000) does not go down; recreate the local database';
END
$$;
