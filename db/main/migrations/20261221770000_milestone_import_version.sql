-- migrate:up
-- PROC-KT-SRV kontrolne-tocke-uvoz-verzije (Daniel 8. 12. 2026.; contract
-- docs/contracts/milestone-versions-v1.md): checkpoints for a work written
-- outside Ductura. The student who owns a work uploads a version of it as DOCX
-- or ODT against a milestone of its assignment (institution.work_milestone,
-- SRV-1103). The server reads the file with the existing readers (server/import)
-- into document v2 and prepares the version here; the student reviews the
-- preview and confirms it, idempotently, as the import does (contract §5 of
-- docs/adr/import-contract.md). A confirmed version is the student's own until
-- the student sends it for review; only then may a teacher of the assignment
-- see it (C-19, D-202). Both see the same list and the same comparison of two
-- versions (C-4). Every version is marked as an import (C-45): it is never a
-- revision of the record, never replayed and never reconstructed.
--
--   collaboration.milestone_version               one row per prepared version, append only
--   collaboration.milestone_version_confirmation  one row per confirmed version, append only
--   collaboration.milestone_version_share         one row per version sent for review, append only
--   collaboration.prepare_milestone_version       the server stores the content it read
--   collaboration.confirm_milestone_version       the review confirmation
--   collaboration.share_milestone_version         the student sends a confirmed version for review
--   collaboration.list_milestone_versions         the versions the caller may see, newest first
--   collaboration.read_milestone_version_pair     the contents of two versions the caller may see
--
-- What is kept: the document v2 the reader built (its JCS text and SHA-256),
-- the format (docx or odt) and the size of the file. Never the file, its name,
-- an author, an rsid or any other metadata (manifest M1, M16 stay closed).
--
-- Who may (C-23, from the relation, never from the role alone): preparing,
-- confirming and sending only the student owner of the work, only against a
-- milestone of the assignment of that work; preparing and confirming only
-- while the work is not submitted (a confirmed version may still be sent for
-- review after the submission). Reading: the student owner every confirmed version; a teacher of
-- the assignment only the versions sent for review. Anybody else, a missing
-- work, a milestone of another assignment and a version the caller may not
-- see get one answer (ZD403, the route's 404). A milestone that has a version
-- is not removed (ZD409, as a milestone with a state). A teacher's read of the
-- contents (read_milestone_version_pair) writes a row of audit.access_log with
-- the real reader (PRODUCT §5 rule 17, C-4), on surface replay, as the
-- comparison of SRV-9E; the owner's read writes none.
--
-- Errors carry no input: ZD401 no session, ZD403 not there or no part in it,
-- ZD409 a rewrite of the record or removing a milestone with a version, ZD422
-- invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE collaboration.milestone_version (
  version_id uuid PRIMARY KEY
    CHECK (version_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  institution_id uuid NOT NULL,
  document_id text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 256),
  assignment_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  milestone_id uuid NOT NULL,
  file_format text NOT NULL CHECK (file_format IN ('docx', 'odt')),
  raw_byte_length integer NOT NULL CHECK (raw_byte_length BETWEEN 1 AND 2097152),
  -- The JCS of the document v2 the server read; its SHA-256 beside it.
  content text NOT NULL CHECK (octet_length(content) BETWEEN 2 AND 2097152),
  content_sha256 text NOT NULL
    CHECK (content_sha256 ~ '^[0-9a-f]{64}$' AND encode(sha256(convert_to(content, 'UTF8')), 'hex') = content_sha256),
  prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (version_id, institution_id, document_id, owner_id),
  FOREIGN KEY (milestone_id, institution_id) REFERENCES institution.work_milestone (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (owner_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX milestone_version_document_idx
  ON collaboration.milestone_version (document_id, institution_id, prepared_at);
CREATE INDEX milestone_version_milestone_idx
  ON collaboration.milestone_version (milestone_id, institution_id);

CREATE TABLE collaboration.milestone_version_confirmation (
  version_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  owner_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (version_id, institution_id, document_id, owner_id),
  FOREIGN KEY (version_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.milestone_version (version_id, institution_id, document_id, owner_id)
);

CREATE TABLE collaboration.milestone_version_share (
  version_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  owner_id uuid NOT NULL,
  shared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  -- Only a confirmed version is sent for review.
  FOREIGN KEY (version_id, institution_id, document_id, owner_id)
    REFERENCES collaboration.milestone_version_confirmation (version_id, institution_id, document_id, owner_id)
);

ALTER TABLE collaboration.milestone_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_version FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_version_owner ON collaboration.milestone_version
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE collaboration.milestone_version_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_version_confirmation FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_version_confirmation_owner ON collaboration.milestone_version_confirmation
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE collaboration.milestone_version_share ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.milestone_version_share FORCE ROW LEVEL SECURITY;
CREATE POLICY milestone_version_share_owner ON collaboration.milestone_version_share
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.milestone_version, collaboration.milestone_version_confirmation,
  collaboration.milestone_version_share FROM PUBLIC;

-- Append only, for every role and the owner too (the import's trigger function).
CREATE TRIGGER milestone_version_append_only BEFORE UPDATE OR DELETE ON collaboration.milestone_version
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_no_truncate BEFORE TRUNCATE ON collaboration.milestone_version
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_confirmation_append_only BEFORE UPDATE OR DELETE
  ON collaboration.milestone_version_confirmation
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_confirmation_no_truncate BEFORE TRUNCATE
  ON collaboration.milestone_version_confirmation
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_share_append_only BEFORE UPDATE OR DELETE ON collaboration.milestone_version_share
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_import_rewrite();
CREATE TRIGGER milestone_version_share_no_truncate BEFORE TRUNCATE ON collaboration.milestone_version_share
  FOR EACH STATEMENT EXECUTE FUNCTION collaboration.refuse_import_rewrite();

-- A milestone that has a version is not removed (app.replace_assignment_milestones
-- then answers ZD409, as for a milestone with a state), never a foreign key error.
CREATE FUNCTION collaboration.refuse_milestone_with_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM collaboration.milestone_version v
              WHERE v.milestone_id = OLD.id AND v.institution_id = OLD.institution_id) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER work_milestone_keeps_versions BEFORE DELETE ON institution.work_milestone
  FOR EACH ROW EXECUTE FUNCTION collaboration.refuse_milestone_with_version();

-- The scope of a work and of one milestone of its assignment for the student
-- owner, or ZD403 (another's, a teacher's view, a missing work, a milestone of
-- another assignment: one answer). Internal; not granted.
CREATE FUNCTION collaboration.milestone_version_owner_scope(
  p_document_id text, p_milestone_id uuid, OUT institution_id uuid, OUT assignment_id uuid, OUT owner_id uuid
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  IF p_milestone_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.work_milestone m
        WHERE m.id = p_milestone_id AND m.institution_id = scope.institution_id
          AND m.assignment_id = scope.assignment_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  institution_id := scope.institution_id;
  assignment_id := scope.assignment_id;
  owner_id := scope.owner_id;
END
$$;

-- The caller's part in a work: 'student' (the owner) or 'teacher' (of its
-- assignment), with its scope; ZD403 for anybody else and a missing work.
-- Internal; not granted.
CREATE FUNCTION collaboration.milestone_version_reader(
  p_document_id text, OUT institution_id uuid, OUT role text, OUT assignment_id uuid, OUT owner_id uuid
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  scope record;
BEGIN
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  role := collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id);
  IF role IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  institution_id := scope.institution_id;
  assignment_id := scope.assignment_id;
  owner_id := scope.principal_id;
END
$$;

-- The server stores the document v2 it read from the received bytes against a
-- milestone. 'prepared' with the time, or 'not_allowed' for a submitted work.
CREATE FUNCTION collaboration.prepare_milestone_version(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text,
  p_raw_byte_length integer, p_content text, p_content_sha256 text
)
RETURNS TABLE (outcome text, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_content jsonb;
  v_at timestamptz := statement_timestamp();
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.milestone_version_owner_scope(p_document_id, p_milestone_id);
  IF app.document_submitted(p_document_id) THEN
    RETURN QUERY SELECT 'not_allowed'::text, NULL::timestamptz;
    RETURN;
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_version_id IS NULL
     OR p_version_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_file_format IS NULL OR p_file_format NOT IN ('docx', 'odt')
     OR p_raw_byte_length IS NULL OR p_raw_byte_length NOT BETWEEN 1 AND 2097152
     OR p_content IS NULL OR octet_length(p_content) NOT BETWEEN 2 AND 2097152
     OR p_content_sha256 IS NULL OR p_content_sha256 !~ '^[0-9a-f]{64}$'
     OR encode(sha256(convert_to(p_content, 'UTF8')), 'hex') <> p_content_sha256 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    v_content := p_content::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  IF jsonb_typeof(v_content) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_content -> 'schemaVersion') IS DISTINCT FROM 'number'
     OR (v_content ->> 'schemaVersion') <> '2'
     OR jsonb_typeof(v_content -> 'nodes') IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM collaboration.milestone_version v WHERE v.version_id = p_version_id) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO collaboration.milestone_version
    (version_id, institution_id, document_id, assignment_id, owner_id, milestone_id, file_format,
     raw_byte_length, content, content_sha256, prepared_at)
  VALUES (p_version_id, scope.institution_id, p_document_id, scope.assignment_id, scope.owner_id,
          p_milestone_id, p_file_format, p_raw_byte_length, p_content, p_content_sha256, v_at);
  RETURN QUERY SELECT 'prepared'::text, v_at;
END
$$;

-- The student's review confirmation, in the order of the import's: NOT_FOUND
-- (another owner, work, milestone or version), a confirmed version answers
-- already-confirmed with its time or MANIFEST_MISMATCH, then for a pending one
-- MANIFEST_MISMATCH, EXPIRED (60 minutes) and IMPORT_NOT_ALLOWED (submitted).
CREATE FUNCTION collaboration.confirm_milestone_version(
  p_document_id text, p_milestone_id uuid, p_version_id uuid, p_content_sha256 text
)
RETURNS TABLE (outcome text, confirmed_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_row record;
  v_confirmed timestamptz;
  v_now timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student'
     OR p_version_id IS NULL OR p_milestone_id IS NULL THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT v.content_sha256, v.prepared_at INTO v_row
    FROM collaboration.milestone_version v
   WHERE v.version_id = p_version_id AND v.institution_id = scope.institution_id
     AND v.document_id = p_document_id AND v.owner_id = actor.user_id AND v.milestone_id = p_milestone_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT c.confirmed_at INTO v_confirmed
    FROM collaboration.milestone_version_confirmation c WHERE c.version_id = p_version_id;
  IF v_confirmed IS NOT NULL THEN
    IF p_content_sha256 IS NOT DISTINCT FROM v_row.content_sha256 THEN
      RETURN QUERY SELECT 'already-confirmed'::text, v_confirmed;
    ELSE
      RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::timestamptz;
    END IF;
    RETURN;
  END IF;
  IF p_content_sha256 IS DISTINCT FROM v_row.content_sha256 THEN
    RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::timestamptz;
  ELSIF v_now >= v_row.prepared_at + interval '60 minutes' THEN
    RETURN QUERY SELECT 'EXPIRED'::text, NULL::timestamptz;
  ELSIF app.document_submitted(p_document_id) THEN
    RETURN QUERY SELECT 'IMPORT_NOT_ALLOWED'::text, NULL::timestamptz;
  ELSE
    INSERT INTO collaboration.milestone_version_confirmation
      (version_id, institution_id, document_id, owner_id, confirmed_at)
    VALUES (p_version_id, scope.institution_id, p_document_id, actor.user_id, v_now);
    RETURN QUERY SELECT 'confirmed'::text, v_now;
  END IF;
END
$$;

-- The student owner sends a confirmed version of a milestone for review; from
-- then on a teacher of the assignment sees it. Once sent, it stays sent.
-- 'shared' or 'already-shared' with the time; NOT_FOUND for every other case.
CREATE FUNCTION collaboration.share_milestone_version(p_document_id text, p_milestone_id uuid, p_version_id uuid)
RETURNS TABLE (outcome text, shared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_shared timestamptz;
  v_now timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student'
     OR p_version_id IS NULL OR p_milestone_id IS NULL THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM 1
    FROM collaboration.milestone_version v
    JOIN collaboration.milestone_version_confirmation c ON c.version_id = v.version_id
   WHERE v.version_id = p_version_id AND v.institution_id = scope.institution_id
     AND v.document_id = p_document_id AND v.owner_id = actor.user_id AND v.milestone_id = p_milestone_id
     FOR UPDATE OF v;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT s.shared_at INTO v_shared FROM collaboration.milestone_version_share s WHERE s.version_id = p_version_id;
  IF v_shared IS NOT NULL THEN
    RETURN QUERY SELECT 'already-shared'::text, v_shared;
    RETURN;
  END IF;
  INSERT INTO collaboration.milestone_version_share (version_id, institution_id, document_id, owner_id, shared_at)
  VALUES (p_version_id, scope.institution_id, p_document_id, actor.user_id, v_now);
  RETURN QUERY SELECT 'shared'::text, v_now;
END
$$;

-- The confirmed versions of a work the caller may see, newest first, at most
-- 200: the student owner every one, a teacher of the assignment only those
-- sent for review. Never the content or a hash. The read writes nothing.
CREATE FUNCTION collaboration.list_milestone_versions(p_document_id text)
RETURNS TABLE (
  version_id uuid, milestone_id uuid, file_format text, raw_byte_length integer,
  confirmed_at timestamptz, shared_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  reader record;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO reader FROM collaboration.milestone_version_reader(p_document_id);
  RETURN QUERY
    SELECT v.version_id, v.milestone_id, v.file_format, v.raw_byte_length, c.confirmed_at, s.shared_at
      FROM collaboration.milestone_version v
      JOIN collaboration.milestone_version_confirmation c ON c.version_id = v.version_id
      LEFT JOIN collaboration.milestone_version_share s ON s.version_id = v.version_id
     WHERE v.document_id = p_document_id AND v.institution_id = reader.institution_id
       AND (reader.role = 'student' OR s.version_id IS NOT NULL)
     ORDER BY c.confirmed_at DESC, v.version_id DESC
     LIMIT 200;
END
$$;

-- The contents (JCS of document v2) of two versions of a work the caller may
-- see, by the same rule as the list; a version the caller may not see is not
-- returned, so the route answers 404 unless both rows come back. When a
-- teacher gets both, the read is logged as replay with the real reader (as
-- app.read_replay_source); the owner's read is not logged.
CREATE FUNCTION collaboration.read_milestone_version_pair(p_document_id text, p_from uuid, p_to uuid)
RETURNS TABLE (version_id uuid, content text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  reader record;
  v_rows record;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_contents text[] := ARRAY[]::text[];
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO reader FROM collaboration.milestone_version_reader(p_document_id);
  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  FOR v_rows IN
    SELECT v.version_id AS id, v.content AS body
      FROM collaboration.milestone_version v
      JOIN collaboration.milestone_version_confirmation c ON c.version_id = v.version_id
      LEFT JOIN collaboration.milestone_version_share s ON s.version_id = v.version_id
     WHERE v.version_id IN (p_from, p_to)
       AND v.document_id = p_document_id AND v.institution_id = reader.institution_id
       AND (reader.role = 'student' OR s.version_id IS NOT NULL)
  LOOP
    v_ids := v_ids || v_rows.id;
    v_contents := v_contents || v_rows.body;
  END LOOP;
  IF reader.role = 'teacher' AND cardinality(v_ids) = 2 THEN
    PERFORM audit.record_work_opening(reader.institution_id, p_document_id, reader.assignment_id,
                                      reader.owner_id, 'replay');
  END IF;
  RETURN QUERY SELECT u.id, u.body FROM unnest(v_ids, v_contents) AS u (id, body);
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.refuse_milestone_with_version(),
  collaboration.milestone_version_owner_scope(text, uuid),
  collaboration.milestone_version_reader(text),
  collaboration.prepare_milestone_version(text, uuid, uuid, text, integer, text, text),
  collaboration.confirm_milestone_version(text, uuid, uuid, text),
  collaboration.share_milestone_version(text, uuid, uuid),
  collaboration.list_milestone_versions(text),
  collaboration.read_milestone_version_pair(text, uuid, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.prepare_milestone_version(text, uuid, uuid, text, integer, text, text),
  collaboration.confirm_milestone_version(text, uuid, uuid, text),
  collaboration.share_milestone_version(text, uuid, uuid),
  collaboration.list_milestone_versions(text),
  collaboration.read_milestone_version_pair(text, uuid, uuid)
TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.read_milestone_version_pair(text, uuid, uuid);
DROP FUNCTION collaboration.list_milestone_versions(text);
DROP FUNCTION collaboration.share_milestone_version(text, uuid, uuid);
DROP FUNCTION collaboration.confirm_milestone_version(text, uuid, uuid, text);
DROP FUNCTION collaboration.prepare_milestone_version(text, uuid, uuid, text, integer, text, text);
DROP FUNCTION collaboration.milestone_version_reader(text);
DROP FUNCTION collaboration.milestone_version_owner_scope(text, uuid);
DROP TRIGGER work_milestone_keeps_versions ON institution.work_milestone;
DROP FUNCTION collaboration.refuse_milestone_with_version();
DROP TABLE collaboration.milestone_version_share;
DROP TABLE collaboration.milestone_version_confirmation;
DROP TABLE collaboration.milestone_version;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
