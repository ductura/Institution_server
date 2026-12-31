-- migrate:up
-- TEH-140: the rest of a person's own data export. Until now it held the
-- submitted texts and, for a work never submitted, its last saved version.
-- These four reads add what else the person put into their works:
--
--   app.worker_own_student_data_export_pictures              the pictures in the text
--   app.worker_own_student_data_export_drawings              their drawings, every version
--   app.worker_own_student_data_export_research_attachments  data sets, questionnaires and code,
--                                                            with every description
--   app.worker_own_student_data_export_versions              the saved versions of each individual work
--
-- Files: only those the person uploaded, also for a team's assignment.
-- Versions: the list the person already sees in the work, by the same rule as
-- app.work_version_rows (never revision 0, never one later than a standing
-- submission), with the time to the minute. A team's shared document has
-- none: its versions would show how the others worked (C-23).
--
-- All four take the export alone; the institution and the person come from
-- app.own_student_data_export_subject, so nothing is returned once the export
-- is not approved or is not a self export. Nothing existing changes.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.worker_own_student_data_export_pictures(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, attachment_id uuid, media_type text, byte_size integer, sha256 text,
               pixel_width integer, pixel_height integer, storage_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.assignment_id, a.id, a.media_type, a.byte_size, a.sha256, a.pixel_width, a.pixel_height, a.storage_ref
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN institution.work_attachment a ON a.institution_id = x.institution_id AND a.student_id = x.student_id
   ORDER BY a.assignment_id, a.created_at, a.id
$$;

-- One row per version. The preview is null when the file is its own image.
CREATE FUNCTION app.worker_own_student_data_export_drawings(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, drawing_id uuid, title text, version integer, summary text,
               saved_minute timestamptz, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, preview_media_type text, preview_byte_size integer, preview_sha256 text,
               preview_storage_ref text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.assignment_id, d.id, d.title, v.version, v.summary,
         pg_catalog.date_trunc('minute', v.created_at, 'UTC'), v.file_name, v.media_type, v.byte_size, v.sha256,
         v.storage_ref, p.media_type, p.byte_size, p.sha256, p.storage_ref
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN institution.work_drawing d ON d.institution_id = x.institution_id AND d.student_id = x.student_id
    JOIN institution.work_drawing_version v ON v.drawing_id = d.id AND v.institution_id = d.institution_id
    LEFT JOIN LATERAL (
      SELECT v.preview_media_type, v.preview_byte_size, v.preview_sha256, v.preview_storage_ref
       WHERE v.preview_storage_ref <> v.storage_ref) p (media_type, byte_size, sha256, storage_ref) ON true
   ORDER BY d.assignment_id, d.created_at, d.id, v.version
$$;

-- One row per description.
CREATE FUNCTION app.worker_own_student_data_export_research_attachments(p_export_id uuid)
RETURNS TABLE (assignment_id uuid, attachment_id uuid, kind text, file_name text, media_type text,
               byte_size integer, sha256 text, storage_ref text, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               saved_minute timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.assignment_id, a.id, a.kind, a.file_name, a.media_type, a.byte_size, a.sha256, a.storage_ref,
         v.version, v.title, v.authors, v.year, v.version_label, v.description, v.license, v.included,
         pg_catalog.date_trunc('minute', v.recorded_at, 'UTC')
    FROM app.own_student_data_export_subject(p_export_id) x
    JOIN institution.research_attachment a ON a.institution_id = x.institution_id AND a.student_id = x.student_id
    JOIN institution.research_attachment_version v
      ON v.attachment_id = a.id AND v.institution_id = a.institution_id
   ORDER BY a.assignment_id, a.created_at, a.id, v.version
$$;

REVOKE ALL ON FUNCTION app.worker_own_student_data_export_pictures(uuid),
  app.worker_own_student_data_export_drawings(uuid),
  app.worker_own_student_data_export_research_attachments(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_pictures(uuid),
  app.worker_own_student_data_export_drawings(uuid),
  app.worker_own_student_data_export_research_attachments(uuid) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- Every version is listed. Every accepted save is a version, so the texts
-- together can be far larger than a package: body is null for those past
-- p_body_bytes, counted over the whole export with 4096 for each, so many
-- short texts are bounded too. The versions a person marked (submitted, named
-- or restored) come first, then the newest.
CREATE FUNCTION app.worker_own_student_data_export_versions(p_export_id uuid, p_body_bytes bigint)
RETURNS TABLE (document_id text, revision bigint, saved_minute timestamptz, content_sha256 text, name text,
               restored_from_revision bigint, submitted boolean, body text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH work AS MATERIALIZED (
    SELECT l.document_id, x.institution_id,
           ARRAY(SELECT s.revision
                   FROM evidence.submission_request q
                   JOIN evidence.submission s
                     ON s.submission_request_id = q.id AND s.institution_id = q.institution_id
                  WHERE q.document_id = l.document_id AND q.institution_id = x.institution_id
                    AND NOT evidence.submission_withdrawn(s.id)) AS submitted
      FROM app.own_student_data_export_subject(p_export_id) x
     CROSS JOIN LATERAL app.student_data_export_document_ids(p_export_id) l
     WHERE l.team_id IS NULL
  ), version AS (
    SELECT c.document_id, c.revision, pg_catalog.date_trunc('minute', c.created_at, 'UTC') AS saved_minute,
           c.content_hash, n.name, r.restored_from_revision, c.revision = ANY (w.submitted) AS submitted, c.body,
           sum(octet_length(c.body) + 4096) OVER (
             ORDER BY (c.revision = ANY (w.submitted) OR n.name IS NOT NULL OR r.revision IS NOT NULL) DESC,
                      c.created_at DESC, c.document_id, c.revision DESC
             ROWS UNBOUNDED PRECEDING) AS bytes
      FROM work w
      JOIN evidence.document_checkpoint c ON c.document_id = w.document_id AND c.institution_id = w.institution_id
      LEFT JOIN evidence.revision_point n
        ON n.document_id = c.document_id AND n.institution_id = c.institution_id AND n.revision = c.revision
      LEFT JOIN evidence.revision_restore r
        ON r.document_id = c.document_id AND r.institution_id = c.institution_id AND r.revision = c.revision
     WHERE c.revision > 0 AND NOT c.revision > ANY (w.submitted)
  )
  SELECT v.document_id, v.revision, v.saved_minute, v.content_hash, v.name, v.restored_from_revision, v.submitted,
         CASE WHEN v.bytes <= p_body_bytes THEN v.body END
    FROM version v
   ORDER BY v.document_id, v.revision
$$;
REVOKE ALL ON FUNCTION app.worker_own_student_data_export_versions(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_own_student_data_export_versions(uuid, bigint) TO ductus_worker;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.worker_own_student_data_export_versions(uuid, bigint);
RESET ROLE;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.worker_own_student_data_export_research_attachments(uuid);
DROP FUNCTION app.worker_own_student_data_export_drawings(uuid);
DROP FUNCTION app.worker_own_student_data_export_pictures(uuid);
RESET ROLE;
