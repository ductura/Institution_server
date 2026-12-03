-- migrate:up
-- SRV-ED-IZVOR-POTVRDA-UKLONI (Ductus#2063 c.7379938328; ED-CIJELI,
-- paritet-editor-3 C-40, lab BLOK c.7345805273 "removing a confirmation"):
-- the student removes one proof of a source of the own work, not the whole
-- source (the source and its other proofs stay).
--
-- The removal is soft: institution.source_proof gets removed_at, and a removed
-- proof no longer reads anywhere (source_proofs, read_source_proof_image, the
-- proofCount of app.teacher_source_guidance) and no longer counts towards the
-- 200 proofs of a work. Its row and bytes stay, so the bytes still count
-- towards the 100 MiB of a work. Removing the whole source (delete_work_source,
-- delete_teacher_work_source) still removes its proofs, removed or not, as
-- before.
--
-- The removal is kept in the audit trail: one append-only row in
-- audit.source_proof_removal_event per removal, with the work, the source, the
-- proof, the hash of its bytes and the time. It names the proof by id only, with
-- no foreign key to the proof, so removing the source later keeps the trail.
-- No page, note or bytes go into the trail.
--
--   institution.source_proof.removed_at   when the student removed the proof
--   audit.source_proof_removal_event      the trail of removals; forced RLS,
--                                         append-only, no role reads it
--   institution.remove_source_proof       the student of the work removes a
--                                         proof of a source of the own work
--
-- Access as for adding a proof: only the student of the work
-- (institution.work_source_access = 'student'), never from a role alone (C-23).
-- The institution and the student come from the session. Errors carry no
-- input: ZD401 no session, ZD403 no relation, a source that is not in the
-- work, a proof of another source or work, or a proof already removed (one
-- answer for every refusal).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.source_proof ADD COLUMN removed_at timestamptz;

CREATE TABLE audit.source_proof_removal_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  source_id uuid NOT NULL,
  proof_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  occurred_at timestamptz NOT NULL,
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE UNIQUE INDEX source_proof_removal_event_proof_idx ON audit.source_proof_removal_event (proof_id);
CREATE INDEX source_proof_removal_event_assignment_idx
  ON audit.source_proof_removal_event (assignment_id, institution_id);
CREATE INDEX source_proof_removal_event_student_idx
  ON audit.source_proof_removal_event (student_id, institution_id);
CREATE TRIGGER source_proof_removal_event_append_only BEFORE UPDATE OR DELETE ON audit.source_proof_removal_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER source_proof_removal_event_no_truncate BEFORE TRUNCATE ON audit.source_proof_removal_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE audit.source_proof_removal_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.source_proof_removal_event FORCE ROW LEVEL SECURITY;
CREATE POLICY source_proof_removal_event_owner ON audit.source_proof_removal_event TO ductus_identity
  USING (true) WITH CHECK (true);

-- The student of the work removes one proof of a source of the own work. The
-- proof is named by its work, source and id together; a proof already removed
-- is ZD403 like one that never was.
CREATE FUNCTION institution.remove_source_proof(p_assignment_id uuid, p_source_id uuid, p_proof_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_sha256 text;
  v_removed timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- The same writer lock as add_source_proof, so the bounds there hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('source_proof:' || p_assignment_id || ':' || v_user, 0));
  UPDATE institution.source_proof s
     SET removed_at = statement_timestamp()
   WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id
     AND s.student_id = v_user AND s.source_id = p_source_id AND s.id = p_proof_id
     AND s.removed_at IS NULL
  RETURNING s.sha256, s.removed_at INTO v_sha256, v_removed;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO audit.source_proof_removal_event
    (institution_id, assignment_id, student_id, source_id, proof_id, sha256, occurred_at)
  VALUES (v_institution, p_assignment_id, v_user, p_source_id, p_proof_id, v_sha256, v_removed);
END
$$;

REVOKE ALL ON FUNCTION institution.remove_source_proof(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.remove_source_proof(uuid, uuid, uuid) TO ductus_app;

-- The readers and the bound of 20261121130000 and 20261213100500, now without
-- removed proofs. The signatures, owners and grants stay.
CREATE OR REPLACE FUNCTION institution.add_source_proof(p_assignment_id uuid, p_source_id uuid, p_page text,
                                             p_note text, p_image bytea)
RETURNS TABLE (id uuid, page text, note text, byte_size integer, sha256 text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.source_proof_text_valid(p_page, 30, false)
     OR (p_note IS NOT NULL AND NOT institution.source_proof_text_valid(p_note, 2000, true))
     OR NOT coalesce(octet_length(p_image) BETWEEN 4 AND 1048576, false)
     OR substr(p_image, 1, 3) <> '\xffd8ff'::bytea THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student'
     OR NOT EXISTS (SELECT 1 FROM institution.work_source w
                     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id
                       AND w.student_id = v_user AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('source_proof:' || p_assignment_id || ':' || v_user, 0));
  -- 200 proofs that still read; the bytes count removed proofs as well, since
  -- their bytes are kept (removing and adding again does not grow past 100 MiB).
  IF (SELECT count(*) FILTER (WHERE s.removed_at IS NULL) >= 200
             OR coalesce(sum(s.byte_size), 0) + octet_length(p_image) > 104857600
        FROM institution.source_proof s
       WHERE s.assignment_id = p_assignment_id AND s.student_id = v_user) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.source_proof AS s
      (institution_id, assignment_id, student_id, source_id, page, note, image, byte_size, sha256)
    VALUES (v_institution, p_assignment_id, v_user, p_source_id, p_page, p_note, p_image,
            octet_length(p_image), encode(pg_catalog.sha256(p_image), 'hex'))
    RETURNING s.id, s.page, s.note, s.byte_size, s.sha256, s.created_at;
END
$$;


CREATE OR REPLACE FUNCTION institution.source_proofs(p_assignment_id uuid, p_source_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, page text, note text, byte_size integer, sha256 text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed
     OR NOT EXISTS (SELECT 1 FROM institution.work_source w
                     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id
                       AND w.student_id = v_student AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.id, s.page, s.note, s.byte_size, s.sha256, s.created_at
      FROM institution.source_proof s
     WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id
       AND s.student_id = v_student AND s.source_id = p_source_id AND s.removed_at IS NULL
     ORDER BY s.created_at, s.id;
END
$$;


CREATE OR REPLACE FUNCTION institution.read_source_proof_image(p_assignment_id uuid, p_source_id uuid, p_proof_id uuid,
                                                    p_student_id uuid DEFAULT NULL)
RETURNS TABLE (image bytea, sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.image, s.sha256
      FROM institution.source_proof s
     WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id
       AND s.student_id = v_student AND s.source_id = p_source_id AND s.id = p_proof_id
       AND s.removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;


CREATE OR REPLACE FUNCTION app.teacher_source_guidance(p_document_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_work record;
BEGIN
  SELECT * INTO v_work FROM institution.guidance_work_of(p_document_id, false);
  RETURN jsonb_build_object(
    'canWrite', v_work.role = 'writer',
    'sources', coalesce((
      SELECT jsonb_agg(institution.guidance_source_json(w.id, w.record, w.doi, w.isbn, w.undated, w.requirement,
                                                        w.created_at, w.updated_at)
                       || jsonb_build_object('proofCount', (SELECT count(*) FROM institution.source_proof p
                            WHERE p.assignment_id = w.assignment_id AND p.student_id = w.student_id AND p.source_id = w.id
                              AND p.removed_at IS NULL))
                       ORDER BY w.created_at, w.id)
        FROM institution.work_source w
       WHERE w.assignment_id = v_work.assignment_id AND w.student_id = v_work.student_id), '[]'::jsonb),
    'proofRequests', coalesce((
      SELECT jsonb_agg(institution.guidance_request_json(r) ORDER BY r.created_at, r.id)
        FROM institution.source_proof_request r
       WHERE r.assignment_id = v_work.assignment_id AND r.student_id = v_work.student_id), '[]'::jsonb),
    'literatureSeenAt', (SELECT institution.guidance_instant(s.seen_at) FROM institution.work_literature_seen s
                          WHERE s.assignment_id = v_work.assignment_id AND s.student_id = v_work.student_id));
END
$$;


RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app, audit, institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
-- The functions as 20261121130000 and 20261213100500 wrote them.
CREATE OR REPLACE FUNCTION institution.add_source_proof(p_assignment_id uuid, p_source_id uuid, p_page text,
                                             p_note text, p_image bytea)
RETURNS TABLE (id uuid, page text, note text, byte_size integer, sha256 text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF NOT institution.source_proof_text_valid(p_page, 30, false)
     OR (p_note IS NOT NULL AND NOT institution.source_proof_text_valid(p_note, 2000, true))
     OR NOT coalesce(octet_length(p_image) BETWEEN 4 AND 1048576, false)
     OR substr(p_image, 1, 3) <> '\xffd8ff'::bytea THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF institution.work_source_access(p_assignment_id, v_user) IS DISTINCT FROM 'student'
     OR NOT EXISTS (SELECT 1 FROM institution.work_source w
                     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id
                       AND w.student_id = v_user AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  -- One writer per work at a time, so the bounds below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('source_proof:' || p_assignment_id || ':' || v_user, 0));
  IF (SELECT count(*) >= 200 OR coalesce(sum(s.byte_size), 0) + octet_length(p_image) > 104857600
        FROM institution.source_proof s
       WHERE s.assignment_id = p_assignment_id AND s.student_id = v_user) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  RETURN QUERY
    INSERT INTO institution.source_proof AS s
      (institution_id, assignment_id, student_id, source_id, page, note, image, byte_size, sha256)
    VALUES (v_institution, p_assignment_id, v_user, p_source_id, p_page, p_note, p_image,
            octet_length(p_image), encode(pg_catalog.sha256(p_image), 'hex'))
    RETURNING s.id, s.page, s.note, s.byte_size, s.sha256, s.created_at;
END
$$;


CREATE OR REPLACE FUNCTION institution.source_proofs(p_assignment_id uuid, p_source_id uuid, p_student_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid, page text, note text, byte_size integer, sha256 text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed
     OR NOT EXISTS (SELECT 1 FROM institution.work_source w
                     WHERE w.institution_id = v_institution AND w.assignment_id = p_assignment_id
                       AND w.student_id = v_student AND w.id = p_source_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.id, s.page, s.note, s.byte_size, s.sha256, s.created_at
      FROM institution.source_proof s
     WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id
       AND s.student_id = v_student AND s.source_id = p_source_id
     ORDER BY s.created_at, s.id;
END
$$;


CREATE OR REPLACE FUNCTION institution.read_source_proof_image(p_assignment_id uuid, p_source_id uuid, p_proof_id uuid,
                                                    p_student_id uuid DEFAULT NULL)
RETURNS TABLE (image bytea, sha256 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_student uuid;
  v_needed text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_student := coalesce(p_student_id, v_user);
  v_needed := CASE WHEN v_student = v_user THEN 'student' ELSE 'reader' END;
  IF institution.work_source_access(p_assignment_id, v_student) IS DISTINCT FROM v_needed THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT s.image, s.sha256
      FROM institution.source_proof s
     WHERE s.institution_id = v_institution AND s.assignment_id = p_assignment_id
       AND s.student_id = v_student AND s.source_id = p_source_id AND s.id = p_proof_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;


CREATE OR REPLACE FUNCTION app.teacher_source_guidance(p_document_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_work record;
BEGIN
  SELECT * INTO v_work FROM institution.guidance_work_of(p_document_id, false);
  RETURN jsonb_build_object(
    'canWrite', v_work.role = 'writer',
    'sources', coalesce((
      SELECT jsonb_agg(institution.guidance_source_json(w.id, w.record, w.doi, w.isbn, w.undated, w.requirement,
                                                        w.created_at, w.updated_at)
                       || jsonb_build_object('proofCount', (SELECT count(*) FROM institution.source_proof p
                            WHERE p.assignment_id = w.assignment_id AND p.student_id = w.student_id AND p.source_id = w.id))
                       ORDER BY w.created_at, w.id)
        FROM institution.work_source w
       WHERE w.assignment_id = v_work.assignment_id AND w.student_id = v_work.student_id), '[]'::jsonb),
    'proofRequests', coalesce((
      SELECT jsonb_agg(institution.guidance_request_json(r) ORDER BY r.created_at, r.id)
        FROM institution.source_proof_request r
       WHERE r.assignment_id = v_work.assignment_id AND r.student_id = v_work.student_id), '[]'::jsonb),
    'literatureSeenAt', (SELECT institution.guidance_instant(s.seen_at) FROM institution.work_literature_seen s
                          WHERE s.assignment_id = v_work.assignment_id AND s.student_id = v_work.student_id));
END
$$;


DROP FUNCTION institution.remove_source_proof(uuid, uuid, uuid);
DROP TABLE audit.source_proof_removal_event;
-- Removed proofs read again after the rollback: local only.
ALTER TABLE institution.source_proof DROP COLUMN removed_at;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app, audit, institution FROM ductus_identity;
