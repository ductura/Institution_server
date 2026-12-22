-- migrate:up
-- An imported version sent twice is kept once. The rows are append-only and their primary key is
-- chosen by the server, so that key is the request key here: the server derives import_id and
-- version_id from the route, the work and the key of the request, and these functions answer a repeat
-- with the row already written. Nothing expires: the row itself is the memory.
--   The right to the work and its state are checked first, for a repeat as well.
--   Another file under the same id is ZD409, as everywhere a request key meets other content.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.prepare_import_once(
  p_document_id text, p_import_id uuid, p_manifest text, p_manifest_sha256 text, p_file_name text
) RETURNS TABLE (outcome text, base_revision bigint, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO v_scope FROM collaboration.import_owner_scope(p_document_id);
  -- Orders a repeat after the request it repeats; the lock on the document is shared and does not.
  PERFORM pg_advisory_xact_lock(hashtextextended('import_event:' || p_import_id, 0));
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF collaboration.work_takes_import(p_document_id, v_scope.assignment_id, v_scope.institution_id) THEN
    RETURN QUERY
      SELECT 'prepared'::text, e.base_revision, e.prepared_at
        FROM collaboration.import_event e
       WHERE e.import_id = p_import_id AND e.institution_id = v_scope.institution_id
         AND e.document_id = p_document_id AND e.owner_id = v_scope.owner_id
         AND e.manifest_sha256 = p_manifest_sha256 AND e.manifest = p_manifest
         AND e.file_name IS NOT DISTINCT FROM p_file_name;
    IF FOUND THEN
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM collaboration.import_event e
                WHERE e.import_id = p_import_id AND e.institution_id = v_scope.institution_id
                  AND e.owner_id = v_scope.owner_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  RETURN QUERY SELECT p.outcome, p.base_revision, p.prepared_at
    FROM collaboration.prepare_import(
      p_document_id, p_import_id, p_manifest, p_manifest_sha256, p_file_name) p;
END
$$;

CREATE FUNCTION collaboration.prepare_milestone_version_once(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text,
  p_raw_byte_length integer, p_content text, p_content_sha256 text
) RETURNS TABLE (outcome text, prepared_at timestamptz, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_prepared_at timestamptz;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO v_scope
    FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  IF p_version_id IS NOT NULL AND NOT app.document_submitted(p_document_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('milestone_version:' || p_version_id, 0));
    SELECT v.prepared_at INTO v_prepared_at
      FROM collaboration.milestone_version v
     WHERE v.version_id = p_version_id AND v.institution_id = v_scope.institution_id
       AND v.document_id = p_document_id AND v.owner_id = v_scope.owner_id
       AND v.milestone_id = p_milestone_id AND v.file_format = p_file_format
       AND v.raw_byte_length = p_raw_byte_length AND v.content_sha256 = p_content_sha256
       AND v.content = p_content;
    IF FOUND THEN
      RETURN QUERY SELECT 'prepared'::text, v_prepared_at, true;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM collaboration.milestone_version v
                WHERE v.version_id = p_version_id AND v.institution_id = v_scope.institution_id
                  AND v.owner_id = v_scope.owner_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  RETURN QUERY SELECT p.outcome, p.prepared_at, false
    FROM collaboration.prepare_milestone_version(
      p_document_id, p_milestone_id, p_version_id, p_file_format, p_raw_byte_length, p_content,
      p_content_sha256) p;
END
$$;

-- p_next_version_id is the id that the item after the last one would have. A row with that id means
-- that the key was first used for a longer list, so this list is other content.
CREATE FUNCTION collaboration.prepare_cloud_milestone_version_once(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text,
  p_raw_byte_length integer, p_content text, p_content_sha256 text, p_provider text,
  p_provider_saved_at timestamptz, p_next_version_id uuid
) RETURNS TABLE (outcome text, prepared_at timestamptz, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scope record;
  v_prepared_at timestamptz;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO v_scope
    FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  IF p_version_id IS NOT NULL AND NOT app.document_submitted(p_document_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('milestone_version:' || p_version_id, 0));
    IF EXISTS (SELECT 1 FROM collaboration.milestone_version v
                WHERE v.version_id = p_next_version_id AND v.institution_id = v_scope.institution_id
                  AND v.owner_id = v_scope.owner_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
    SELECT v.prepared_at INTO v_prepared_at
      FROM collaboration.milestone_version v
      JOIN collaboration.milestone_version_cloud_source s ON s.version_id = v.version_id
     WHERE v.version_id = p_version_id AND v.institution_id = v_scope.institution_id
       AND v.document_id = p_document_id AND v.owner_id = v_scope.owner_id
       AND v.milestone_id = p_milestone_id AND v.file_format = p_file_format
       AND v.raw_byte_length = p_raw_byte_length AND v.content_sha256 = p_content_sha256
       AND v.content = p_content
       AND s.provider = p_provider AND s.provider_saved_at = p_provider_saved_at;
    IF FOUND THEN
      RETURN QUERY SELECT 'prepared'::text, v_prepared_at, true;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM collaboration.milestone_version v
                WHERE v.version_id = p_version_id AND v.institution_id = v_scope.institution_id
                  AND v.owner_id = v_scope.owner_id) THEN
      RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
    END IF;
  END IF;
  RETURN QUERY SELECT p.outcome, p.prepared_at, false
    FROM collaboration.prepare_cloud_milestone_version(
      p_document_id, p_milestone_id, p_version_id, p_file_format, p_raw_byte_length, p_content,
      p_content_sha256, p_provider, p_provider_saved_at) p;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.prepare_import_once(text, uuid, text, text, text),
  collaboration.prepare_milestone_version_once(text, uuid, uuid, text, integer, text, text),
  collaboration.prepare_cloud_milestone_version_once(
    text, uuid, uuid, text, integer, text, text, text, timestamptz, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.prepare_import_once(text, uuid, text, text, text),
  collaboration.prepare_milestone_version_once(text, uuid, uuid, text, integer, text, text),
  collaboration.prepare_cloud_milestone_version_once(
    text, uuid, uuid, text, integer, text, text, text, timestamptz, uuid)
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.prepare_cloud_milestone_version_once(
  text, uuid, uuid, text, integer, text, text, text, timestamptz, uuid);
DROP FUNCTION collaboration.prepare_milestone_version_once(text, uuid, uuid, text, integer, text, text);
DROP FUNCTION collaboration.prepare_import_once(text, uuid, text, text, text);
RESET ROLE;
