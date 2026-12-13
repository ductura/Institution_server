-- migrate:up
-- PROC-KT-SRV-NASTAVAK proc-kt-srv-nastavak (two decisions of the review of SRV#1354,
-- c.7531235983; Daniel 12. 12. 2026. agreed to the migration; contract
-- docs/contracts/milestone-versions-v1.md). Two changes to the milestone versions of
-- 20261221780000:
--
-- (1) Removing a milestone no longer tells a teacher that a version exists which the
--     teacher may not see. Before, any version (also one only prepared, expired or
--     confirmed but not sent) kept its milestone, so the 409 of
--     teacher.assignment-milestones.put, app.delete_work_milestone and
--     work.milestone-plan.apply-template.post said that some version exists. Now only a
--     version the teacher sees keeps its milestone (ZD409, no detail of the version);
--     every other version stays in the append-only record and is left without a
--     milestone: its milestone_id keeps the id of the removed milestone, which no
--     longer points anywhere (the foreign key is dropped, the record is never
--     rewritten). A version left without a milestone is no longer confirmed or sent
--     (NOT_FOUND, as a version under another milestone).
-- (2) A teacher of the assignment sees a confirmed version the student sent for review
--     OR whose work the student submitted (the order of PROC-KT: "poslao na pregled ili
--     predao"), in the list, the comparison, the file facts and the cloud source. The
--     teacher's read of the contents still writes audit.access_log (replay) as before.
--
-- One rule decides both: collaboration.milestone_version_seen_by_teacher. A milestone is
-- kept exactly when a teacher could see one of its versions, so the 409 tells nothing the
-- teacher could not read anyway.
--
-- Confirming and sending lock the milestone (FOR KEY SHARE) so that a concurrent removal
-- either waits and then sees the version sent (ZD409), or wins and the version is left
-- without a milestone (NOT_FOUND). No new table, role, privilege, error code or entry
-- point; the six entries keep their signatures and grants.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- On purpose (decision (1) above): a version may outlive its milestone. No client relies on
-- the key; every read and write of a version goes through the RPCs below.
-- squawk-ignore ban-drop-constraint
ALTER TABLE collaboration.milestone_version DROP CONSTRAINT milestone_version_milestone_id_institution_id_fkey;

-- Whether a teacher of the assignment sees a version: confirmed, and sent for review or
-- its work submitted (a withdrawn submission is not a submission, app.document_submitted).
-- Internal; not granted. Runs as the identity role, the owner of every caller.
CREATE FUNCTION collaboration.milestone_version_seen_by_teacher(p_version_id uuid, p_document_id text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM collaboration.milestone_version_confirmation c WHERE c.version_id = p_version_id)
     AND (EXISTS (SELECT 1 FROM collaboration.milestone_version_share s WHERE s.version_id = p_version_id)
          OR app.document_submitted(p_document_id))
$$;

-- A milestone is kept only while a teacher could see one of its versions (ZD409, as for a
-- milestone with a state; never a detail of the version). Any other version is left
-- without a milestone.
CREATE OR REPLACE FUNCTION collaboration.refuse_milestone_with_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM collaboration.milestone_version v
              WHERE v.milestone_id = OLD.id AND v.institution_id = OLD.institution_id
                AND collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  RETURN OLD;
END
$$;

-- As in 20261221780000, and a version whose milestone was removed is NOT_FOUND.
CREATE OR REPLACE FUNCTION collaboration.confirm_milestone_version(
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
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = scope.institution_id
     AND m.assignment_id = scope.assignment_id
     FOR KEY SHARE;
  IF NOT FOUND THEN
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

-- As in 20261221780000, and a version whose milestone was removed is NOT_FOUND. The lock
-- on the milestone makes a concurrent removal wait for the share and then refuse.
CREATE OR REPLACE FUNCTION collaboration.share_milestone_version(p_document_id text, p_milestone_id uuid, p_version_id uuid)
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
  PERFORM 1 FROM institution.work_milestone m
   WHERE m.id = p_milestone_id AND m.institution_id = scope.institution_id
     AND m.assignment_id = scope.assignment_id
     FOR KEY SHARE;
  IF NOT FOUND THEN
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

-- The confirmed versions of a work the caller may see, newest first, at most 200: the
-- student owner every one, a teacher of the assignment those seen by teacher (sent for
-- review, or the work submitted). Never the content or a hash. The read writes nothing.
CREATE OR REPLACE FUNCTION collaboration.list_milestone_versions(p_document_id text)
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
       AND (reader.role = 'student'
            OR collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id))
     ORDER BY c.confirmed_at DESC, v.version_id DESC
     LIMIT 200;
END
$$;

-- The contents of two versions the caller may see, by the rule of the list; when a
-- teacher gets both, the read is logged as replay with the real reader, as before.
CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_pair(p_document_id text, p_from uuid, p_to uuid)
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
     WHERE v.version_id IN (p_from, p_to)
       AND v.document_id = p_document_id AND v.institution_id = reader.institution_id
       AND (reader.role = 'student'
            OR collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id))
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

-- The source of one version the caller may see, by the rule of the list, except that the
-- owner also sees a version not yet confirmed (as in 20261222170000).
CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_cloud_source(p_document_id text, p_version_id uuid)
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
     WHERE c.version_id = p_version_id AND v.document_id = p_document_id
       AND v.institution_id = reader.institution_id
       AND (reader.role = 'student'
            OR collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id));
END
$$;

-- The facts of one version the caller may see, by the rule of the list, except that the
-- owner also sees a version not yet confirmed (as in 20261221870000).
CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_file_facts(p_document_id text, p_version_id uuid)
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
     WHERE f.version_id = p_version_id AND v.document_id = p_document_id
       AND v.institution_id = reader.institution_id
       AND (reader.role = 'student'
            OR collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id));
END
$$;

REVOKE ALL ON FUNCTION collaboration.milestone_version_seen_by_teacher(uuid, text) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). The bodies of
-- 20261221780000, 20261221870000 and 20261222170000 come back; the foreign key comes back
-- only while no version is left without a milestone.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
CREATE OR REPLACE FUNCTION collaboration.refuse_milestone_with_version() RETURNS trigger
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

CREATE OR REPLACE FUNCTION collaboration.confirm_milestone_version(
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

CREATE OR REPLACE FUNCTION collaboration.share_milestone_version(p_document_id text, p_milestone_id uuid, p_version_id uuid)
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

CREATE OR REPLACE FUNCTION collaboration.list_milestone_versions(p_document_id text)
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

CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_pair(p_document_id text, p_from uuid, p_to uuid)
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

CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_cloud_source(p_document_id text, p_version_id uuid)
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

CREATE OR REPLACE FUNCTION collaboration.read_milestone_version_file_facts(p_document_id text, p_version_id uuid)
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

DROP FUNCTION collaboration.milestone_version_seen_by_teacher(uuid, text);
ALTER TABLE collaboration.milestone_version
  ADD CONSTRAINT milestone_version_milestone_id_institution_id_fkey
  FOREIGN KEY (milestone_id, institution_id) REFERENCES institution.work_milestone (id, institution_id);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
