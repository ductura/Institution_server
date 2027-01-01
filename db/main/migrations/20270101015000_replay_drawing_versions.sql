-- migrate:up
-- R-11: the versions of the drawings of a work, each with its place in the
-- record the replay shows.
--
--   app.replay_drawing_places       for one document, each version of its
--                                   drawings that the evidence names, with the
--                                   last of the given segments received before it
--   app.read_replay_drawing_versions  the student of the work or its reader: the
--                                   versions in the order they were recorded
--
-- The place is the server's: a version comes after every segment received until
-- it was recorded (evidence.receipt.created_at, evidence.work_drawing_record.
-- recorded_at, both the database clock). The times stay in the database. NULL
-- is a version recorded before the first segment. A segment behind the cut of a
-- submission is not in the given ones, so it is never named. While a submission
-- stands no version is added (ZD423), so none has to be cut here.
--
-- This migration adds two functions; no table, row or signed byte changes.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence, ductus_identity;

-- The caller has checked who asks and passes the hashes of the record in order.
SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.replay_drawing_places(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (version_id uuid, place_no bigint, after_segment_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH work AS (
    SELECT d.id, d.institution_id, d.principal_id, p.assignment_id
      FROM app.current_actor() a
      JOIN evidence.document d ON d.institution_id = a.institution_id
      JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id
     WHERE d.id = p_document_id),
  step AS (
    SELECT min(r.created_at) AS at, h.n, NULL::uuid AS version_id
      FROM work w
      JOIN evidence.segment s ON s.document_id = w.id AND s.institution_id = w.institution_id
      JOIN pg_catalog.unnest(p_segment_hashes) WITH ORDINALITY AS h (segment_hash, n) ON h.segment_hash = s.segment_hash
      JOIN evidence.receipt r
        ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id AND r.institution_id = s.institution_id
     GROUP BY h.n
    UNION ALL
    SELECT v.recorded_at, NULL, v.version_id
      FROM work w
      JOIN evidence.work_drawing_record v
        ON v.institution_id = w.institution_id AND v.assignment_id = w.assignment_id AND v.principal_id = w.principal_id),
  placed AS (
    SELECT step.version_id, step.at,
           max(step.n) OVER (ORDER BY step.at RANGE UNBOUNDED PRECEDING) AS last_segment
      FROM step)
  SELECT p.version_id, row_number() OVER (ORDER BY p.at, p.version_id), p_segment_hashes[p.last_segment::integer]
    FROM placed p
   WHERE p.version_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION app.replay_drawing_places(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.replay_drawing_places(text, text[]) TO ductus_identity;

-- Two relations are needed: that of the replay (collaboration.actor_role) and
-- that of the drawings (institution.work_drawings), so a listed version always
-- opens through the routes of the drawings. Without either it is ZD403, never
-- an empty answer: no rows means a work without drawings.
SET LOCAL ROLE ductus_identity;
CREATE FUNCTION app.read_replay_drawing_versions(p_document_id text)
RETURNS TABLE (place_no bigint, after_segment_hash text, drawing_id uuid, version_id uuid, title text, version integer,
               summary text, preview_media_type text, preview_byte_size integer, preview_sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_scope record;
  v_hashes text[];
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.document_scope(p_document_id);
  IF v_scope.institution_id IS DISTINCT FROM v_actor.institution_id
     OR collaboration.actor_role(v_scope.institution_id, v_scope.assignment_id, v_scope.principal_id) IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- More than one record of a document is an error, never a guess.
  v_hashes := coalesce((SELECT r.segment_hashes FROM app.process_summary_record(p_document_id) r), ARRAY[]::text[]);
  RETURN QUERY
    SELECT p.place_no, p.after_segment_hash, d.drawing_id, d.version_id, d.title, d.version, d.summary,
           d.preview_media_type, d.preview_byte_size, d.preview_sha256
      FROM institution.work_drawings(v_scope.assignment_id, v_scope.principal_id) d
      JOIN app.replay_drawing_places(p_document_id, v_hashes) p ON p.version_id = d.version_id
     ORDER BY p.place_no;
END
$$;
REVOKE ALL ON FUNCTION app.read_replay_drawing_versions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.read_replay_drawing_versions(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence, ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.read_replay_drawing_versions(text);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.replay_drawing_places(text, text[]);
RESET ROLE;
