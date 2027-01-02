-- migrate:up
-- TEH-150: the worker reads which files the attachment storage has to hold, with the SHA-256 and the size recorded
-- when each was stored, so a changed or lost file is found before somebody needs it. Nothing else leaves: no name, no
-- work, no person. The pictures of a work, the research attachments, the drawings with their previews and the files of
-- a course week (one that is only a link has no file).
--
-- Pages follow storage_ref. WITH TIES: two rows that name one file with different sums stay on one page, so neither is
-- skipped. No new table, no existing function changes, nothing is written.

SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.worker_stored_files(p_after text, p_limit integer)
RETURNS TABLE (storage_ref text, sha256 text, byte_size integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT f.storage_ref, f.sha256, f.byte_size
    FROM (
      SELECT a.storage_ref, a.sha256, a.byte_size FROM institution.work_attachment a
      UNION
      SELECT r.storage_ref, r.sha256, r.byte_size FROM institution.research_attachment r
      UNION
      SELECT d.storage_ref, d.sha256, d.byte_size FROM institution.work_drawing_version d
      UNION
      SELECT p.preview_storage_ref, p.preview_sha256, p.preview_byte_size FROM institution.work_drawing_version p
      UNION
      SELECT m.storage_ref, m.sha256, m.byte_size FROM institution.course_week_material m
       WHERE m.storage_ref IS NOT NULL
    ) f
   WHERE p_after IS NULL OR f.storage_ref COLLATE "C" > p_after COLLATE "C"
   ORDER BY f.storage_ref COLLATE "C"
   FETCH FIRST least(greatest(coalesce(p_limit, 1), 1), 1000) ROWS WITH TIES
$$;
REVOKE ALL ON FUNCTION app.worker_stored_files(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_stored_files(text, integer) TO ductus_worker;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_stored_files(text, integer);
SET LOCAL ROLE ductus_migrator;
