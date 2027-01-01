-- TEH-135: the public check of a printed drawing. The print carries a QR with
-- the id of the drawing's version and the SHA-256 of that version's file;
-- whoever scans it, without a sign-in, learns only whether the two belong
-- together.
--
-- institution.public_work_drawing_match answers one boolean and nothing else:
-- no title, file name, image, person, work, time or version number, and no
-- error. An unknown version, another version's hash, the hash of the image
-- shown for a DWG or DXF, and a missing or malformed value are the same false,
-- so the answer does not tell that a version exists. It reads no session: the
-- answer is the same for everybody and gives no way into the work (D-09, C-23).
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION institution.public_work_drawing_match(p_version_id uuid, p_sha256 text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM institution.work_drawing_version v
                  WHERE v.id = p_version_id AND v.sha256 = p_sha256)
$$;
REVOKE ALL ON FUNCTION institution.public_work_drawing_match(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.public_work_drawing_match(uuid, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.public_work_drawing_match(uuid, text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
