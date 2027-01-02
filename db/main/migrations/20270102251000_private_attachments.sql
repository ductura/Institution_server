-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

-- The timestamp cutoff is valid only when publishing and writing a blur
-- serialize. Use the assignment, since a team submission can include a
-- different member's picture. Shared publication locks do not block other
-- publishers. The blur writer records its clock time after the lock.
DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['app.record_submission(uuid,text)', $old$  INSERT INTO evidence.submission ($old$, $new$  -- Serialize the publication timestamp with blur links on the assignment.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'work_attachment_publication:' || v_request.assignment_id::text, 0));
  INSERT INTO evidence.submission ($new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF (length(definition) - length(replace(definition,change[2],''))) <> length(change[2]) THEN
      RAISE EXCEPTION 'expected one publication step in %', change[1];
    END IF;
    EXECUTE replace(definition,change[2],change[3]);
  END LOOP;
END
$patch$;

-- Each confirmed, unwithdrawn attempt fixes which version of its package
-- existed when submission was recorded. Waiting attempts grant no access.
CREATE FUNCTION app.reviewed_attachment_cutoffs(p_assignment uuid,p_student uuid)
RETURNS SETOF timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.recorded_at
    FROM app.current_actor() a
    JOIN evidence.submission s ON s.institution_id = a.institution_id
    JOIN evidence.submission_receipt r ON r.submission_id = s.id
      AND r.institution_id = s.institution_id AND r.principal_id = s.principal_id
   WHERE s.assignment_id = p_assignment AND s.principal_id = p_student
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w WHERE w.submission_id = s.id)
$$;
REVOKE ALL ON FUNCTION app.reviewed_attachment_cutoffs(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reviewed_attachment_cutoffs(uuid,uuid) TO ductus_identity;
-- The latest available snapshot can authorize a newer blur for the same ID.
-- An ID-only request must prefer the blur when that snapshot allows it.
CREATE FUNCTION app.submitted_picture_cutoff(p_assignment uuid,p_principals uuid[],p_image uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT max(s.recorded_at)
    FROM app.current_actor() a
    JOIN evidence.submission s ON s.institution_id = a.institution_id
    JOIN evidence.submission_request q ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
    JOIN evidence.document_checkpoint c
      ON c.document_id = q.document_id AND c.institution_id = q.institution_id
     AND c.revision = q.revision AND c.content_hash = q.content_hash
   WHERE s.assignment_id = p_assignment AND s.principal_id = ANY(p_principals)
     AND NOT EXISTS (SELECT 1 FROM evidence.submission_withdrawal w
                      WHERE w.submission_id = s.id AND w.institution_id = s.institution_id)
     AND CASE WHEN strpos(c.body,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(c.body,'jsonb')
              THEN jsonb_path_exists(c.body::jsonb,
                'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                jsonb_build_object('id',p_image::text),true)
              ELSE false END
$$;
REVOKE ALL ON FUNCTION app.submitted_picture_cutoff(uuid,uuid[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submitted_picture_cutoff(uuid,uuid[],uuid) TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['institution.add_attachment_blur(uuid,uuid,uuid)', $old$  INSERT INTO institution.work_attachment_blur (copy_id, original_id, institution_id) VALUES (p_copy_id, p_original_id, v_institution);$old$, $new$  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'work_attachment_publication:' || p_assignment_id::text, 0));
  INSERT INTO institution.work_attachment_blur (copy_id, original_id, institution_id, created_at)
  VALUES (p_copy_id, p_original_id, v_institution, pg_catalog.clock_timestamp());$new$],
    ARRAY['collaboration.share_milestone_version(text,uuid,uuid)', $old$  INSERT INTO collaboration.milestone_version_share (version_id, institution_id, document_id, owner_id, shared_at)$old$, $new$  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'work_attachment_publication:' || scope.assignment_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO collaboration.milestone_version_share (version_id, institution_id, document_id, owner_id, shared_at)$new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF (length(definition) - length(replace(definition,change[2],''))) <> length(change[2]) THEN
      RAISE EXCEPTION 'expected one publication step in %', change[1];
    END IF;
    EXECUTE replace(definition,change[2],change[3]);
  END LOOP;
END
$patch$;

CREATE FUNCTION institution.reviewed_work_image(p_assignment uuid,p_principals uuid[],p_image uuid)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT greatest(app.submitted_picture_cutoff(p_assignment,p_principals,p_image), (
      SELECT max(s.shared_at) FROM app.current_actor() a
      JOIN collaboration.milestone_version m ON m.institution_id = a.institution_id
      JOIN collaboration.milestone_version_share s ON s.institution_id = m.institution_id AND s.version_id = m.version_id
      WHERE m.assignment_id = p_assignment AND m.owner_id = ANY(p_principals)
        AND collaboration.actor_role(m.institution_id,m.assignment_id,m.owner_id) = 'teacher'
        AND CASE WHEN strpos(m.content,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(m.content,'jsonb')
                 THEN jsonb_path_exists(m.content::jsonb,
                   'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                   jsonb_build_object('id',p_image::text),true)
                 ELSE false END))
$$;
REVOKE ALL ON FUNCTION institution.reviewed_work_image(uuid,uuid[],uuid) FROM PUBLIC;

-- The copy inherits access only through the image ID in the snapshot. Its
-- own ID still requires separate snapshot authorization.
CREATE FUNCTION institution.reviewed_work_image_file(p_image uuid,p_cutoff timestamptz)
RETURNS uuid LANGUAGE sql STABLE STRICT SET search_path = ''
AS $$
  SELECT coalesce((
    SELECT b.copy_id FROM institution.work_attachment w
    LEFT JOIN institution.work_attachment_blur x ON x.copy_id = w.id AND x.institution_id = w.institution_id
    JOIN institution.work_attachment_blur b ON b.institution_id = w.institution_id
      AND b.original_id = coalesce(x.original_id,w.id) AND b.position > coalesce(x.position,0)
    WHERE w.id = p_image AND b.created_at <= p_cutoff
    ORDER BY b.position DESC LIMIT 1
  ),p_image)
$$;
REVOKE ALL ON FUNCTION institution.reviewed_work_image_file(uuid,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION institution.work_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer, pixel_height integer,
               storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
  v_works uuid[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed = 'reader' THEN
    v_works := institution.actor_student_works(p_assignment_id, v_student);
  END IF;
  RETURN QUERY
    SELECT w.id, f.media_type, f.byte_size, w.sha256, f.pixel_width, f.pixel_height, f.storage_ref, w.created_at,
           EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = f.id)
      FROM institution.work_attachment w
      JOIN institution.work_attachment f
        ON f.id = CASE WHEN v_needed = 'student' THEN w.id
                       WHEN institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at, v_works)
                       THEN institution.reviewed_work_image_file(w.id,
                              institution.reviewed_work_image(p_assignment_id,v_works,w.id)) END
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
     ORDER BY w.created_at, w.id;
END
$$;

CREATE OR REPLACE FUNCTION institution.read_work_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, assignment_id uuid, student_id uuid, media_type text, byte_size integer, sha256 text,
               pixel_width integer, pixel_height integer, storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.work_attachment w
   WHERE w.id = p_attachment_id AND w.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, v_row.created_at, v_row.created_at)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed <> 'student' THEN
    SELECT * INTO v_row FROM institution.work_attachment w
     WHERE w.id = institution.reviewed_work_image_file(v_row.id,
       institution.reviewed_work_image(v_row.assignment_id,
         institution.actor_student_works(v_row.assignment_id,v_row.student_id),v_row.id));
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
  END IF;
  RETURN QUERY SELECT p_attachment_id, v_row.assignment_id, v_row.student_id, v_row.media_type, v_row.byte_size,
                      v_row.sha256, v_row.pixel_width, v_row.pixel_height, v_row.storage_ref, v_row.created_at,
                      EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = v_row.id);
END
$$;

CREATE OR REPLACE FUNCTION institution.research_attachment_rows(p_assignment_id uuid, p_student_id uuid,
                                                    p_attachment_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT a.id, a.kind, a.file_name, a.media_type, a.byte_size, a.sha256, a.storage_ref, a.created_at,
         v.version, v.title, v.authors, v.year, v.version_label, v.description, v.license, v.included,
         v.recorded_at
    FROM institution.research_attachment a
    JOIN LATERAL (SELECT * FROM institution.research_attachment_version x
                   WHERE x.attachment_id = a.id AND x.institution_id = a.institution_id
                     AND ((SELECT a.user_id FROM app.current_actor() a) = p_student_id
                       OR (x.included AND EXISTS (
                         SELECT 1 FROM app.reviewed_attachment_cutoffs(p_assignment_id,p_student_id) cutoff
                          WHERE x.recorded_at <= cutoff
                            AND NOT EXISTS (SELECT 1 FROM institution.research_attachment_version newer
                             WHERE newer.attachment_id = x.attachment_id AND newer.institution_id = x.institution_id
                               AND newer.version > x.version AND newer.recorded_at <= cutoff))))
                   ORDER BY x.version DESC LIMIT 1) v ON true
   WHERE a.institution_id = (SELECT r.institution_id FROM institution.require_actor() r)
     AND a.assignment_id = p_assignment_id
     AND a.student_id = p_student_id AND (p_attachment_id IS NULL OR a.id = p_attachment_id)
   ORDER BY a.created_at, a.id
$$;

CREATE OR REPLACE FUNCTION institution.read_research_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz, assignment_id uuid, student_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.research_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.research_attachment a
   WHERE a.id = p_attachment_id AND a.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.*, v_row.assignment_id, v_row.student_id
    FROM institution.research_attachment_rows(v_row.assignment_id, v_row.student_id, v_row.id) r;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403'; END IF;
END
$$;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, collaboration TO ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.work_attachments(p_assignment_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer, pixel_height integer,
               storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
  v_works uuid[];
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed = 'reader' THEN
    v_works := institution.actor_student_works(p_assignment_id, v_student);
  END IF;
  RETURN QUERY
    SELECT w.id, f.media_type, f.byte_size, w.sha256, f.pixel_width, f.pixel_height, f.storage_ref, w.created_at,
           EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = f.id)
      FROM institution.work_attachment w
      JOIN institution.work_attachment f
        ON f.id = CASE WHEN v_needed = 'student' THEN w.id
                       ELSE institution.attachment_served(p_assignment_id, v_works, w.id) END
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student'
            OR institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at, v_works))
     ORDER BY w.created_at, w.id;
END
$$;

CREATE OR REPLACE FUNCTION institution.read_work_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, assignment_id uuid, student_id uuid, media_type text, byte_size integer, sha256 text,
               pixel_width integer, pixel_height integer, storage_ref text, created_at timestamptz, blurred boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.work_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.work_attachment w
   WHERE w.id = p_attachment_id AND w.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed
     OR (v_needed <> 'student' AND NOT institution.actor_reads_student_row(v_row.assignment_id, v_row.student_id, v_row.created_at, v_row.created_at)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_needed <> 'student' THEN
    SELECT * INTO STRICT v_row FROM institution.work_attachment w
     WHERE w.id = institution.attachment_served(v_row.assignment_id,
                    institution.actor_student_works(v_row.assignment_id, v_row.student_id), v_row.id);
  END IF;
  RETURN QUERY SELECT p_attachment_id, v_row.assignment_id, v_row.student_id, v_row.media_type, v_row.byte_size,
                      v_row.sha256, v_row.pixel_width, v_row.pixel_height, v_row.storage_ref, v_row.created_at,
                      EXISTS (SELECT 1 FROM institution.work_attachment_blur b WHERE b.copy_id = v_row.id);
END
$$;

CREATE OR REPLACE FUNCTION institution.research_attachment_rows(p_assignment_id uuid, p_student_id uuid,
                                                    p_attachment_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT a.id, a.kind, a.file_name, a.media_type, a.byte_size, a.sha256, a.storage_ref, a.created_at,
         v.version, v.title, v.authors, v.year, v.version_label, v.description, v.license, v.included,
         v.recorded_at
    FROM institution.research_attachment a
    JOIN LATERAL (SELECT * FROM institution.research_attachment_version x
                   WHERE x.attachment_id = a.id AND x.institution_id = a.institution_id
                   ORDER BY x.version DESC LIMIT 1) v ON true
   WHERE a.institution_id = (SELECT r.institution_id FROM institution.require_actor() r)
     AND a.assignment_id = p_assignment_id
     AND a.student_id = p_student_id AND (p_attachment_id IS NULL OR a.id = p_attachment_id)
   ORDER BY a.created_at, a.id
$$;

CREATE OR REPLACE FUNCTION institution.read_research_attachment(p_attachment_id uuid)
RETURNS TABLE (id uuid, kind text, file_name text, media_type text, byte_size integer, sha256 text,
               storage_ref text, created_at timestamptz, version integer, title text, authors text[],
               year integer, version_label text, description text, license text, included boolean,
               recorded_at timestamptz, assignment_id uuid, student_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_row institution.research_attachment;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_row FROM institution.research_attachment a
   WHERE a.id = p_attachment_id AND a.institution_id = v_institution;
  v_needed := CASE WHEN v_row.student_id = v_user THEN 'student' ELSE 'reader' END;
  IF v_row.id IS NULL
     OR institution.work_source_access(v_row.assignment_id, v_row.student_id) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT r.*, v_row.assignment_id, v_row.student_id
    FROM institution.research_attachment_rows(v_row.assignment_id, v_row.student_id, v_row.id) r;
END
$$;
DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['institution.add_attachment_blur(uuid,uuid,uuid)', $old$  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'work_attachment_publication:' || p_assignment_id::text, 0));
  INSERT INTO institution.work_attachment_blur (copy_id, original_id, institution_id, created_at)
  VALUES (p_copy_id, p_original_id, v_institution, pg_catalog.clock_timestamp());$old$, $new$  INSERT INTO institution.work_attachment_blur (copy_id, original_id, institution_id) VALUES (p_copy_id, p_original_id, v_institution);$new$],
    ARRAY['collaboration.share_milestone_version(text,uuid,uuid)', $old$  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'work_attachment_publication:' || scope.assignment_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO collaboration.milestone_version_share (version_id, institution_id, document_id, owner_id, shared_at)$old$, $new$  INSERT INTO collaboration.milestone_version_share (version_id, institution_id, document_id, owner_id, shared_at)$new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF (length(definition) - length(replace(definition,change[2],''))) <> length(change[2]) THEN
      RAISE EXCEPTION 'expected one publication step in %', change[1];
    END IF;
    EXECUTE replace(definition,change[2],change[3]);
  END LOOP;
END
$patch$;
DROP FUNCTION institution.reviewed_work_image_file(uuid,timestamptz);
DROP FUNCTION institution.reviewed_work_image(uuid,uuid[],uuid);
SET LOCAL ROLE ductus_evidence;
DO $patch$
DECLARE
  change text[];
  definition text;
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY['app.record_submission(uuid,text)', $old$  -- Serialize the publication timestamp with blur links on the assignment.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
    'work_attachment_publication:' || v_request.assignment_id::text, 0));
  INSERT INTO evidence.submission ($old$, $new$  INSERT INTO evidence.submission ($new$]
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(change[1]::regprocedure);
    IF (length(definition) - length(replace(definition,change[2],''))) <> length(change[2]) THEN
      RAISE EXCEPTION 'expected one publication step in %', change[1];
    END IF;
    EXECUTE replace(definition,change[2],change[3]);
  END LOOP;
END
$patch$;
DROP FUNCTION app.submitted_picture_cutoff(uuid,uuid[],uuid);
DROP FUNCTION app.reviewed_attachment_cutoffs(uuid,uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, collaboration FROM ductus_identity;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
