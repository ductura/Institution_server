-- migrate:up
-- OC-241: a published grade carries the mark of the work's evidence package as it was then: the
-- package, the hash of its last confirmed segment and how many confirmed segments it had. Every
-- segment names the hash of the one before it and has a signed receipt of the server, so the
-- mark stands for the whole record up to that place. The export of the evidence compares it
-- with the package it carries. A later segment does not change what was marked.
--
--   collaboration.work_grade           three nullable columns, together or not at all and only on
--                                      a published row; earlier rows stay without a mark
--   app.evidence_package_mark          the mark of a work; for the owner of the grades only
--   collaboration.work_grade_mark      a trigger, so every way of publishing takes the mark
--   collaboration.read_work_grade_marks   the student's own published grades that have a mark
--
-- The mark says nothing of the grade, the text or who wrote it. Nobody writes it from outside:
-- the trigger replaces whatever a row brings.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;

SET LOCAL ROLE ductus_evidence;
CREATE FUNCTION app.evidence_package_mark(p_document_id text)
RETURNS TABLE(evidence_package_id text, segment_hash text, segment_count integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  -- The first package of the document and its segments up to the first one without a signed
  -- receipt, as the export takes them.
  WITH package AS (
    SELECT p.id, p.institution_id FROM evidence.package p
     WHERE p.document_id = p_document_id
     ORDER BY p.created_at, p.id LIMIT 1
  ), listed AS (
    SELECT s.evidence_package_id, s.segment_hash,
           row_number() OVER w AS place,
           bool_and(EXISTS (
             SELECT 1 FROM evidence.receipt r
              WHERE r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
                AND r.institution_id = s.institution_id AND r.status = 'signed')) OVER w AS confirmed
      FROM evidence.segment s
      JOIN package p ON p.id = s.evidence_package_id AND p.institution_id = s.institution_id
    WINDOW w AS (ORDER BY s.sequence_from)
  )
  SELECT l.evidence_package_id, l.segment_hash, l.place::integer
    FROM listed l WHERE l.confirmed
   ORDER BY l.place DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.evidence_package_mark(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.evidence_package_mark(text) TO ductus_identity;

SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.work_grade
  ADD COLUMN evidence_package_id text,
  ADD COLUMN evidence_segment_hash text,
  ADD COLUMN evidence_segment_count integer;
ALTER TABLE collaboration.work_grade
  ADD CONSTRAINT work_grade_evidence_mark_check CHECK (
    (evidence_package_id IS NULL AND evidence_segment_hash IS NULL
      AND evidence_segment_count IS NULL)
    OR (published AND evidence_package_id IS NOT NULL
      AND evidence_segment_hash IS NOT NULL AND evidence_segment_hash ~ '^[0-9a-f]{64}$'
      AND evidence_segment_count IS NOT NULL AND evidence_segment_count > 0)) NOT VALID;
-- The new columns are NULL in every row, so the check reads the table once and briefly.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE collaboration.work_grade VALIDATE CONSTRAINT work_grade_evidence_mark_check;

CREATE FUNCTION collaboration.work_grade_mark() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  NEW.evidence_package_id := NULL;
  NEW.evidence_segment_hash := NULL;
  NEW.evidence_segment_count := NULL;
  IF NEW.published THEN
    SELECT m.evidence_package_id, m.segment_hash, m.segment_count
      INTO NEW.evidence_package_id, NEW.evidence_segment_hash, NEW.evidence_segment_count
      FROM app.evidence_package_mark(NEW.document_id) m;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION collaboration.work_grade_mark() FROM PUBLIC;
CREATE TRIGGER work_grade_mark BEFORE INSERT ON collaboration.work_grade
  FOR EACH ROW EXECUTE FUNCTION collaboration.work_grade_mark();

CREATE FUNCTION collaboration.read_work_grade_marks(p_document_id text)
RETURNS TABLE(grade_id uuid, published_at timestamptz, evidence_package_id text,
              segment_hash text, segment_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_actor FROM institution.require_actor() r;
  RETURN QUERY
    SELECT g.id, g.recorded_at, g.evidence_package_id, g.evidence_segment_hash,
           g.evidence_segment_count
      FROM collaboration.work_grade g
     WHERE g.document_id = p_document_id AND g.institution_id = v_actor.institution_id
       AND g.owner_id = v_actor.user_id AND g.published AND g.evidence_package_id IS NOT NULL
     ORDER BY g.recorded_at, g.id;
END
$$;
REVOKE ALL ON FUNCTION collaboration.read_work_grade_marks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION collaboration.read_work_grade_marks(text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_work_grade_marks(text);
DROP TRIGGER work_grade_mark ON collaboration.work_grade;
DROP FUNCTION collaboration.work_grade_mark();
ALTER TABLE collaboration.work_grade
  DROP CONSTRAINT work_grade_evidence_mark_check,
  DROP COLUMN evidence_package_id,
  DROP COLUMN evidence_segment_hash,
  DROP COLUMN evidence_segment_count;
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.evidence_package_mark(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
