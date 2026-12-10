-- migrate:up
-- PROC-META-SRV cinjenice-metapodataka-uvoza (Daniel 8. 12. 2026., c.7529298726; Ustav
-- v1.13 C-14 t. 1, C-45, N-1; contract docs/contracts/import-file-facts-v1.md): the
-- technical facts a version of a work written outside Ductura states about itself, kept
-- beside the version of PROC-KT-SRV (20261221780000_milestone_import_version.sql). The
-- server reads them from the received DOCX or ODT (server/import/file-facts) right after it
-- prepared the version, and only while the institution's switch is on.
--
--   collaboration.import_file_facts_setting           the institution's switch, off by default
--   collaboration.milestone_file_facts        one row per version, append only
--   collaboration.milestone_file_facts_enabled        is the switch on for the owner's work
--   collaboration.record_milestone_version_file_facts the server keeps the facts it read
--   collaboration.read_milestone_version_file_facts   the facts of one version the caller may see
--
-- What is kept, and nothing else (C-12, C-13): the time of creation and of the last change
-- as the file states it (to the minute), the editing time in minutes and the number of
-- revisions the file states, the program as one name of a closed list or 'other' and its
-- version, the number of tracked changes and of distinct rsid marks. Never a person's name
-- (dc:creator, cp:lastModifiedBy, w:author), an e-mail, the file name or an rsid value. Every
-- fact may be wrong or altered (C-45); none is read as proof of a tool or of authorship
-- (N-1, C-9), scored, compared to a threshold or turned into a mark (C-6 to C-8).
--
-- The switch: until the legal opinion and the DPIA only demo data with invented people (Ustav
-- v1.13). An institution without a row, or with enabled false, has it off: no fact is read,
-- kept or shown. Only the operator turns it on (no grant to the application).
--
-- Who may (C-23, from the relation): recording only for the student owner of the work, once
-- per version, before the version is confirmed. Reading by the rule of the list (C-4): the
-- student owner every own version, also before confirming or sending it; a teacher of the
-- assignment only a version sent for review, with the same fields. Anybody else and a missing
-- work get ZD403 (the route's 404); a version the caller may not see, one without facts and
-- every version while the switch is off return no row (the same 404). The read writes nothing,
-- as the list: facts are not the content.
--
-- Errors carry no input: ZD401 no session, ZD403 not there or no part in it, ZD409 facts
-- already kept or the version already confirmed, ZD422 invalid input.

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.import_file_facts_setting (
  institution_id uuid PRIMARY KEY REFERENCES identity.institution (id),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE collaboration.import_file_facts_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.import_file_facts_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY import_file_facts_setting_owner ON collaboration.import_file_facts_setting
  TO ductus_identity USING (true) WITH CHECK (true);

CREATE TABLE collaboration.milestone_file_facts (
  version_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  owner_id uuid NOT NULL,
  created_stated text
    CHECK (created_stated ~ '^(19|2[0-9])[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]Z?$'),
  modified_stated text
    CHECK (modified_stated ~ '^(19|2[0-9])[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]Z?$'),
  editing_minutes integer CHECK (editing_minutes BETWEEN 0 AND 52560000),
  revision_count integer CHECK (revision_count BETWEEN 0 AND 1000000000),
  application text CHECK (application IN ('Microsoft Word', 'LibreOffice', 'Apache OpenOffice',
    'ONLYOFFICE', 'WPS Office', 'Apple Pages', 'Google Docs', 'other')),
  application_version text CHECK (application_version ~ '^[0-9]{1,6}(\.[0-9]{1,6}){0,3}$'),
  tracked_change_count integer CHECK (tracked_change_count BETWEEN 0 AND 1000000000),
  rsid_count integer CHECK (rsid_count BETWEEN 0 AND 1000000000),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (version_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.milestone_version (version_id, institution_id, document_id, owner_id)
);
ALTER TABLE collaboration.milestone_file_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_file_facts FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_file_facts_owner ON collaboration.milestone_file_facts
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.import_file_facts_setting, collaboration.milestone_file_facts
  FROM PUBLIC;

-- Append only, for every role and the owner too (the import's trigger function).
CREATE TRIGGER milestone_file_facts_append_only BEFORE UPDATE OR DELETE
  ON collaboration.milestone_file_facts
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_file_facts_no_truncate BEFORE TRUNCATE
  ON collaboration.milestone_file_facts
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();

-- The institution's switch; off without a row. Internal; not granted.
CREATE FUNCTION collaboration.import_file_facts_on(p_institution_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT s.enabled FROM collaboration.import_file_facts_setting s WHERE s.institution_id = p_institution_id),
    false)
$$;

-- Whether the server reads the file facts of an upload to the student owner's work;
-- ZD403 for anybody else and a missing work. The route asks before it reads a fact.
CREATE FUNCTION collaboration.milestone_file_facts_enabled(p_document_id text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  RETURN collaboration.import_file_facts_on(scope.institution_id);
END
$$;

-- The server keeps the facts it read from the bytes of a version it just prepared:
-- 'recorded', or 'off' (nothing kept) while the switch is off. Only the owner's own
-- version (ZD403 otherwise), once and before it is confirmed (ZD409).
CREATE FUNCTION collaboration.record_milestone_version_file_facts(
  p_document_id text, p_version_id uuid, p_created_stated text, p_modified_stated text,
  p_editing_minutes integer, p_revision_count integer, p_application text,
  p_application_version text, p_tracked_change_count integer, p_rsid_count integer
)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_time constant text := '^(19|2[0-9])[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]Z?$';
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  IF NOT collaboration.import_file_facts_on(scope.institution_id) THEN
    RETURN 'off';
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_version_id IS NULL
     OR (p_created_stated IS NOT NULL AND p_created_stated !~ v_time)
     OR (p_modified_stated IS NOT NULL AND p_modified_stated !~ v_time)
     OR p_editing_minutes NOT BETWEEN 0 AND 52560000
     OR p_revision_count NOT BETWEEN 0 AND 1000000000
     OR p_application NOT IN ('Microsoft Word', 'LibreOffice', 'Apache OpenOffice', 'ONLYOFFICE',
                              'WPS Office', 'Apple Pages', 'Google Docs', 'other')
     OR p_application_version !~ '^[0-9]{1,6}(\.[0-9]{1,6}){0,3}$'
     OR p_tracked_change_count NOT BETWEEN 0 AND 1000000000
     OR p_rsid_count NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  PERFORM 1 FROM collaboration.milestone_version v
   WHERE v.version_id = p_version_id AND v.institution_id = scope.institution_id
     AND v.document_id = p_document_id AND v.owner_id = scope.owner_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF EXISTS (SELECT 1 FROM collaboration.milestone_file_facts f WHERE f.version_id = p_version_id)
     OR EXISTS (SELECT 1 FROM collaboration.milestone_version_confirmation c WHERE c.version_id = p_version_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO collaboration.milestone_file_facts
    (version_id, institution_id, document_id, owner_id, created_stated, modified_stated,
     editing_minutes, revision_count, application, application_version, tracked_change_count, rsid_count)
  VALUES (p_version_id, scope.institution_id, p_document_id, scope.owner_id, p_created_stated,
          p_modified_stated, p_editing_minutes, p_revision_count, p_application,
          p_application_version, p_tracked_change_count, p_rsid_count);
  RETURN 'recorded';
END
$$;

-- The facts of one version the caller may see, by the rule of the list, except that the
-- owner also sees a version not yet confirmed (C-4: the student sees them before sending).
-- No row for a version the caller may not see, one without facts and while the switch is
-- off. The read writes nothing.
CREATE FUNCTION collaboration.read_milestone_version_file_facts(p_document_id text, p_version_id uuid)
RETURNS TABLE (
  created_stated text, modified_stated text, editing_minutes integer, revision_count integer,
  application text, application_version text, tracked_change_count integer, rsid_count integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  reader record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO reader FROM collaboration.milestone_version_reader(p_document_id);
  IF p_version_id IS NULL OR NOT collaboration.import_file_facts_on(reader.institution_id) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT f.created_stated, f.modified_stated, f.editing_minutes, f.revision_count, f.application,
           f.application_version, f.tracked_change_count, f.rsid_count
      FROM collaboration.milestone_file_facts f
      JOIN collaboration.milestone_version v ON v.version_id = f.version_id
      LEFT JOIN collaboration.milestone_version_share s ON s.version_id = v.version_id
     WHERE f.version_id = p_version_id AND v.document_id = p_document_id
       AND v.institution_id = reader.institution_id
       AND (reader.role = 'student' OR s.version_id IS NOT NULL);
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.import_file_facts_on(uuid),
  collaboration.milestone_file_facts_enabled(text),
  collaboration.record_milestone_version_file_facts(text, uuid, text, text, integer, integer, text, text, integer, integer),
  collaboration.read_milestone_version_file_facts(text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.milestone_file_facts_enabled(text),
  collaboration.record_milestone_version_file_facts(text, uuid, text, text, integer, integer, text, text, integer, integer),
  collaboration.read_milestone_version_file_facts(text, uuid)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_milestone_version_file_facts(text, uuid);
DROP FUNCTION collaboration.record_milestone_version_file_facts(text, uuid, text, text, integer, integer, text, text, integer, integer);
DROP FUNCTION collaboration.milestone_file_facts_enabled(text);
DROP FUNCTION collaboration.import_file_facts_on(uuid);
DROP TABLE collaboration.milestone_file_facts;
DROP TABLE collaboration.import_file_facts_setting;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
