-- migrate:up
-- TEH-88: what the file a picture was added from said about itself. The stored picture holds no metadata
-- (server/http/attachments/metadata.ts), so whoever gets a copy of it gets none. The server notes the SHA-256 of
-- the file received, the time the camera wrote in it and which kinds of data were taken out; never the location
-- or the name of the device. Nothing checks that the time is true: it is what the file said.
--
--   institution.work_attachment_origin   one row per picture, never changed or removed. A picture added before
--                                        this table, and an SVG, have none
--   institution.add_attachment_origin    the author of the picture, while it is being added. The first file wins:
--                                        another file that ends up as the same stored picture changes nothing
--   institution.my_attachment_origins    the author's own list; no other reader of the work has a way to it
--
-- ZD401 no session, ZD403 no relation or not an own attachment (one answer), ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.work_attachment_origin (
  attachment_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  original_sha256 text NOT NULL CHECK (original_sha256 ~ '^[0-9a-f]{64}$'),
  -- The clock of the camera: the file does not say in which zone, so none is claimed.
  -- squawk-ignore prefer-timestamp-tz
  taken_at timestamp,
  removed text[] NOT NULL CHECK (removed <@ ARRAY['location', 'device', 'time', 'other']
                                 AND array_position(removed, NULL) IS NULL AND cardinality(removed) <= 4),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (attachment_id, institution_id) REFERENCES institution.work_attachment (id, institution_id)
);
ALTER TABLE institution.work_attachment_origin ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.work_attachment_origin FORCE ROW LEVEL SECURITY;
CREATE POLICY work_attachment_origin_owner ON institution.work_attachment_origin
  TO ductus_identity USING (true) WITH CHECK (true);
CREATE TRIGGER work_attachment_origin_immutable BEFORE UPDATE OR DELETE ON institution.work_attachment_origin
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_work_attachment_change();
CREATE TRIGGER work_attachment_origin_no_truncate BEFORE TRUNCATE ON institution.work_attachment_origin
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_work_attachment_change();

CREATE FUNCTION institution.add_attachment_origin(p_attachment_id uuid, p_original_sha256 text, p_taken_at timestamp,
                                                  p_removed text[])
RETURNS TABLE (attachment_id uuid, created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_picture institution.work_attachment;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  SELECT * INTO v_picture FROM institution.work_attachment w
   WHERE w.id = p_attachment_id AND w.institution_id = v_institution AND w.student_id = v_user;
  IF NOT FOUND OR institution.work_source_access(v_picture.assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_picture.media_type NOT IN ('image/png', 'image/jpeg')
     OR NOT coalesce(p_original_sha256 ~ '^[0-9a-f]{64}$', false)
     OR NOT coalesce(p_taken_at BETWEEN '1900-01-01' AND '9999-12-31 23:59:59', p_taken_at IS NULL)
     OR NOT coalesce(p_removed <@ ARRAY['location', 'device', 'time', 'other']
                     AND array_position(p_removed, NULL) IS NULL AND cardinality(p_removed) <= 4, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.work_attachment_origin (attachment_id, institution_id, original_sha256, taken_at, removed)
  VALUES (p_attachment_id, v_institution, p_original_sha256, p_taken_at, p_removed)
  ON CONFLICT (attachment_id) DO NOTHING;
  RETURN QUERY SELECT p_attachment_id, FOUND;
END
$$;

-- The caller's own pictures in this work, oldest first; in a shared document no one else's.
CREATE FUNCTION institution.my_attachment_origins(p_assignment_id uuid)
RETURNS TABLE (attachment_id uuid, original_sha256 text, taken_at text, removed text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT o.attachment_id, o.original_sha256, pg_catalog.to_char(o.taken_at, 'YYYY-MM-DD"T"HH24:MI:SS'), o.removed
      FROM institution.work_attachment_origin o
      JOIN institution.work_attachment w ON w.id = o.attachment_id
     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id AND w.student_id = v_user
     ORDER BY w.created_at, w.id;
END
$$;

REVOKE ALL ON FUNCTION institution.add_attachment_origin(uuid, text, timestamp, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.my_attachment_origins(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.add_attachment_origin(uuid, text, timestamp, text[]) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.my_attachment_origins(uuid) TO ductus_app;

-- The rows leave with the institution, as the attachments do.
DO $$
DECLARE
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
  v_line text := '    (''institution.work_attachment_blur'', 11, ''{}''::text[]),' || E'\n';
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'TEH-88: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line,
    v_line || '    (''institution.work_attachment_origin'', 11, ''{}''::text[]),' || E'\n');
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure),
    '    (''institution.work_attachment_origin'', 11, ''{}''::text[]),' || E'\n', '');
END
$$;
DROP FUNCTION institution.my_attachment_origins(uuid);
DROP FUNCTION institution.add_attachment_origin(uuid, text, timestamp, text[]);
DROP TABLE institution.work_attachment_origin;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
RESET ROLE;
