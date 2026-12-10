-- migrate:up
-- PROC-DRIVE-SRV (Ustav v1.13 C-14 izvor 2, C-45): a version of a milestone
-- imported from the version history of one document in Google Drive or
-- OneDrive keeps its source beside it: the provider and the time the provider
-- gives, cut to the whole UTC minute (D-24). The version itself is the same
-- row of collaboration.milestone_version as an upload (PROC-KT-SRV), written
-- through prepare_milestone_version and confirmed with
-- confirm_milestone_version; this table only marks where it came from, so the
-- list and the comparison stay one. Nothing of the provider's account, file
-- name, file id or token is kept. Append only, as the version: no delete of an
-- imported version until the owner decides (C-14 izvor 2, last sentence).
--
-- Errors carry no input: ZD401 no session, ZD403 not there or no part in it,
-- ZD422 invalid input.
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
  FOREIGN KEY (version_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.milestone_version (version_id, institution_id, document_id, owner_id)
);

ALTER TABLE collaboration.milestone_version_cloud_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_version_cloud_source FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_version_cloud_source_owner ON collaboration.milestone_version_cloud_source
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.milestone_version_cloud_source FROM PUBLIC;

CREATE TRIGGER milestone_version_cloud_source_append_only BEFORE UPDATE OR DELETE
  ON collaboration.milestone_version_cloud_source
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_cloud_source_no_truncate BEFORE TRUNCATE
  ON collaboration.milestone_version_cloud_source
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();

-- The server stores a version it read from the provider against a milestone,
-- with its source, in one transaction: the version through
-- prepare_milestone_version (same checks, same answers) and, when prepared,
-- the source row. 'prepared' with the time, or 'not_allowed' for a submitted
-- work; a provider or time outside the set is ZD422 before anything is written.
CREATE FUNCTION collaboration.prepare_cloud_milestone_version(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text,
  p_raw_byte_length integer, p_content text, p_content_sha256 text,
  p_provider text, p_provider_saved_at timestamptz
)
RETURNS TABLE (outcome text, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  v_outcome text;
  v_at timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_provider IS NULL OR p_provider NOT IN ('google', 'microsoft')
     OR p_provider_saved_at IS NULL
     OR p_provider_saved_at <> date_trunc('minute', p_provider_saved_at) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT p.outcome, p.prepared_at INTO v_outcome, v_at
    FROM collaboration.prepare_milestone_version(p_document_id, p_milestone_id, p_version_id,
           p_file_format, p_raw_byte_length, p_content, p_content_sha256) p;
  IF v_outcome = 'prepared' THEN
    INSERT INTO collaboration.milestone_version_cloud_source
      (version_id, institution_id, document_id, owner_id, provider, provider_saved_at)
    SELECT v.version_id, v.institution_id, v.document_id, v.owner_id, p_provider, p_provider_saved_at
      FROM collaboration.milestone_version v
     WHERE v.version_id = p_version_id AND v.owner_id = actor.user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  END IF;
  RETURN QUERY SELECT v_outcome, v_at;
END
$$;

-- The source of each version of a work imported from a provider, for the
-- versions the caller may see by the rule of list_milestone_versions (the
-- owner every confirmed one, a teacher of the assignment only those sent for
-- review), at most 200. A version uploaded as a file has no row here.
CREATE FUNCTION collaboration.list_milestone_version_sources(p_document_id text)
RETURNS TABLE (version_id uuid, provider text, provider_saved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
    SELECT l.version_id, s.provider, s.provider_saved_at
      FROM collaboration.list_milestone_versions(p_document_id) l
      JOIN collaboration.milestone_version_cloud_source s ON s.version_id = l.version_id;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz),
  collaboration.list_milestone_version_sources(text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz),
  collaboration.list_milestone_version_sources(text)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.list_milestone_version_sources(text);
DROP FUNCTION collaboration.prepare_cloud_milestone_version(text, uuid, uuid, text, integer, text, text, text, timestamptz);
DROP TABLE collaboration.milestone_version_cloud_source;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
