-- migrate:up
-- PODUDARNOST-IZUZIMANJE-SRV (D-260; docs/contracts/work-similarity-v1.md): a teacher of a work leaves
-- one public source out of the share of its check ("Provjera podudarnosti"), for example the template of
-- the assignment or the student's own earlier work, with a reason that is required, and may take it back,
-- again with a reason. The report of the check stays as the service made it: an exclusion is a record
-- above it that names its source. It is never removed or rewritten, and the student who owns the work
-- reads the same record as the teachers. Built as 20261226110000 (evidence.report_exclusion), whose reader
-- check and append-only trigger it uses; the item is a source of the internet and not a part of the work,
-- so it has its own tables. No share and no score is stored.
--
--   evidence.similarity_exclusion          one row per exclusion: the work, the source (its id in the
--                                          report, its title and address when it was excluded), the reason
--                                          (closed list) and its text, who and when. Append-only.
--   evidence.similarity_exclusion_restore  at most one per exclusion: its text, who and when. Append-only.
--
--   app.exclude_similarity_source   a reader of the work excludes one source
--   app.restore_similarity_source   a reader of the work takes an exclusion back
--   app.similarity_exclusions       the exclusions of a work with their restorations, the same for the
--                                   owner and the readers
--
-- Errors as 20261226110000: ZD401 no session, ZD403 every refusal (no relation, the owner writing, an
-- unknown work or exclusion), ZD409 already excluded or already restored, ZD422 invalid input or a work
-- that already has 1000 exclusions.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
GRANT USAGE ON SCHEMA institution, identity TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
GRANT REFERENCES ON institution.assignment, identity.user_account TO ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.similarity_exclusion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  document_id text NOT NULL CHECK (char_length(document_id) BETWEEN 1 AND 256),
  -- The source as the report names it: the id follows from its address, so it is the same in the next check.
  source_id text NOT NULL CHECK (source_id ~ '^[0-9a-f]{16}$'),
  source_title text NOT NULL CHECK (char_length(source_title) BETWEEN 1 AND 2000 AND source_title !~ '[[:cntrl:]]'),
  source_url text CHECK (char_length(source_url) <= 4096 AND source_url ~ '^https?://' AND source_url !~ '[[:cntrl:]]'),
  reason text NOT NULL CHECK (reason IN ('assignment_template', 'own_earlier_work', 'quotation', 'other')),
  reason_text text NOT NULL CHECK (
    reason_text IS NFC NORMALIZED
    AND char_length(reason_text) BETWEEN 1 AND 2000
    AND reason_text ~ '[^[:space:]]'
    AND translate(reason_text, E'\n\t', '') !~ '[[:cntrl:]]'
    AND reason_text !~ E'[\u202A-\u202E\u2066-\u2069]'),
  -- The account by id only, no foreign key: the record outlives the account.
  excluded_by uuid NOT NULL,
  excluded_by_role text NOT NULL CHECK (excluded_by_role IN ('teacher', 'mentor', 'seminar_teacher')),
  excluded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX similarity_exclusion_work_idx
  ON evidence.similarity_exclusion (institution_id, assignment_id, student_id, excluded_at);
CREATE INDEX similarity_exclusion_student_idx ON evidence.similarity_exclusion (student_id, institution_id);

CREATE TABLE evidence.similarity_exclusion_restore (
  exclusion_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  restore_text text NOT NULL CHECK (
    restore_text IS NFC NORMALIZED
    AND char_length(restore_text) BETWEEN 1 AND 2000
    AND restore_text ~ '[^[:space:]]'
    AND translate(restore_text, E'\n\t', '') !~ '[[:cntrl:]]'
    AND restore_text !~ E'[\u202A-\u202E\u2066-\u2069]'),
  restored_by uuid NOT NULL,
  restored_by_role text NOT NULL CHECK (restored_by_role IN ('teacher', 'mentor', 'seminar_teacher')),
  restored_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (exclusion_id, institution_id) REFERENCES evidence.similarity_exclusion (id, institution_id)
);

CREATE TRIGGER similarity_exclusion_append_only BEFORE UPDATE OR DELETE ON evidence.similarity_exclusion
  FOR EACH ROW EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER similarity_exclusion_no_truncate BEFORE TRUNCATE ON evidence.similarity_exclusion
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER similarity_exclusion_restore_append_only BEFORE UPDATE OR DELETE ON evidence.similarity_exclusion_restore
  FOR EACH ROW EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER similarity_exclusion_restore_no_truncate BEFORE TRUNCATE ON evidence.similarity_exclusion_restore
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.report_exclusion_append_only();

ALTER TABLE evidence.similarity_exclusion ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.similarity_exclusion FORCE ROW LEVEL SECURITY;
CREATE POLICY similarity_exclusion_owner ON evidence.similarity_exclusion
  TO ductus_evidence USING (true) WITH CHECK (true);
ALTER TABLE evidence.similarity_exclusion_restore ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.similarity_exclusion_restore FORCE ROW LEVEL SECURITY;
CREATE POLICY similarity_exclusion_restore_owner ON evidence.similarity_exclusion_restore
  TO ductus_evidence USING (true) WITH CHECK (true);

-- Evidence-owned workers, called only by the identity-owned RPCs below, which have checked the input and
-- the relation. The institution and the actor come from the session; the work from the RPC. One lock per
-- work serializes the check of an active exclusion, the limit and the insert with a restoration.
CREATE FUNCTION app.similarity_exclusion_lock(p_assignment_id uuid, p_student_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'evidence.similarity_exclusion:' || p_assignment_id::text || ':' || p_student_id::text, 0))
$$;

CREATE FUNCTION app.similarity_exclusion_add(
  p_assignment_id uuid, p_student_id uuid, p_document_id text, p_role text,
  p_source_id text, p_source_title text, p_source_url text, p_reason text, p_text text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_id uuid;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_institution IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM app.similarity_exclusion_lock(p_assignment_id, p_student_id);
  IF EXISTS (
       SELECT 1 FROM evidence.similarity_exclusion e
        WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
          AND e.student_id = p_student_id AND e.source_id = p_source_id
          AND NOT EXISTS (SELECT 1 FROM evidence.similarity_exclusion_restore r
                           WHERE r.exclusion_id = e.id AND r.institution_id = e.institution_id)) THEN
    RAISE EXCEPTION 'already excluded' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM evidence.similarity_exclusion e
       WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
         AND e.student_id = p_student_id) >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO evidence.similarity_exclusion
    (institution_id, assignment_id, student_id, document_id, source_id, source_title, source_url,
     reason, reason_text, excluded_by, excluded_by_role)
  VALUES (v_institution, p_assignment_id, p_student_id, p_document_id, p_source_id, p_source_title, p_source_url,
          p_reason, p_text, v_user, p_role)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN check_violation OR not_null_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.similarity_exclusion_restore_add(
  p_assignment_id uuid, p_student_id uuid, p_exclusion_id uuid, p_role text, p_text text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_at timestamptz;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_institution IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM app.similarity_exclusion_lock(p_assignment_id, p_student_id);
  IF NOT EXISTS (
       SELECT 1 FROM evidence.similarity_exclusion e
        WHERE e.id = p_exclusion_id AND e.institution_id = v_institution
          AND e.assignment_id = p_assignment_id AND e.student_id = p_student_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO evidence.similarity_exclusion_restore (exclusion_id, institution_id, restore_text, restored_by, restored_by_role)
  VALUES (p_exclusion_id, v_institution, p_text, v_user, p_role)
  ON CONFLICT (exclusion_id) DO NOTHING
  RETURNING restored_at INTO v_at;
  IF v_at IS NULL THEN
    RAISE EXCEPTION 'already restored' USING ERRCODE = 'ZD409';
  END IF;
  RETURN v_at;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.similarity_exclusions_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (id uuid, source_id text, source_title text, source_url text, reason text, reason_text text,
               excluded_by uuid, excluded_by_role text, excluded_at timestamptz, restore_text text,
               restored_by uuid, restored_by_role text, restored_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id, e.source_id, e.source_title, e.source_url, e.reason, e.reason_text, e.excluded_by,
         e.excluded_by_role, e.excluded_at, r.restore_text, r.restored_by, r.restored_by_role, r.restored_at
    FROM app.current_actor() a
    JOIN evidence.similarity_exclusion e
      ON e.institution_id = a.institution_id AND e.assignment_id = p_assignment_id AND e.student_id = p_student_id
    LEFT JOIN evidence.similarity_exclusion_restore r ON r.exclusion_id = e.id AND r.institution_id = e.institution_id
   ORDER BY e.excluded_at, e.id
$$;

REVOKE ALL ON FUNCTION app.similarity_exclusion_lock(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.similarity_exclusion_add(uuid, uuid, text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.similarity_exclusion_restore_add(uuid, uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.similarity_exclusions_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.similarity_exclusion_add(uuid, uuid, text, text, text, text, text, text, text) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.similarity_exclusion_restore_add(uuid, uuid, uuid, text, text) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.similarity_exclusions_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

CREATE FUNCTION app.exclude_similarity_source(
  p_document_id text, p_source_id text, p_source_title text, p_source_url text, p_reason text, p_text text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
BEGIN
  PERFORM institution.require_actor();
  IF p_source_id IS NULL OR p_source_id !~ '^[0-9a-f]{16}$'
     OR p_reason IS NULL OR p_reason NOT IN ('assignment_template', 'own_earlier_work', 'quotation', 'other')
     OR NOT coalesce(collaboration.is_comment_body(p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_reader FROM app.report_exclusion_reader(p_document_id);
  RETURN app.similarity_exclusion_add(v_reader.assignment_id, v_reader.student_id, p_document_id, v_reader.role,
                                      p_source_id, p_source_title, p_source_url, p_reason, p_text);
END
$$;

CREATE FUNCTION app.restore_similarity_source(p_document_id text, p_exclusion_id uuid, p_text text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
BEGIN
  PERFORM institution.require_actor();
  IF p_exclusion_id IS NULL OR NOT coalesce(collaboration.is_comment_body(p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_reader FROM app.report_exclusion_reader(p_document_id);
  RETURN app.similarity_exclusion_restore_add(v_reader.assignment_id, v_reader.student_id, p_exclusion_id,
                                              v_reader.role, p_text);
END
$$;

-- The names come from identity.person_name (null when the provider released none); the account ids never
-- leave the database.
CREATE FUNCTION app.similarity_exclusions(p_document_id text)
RETURNS TABLE (id uuid, source_id text, source_title text, source_url text, reason text, reason_text text,
               excluded_by_name text, excluded_by_role text, excluded_at timestamptz, restore_text text,
               restored_by_name text, restored_by_role text, restored_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT x.id, x.source_id, x.source_title, x.source_url, x.reason, x.reason_text,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n WHERE n.user_id = x.excluded_by),
           x.excluded_by_role, x.excluded_at, x.restore_text,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n WHERE n.user_id = x.restored_by),
           x.restored_by_role, x.restored_at
      FROM app.similarity_exclusions_of(v_access.assignment_id, v_access.student_id) x;
END
$$;

REVOKE ALL ON FUNCTION app.exclude_similarity_source(text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.restore_similarity_source(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.similarity_exclusions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exclude_similarity_source(text, text, text, text, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.restore_similarity_source(text, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.similarity_exclusions(text) TO ductus_app;

-- The institution's exit package gains the two tables; every other line stays as it stands.
DO $$
DECLARE
  v_line constant text := '    (''evidence.report_exclusion_restore'', 21, ''{}''::text[]),' || E'\n';
  v_def text := pg_catalog.pg_get_functiondef('app.institution_exit_sources()'::regprocedure);
BEGIN
  IF pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_line, '')) <> pg_catalog.length(v_line) THEN
    RAISE EXCEPTION 'PODUDARNOST-IZUZIMANJE-SRV: institution_exit_sources does not contain the expected line once: %', v_line;
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_line, v_line
    || '    (''evidence.similarity_exclusion'', 21, ''{}''::text[]),' || E'\n'
    || '    (''evidence.similarity_exclusion_restore'', 21, ''{}''::text[]),' || E'\n');
END
$$;

REVOKE REFERENCES ON institution.assignment, identity.user_account FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE USAGE ON SCHEMA institution, identity FROM ductus_evidence;

-- migrate:down
-- Forward only. Staging and production only go forward (docs/BACKEND.md §6), and the record of
-- exclusions is append-only. A local database is made again with db:up instead.
DO $$
BEGIN
  RAISE EXCEPTION 'PODUDARNOST-IZUZIMANJE-SRV does not go down; recreate the local database';
END
$$;
