-- migrate:up
-- PODRIJETLO-LEKTA-SRV (critical: evidence): for every change Lekta made that
-- still stands in a saved revision of a work, where it stands and the text it
-- replaced. The Lab's withoutLekta (ductura/Lab shared/paste-sign.ts,
-- LektaEdit) undoes each such change before it measures how much of a paste
-- the student reworked, so that Lekta's changes never count as the student's.
-- It needs both: the range and the replaced text.
--
--   evidence.lekta_edit   per saved revision of a work, the Lekta changes that
--                         stand in it, one snapshot per revision recorded with
--                         the ranges of origin of the same revision
--                         (evidence.origin_segment, 20261218100000), in the
--                         same unit: a block of the revision (its node id), a
--                         range of code points of the block's text (start
--                         inclusive, end exclusive, as textBlocksOf counts
--                         them), and the text Lekta replaced there, verbatim.
--                         An empty range is a deletion by Lekta (the replaced
--                         text is then not empty); an empty replaced text is
--                         an insertion. Changes of one block do not overlap.
--                         Append-only.
--
-- The replaced text is text of the work, which the ranges of origin never
-- hold: it is the student's own earlier text at that place, recorded by the
-- student and read only by the student who owns the work and the readers of the
-- work (app.origin_work_access), as the ranges. A Lekta change says what Lekta
-- changed, never who wrote the rest; nothing here concludes anything about
-- authorship.
--
-- Recorded only together with the ranges of the same revision, in one call:
--   app.work_origin_segments_record_lekta  the owner records the ranges and the
--                                          Lekta changes of a revision, once
--   app.work_lekta_edits                   the Lekta changes of one recorded
--                                          revision
-- Errors as the ranges: ZD403 every refusal, ZD401 no session, ZD422 invalid
-- input, ZD409 a revision already recorded.
--
-- Known limit: the server holds no text of a revision here, so it cannot check
-- that the replaced text and the range match the revision; they are what the
-- client recorded, as the ranges of origin (origin-segments-v1.md).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.lekta_edit (
  document_id text NOT NULL,
  institution_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  ord integer NOT NULL CHECK (ord BETWEEN 1 AND 10000),
  block_id text NOT NULL
    CHECK (block_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  start_at integer NOT NULL CHECK (start_at BETWEEN 0 AND 10000000),
  end_at integer NOT NULL CHECK (end_at BETWEEN 0 AND 10000000),
  before_text text NOT NULL CHECK (char_length(before_text) <= 2000 AND translate(before_text, E'\n\t', '') !~ '[[:cntrl:]]'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at >= start_at),
  -- A change replaces something or inserts something: never nothing by nothing.
  CHECK (end_at > start_at OR before_text <> ''),
  PRIMARY KEY (document_id, institution_id, revision, ord),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision)
);

CREATE FUNCTION evidence.lekta_edit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'lekta edit is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER lekta_edit_guard BEFORE UPDATE OR DELETE ON evidence.lekta_edit
  FOR EACH ROW EXECUTE FUNCTION evidence.lekta_edit_guard();
CREATE TRIGGER lekta_edit_no_truncate BEFORE TRUNCATE ON evidence.lekta_edit
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.lekta_edit_guard();
ALTER TABLE evidence.lekta_edit ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.lekta_edit FORCE ROW LEVEL SECURITY;
CREATE POLICY lekta_edit_owner ON evidence.lekta_edit TO ductus_evidence USING (true) WITH CHECK (true);

-- Evidence-owned workers, called only by the identity-owned RPCs below. The
-- caller has checked that the actor owns the work (writer) or may read it.
--
-- The writer runs right after app.origin_segments_add in the same call: the
-- ranges of the revision must be recorded, the Lekta changes not yet. An empty
-- array records nothing.
CREATE FUNCTION app.lekta_edits_add(p_document_id text, p_revision bigint, p_edits jsonb)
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
  v_before text;
BEGIN
  SELECT a.institution_id INTO v_institution FROM app.current_actor() a;
  IF v_institution IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF p_revision IS NULL OR p_edits IS NULL OR jsonb_typeof(p_edits) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_edits) > 10000
     OR NOT EXISTS (SELECT 1 FROM evidence.origin_segment s
                     WHERE s.document_id = p_document_id AND s.institution_id = v_institution
                       AND s.revision = p_revision) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.lekta_edit e
              WHERE e.document_id = p_document_id AND e.institution_id = v_institution AND e.revision = p_revision) THEN
    RAISE EXCEPTION 'already recorded' USING ERRCODE = 'ZD409';
  END IF;
  FOR v_element, v_ord IN SELECT e, o FROM jsonb_array_elements(p_edits) WITH ORDINALITY AS t (e, o) LOOP
    IF jsonb_typeof(v_element) IS DISTINCT FROM 'object'
       OR NOT v_element ?& ARRAY['blockId', 'start', 'end', 'before']
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_element) k WHERE k NOT IN ('blockId', 'start', 'end', 'before'))
       OR jsonb_typeof(v_element -> 'blockId') <> 'string' OR jsonb_typeof(v_element -> 'start') <> 'number'
       OR jsonb_typeof(v_element -> 'end') <> 'number' OR jsonb_typeof(v_element -> 'before') <> 'string' THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    v_block := v_element ->> 'blockId';
    v_start := (v_element ->> 'start')::numeric;
    v_end := (v_element ->> 'end')::numeric;
    v_before := v_element ->> 'before';
    IF v_block !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR v_start <> trunc(v_start) OR v_end <> trunc(v_end)
       OR v_start NOT BETWEEN 0 AND 10000000 OR v_end NOT BETWEEN 0 AND 10000000 OR v_end < v_start
       OR char_length(v_before) > 2000 OR translate(v_before, E'\n\t', '') ~ '[[:cntrl:]]'
       OR (v_end = v_start AND v_before = '') THEN
      RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
    END IF;
    INSERT INTO evidence.lekta_edit (document_id, institution_id, revision, ord, block_id, start_at, end_at, before_text)
    VALUES (p_document_id, v_institution, p_revision, v_ord::integer, v_block, v_start::integer, v_end::integer,
            v_before);
  END LOOP;
  -- Changes of one block do not overlap (withoutLekta applies them from the
  -- last to the first); they may touch.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT e.start_at, e.end_at,
             lag(e.end_at) OVER (PARTITION BY e.block_id ORDER BY e.start_at, e.end_at, e.ord) AS previous_end,
             lag(e.start_at) OVER (PARTITION BY e.block_id ORDER BY e.start_at, e.end_at, e.ord) AS previous_start
        FROM evidence.lekta_edit e
       WHERE e.document_id = p_document_id AND e.institution_id = v_institution AND e.revision = p_revision) x
     WHERE x.previous_end > x.start_at
        -- Two changes at one point (two insertions or deletions there) cannot be told apart in order.
        OR (x.previous_start = x.start_at AND x.previous_end = x.start_at)) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN jsonb_array_length(p_edits);
END
$$;

-- The Lekta changes of exactly this revision of the actor's institution, in the
-- order recorded.
CREATE FUNCTION app.lekta_edits_of(p_document_id text, p_revision bigint)
RETURNS TABLE (block_id text, start_at integer, end_at integer, before_text text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.block_id, e.start_at, e.end_at, e.before_text
    FROM app.current_actor() a
    JOIN evidence.lekta_edit e
      ON e.institution_id = a.institution_id AND e.document_id = p_document_id AND e.revision = p_revision
   ORDER BY e.ord
$$;

REVOKE ALL ON FUNCTION evidence.lekta_edit_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lekta_edits_add(text, bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lekta_edits_of(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lekta_edits_add(text, bigint, jsonb) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.lekta_edits_of(text, bigint) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The owner records the ranges of a revision and the Lekta changes standing in
-- it, in one call: the ranges exactly as app.work_origin_segments_record (the
-- check of typed ranges included), then the changes. Returns the number of
-- ranges recorded.
CREATE FUNCTION app.work_origin_segments_record_lekta(p_document_id text, p_revision bigint, p_segments jsonb,
                                                      p_bound integer, p_reserve integer, p_lekta jsonb)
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
                                        p_segments, p_bound, p_reserve);
  PERFORM app.lekta_edits_add(p_document_id, p_revision, p_lekta);
  RETURN v_recorded;
END
$$;

-- The Lekta changes of one recorded revision; the owner and the readers of the
-- work read the same. A revision with none recorded has no rows.
CREATE FUNCTION app.work_lekta_edits(p_document_id text, p_revision bigint)
RETURNS TABLE (block_id text, start_at integer, end_at integer, before_text text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  IF p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY SELECT * FROM app.lekta_edits_of(p_document_id, p_revision);
END
$$;

REVOKE ALL ON FUNCTION app.work_origin_segments_record_lekta(text, bigint, jsonb, integer, integer, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.work_lekta_edits(text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.work_origin_segments_record_lekta(text, bigint, jsonb, integer, integer, jsonb)
  TO ductus_app;
GRANT EXECUTE ON FUNCTION app.work_lekta_edits(text, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.work_lekta_edits(text, bigint);
DROP FUNCTION app.work_origin_segments_record_lekta(text, bigint, jsonb, integer, integer, jsonb);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.lekta_edits_of(text, bigint);
DROP FUNCTION app.lekta_edits_add(text, bigint, jsonb);
DROP TABLE evidence.lekta_edit;
DROP FUNCTION evidence.lekta_edit_guard();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
