-- migrate:up
-- PROC-DRIVE-SRV (Ductus#2064 NALOG; Ustav C-14 izvor 2, C-45; contract
-- docs/contracts/milestone-cloud-import-v1.md): the version history of one document of the
-- student's work imported from Google Drive (OneDrive stays off until Daniel decides). Each
-- imported version is a version of PROC-KT-SRV (20261221780000_milestone_import_version.sql),
-- confirmed with the same RPC; beside it, in its own table, the provider and the time the
-- provider states, so the version is shown as "Uvezeno iz Google Drivea" with that time and
-- never as writing in Ductura (C-45).
--
--   collaboration.milestone_version_cloud_source        one row per version, append only
--   collaboration.prepare_cloud_milestone_version       prepares the version and its source at once
--   collaboration.read_milestone_version_cloud_source   the source of one version the caller may see
--
-- What is kept, and nothing else (C-14 t. 5): the provider ('google' or 'microsoft') and the
-- provider's time of the version, cut to the whole minute. Never the provider's file id, file
-- name, account, e-mail or access token.
--
-- Who may (C-23, from the relation): preparing as prepare_milestone_version, only the student
-- owner of the work against a milestone of its assignment; the version and its source are
-- written in one transaction, so no imported version is without its source. Reading by the rule
-- of the list (C-4), except that the owner also sees a version not yet confirmed: the student
-- owner every own version; a teacher of the assignment only a version sent for review. Anybody
-- else and a missing work get ZD403 (the route's 404); a version the caller may not see and a
-- version not imported from a cloud return no row (the same 404). The read writes nothing.
-- Nothing is deleted: removing an imported version waits for Daniel's decision (C-14 izvor 2,
-- last sentence), so the table is append only like the version itself.
--
-- Errors carry no input: ZD401 no session, ZD403 not there or no part in it, ZD422 invalid input.

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.milestone_version_cloud_source (
  version_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  owner_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google', 'microsoft')),
  provider_saved_at timestamptz NOT NULL
    CHECK (provider_saved_at = date_trunc('minute', provider_saved_at)),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (version_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.milestone_version (version_id, institution_id, document_id, owner_id)
);
ALTER TABLE collaboration.milestone_version_cloud_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_version_cloud_source FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_version_cloud_source_owner ON collaboration.milestone_version_cloud_source
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.milestone_version_cloud_source FROM PUBLIC;

-- Append only, for every role and the owner too (the import's trigger function).
CREATE TRIGGER milestone_version_cloud_source_append_only BEFORE UPDATE OR DELETE
  ON collaboration.milestone_version_cloud_source
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_cloud_source_no_truncate BEFORE TRUNCATE
  ON collaboration.milestone_version_cloud_source
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();

-- The server stores the document v2 it read from a version the provider gave, with the
-- provider and its time: prepare_milestone_version's answer ('prepared' with the time, or
-- 'not_allowed' for a submitted work), and the source row in the same transaction.
CREATE FUNCTION collaboration.prepare_cloud_milestone_version(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text,
  p_raw_byte_length integer, p_content text, p_content_sha256 text, p_provider text,
  p_provider_saved_at timestamptz
)
RETURNS TABLE (outcome text, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  prepared record;
  version record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  -- Who may and the work come first (ZD403 before an input error), as in prepare.
  PERFORM 1 FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_provider IS NULL OR p_provider NOT IN ('google', 'microsoft')
     OR p_provider_saved_at IS NULL
     OR p_provider_saved_at <> date_trunc('minute', p_provider_saved_at)
     OR p_provider_saved_at NOT BETWEEN '1990-01-01T00:00:00Z' AND statement_timestamp() + interval '1 day' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO prepared FROM collaboration.prepare_milestone_version(
    p_document_id, p_milestone_id, p_version_id, p_file_format, p_raw_byte_length, p_content,
    p_content_sha256);
  IF prepared.outcome = 'prepared' THEN
    SELECT v.institution_id, v.owner_id INTO version
      FROM collaboration.milestone_version v WHERE v.version_id = p_version_id;
    INSERT INTO collaboration.milestone_version_cloud_source
      (version_id, institution_id, document_id, owner_id, provider, provider_saved_at)
    VALUES (p_version_id, version.institution_id, p_document_id, version.owner_id, p_provider,
            p_provider_saved_at);
  END IF;
  RETURN QUERY SELECT prepared.outcome, prepared.prepared_at;
END
$$;

-- The source of one version the caller may see, by the rule of the list, except that the
-- owner also sees a version not yet confirmed (C-14: the student sees every version before
-- confirming the import). No row for a version the caller may not see and one not imported
-- from a cloud. The read writes nothing.
CREATE FUNCTION collaboration.read_milestone_version_cloud_source(p_document_id text, p_version_id uuid)
RETURNS TABLE (provider text, provider_saved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  reader record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO reader FROM collaboration.milestone_version_reader(p_document_id);
  IF p_version_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT c.provider, c.provider_saved_at
      FROM collaboration.milestone_version_cloud_source c
      JOIN collaboration.milestone_version v ON v.version_id = c.version_id
      LEFT JOIN collaboration.milestone_version_share s ON s.version_id = v.version_id
     WHERE c.version_id = p_version_id AND v.document_id = p_document_id
       AND v.institution_id = reader.institution_id
       AND (reader.role = 'student' OR s.version_id IS NOT NULL);
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz),
  collaboration.read_milestone_version_cloud_source(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz),
  collaboration.read_milestone_version_cloud_source(text, uuid)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_milestone_version_cloud_source(text, uuid);
DROP FUNCTION collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz);
DROP TABLE collaboration.milestone_version_cloud_source;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
