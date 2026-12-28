-- migrate:up
-- ED-POB-37 (critical: evidence): a range of origin may belong to a note (footnote) of a block.
--
--   evidence.origin_segment.note           the place of the note among the notes of its block in this
--                                          revision, from 0; null for a range of the block's own text.
--                                          start_at and end_at then count in the text of the note
--   evidence.origin_segment.count_version  how the text of the revision was counted: 2 when the notes
--                                          count as the blocks do, null (read as 1) when they do not,
--                                          also for every row from before. Rows are not recounted
--   app.origin_segments_add                two new last parameters: the length of each note of each block
--                                          and the way of counting. The old signature counts as before and
--                                          refuses a note
--   app.work_origin_segments_record_notes  the owner records ranges counted the second way
--   app.work_origin_segments_notes         the ranges with their note
--   app.work_origin_shares_counted         the shares with the way their revision was counted
--   app.report_exclusion_add               excludes a range of a block; one of a note is ZD422
--
-- The RPCs of before stay, with their answers: app.work_origin_segments leaves out the ranges of notes,
-- since its answer cannot say where they stand. The two ways of counting have a different basis, so
-- shares of one are not compared with shares of the other.
-- Access is unchanged (app.origin_work_access, C-23). No new table, role or policy.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;

SET LOCAL ROLE ductus_evidence;

ALTER TABLE evidence.origin_segment ADD COLUMN note integer, ADD COLUMN count_version smallint;
ALTER TABLE evidence.origin_segment ADD CONSTRAINT origin_segment_note
  CHECK ((count_version IS NOT DISTINCT FROM 2 AND (note IS NULL OR note BETWEEN 0 AND 999999))
         OR (count_version IS NULL AND note IS NULL)) NOT VALID;
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE evidence.origin_segment VALIDATE CONSTRAINT origin_segment_note;

CREATE FUNCTION app.origin_segments_add(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                        p_student_id uuid, p_segments jsonb, p_bound integer, p_reserve integer,
                                        p_blocks jsonb, p_notes jsonb, p_count_version integer)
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
  v_unknown boolean := false;
  v_row record;
  v_first boolean := true;
  v_head_at timestamptz;
  v_head_max bigint;
  v_text integer;
  v_fits boolean;
  v_note integer;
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
     OR p_bound NOT BETWEEN 1 AND 100000 OR p_reserve NOT BETWEEN 1 AND 1000000
     -- The notes are counted with the blocks, or neither; the first way of counting knows no notes.
     OR p_count_version IS NULL OR p_count_version NOT IN (1, 2)
     OR (p_count_version = 1 AND p_notes IS NOT NULL)
     OR (p_count_version = 2 AND (p_notes IS NULL) <> (p_blocks IS NULL)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One recording of a work at a time: the check reads the revisions before it.
  PERFORM pg_advisory_xact_lock(hashtextextended('origin_segment:' || v_institution::text || ':' || p_document_id, 0));
  IF EXISTS (SELECT 1 FROM evidence.origin_segment s
              WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = p_revision) THEN
    RAISE EXCEPTION 'already recorded' USING ERRCODE = 'ZD409';
  END IF;

  -- The length of the revision's text and whether every range stands in it. The
  -- web process counts the blocks from the saved text, never from the request;
  -- without that text both stay null. Since the second way of counting the text
  -- of the notes counts as the text of a block does.
  IF p_blocks IS NOT NULL THEN
    SELECT coalesce(sum(b.value::integer), 0)::integer INTO v_text FROM jsonb_each_text(p_blocks) b;
    IF p_notes IS NOT NULL THEN
      SELECT v_text + coalesce(sum(n.value::integer), 0)::integer INTO v_text
        FROM jsonb_each(p_notes) b CROSS JOIN jsonb_array_elements_text(b.value) n;
    END IF;
    SELECT NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_segments) e
       WHERE CASE WHEN jsonb_typeof(e -> 'end') = 'number' AND e ? 'note'
                  THEN (e ->> 'note') !~ '^[0-9]{1,6}$'
                       OR (e ->> 'end')::numeric
                          > coalesce((p_notes -> lower(e ->> 'blockId') ->> (e ->> 'note')::integer)::numeric, 0)
                  WHEN jsonb_typeof(e -> 'end') = 'number'
                  THEN (e ->> 'end')::numeric > coalesce((p_blocks ->> lower(e ->> 'blockId'))::numeric, 0)
                  ELSE true END) INTO v_fits;
  END IF;

  -- The typed length declared for this revision. An element that is not valid
  -- is refused by the loop below, which ends the transaction.
  SELECT coalesce(sum((e ->> 'end')::numeric - (e ->> 'start')::numeric), 0) INTO v_typed
    FROM jsonb_array_elements(p_segments) e
   WHERE jsonb_typeof(e) = 'object' AND e ->> 'kind' = 'typed'
     AND jsonb_typeof(e -> 'start') = 'number' AND jsonb_typeof(e -> 'end') = 'number';

  IF p_bound IS NOT NULL THEN
    -- The recorded revisions before this one, latest first, each with its
    -- time, the highest stored typed total up to it, and the time of the
    -- recorded revision before it.
    FOR v_row IN
      SELECT x.revision, x.created_at, x.running_max,
             lead(x.created_at) OVER (ORDER BY x.revision DESC) AS previous_at,
             lead(x.running_max) OVER (ORDER BY x.revision DESC) AS previous_max
        FROM (
          SELECT y.revision, y.created_at,
                 max(y.typed_total) OVER (ORDER BY y.revision) AS running_max
            FROM (
              SELECT s.revision, r.created_at,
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
      EXIT WHEN extract(epoch FROM v_row.created_at - v_row.previous_at) * p_bound >= p_reserve;
    END LOOP;
    IF v_first THEN
      -- No recorded revision before N: the baseline is the earliest saved
      -- revision of the work, with nothing typed. A client that records
      -- nothing before N gains no way around the bound.
      SELECT min(r.created_at) INTO v_head_at FROM evidence.document_revision r
       WHERE r.document_id = p_document_id AND r.institution_id = v_institution;
      v_head_max := 0;
    END IF;
    v_unknown := v_typed - v_head_max > p_bound * greatest(0, extract(epoch FROM v_at - v_head_at)) + p_reserve;
  END IF;

  FOR v_element, v_ord IN SELECT e, o FROM jsonb_array_elements(p_segments) WITH ORDINALITY AS t (e, o) LOOP
    IF jsonb_typeof(v_element) IS DISTINCT FROM 'object'
       OR NOT v_element ?& ARRAY['blockId', 'start', 'end', 'kind']
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_element) k
                   WHERE k NOT IN ('blockId', 'start', 'end', 'kind', 'segmentRef', 'changeId', 'note'))
       -- The place of a note among the notes of its block, from 0; only where notes are counted.
       OR (v_element ? 'note' AND (p_count_version = 1 OR jsonb_typeof(v_element -> 'note') <> 'number'
                                   OR (v_element ->> 'note') !~ '^[0-9]{1,6}$'))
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
    v_note := (v_element ->> 'note')::integer;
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
    -- A typed range of a revision the bound cannot explain is stored as unknown input.
    -- Its link to a typed change is dropped: the reader takes the kind of a linked
    -- change before the stored one, and would report the range as typed again.
    IF v_unknown AND v_kind = 'typed' THEN
      v_kind := 'unknown_input';
      v_change := NULL;
    END IF;
    INSERT INTO evidence.origin_segment
      (document_id, institution_id, revision, ord, block_id, start_at, end_at, kind, change_id, segment_ref,
       text_characters, fits_text, note, count_version)
    VALUES (p_document_id, v_institution, p_revision, v_ord::integer, lower(v_block), v_start::integer,
            v_end::integer, v_kind, v_change, v_ref, v_text, v_fits, v_note,
            nullif(p_count_version, 1));
  END LOOP;
  -- Ranges of one block do not overlap, nor those of one note; a note is a text of its own.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT s.start_at, lag(s.end_at) OVER (PARTITION BY s.block_id, s.note ORDER BY s.start_at, s.ord) AS previous_end
        FROM evidence.origin_segment s
       WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = p_revision) x
     WHERE x.previous_end > x.start_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN jsonb_array_length(p_segments);
END
$$;

CREATE OR REPLACE FUNCTION app.origin_segments_add(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                                   p_student_id uuid, p_segments jsonb, p_bound integer, p_reserve integer,
                                                   p_blocks jsonb)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT app.origin_segments_add(p_document_id, p_revision, p_assignment_id, p_student_id, p_segments, p_bound,
                                 p_reserve, p_blocks, NULL::jsonb, 1)
$$;

-- The ranges of the blocks alone, for the readers that know no notes.
CREATE OR REPLACE FUNCTION app.origin_segments_of(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                       p_student_id uuid)
RETURNS TABLE (revision bigint, block_id text, start_at integer, end_at integer, kind text, segment_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH a AS (SELECT c.institution_id FROM app.current_actor() c WHERE c.institution_id IS NOT NULL),
  r AS MATERIALIZED (
    SELECT max(s.revision) AS revision
      FROM a JOIN evidence.origin_segment s ON s.institution_id = a.institution_id AND s.document_id = p_document_id
     WHERE p_revision IS NULL OR s.revision <= p_revision)
  SELECT s.revision, s.block_id, s.start_at, s.end_at, coalesce(c.kind, s.kind), s.segment_ref
    FROM a CROSS JOIN r
    JOIN evidence.origin_segment s
      ON s.institution_id = a.institution_id AND s.document_id = p_document_id AND s.revision = r.revision
    LEFT JOIN evidence.origin_change c
      ON c.id = s.change_id AND c.institution_id = s.institution_id
     AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
   WHERE s.note IS NULL
   ORDER BY s.ord
$$;

-- All the ranges, those of notes with their note.
CREATE FUNCTION app.origin_segments_notes_of(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                       p_student_id uuid)
RETURNS TABLE (revision bigint, block_id text, start_at integer, end_at integer, kind text, segment_ref text,
               note integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH a AS (SELECT c.institution_id FROM app.current_actor() c WHERE c.institution_id IS NOT NULL),
  r AS MATERIALIZED (
    SELECT max(s.revision) AS revision
      FROM a JOIN evidence.origin_segment s ON s.institution_id = a.institution_id AND s.document_id = p_document_id
     WHERE p_revision IS NULL OR s.revision <= p_revision)
  SELECT s.revision, s.block_id, s.start_at, s.end_at, coalesce(c.kind, s.kind), s.segment_ref, s.note
    FROM a CROSS JOIN r
    JOIN evidence.origin_segment s
      ON s.institution_id = a.institution_id AND s.document_id = p_document_id AND s.revision = r.revision
    LEFT JOIN evidence.origin_change c
      ON c.id = s.change_id AND c.institution_id = s.institution_id
     AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
   ORDER BY s.ord
$$;

CREATE FUNCTION app.origin_shares_counted_of(p_document_id text, p_revision bigint, p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, shown_revision bigint, revision bigint, state text,
               basis_characters bigint, text_characters bigint, count_version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_shown bigint;
  v_recorded bigint;
  v_text integer;
  v_fits boolean;
  v_covered bigint;
  v_state text;
  v_count integer;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF p_revision IS NOT NULL THEN
    SELECT r.revision INTO v_shown FROM evidence.document_revision r
     WHERE r.document_id = p_document_id AND r.institution_id = v_institution AND r.revision = p_revision;
    IF v_shown IS NULL THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  ELSE
    SELECT coalesce(
      (SELECT s.revision FROM evidence.submission s
         JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
        WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id AND s.principal_id = p_student_id
          AND q.document_id = p_document_id AND NOT evidence.submission_withdrawn(s.id)
        ORDER BY s.recorded_at DESC, s.revision DESC LIMIT 1),
      (SELECT d.current_revision FROM evidence.document d
        WHERE d.id = p_document_id AND d.institution_id = v_institution)) INTO v_shown;
  END IF;

  SELECT x.revision, sum(x.end_at - x.start_at) INTO v_recorded, v_covered
    FROM app.origin_segments_notes_of(p_document_id, v_shown, p_assignment_id, p_student_id) x GROUP BY x.revision;
  SELECT s.text_characters, s.fits_text, coalesce(s.count_version, 1) INTO v_text, v_fits, v_count FROM evidence.origin_segment s
   WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = v_recorded LIMIT 1;
  v_state := CASE
    WHEN EXISTS (
      SELECT 1 FROM evidence.team_document t
        JOIN evidence.document_revision r ON r.document_id = t.document_id AND r.institution_id = t.institution_id
        LEFT JOIN evidence.segment_author u
          ON u.document_id = r.document_id AND u.institution_id = r.institution_id AND u.revision = r.revision
       WHERE t.document_id = p_document_id AND t.institution_id = v_institution AND r.revision <= v_shown
         -- A revision of the shared document without an author is not taken for the student's.
         AND (u.author_id <> p_student_id OR (u.author_id IS NULL AND r.created_at >= t.created_at))) THEN 'shared_work'
    WHEN v_recorded IS NULL THEN 'none'
    WHEN NOT v_fits THEN 'mismatch'
    WHEN v_recorded < v_shown THEN 'older_revision'
    WHEN v_text IS NULL THEN 'unknown_length'
    WHEN v_covered < v_text THEN 'partial'
    ELSE 'complete' END;

  RETURN QUERY
    WITH k (kind, ord) AS (
      VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3), ('imported_file', 4),
             ('pasted_known', 5), ('pasted_unknown', 6), ('unknown_input', 7)),
    s AS (
      SELECT x.kind, sum(x.end_at - x.start_at)::bigint AS chars
        FROM app.origin_segments_notes_of(p_document_id, v_shown, p_assignment_id, p_student_id) x
       WHERE v_state NOT IN ('shared_work', 'mismatch') GROUP BY x.kind),
    b AS (
      SELECT CASE WHEN v_state IN ('partial', 'complete') THEN v_text::bigint
                  WHEN v_state IN ('older_revision', 'unknown_length') THEN v_covered ELSE 0 END AS total)
    SELECT k.kind, CASE WHEN b.total = 0 THEN 0 ELSE round(100.0 * coalesce(s.chars, 0) / b.total, 1) END,
           coalesce(s.chars, 0), v_shown, CASE WHEN v_state <> 'shared_work' THEN v_recorded END, v_state, b.total,
           CASE WHEN v_recorded = v_shown THEN v_text::bigint END,
           CASE WHEN v_state <> 'shared_work' THEN v_count END
      FROM k CROSS JOIN b LEFT JOIN s ON s.kind = k.kind
     ORDER BY k.ord;
END
$$;

CREATE OR REPLACE FUNCTION app.origin_shares_of(p_document_id text, p_revision bigint, p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, shown_revision bigint, revision bigint, state text,
               basis_characters bigint, text_characters bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.kind, c.percent, c.characters, c.shown_revision, c.revision, c.state, c.basis_characters, c.text_characters
    FROM app.origin_shares_counted_of(p_document_id, p_revision, p_assignment_id, p_student_id)
         WITH ORDINALITY AS c (kind, percent, characters, shown_revision, revision, state, basis_characters,
                               text_characters, count_version, ord)
   ORDER BY c.ord
$$;

CREATE OR REPLACE FUNCTION app.report_exclusion_add(
  p_assignment_id uuid, p_student_id uuid, p_document_id text, p_role text, p_target text,
  p_revision bigint, p_block_id text, p_start integer, p_end integer, p_segment_ref text, p_message_id uuid,
  p_reason text, p_text text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_institution IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The item must stand in the work's report.
  IF p_target = 'origin_segment' THEN
    IF NOT EXISTS (
         SELECT 1 FROM evidence.origin_segment s
          WHERE s.institution_id = v_institution AND s.document_id = p_document_id AND s.revision = p_revision
            AND s.block_id = p_block_id AND s.start_at = p_start AND s.end_at = p_end
            AND s.note IS NULL) THEN
      -- A range of a note is refused as an input, never taken for one of the block.
      IF EXISTS (
           SELECT 1 FROM evidence.origin_segment s
            WHERE s.institution_id = v_institution AND s.document_id = p_document_id AND s.revision = p_revision
              AND s.block_id = p_block_id AND s.start_at = p_start AND s.end_at = p_end) THEN
        RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
      END IF;
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSIF p_target = 'assistant_match' THEN
    IF NOT app.assistant_match_enabled() OR NOT EXISTS (
         SELECT 1 FROM evidence.assistant_match_finding f
          WHERE f.institution_id = v_institution AND f.assignment_id = p_assignment_id
            AND f.student_id = p_student_id AND f.segment_ref = p_segment_ref AND f.message_id = p_message_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  PERFORM app.report_exclusion_lock(p_assignment_id, p_student_id);
  IF EXISTS (
       SELECT 1 FROM evidence.report_exclusion e
        WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
          AND e.student_id = p_student_id AND e.target = p_target
          AND e.revision IS NOT DISTINCT FROM p_revision AND e.block_id IS NOT DISTINCT FROM p_block_id
          AND e.start_at IS NOT DISTINCT FROM p_start AND e.end_at IS NOT DISTINCT FROM p_end
          AND e.segment_ref IS NOT DISTINCT FROM p_segment_ref AND e.message_id IS NOT DISTINCT FROM p_message_id
          AND NOT EXISTS (SELECT 1 FROM evidence.report_exclusion_restore r
                           WHERE r.exclusion_id = e.id AND r.institution_id = e.institution_id)) THEN
    RAISE EXCEPTION 'already excluded' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM evidence.report_exclusion e
       WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
         AND e.student_id = p_student_id) >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO evidence.report_exclusion
    (institution_id, assignment_id, student_id, document_id, target, revision, block_id, start_at, end_at,
     segment_ref, message_id, reason, reason_text, excluded_by, excluded_by_role)
  VALUES (v_institution, p_assignment_id, p_student_id, p_document_id, p_target,
          CASE WHEN p_target = 'origin_segment' THEN p_revision END,
          CASE WHEN p_target = 'origin_segment' THEN p_block_id END,
          CASE WHEN p_target = 'origin_segment' THEN p_start END,
          CASE WHEN p_target = 'origin_segment' THEN p_end END,
          CASE WHEN p_target = 'assistant_match' THEN p_segment_ref END,
          CASE WHEN p_target = 'assistant_match' THEN p_message_id END,
          p_reason, p_text, v_user, p_role)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

REVOKE ALL ON FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb, integer, integer, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb, integer, integer, jsonb, jsonb, integer) TO ductus_identity;
REVOKE ALL ON FUNCTION app.origin_segments_notes_of(text, bigint, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_segments_notes_of(text, bigint, uuid, uuid) TO ductus_identity;
REVOKE ALL ON FUNCTION app.origin_shares_counted_of(text, bigint, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.origin_shares_counted_of(text, bigint, uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.work_origin_segments_record_notes(p_document_id text, p_revision bigint, p_segments jsonb,
                                                     p_bound integer, p_reserve integer, p_lekta jsonb, p_blocks jsonb,
                                                      p_notes jsonb)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_recorded integer;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, true);
  v_recorded := app.origin_segments_add(p_document_id, p_revision, v_access.assignment_id, v_access.student_id,
                                        p_segments, p_bound, p_reserve, p_blocks, p_notes, 2);
  PERFORM app.lekta_edits_add(p_document_id, p_revision, p_lekta);
  RETURN v_recorded;
END
$$;

CREATE FUNCTION app.work_origin_segments_notes(p_document_id text, p_revision bigint)
RETURNS TABLE (revision bigint, block_id text, start_at integer, end_at integer, kind text, segment_ref text,
               note integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NOT NULL AND p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.origin_segments_notes_of(p_document_id, p_revision, v_access.assignment_id,
                                                    v_access.student_id);
END
$$;

CREATE FUNCTION app.work_origin_shares_counted(p_document_id text, p_revision bigint)
RETURNS TABLE (kind text, percent numeric, characters bigint, shown_revision bigint, revision bigint, state text,
               basis_characters bigint, text_characters bigint, count_version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NOT NULL AND p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.origin_shares_counted_of(p_document_id, p_revision, v_access.assignment_id,
                                                  v_access.student_id);
END
$$;

REVOKE ALL ON FUNCTION app.work_origin_segments_record_notes(text, bigint, jsonb, integer, integer, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_segments_record_notes(text, bigint, jsonb, integer, integer, jsonb, jsonb, jsonb) TO ductus_app;
REVOKE ALL ON FUNCTION app.work_origin_segments_notes(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_segments_notes(text, bigint) TO ductus_app;
REVOKE ALL ON FUNCTION app.work_origin_shares_counted(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_shares_counted(text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
-- Without the column a range of a note would read as one of its block.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM evidence.origin_segment WHERE count_version IS NOT NULL) THEN
    RAISE EXCEPTION 'ranges counted with notes are recorded';
  END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_origin_shares_counted(text, bigint);
DROP FUNCTION app.work_origin_segments_notes(text, bigint);
DROP FUNCTION app.work_origin_segments_record_notes(text, bigint, jsonb, integer, integer, jsonb, jsonb, jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
CREATE OR REPLACE FUNCTION app.origin_segments_add(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                        p_student_id uuid, p_segments jsonb, p_bound integer, p_reserve integer,
                                        p_blocks jsonb)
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
  v_unknown boolean := false;
  v_row record;
  v_first boolean := true;
  v_head_at timestamptz;
  v_head_max bigint;
  v_text integer;
  v_fits boolean;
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

  -- The length of the revision's text and whether every range stands in it. The
  -- web process counts the blocks from the saved text, never from the request;
  -- without that text both stay null.
  IF p_blocks IS NOT NULL THEN
    SELECT coalesce(sum(b.value::integer), 0)::integer INTO v_text FROM jsonb_each_text(p_blocks) b;
    SELECT NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_segments) e
       WHERE CASE WHEN jsonb_typeof(e -> 'end') = 'number'
                  THEN (e ->> 'end')::numeric > coalesce((p_blocks ->> lower(e ->> 'blockId'))::numeric, 0)
                  ELSE true END) INTO v_fits;
  END IF;

  -- The typed length declared for this revision. An element that is not valid
  -- is refused by the loop below, which ends the transaction.
  SELECT coalesce(sum((e ->> 'end')::numeric - (e ->> 'start')::numeric), 0) INTO v_typed
    FROM jsonb_array_elements(p_segments) e
   WHERE jsonb_typeof(e) = 'object' AND e ->> 'kind' = 'typed'
     AND jsonb_typeof(e -> 'start') = 'number' AND jsonb_typeof(e -> 'end') = 'number';

  IF p_bound IS NOT NULL THEN
    -- The recorded revisions before this one, latest first, each with its
    -- time, the highest stored typed total up to it, and the time of the
    -- recorded revision before it.
    FOR v_row IN
      SELECT x.revision, x.created_at, x.running_max,
             lead(x.created_at) OVER (ORDER BY x.revision DESC) AS previous_at,
             lead(x.running_max) OVER (ORDER BY x.revision DESC) AS previous_max
        FROM (
          SELECT y.revision, y.created_at,
                 max(y.typed_total) OVER (ORDER BY y.revision) AS running_max
            FROM (
              SELECT s.revision, r.created_at,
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
      EXIT WHEN extract(epoch FROM v_row.created_at - v_row.previous_at) * p_bound >= p_reserve;
    END LOOP;
    IF v_first THEN
      -- No recorded revision before N: the baseline is the earliest saved
      -- revision of the work, with nothing typed. A client that records
      -- nothing before N gains no way around the bound.
      SELECT min(r.created_at) INTO v_head_at FROM evidence.document_revision r
       WHERE r.document_id = p_document_id AND r.institution_id = v_institution;
      v_head_max := 0;
    END IF;
    v_unknown := v_typed - v_head_max > p_bound * greatest(0, extract(epoch FROM v_at - v_head_at)) + p_reserve;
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
    -- A typed range of a revision the bound cannot explain is stored as unknown input.
    -- Its link to a typed change is dropped: the reader takes the kind of a linked
    -- change before the stored one, and would report the range as typed again.
    IF v_unknown AND v_kind = 'typed' THEN
      v_kind := 'unknown_input';
      v_change := NULL;
    END IF;
    INSERT INTO evidence.origin_segment
      (document_id, institution_id, revision, ord, block_id, start_at, end_at, kind, change_id, segment_ref,
       text_characters, fits_text)
    VALUES (p_document_id, v_institution, p_revision, v_ord::integer, lower(v_block), v_start::integer,
            v_end::integer, v_kind, v_change, v_ref, v_text, v_fits);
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

CREATE OR REPLACE FUNCTION app.origin_segments_of(p_document_id text, p_revision bigint, p_assignment_id uuid,
                                       p_student_id uuid)
RETURNS TABLE (revision bigint, block_id text, start_at integer, end_at integer, kind text, segment_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH a AS (SELECT c.institution_id FROM app.current_actor() c WHERE c.institution_id IS NOT NULL),
  r AS MATERIALIZED (
    SELECT max(s.revision) AS revision
      FROM a JOIN evidence.origin_segment s ON s.institution_id = a.institution_id AND s.document_id = p_document_id
     WHERE p_revision IS NULL OR s.revision <= p_revision)
  SELECT s.revision, s.block_id, s.start_at, s.end_at, coalesce(c.kind, s.kind), s.segment_ref
    FROM a CROSS JOIN r
    JOIN evidence.origin_segment s
      ON s.institution_id = a.institution_id AND s.document_id = p_document_id AND s.revision = r.revision
    LEFT JOIN evidence.origin_change c
      ON c.id = s.change_id AND c.institution_id = s.institution_id
     AND c.assignment_id = p_assignment_id AND c.student_id = p_student_id
   ORDER BY s.ord
$$;

CREATE OR REPLACE FUNCTION app.origin_shares_of(p_document_id text, p_revision bigint, p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (kind text, percent numeric, characters bigint, shown_revision bigint, revision bigint, state text,
               basis_characters bigint, text_characters bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_institution uuid;
  v_shown bigint;
  v_recorded bigint;
  v_text integer;
  v_fits boolean;
  v_covered bigint;
  v_state text;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF p_revision IS NOT NULL THEN
    SELECT r.revision INTO v_shown FROM evidence.document_revision r
     WHERE r.document_id = p_document_id AND r.institution_id = v_institution AND r.revision = p_revision;
    IF v_shown IS NULL THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
  ELSE
    SELECT coalesce(
      (SELECT s.revision FROM evidence.submission s
         JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
        WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id AND s.principal_id = p_student_id
          AND q.document_id = p_document_id AND NOT evidence.submission_withdrawn(s.id)
        ORDER BY s.recorded_at DESC, s.revision DESC LIMIT 1),
      (SELECT d.current_revision FROM evidence.document d
        WHERE d.id = p_document_id AND d.institution_id = v_institution)) INTO v_shown;
  END IF;

  SELECT x.revision, sum(x.end_at - x.start_at) INTO v_recorded, v_covered
    FROM app.origin_segments_of(p_document_id, v_shown, p_assignment_id, p_student_id) x GROUP BY x.revision;
  SELECT s.text_characters, s.fits_text INTO v_text, v_fits FROM evidence.origin_segment s
   WHERE s.document_id = p_document_id AND s.institution_id = v_institution AND s.revision = v_recorded LIMIT 1;
  v_state := CASE
    WHEN EXISTS (
      SELECT 1 FROM evidence.team_document t
        JOIN evidence.document_revision r ON r.document_id = t.document_id AND r.institution_id = t.institution_id
        LEFT JOIN evidence.segment_author u
          ON u.document_id = r.document_id AND u.institution_id = r.institution_id AND u.revision = r.revision
       WHERE t.document_id = p_document_id AND t.institution_id = v_institution AND r.revision <= v_shown
         -- A revision of the shared document without an author is not taken for the student's.
         AND (u.author_id <> p_student_id OR (u.author_id IS NULL AND r.created_at >= t.created_at))) THEN 'shared_work'
    WHEN v_recorded IS NULL THEN 'none'
    WHEN NOT v_fits THEN 'mismatch'
    WHEN v_recorded < v_shown THEN 'older_revision'
    WHEN v_text IS NULL THEN 'unknown_length'
    WHEN v_covered < v_text THEN 'partial'
    ELSE 'complete' END;

  RETURN QUERY
    WITH k (kind, ord) AS (
      VALUES ('typed', 1), ('assistant_inserted', 2), ('assistant_match', 3), ('imported_file', 4),
             ('pasted_known', 5), ('pasted_unknown', 6), ('unknown_input', 7)),
    s AS (
      SELECT x.kind, sum(x.end_at - x.start_at)::bigint AS chars
        FROM app.origin_segments_of(p_document_id, v_shown, p_assignment_id, p_student_id) x
       WHERE v_state NOT IN ('shared_work', 'mismatch') GROUP BY x.kind),
    b AS (
      SELECT CASE WHEN v_state IN ('partial', 'complete') THEN v_text::bigint
                  WHEN v_state IN ('older_revision', 'unknown_length') THEN v_covered ELSE 0 END AS total)
    SELECT k.kind, CASE WHEN b.total = 0 THEN 0 ELSE round(100.0 * coalesce(s.chars, 0) / b.total, 1) END,
           coalesce(s.chars, 0), v_shown, CASE WHEN v_state <> 'shared_work' THEN v_recorded END, v_state, b.total,
           CASE WHEN v_recorded = v_shown THEN v_text::bigint END
      FROM k CROSS JOIN b LEFT JOIN s ON s.kind = k.kind
     ORDER BY k.ord;
END
$$;

CREATE OR REPLACE FUNCTION app.report_exclusion_add(
  p_assignment_id uuid, p_student_id uuid, p_document_id text, p_role text, p_target text,
  p_revision bigint, p_block_id text, p_start integer, p_end integer, p_segment_ref text, p_message_id uuid,
  p_reason text, p_text text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_institution IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The item must stand in the work's report.
  IF p_target = 'origin_segment' THEN
    IF NOT EXISTS (
         SELECT 1 FROM evidence.origin_segment s
          WHERE s.institution_id = v_institution AND s.document_id = p_document_id AND s.revision = p_revision
            AND s.block_id = p_block_id AND s.start_at = p_start AND s.end_at = p_end) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSIF p_target = 'assistant_match' THEN
    IF NOT app.assistant_match_enabled() OR NOT EXISTS (
         SELECT 1 FROM evidence.assistant_match_finding f
          WHERE f.institution_id = v_institution AND f.assignment_id = p_assignment_id
            AND f.student_id = p_student_id AND f.segment_ref = p_segment_ref AND f.message_id = p_message_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  PERFORM app.report_exclusion_lock(p_assignment_id, p_student_id);
  IF EXISTS (
       SELECT 1 FROM evidence.report_exclusion e
        WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
          AND e.student_id = p_student_id AND e.target = p_target
          AND e.revision IS NOT DISTINCT FROM p_revision AND e.block_id IS NOT DISTINCT FROM p_block_id
          AND e.start_at IS NOT DISTINCT FROM p_start AND e.end_at IS NOT DISTINCT FROM p_end
          AND e.segment_ref IS NOT DISTINCT FROM p_segment_ref AND e.message_id IS NOT DISTINCT FROM p_message_id
          AND NOT EXISTS (SELECT 1 FROM evidence.report_exclusion_restore r
                           WHERE r.exclusion_id = e.id AND r.institution_id = e.institution_id)) THEN
    RAISE EXCEPTION 'already excluded' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM evidence.report_exclusion e
       WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
         AND e.student_id = p_student_id) >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO evidence.report_exclusion
    (institution_id, assignment_id, student_id, document_id, target, revision, block_id, start_at, end_at,
     segment_ref, message_id, reason, reason_text, excluded_by, excluded_by_role)
  VALUES (v_institution, p_assignment_id, p_student_id, p_document_id, p_target,
          CASE WHEN p_target = 'origin_segment' THEN p_revision END,
          CASE WHEN p_target = 'origin_segment' THEN p_block_id END,
          CASE WHEN p_target = 'origin_segment' THEN p_start END,
          CASE WHEN p_target = 'origin_segment' THEN p_end END,
          CASE WHEN p_target = 'assistant_match' THEN p_segment_ref END,
          CASE WHEN p_target = 'assistant_match' THEN p_message_id END,
          p_reason, p_text, v_user, p_role)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;
DROP FUNCTION app.origin_shares_counted_of(text, bigint, uuid, uuid);
DROP FUNCTION app.origin_segments_notes_of(text, bigint, uuid, uuid);
DROP FUNCTION app.origin_segments_add(text, bigint, uuid, uuid, jsonb, integer, integer, jsonb, jsonb, integer);
ALTER TABLE evidence.origin_segment DROP CONSTRAINT origin_segment_note;
ALTER TABLE evidence.origin_segment DROP COLUMN note, DROP COLUMN count_version;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
