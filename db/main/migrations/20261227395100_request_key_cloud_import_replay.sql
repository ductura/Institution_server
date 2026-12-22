-- migrate:up
-- An import of versions from a cloud drive spends the one consent it has (C-14) before anything is
-- read, so a repeat of it had no connection left and was refused instead of answered. With these two
-- functions the web process asks for the stored answer first:
--   keep_cloud_milestone_import_key remembers, in the transaction that keeps the versions, what was
--   asked under the key; read_cloud_milestone_import answers a repeat with the versions kept then.
--   The right to the work is checked first, for a repeat as well, and the key belongs to one person.
--   The request is known here by a digest alone: no file or version id of a provider is stored.
--   Past the retention of the key there is no stored answer, and a repeat needs a new consent.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION collaboration.keep_cloud_milestone_import_key(
  p_document_id text, p_milestone_id uuid, p_request_key uuid, p_request_digest text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  c_action CONSTANT text := 'work.cloud-imports.milestone-versions.post';
  v_replayed boolean;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  PERFORM 1 FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  IF p_request_key IS NULL OR p_request_digest IS NULL OR p_request_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = 'ZD422';
  END IF;
  SELECT t.replayed INTO v_replayed
    FROM institution.take_request_key(c_action, p_request_key, jsonb_build_object(
      'document', p_document_id, 'milestone', p_milestone_id, 'request', p_request_digest)) t;
  IF NOT v_replayed THEN
    PERFORM institution.record_request_key(c_action, p_request_key, NULL);
  END IF;
END
$$;

-- No row means that there is no stored answer: the key is new or past its retention, or the work was
-- submitted since. The import then goes on as a first one.
CREATE FUNCTION collaboration.read_cloud_milestone_import(
  p_document_id text, p_milestone_id uuid, p_request_key uuid, p_request_digest text,
  p_version_ids uuid[]
) RETURNS TABLE (
  version_id uuid, file_format text, raw_byte_length integer, content text, content_sha256 text,
  provider text, provider_saved_at timestamptz, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c_action CONSTANT text := 'work.cloud-imports.milestone-versions.post';
  v_scope record;
  v_replayed boolean;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO v_scope
    FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  IF p_request_key IS NULL OR p_request_digest IS NULL OR p_request_digest !~ '^[0-9a-f]{64}$'
     OR coalesce(cardinality(p_version_ids), 0) = 0 THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = 'ZD422';
  END IF;
  IF app.document_submitted(p_document_id) THEN
    RETURN;
  END IF;
  PERFORM 1 FROM institution.request_key k
    WHERE k.institution_id = v_scope.institution_id AND k.user_id = v_scope.owner_id
      AND k.action = c_action AND k.request_key = p_request_key AND k.recorded_at IS NOT NULL
      AND k.created_at > now() - institution.request_key_retention();
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT t.replayed INTO v_replayed
    FROM institution.take_request_key(c_action, p_request_key, jsonb_build_object(
      'document', p_document_id, 'milestone', p_milestone_id, 'request', p_request_digest)) t;
  IF NOT v_replayed THEN
    -- The key was purged between the two reads; nothing taken here may stay.
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN QUERY
    WITH kept AS (
      SELECT a.n, v.version_id, v.file_format, v.raw_byte_length, v.content, v.content_sha256,
             s.provider, s.provider_saved_at, v.prepared_at
        FROM unnest(p_version_ids) WITH ORDINALITY AS a(id, n)
        JOIN collaboration.milestone_version v ON v.version_id = a.id
        JOIN collaboration.milestone_version_cloud_source s ON s.version_id = v.version_id
       WHERE v.institution_id = v_scope.institution_id AND v.document_id = p_document_id
         AND v.milestone_id = p_milestone_id AND v.owner_id = v_scope.owner_id)
    SELECT k.version_id, k.file_format, k.raw_byte_length, k.content, k.content_sha256,
           k.provider, k.provider_saved_at, k.prepared_at
      FROM kept k
     WHERE (SELECT count(*) FROM kept) = cardinality(p_version_ids)
     ORDER BY k.n;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.keep_cloud_milestone_import_key(text, uuid, uuid, text),
  collaboration.read_cloud_milestone_import(text, uuid, uuid, text, uuid[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.keep_cloud_milestone_import_key(text, uuid, uuid, text),
  collaboration.read_cloud_milestone_import(text, uuid, uuid, text, uuid[])
  TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_cloud_milestone_import(text, uuid, uuid, text, uuid[]);
DROP FUNCTION collaboration.keep_cloud_milestone_import_key(text, uuid, uuid, text);
RESET ROLE;
