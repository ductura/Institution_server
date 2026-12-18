-- migrate:up
-- SLIKA-SVG-SRV (Daniel 18. 12. 2026., Ductus#2074): an image of a student's
-- work may also be an SVG. The server never keeps an SVG as it came: it is
-- written again from an allow-list before it is stored (server/import/svg),
-- so nothing in the stored file runs or fetches. The record only learns the
-- third file type, with a smaller bound of its own: at most 512 KiB.
-- Everything else of 20261120233000 stays: append-only, the same relation
-- check, the same bounds per work (200 attachments, 100 MiB together), the
-- same errors (ZD401, ZD403, ZD422). The function keeps its signature, so
-- the grants and the access matrix stay as they are.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The drop and the wider CHECK replace one constraint in the migration's one
-- transaction: there is no window without it, and validating at once only
-- scans institution.work_attachment under the lock this transaction holds
-- (as 20261101210000). The new bound holds for every row already there,
-- since none is an SVG.
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.work_attachment DROP CONSTRAINT work_attachment_media_type_check;
ALTER TABLE institution.work_attachment
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_attachment_media_type_check
  CHECK (media_type IN ('image/png', 'image/jpeg', 'image/svg+xml'));
ALTER TABLE institution.work_attachment
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_attachment_svg_size_check
  CHECK (media_type <> 'image/svg+xml' OR byte_size <= 524288);

CREATE OR REPLACE FUNCTION institution.add_work_attachment(p_assignment_id uuid, p_media_type text, p_byte_size integer,
                                                p_sha256 text, p_storage_ref text,
                                                p_pixel_width integer DEFAULT NULL,
                                                p_pixel_height integer DEFAULT NULL)
RETURNS TABLE (id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer,
               pixel_height integer, storage_ref text, created_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(p_media_type IN ('image/png', 'image/jpeg', 'image/svg+xml'), false)
     OR NOT coalesce(p_byte_size BETWEEN 1 AND 5242880, false)
     OR (p_media_type = 'image/svg+xml' AND p_byte_size > 524288)
     OR NOT coalesce(p_sha256 ~ '^[0-9a-f]{64}$', false)
     OR NOT coalesce(char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$', false)
     OR (p_pixel_width IS NULL) <> (p_pixel_height IS NULL)
     OR NOT coalesce(p_pixel_width BETWEEN 1 AND 20000 AND p_pixel_height BETWEEN 1 AND 20000, p_pixel_width IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('work_attachment:' || p_assignment_id || ':' || v_user, 0));
  RETURN QUERY
    SELECT w.id, w.media_type, w.byte_size, w.sha256, w.pixel_width, w.pixel_height, w.storage_ref,
           w.created_at, false
      FROM institution.work_attachment w
     WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.sha256 = p_sha256;
  IF FOUND THEN
    RETURN;
  END IF;
  IF (SELECT count(*) >= 200 OR coalesce(sum(w.byte_size), 0) + p_byte_size > 104857600
        FROM institution.work_attachment w
       WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_attachment AS w
      (institution_id, assignment_id, student_id, media_type, byte_size, sha256, pixel_width, pixel_height,
       storage_ref)
    VALUES (v_institution, p_assignment_id, v_user, p_media_type, p_byte_size, p_sha256, p_pixel_width,
            p_pixel_height, p_storage_ref)
    RETURNING w.id, w.media_type, w.byte_size, w.sha256, w.pixel_width, w.pixel_height, w.storage_ref,
              w.created_at, true;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- An SVG row already stored keeps the wider check from going back.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION institution.add_work_attachment(p_assignment_id uuid, p_media_type text, p_byte_size integer,
                                                p_sha256 text, p_storage_ref text,
                                                p_pixel_width integer DEFAULT NULL,
                                                p_pixel_height integer DEFAULT NULL)
RETURNS TABLE (id uuid, media_type text, byte_size integer, sha256 text, pixel_width integer,
               pixel_height integer, storage_ref text, created_at timestamptz, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT coalesce(p_media_type IN ('image/png', 'image/jpeg'), false)
     OR NOT coalesce(p_byte_size BETWEEN 1 AND 5242880, false)
     OR NOT coalesce(p_sha256 ~ '^[0-9a-f]{64}$', false)
     OR NOT coalesce(char_length(p_storage_ref) <= 1024 AND p_storage_ref ~ '^[!-~]+$', false)
     OR (p_pixel_width IS NULL) <> (p_pixel_height IS NULL)
     OR NOT coalesce(p_pixel_width BETWEEN 1 AND 20000 AND p_pixel_height BETWEEN 1 AND 20000, p_pixel_width IS NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('work_attachment:' || p_assignment_id || ':' || v_user, 0));
  RETURN QUERY
    SELECT w.id, w.media_type, w.byte_size, w.sha256, w.pixel_width, w.pixel_height, w.storage_ref,
           w.created_at, false
      FROM institution.work_attachment w
     WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user AND w.sha256 = p_sha256;
  IF FOUND THEN
    RETURN;
  END IF;
  IF (SELECT count(*) >= 200 OR coalesce(sum(w.byte_size), 0) + p_byte_size > 104857600
        FROM institution.work_attachment w
       WHERE w.assignment_id = p_assignment_id AND w.student_id = v_user) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.work_attachment AS w
      (institution_id, assignment_id, student_id, media_type, byte_size, sha256, pixel_width, pixel_height,
       storage_ref)
    VALUES (v_institution, p_assignment_id, v_user, p_media_type, p_byte_size, p_sha256, p_pixel_width,
            p_pixel_height, p_storage_ref)
    RETURNING w.id, w.media_type, w.byte_size, w.sha256, w.pixel_width, w.pixel_height, w.storage_ref,
              w.created_at, true;
END
$$;
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.work_attachment DROP CONSTRAINT work_attachment_svg_size_check;
-- squawk-ignore ban-drop-constraint
ALTER TABLE institution.work_attachment DROP CONSTRAINT work_attachment_media_type_check;
ALTER TABLE institution.work_attachment
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT work_attachment_media_type_check CHECK (media_type IN ('image/png', 'image/jpeg'));
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
