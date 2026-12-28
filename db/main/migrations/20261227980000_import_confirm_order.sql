-- migrate:up
-- R-139 (Ductus#2083, attack plan on Ductus#2111): two different imports prepared over one revision
-- of a work could both be confirmed, since each confirmation locks only its own import and the
-- revision moves only when the text is saved. Now the second one answers REVISION_CHANGED.
--   It is refused only when it was prepared before the other was confirmed. An import prepared later
--   passes, so a confirmation whose text never reached the work does not lock the student out.
--   A repeated confirmation still answers already-confirmed with the same event.
--   Lock order everywhere: import id, imports of the work, import row, document row.
--   The new lock is taken only after the right to the work is checked.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- One preparation or confirmation at a time in one work, until the transaction ends. Internal; not granted.
CREATE FUNCTION collaboration.lock_import_order(p_document_id text) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('import_order:' || p_document_id, 0))
$$;
REVOKE ALL ON FUNCTION collaboration.lock_import_order(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION collaboration.prepare_import(
  p_document_id text, p_import_id uuid, p_manifest text, p_manifest_sha256 text, p_file_name text
)
RETURNS TABLE (outcome text, base_revision bigint, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_manifest jsonb;
  v_revision bigint;
  v_at timestamptz;
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  PERFORM collaboration.lock_import_order(p_document_id);
  -- Taken under the lock, so a preparation and a confirmation of one work have one order in time.
  v_at := clock_timestamp();
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF NOT collaboration.work_takes_import(p_document_id, scope.assignment_id, scope.institution_id) THEN
    RETURN QUERY SELECT 'not_allowed'::text, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_import_id IS NULL OR NOT collaboration.is_import_file_name(p_file_name) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    v_manifest := p_manifest::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  IF jsonb_typeof(v_manifest) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_manifest -> 'rawByteLength') IS DISTINCT FROM 'number'
     OR (v_manifest ->> 'rawByteLength') !~ '^[1-9][0-9]{0,6}$'
     OR (v_manifest ->> 'rawByteLength')::integer > 2097152
     OR NOT collaboration.is_import_manifest(p_manifest, p_manifest_sha256, p_import_id, p_document_id,
          v_manifest ->> 'importKind', v_manifest ->> 'fileFormat', (v_manifest ->> 'rawByteLength')::integer)
     OR v_manifest ->> 'importKind' NOT IN ('file-upload', 'cloud-version')
     OR v_manifest ->> 'fileFormat' NOT IN ('docx', 'pdf')
     OR p_import_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR EXISTS (SELECT 1 FROM collaboration.import_event e
                 WHERE e.import_id = p_import_id OR e.manifest_sha256 = p_manifest_sha256) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_revision := collaboration.document_import_revision(p_document_id);
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO collaboration.import_event
    (import_id, institution_id, document_id, assignment_id, owner_id, base_revision, manifest, manifest_sha256,
     import_kind, file_format, raw_byte_length, file_name, prepared_at)
  VALUES (p_import_id, scope.institution_id, p_document_id, scope.assignment_id, scope.owner_id, v_revision,
          p_manifest, p_manifest_sha256, v_manifest ->> 'importKind', v_manifest ->> 'fileFormat',
          (v_manifest ->> 'rawByteLength')::integer, p_file_name, v_at);
  RETURN QUERY SELECT 'prepared'::text, v_revision, v_at;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.prepare_import_once(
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
  PERFORM collaboration.lock_import_order(p_document_id);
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

CREATE OR REPLACE FUNCTION collaboration.confirm_import(p_document_id text, p_import_id uuid, p_manifest_sha256 text)
RETURNS TABLE (outcome text, event_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_row record;
  v_event uuid;
  v_now timestamptz;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student'
     OR p_import_id IS NULL THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM collaboration.lock_import_order(p_document_id);
  v_now := clock_timestamp();
  SELECT e.manifest_sha256, e.base_revision, e.prepared_at INTO v_row
    FROM collaboration.import_event e
   WHERE e.import_id = p_import_id AND e.institution_id = scope.institution_id
     AND e.document_id = p_document_id AND e.owner_id = actor.user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT c.event_id INTO v_event FROM collaboration.import_confirmation c WHERE c.import_id = p_import_id;
  IF v_event IS NOT NULL THEN
    IF v_row.manifest_sha256 IS DISTINCT FROM p_manifest_sha256 THEN
      RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::uuid;
    ELSE
      RETURN QUERY SELECT 'already-confirmed'::text, v_event;
    END IF;
    RETURN;
  END IF;
  IF v_row.manifest_sha256 IS DISTINCT FROM p_manifest_sha256 THEN
    RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::uuid;
    RETURN;
  END IF;
  IF v_now < v_row.prepared_at OR v_now >= v_row.prepared_at + interval '60 minutes' THEN
    RETURN QUERY SELECT 'EXPIRED'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF NOT collaboration.work_takes_import(p_document_id, scope.assignment_id, scope.institution_id) THEN
    RETURN QUERY SELECT 'IMPORT_NOT_ALLOWED'::text, NULL::uuid;
    RETURN;
  END IF;
  -- Another import confirmed over the same revision after this one was prepared: the student reviewed
  -- a work without it. An import prepared after that confirmation passes, so nobody is locked out.
  IF collaboration.document_import_revision(p_document_id) IS DISTINCT FROM v_row.base_revision
     OR EXISTS (
       SELECT 1
         FROM collaboration.import_confirmation c
         JOIN collaboration.import_event e ON e.import_id = c.import_id
        WHERE c.document_id = p_document_id AND c.institution_id = scope.institution_id
          AND e.base_revision = v_row.base_revision AND c.confirmed_at >= v_row.prepared_at
     ) THEN
    RETURN QUERY SELECT 'REVISION_CHANGED'::text, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO collaboration.import_confirmation (import_id, institution_id, document_id, owner_id, confirmed_at)
  VALUES (p_import_id, scope.institution_id, p_document_id, actor.user_id, v_now)
  RETURNING import_confirmation.event_id INTO v_event;
  RETURN QUERY SELECT 'confirmed'::text, v_event;
END
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION collaboration.prepare_import(
  p_document_id text, p_import_id uuid, p_manifest text, p_manifest_sha256 text, p_file_name text
)
RETURNS TABLE (outcome text, base_revision bigint, prepared_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  scope record;
  v_manifest jsonb;
  v_revision bigint;
  v_at timestamptz := statement_timestamp();
BEGIN
  PERFORM 1 FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.import_owner_scope(p_document_id);
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF NOT collaboration.work_takes_import(p_document_id, scope.assignment_id, scope.institution_id) THEN
    RETURN QUERY SELECT 'not_allowed'::text, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;
  -- Checked before the table constraints, whose errors would quote the row.
  IF p_import_id IS NULL OR NOT collaboration.is_import_file_name(p_file_name) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    v_manifest := p_manifest::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
  IF jsonb_typeof(v_manifest) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_manifest -> 'rawByteLength') IS DISTINCT FROM 'number'
     OR (v_manifest ->> 'rawByteLength') !~ '^[1-9][0-9]{0,6}$'
     OR (v_manifest ->> 'rawByteLength')::integer > 2097152
     OR NOT collaboration.is_import_manifest(p_manifest, p_manifest_sha256, p_import_id, p_document_id,
          v_manifest ->> 'importKind', v_manifest ->> 'fileFormat', (v_manifest ->> 'rawByteLength')::integer)
     OR v_manifest ->> 'importKind' NOT IN ('file-upload', 'cloud-version')
     OR v_manifest ->> 'fileFormat' NOT IN ('docx', 'pdf')
     OR p_import_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR EXISTS (SELECT 1 FROM collaboration.import_event e
                 WHERE e.import_id = p_import_id OR e.manifest_sha256 = p_manifest_sha256) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_revision := collaboration.document_import_revision(p_document_id);
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO collaboration.import_event
    (import_id, institution_id, document_id, assignment_id, owner_id, base_revision, manifest, manifest_sha256,
     import_kind, file_format, raw_byte_length, file_name, prepared_at)
  VALUES (p_import_id, scope.institution_id, p_document_id, scope.assignment_id, scope.owner_id, v_revision,
          p_manifest, p_manifest_sha256, v_manifest ->> 'importKind', v_manifest ->> 'fileFormat',
          (v_manifest ->> 'rawByteLength')::integer, p_file_name, v_at);
  RETURN QUERY SELECT 'prepared'::text, v_revision, v_at;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.prepare_import_once(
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

CREATE OR REPLACE FUNCTION collaboration.confirm_import(p_document_id text, p_import_id uuid, p_manifest_sha256 text)
RETURNS TABLE (outcome text, event_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  scope record;
  v_row record;
  v_event uuid;
  v_now timestamptz := statement_timestamp();
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  SELECT * INTO scope FROM collaboration.document_scope(p_document_id);
  IF collaboration.actor_role(scope.institution_id, scope.assignment_id, scope.principal_id) IS DISTINCT FROM 'student'
     OR p_import_id IS NULL THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT e.manifest_sha256, e.base_revision, e.prepared_at INTO v_row
    FROM collaboration.import_event e
   WHERE e.import_id = p_import_id AND e.institution_id = scope.institution_id
     AND e.document_id = p_document_id AND e.owner_id = actor.user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT c.event_id INTO v_event FROM collaboration.import_confirmation c WHERE c.import_id = p_import_id;
  IF v_event IS NOT NULL THEN
    IF v_row.manifest_sha256 IS DISTINCT FROM p_manifest_sha256 THEN
      RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::uuid;
    ELSE
      RETURN QUERY SELECT 'already-confirmed'::text, v_event;
    END IF;
    RETURN;
  END IF;
  IF v_row.manifest_sha256 IS DISTINCT FROM p_manifest_sha256 THEN
    RETURN QUERY SELECT 'MANIFEST_MISMATCH'::text, NULL::uuid;
    RETURN;
  END IF;
  IF v_now < v_row.prepared_at OR v_now >= v_row.prepared_at + interval '60 minutes' THEN
    RETURN QUERY SELECT 'EXPIRED'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM collaboration.lock_document_for_write(p_document_id);
  IF NOT collaboration.work_takes_import(p_document_id, scope.assignment_id, scope.institution_id) THEN
    RETURN QUERY SELECT 'IMPORT_NOT_ALLOWED'::text, NULL::uuid;
    RETURN;
  END IF;
  IF collaboration.document_import_revision(p_document_id) IS DISTINCT FROM v_row.base_revision THEN
    RETURN QUERY SELECT 'REVISION_CHANGED'::text, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO collaboration.import_confirmation (import_id, institution_id, document_id, owner_id, confirmed_at)
  VALUES (p_import_id, scope.institution_id, p_document_id, actor.user_id, v_now)
  RETURNING import_confirmation.event_id INTO v_event;
  RETURN QUERY SELECT 'confirmed'::text, v_event;
END
$$;

DROP FUNCTION collaboration.lock_import_order(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
RESET ROLE;
