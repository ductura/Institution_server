-- ED-POB-62-SRV (docs/adr/import-manifest-v2.md §5.3): an import of a DOCX read as document v5 can be stored
-- and confirmed. Only collaboration.is_import_manifest changes, the one check that the RPCs which prepare an
-- import and the table collaboration.import_event share: beside the manifest v1, exactly as before, it takes
-- ductus-import-manifest-v2 of an uploaded DOCX with content schema version 5, its traces and what was left
-- out, and no other key. Preparing, confirming, the bounds, the rights and the errors stay as they are; an ODT
-- or a PDF with a manifest v2 is still refused. Every stored row (all v1) stays valid.
-- migrate:up
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.is_import_manifest(
  p_manifest text, p_sha256 text, p_import_id uuid, p_document_id text,
  p_import_kind text, p_file_format text, p_raw_byte_length integer
) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v jsonb;
BEGIN
  IF p_manifest IS NULL OR octet_length(p_manifest) NOT BETWEEN 2 AND 4096
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR encode(sha256(convert_to(p_manifest, 'UTF8')), 'hex') <> p_sha256 THEN
    RETURN false;
  END IF;
  BEGIN
    v := p_manifest::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RETURN false;
  END;
  RETURN coalesce(
    jsonb_typeof(v) = 'object'
    AND (v ->> 'manifestSchema' = 'ductus-import-manifest-v1'
      OR v ->> 'manifestSchema' = 'ductus-import-manifest-v2'
        AND p_import_kind = 'file-upload' AND p_file_format = 'docx'
        AND v -> 'contentSchemaVersion' = '5'::jsonb
        AND jsonb_typeof(v -> 'traces') = 'array' AND jsonb_typeof(v -> 'omitted') = 'array'
        AND v - ARRAY['manifestSchema', 'importId', 'documentId', 'importKind', 'fileFormat', 'rawByteLength',
          'rawSha256', 'contentSha256', 'contentSchemaVersion', 'traces', 'omitted'] = '{}'::jsonb)
    AND v ->> 'importId' = p_import_id::text
    AND v ->> 'documentId' = p_document_id
    AND v ->> 'importKind' = p_import_kind
    AND v ->> 'fileFormat' = p_file_format
    AND jsonb_typeof(v -> 'rawByteLength') = 'number'
    AND (v ->> 'rawByteLength') = p_raw_byte_length::text
    AND v ->> 'rawSha256' ~ '^[0-9a-f]{64}$'
    AND v ->> 'contentSha256' ~ '^[0-9a-f]{64}$'
    AND NOT v ? 'fileName' AND NOT v ? 'manifestSha256',
    false);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). Refused while an import with a
-- manifest v2 exists: the record is append only, and its row would no longer hold to the check of the table.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DO $$
BEGIN
  IF EXISTS (SELECT FROM collaboration.import_event
             WHERE manifest::jsonb ->> 'manifestSchema' = 'ductus-import-manifest-v2') THEN
    RAISE EXCEPTION 'imports with a manifest v2 exist';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.is_import_manifest(
  p_manifest text, p_sha256 text, p_import_id uuid, p_document_id text,
  p_import_kind text, p_file_format text, p_raw_byte_length integer
) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $$
DECLARE
  v jsonb;
BEGIN
  IF p_manifest IS NULL OR octet_length(p_manifest) NOT BETWEEN 2 AND 4096
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR encode(sha256(convert_to(p_manifest, 'UTF8')), 'hex') <> p_sha256 THEN
    RETURN false;
  END IF;
  BEGIN
    v := p_manifest::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RETURN false;
  END;
  RETURN coalesce(
    jsonb_typeof(v) = 'object'
    AND v ->> 'manifestSchema' = 'ductus-import-manifest-v1'
    AND v ->> 'importId' = p_import_id::text
    AND v ->> 'documentId' = p_document_id
    AND v ->> 'importKind' = p_import_kind
    AND v ->> 'fileFormat' = p_file_format
    AND jsonb_typeof(v -> 'rawByteLength') = 'number'
    AND (v ->> 'rawByteLength') = p_raw_byte_length::text
    AND v ->> 'rawSha256' ~ '^[0-9a-f]{64}$'
    AND v ->> 'contentSha256' ~ '^[0-9a-f]{64}$'
    AND NOT v ? 'fileName' AND NOT v ? 'manifestSha256',
    false);
END
$$;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
