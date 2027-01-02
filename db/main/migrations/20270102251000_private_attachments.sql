-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_evidence;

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
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.reviewed_work_image(p_assignment uuid,p_principals uuid[],p_image uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT app.submitted_picture(p_assignment,p_principals,p_image,'infinity'::timestamptz)
    OR EXISTS (
      SELECT 1 FROM app.current_actor() a
      JOIN collaboration.milestone_version m ON m.institution_id = a.institution_id
      JOIN collaboration.milestone_version_share s ON s.institution_id = m.institution_id AND s.version_id = m.version_id
      WHERE m.assignment_id = p_assignment AND m.owner_id = ANY(p_principals)
        AND collaboration.actor_role(m.institution_id,m.assignment_id,m.owner_id) = 'teacher'
        AND CASE WHEN strpos(m.content,p_image::text) > 0 AND pg_catalog.pg_input_is_valid(m.content,'jsonb')
                 THEN jsonb_path_exists(m.content::jsonb,
                   'strict $.** ? (@.type == "image" && @.attachmentId == $id)',
                   jsonb_build_object('id',p_image::text),true)
                 ELSE false END)
$$;
REVOKE ALL ON FUNCTION institution.reviewed_work_image(uuid,uuid[],uuid) FROM PUBLIC;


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
        ON f.id = w.id
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_student
       AND (v_needed = 'student'
            OR (institution.actor_reads_student_row(p_assignment_id, v_student, w.created_at, w.created_at, v_works)
                AND institution.reviewed_work_image(p_assignment_id,v_works,w.id)))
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
    IF NOT institution.reviewed_work_image(v_row.assignment_id,
      institution.actor_student_works(v_row.assignment_id,v_row.student_id),v_row.id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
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
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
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
DROP FUNCTION institution.reviewed_work_image(uuid,uuid[],uuid);
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.reviewed_attachment_cutoffs(uuid,uuid);
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
