-- migrate:up
-- ORIG-VRSTA-SRV (Daniel 9 Dec 2026): a range of origin may say that the source
-- of its text was not confirmed as typing, a paste, an import or the assistant.
-- evidence.origin_segment (20261218100000) gets the kind unknown_input next to
-- its six; app.origin_segments_add accepts it, the same function otherwise, so
-- its grants stay. Additive: every recorded range stays valid and reads as
-- before.
--
-- Only ranges carry the kind. The composition and the thresholds count
-- evidence.origin_change, which keeps its six kinds, and never read the ranges.
-- On the wire (work.origin-segments.get/post, API 1.257.0) such a range is kind
-- pasted_unknown with unknownInput true, so a client that knows six kinds reads
-- an unexplained paste. A changeId never fits it: no origin change has the kind
-- unknown_input, so the check of the change's kind refuses it (ZD422).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

-- squawk-ignore ban-drop-constraint
ALTER TABLE evidence.origin_segment DROP CONSTRAINT origin_segment_kind_check;
ALTER TABLE evidence.origin_segment ADD CONSTRAINT origin_segment_kind_check
  CHECK (kind IN ('typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_known',
                  'pasted_unknown', 'unknown_input')) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE evidence.origin_segment VALIDATE CONSTRAINT origin_segment_kind_check;

CREATE OR REPLACE FUNCTION app.origin_segments_add(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                                   p_student_id uuid, p_segments jsonb)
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
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_segments IS NULL OR jsonb_typeof(p_segments) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_segments) NOT BETWEEN 1 AND 10000
     OR NOT EXISTS (SELECT 1 FROM evidence.document_revision r
                     WHERE r.document_id = p_document_id AND r.institution_id = v_institution
                       AND r.revision = p_revision AND r.principal_id = p_student_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.origin_segment s
              WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = p_revision) THEN
    RAISE EXCEPTION 'already recorded' USING ERRCODE = 'ZD409';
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
    INSERT INTO evidence.origin_segment
      (document_id, institution_id, revision, ord, block_id, start_at, end_at, kind, change_id, segment_ref)
    VALUES (p_document_id, v_institution, p_revision, v_ord::integer, lower(v_block), v_start::integer,
            v_end::integer, v_kind, v_change, v_ref);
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

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Forward only, as 20261221270000: a database with a range of the new kind
-- cannot go back. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'ORIG-VRSTA-SRV (20261221810000) does not go down; recreate the local database';
END
$$;