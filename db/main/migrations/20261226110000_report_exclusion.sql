-- migrate:up
-- IZVJ-UKLONI-IZVOR-SRV (Ductus#2074; Daniel 18 Dec 2026, c.7826641994 point 3):
-- a teacher of a work excludes one item of the work's report (a range of origin
-- of a revision, or a finding of the match with the assistant: the template of
-- the assignment, the student's own earlier work, a quoted passage) with a
-- reason that is required. The report itself is never changed: the ranges
-- (evidence.origin_segment) and the findings (evidence.assistant_match_finding)
-- stay as recorded, and an exclusion is a layer above them that names its item.
-- An exclusion is never removed or rewritten: who excluded, when and why stays,
-- and a teacher may restore the item, again with who, when and why. A restored
-- item may be excluded again, as a new exclusion. The student who owns the work
-- reads the same record as the teachers. No share, no band, no score.
--
--   evidence.report_exclusion           one row per exclusion: the work, the
--                                       item (exactly one kind of target), the
--                                       reason (closed list) and its text, who
--                                       (the account and the reader role it had)
--                                       and when. Append-only.
--   evidence.report_exclusion_restore   at most one per exclusion: its text,
--                                       who and when. Append-only.
--
-- Only through the RPCs. The tables belong to the evidence role with forced RLS
-- and no privilege for any other role. Who writes comes from the relation to the
-- work (a reader: the teacher of the course, the teacher of the seminar group or
-- the mentor; never the owner, never from a role alone), who reads from the
-- relation too (the owner or a reader), through app.origin_work_access (C-23).
-- An item must exist in the work's report: a range recorded for the work's
-- document in that revision with exactly that block, start and end, or a
-- finding of the work with that segment and answer (only while the switch of
-- the institution, assistantMatchEnabled, is on; while it is off nothing of the
-- match is written or read, so exclusions of findings are not read either).
-- Errors carry no input: ZD401 no session, ZD403 for every refusal (no relation,
-- the owner writing, an unknown work, item or exclusion), ZD409 an item that is
-- already excluded or an exclusion already restored, ZD422 invalid input or a
-- work that already has 1000 exclusions.
--
--   app.exclude_from_report    a reader of the work excludes one item
--   app.restore_to_report      a reader of the work restores an excluded item
--   app.report_exclusions      the exclusions of a work with their restorations,
--                              the same for the owner and the readers
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
-- The foreign keys to the assignment and the student, as 20261213100800.
GRANT USAGE ON SCHEMA institution, identity TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
GRANT REFERENCES ON institution.assignment, identity.user_account TO ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.report_exclusion_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'report exclusion is append-only' USING ERRCODE = 'ZD403';
END
$$;

CREATE TABLE evidence.report_exclusion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- The document of the work, which the ranges of origin are recorded for.
  document_id text NOT NULL CHECK (char_length(document_id) BETWEEN 1 AND 256),
  target text NOT NULL CHECK (target IN ('origin_segment', 'assistant_match')),
  -- origin_segment: the revision, the block and the range of code points.
  revision bigint CHECK (revision BETWEEN 0 AND 9007199254740991),
  block_id text
    CHECK (block_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  start_at integer CHECK (start_at BETWEEN 0 AND 9999999),
  end_at integer CHECK (end_at BETWEEN 1 AND 10000000),
  -- assistant_match: the segment and the answer of the finding.
  segment_ref text CHECK (char_length(segment_ref) BETWEEN 1 AND 128 AND segment_ref !~ '[[:cntrl:]]'),
  message_id uuid,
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
  CHECK (CASE target
    WHEN 'origin_segment' THEN revision IS NOT NULL AND block_id IS NOT NULL AND start_at IS NOT NULL
      AND end_at IS NOT NULL AND end_at > start_at AND segment_ref IS NULL AND message_id IS NULL
    ELSE revision IS NULL AND block_id IS NULL AND start_at IS NULL AND end_at IS NULL
      AND segment_ref IS NOT NULL AND message_id IS NOT NULL END),
  UNIQUE (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX report_exclusion_work_idx
  ON evidence.report_exclusion (institution_id, assignment_id, student_id, excluded_at);
CREATE INDEX report_exclusion_student_idx ON evidence.report_exclusion (student_id, institution_id);

CREATE TABLE evidence.report_exclusion_restore (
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
  FOREIGN KEY (exclusion_id, institution_id) REFERENCES evidence.report_exclusion (id, institution_id)
);

CREATE TRIGGER report_exclusion_append_only BEFORE UPDATE OR DELETE ON evidence.report_exclusion
  FOR EACH ROW EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER report_exclusion_no_truncate BEFORE TRUNCATE ON evidence.report_exclusion
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER report_exclusion_restore_append_only BEFORE UPDATE OR DELETE ON evidence.report_exclusion_restore
  FOR EACH ROW EXECUTE FUNCTION evidence.report_exclusion_append_only();
CREATE TRIGGER report_exclusion_restore_no_truncate BEFORE TRUNCATE ON evidence.report_exclusion_restore
  FOR EACH STATEMENT EXECUTE FUNCTION evidence.report_exclusion_append_only();

ALTER TABLE evidence.report_exclusion ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.report_exclusion FORCE ROW LEVEL SECURITY;
CREATE POLICY report_exclusion_owner ON evidence.report_exclusion
  TO ductus_evidence USING (true) WITH CHECK (true);
ALTER TABLE evidence.report_exclusion_restore ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence.report_exclusion_restore FORCE ROW LEVEL SECURITY;
CREATE POLICY report_exclusion_restore_owner ON evidence.report_exclusion_restore
  TO ductus_evidence USING (true) WITH CHECK (true);

-- Evidence-owned workers, called only by the identity-owned RPCs below, which
-- have checked the input and the relation. The institution and the actor come
-- from the session; the work (assignment, student, document) from the RPC.

-- One lock per work serializes the check of an active exclusion, the limit and
-- the insert, and a restoration with a new exclusion of the same item.
CREATE FUNCTION app.report_exclusion_lock(p_assignment_id uuid, p_student_id uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'evidence.report_exclusion:' || p_assignment_id::text || ':' || p_student_id::text, 0))
$$;

CREATE FUNCTION app.report_exclusion_add(
  p_assignment_id uuid, p_student_id uuid, p_document_id text, p_role text, p_target text,
  p_revision bigint, p_block_id text, p_start integer, p_end integer, p_segment_ref text, p_message_id uuid,
  p_reason text, p_text text)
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
  -- The item must stand in the work's report.
  IF p_target = 'origin_segment' THEN
    IF NOT EXISTS (
         SELECT 1 FROM evidence.origin_segment s
          WHERE s.institution_id = v_institution AND s.document_id = p_document_id AND s.revision = p_revision
            AND s.block_id = p_block_id AND s.start_at = p_start AND s.end_at = p_end) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSIF p_target = 'assistant_match' THEN
    IF NOT app.assistant_match_enabled() OR NOT EXISTS (
         SELECT 1 FROM evidence.assistant_match_finding f
          WHERE f.institution_id = v_institution AND f.assignment_id = p_assignment_id
            AND f.student_id = p_student_id AND f.segment_ref = p_segment_ref AND f.message_id = p_message_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  PERFORM app.report_exclusion_lock(p_assignment_id, p_student_id);
  IF EXISTS (
       SELECT 1 FROM evidence.report_exclusion e
        WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
          AND e.student_id = p_student_id AND e.target = p_target
          AND e.revision IS NOT DISTINCT FROM p_revision AND e.block_id IS NOT DISTINCT FROM p_block_id
          AND e.start_at IS NOT DISTINCT FROM p_start AND e.end_at IS NOT DISTINCT FROM p_end
          AND e.segment_ref IS NOT DISTINCT FROM p_segment_ref AND e.message_id IS NOT DISTINCT FROM p_message_id
          AND NOT EXISTS (SELECT 1 FROM evidence.report_exclusion_restore r
                           WHERE r.exclusion_id = e.id AND r.institution_id = e.institution_id)) THEN
    RAISE EXCEPTION 'already excluded' USING ERRCODE = 'ZD409';
  END IF;
  IF (SELECT count(*) FROM evidence.report_exclusion e
       WHERE e.institution_id = v_institution AND e.assignment_id = p_assignment_id
         AND e.student_id = p_student_id) >= 1000 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO evidence.report_exclusion
    (institution_id, assignment_id, student_id, document_id, target, revision, block_id, start_at, end_at,
     segment_ref, message_id, reason, reason_text, excluded_by, excluded_by_role)
  VALUES (v_institution, p_assignment_id, p_student_id, p_document_id, p_target,
          CASE WHEN p_target = 'origin_segment' THEN p_revision END,
          CASE WHEN p_target = 'origin_segment' THEN p_block_id END,
          CASE WHEN p_target = 'origin_segment' THEN p_start END,
          CASE WHEN p_target = 'origin_segment' THEN p_end END,
          CASE WHEN p_target = 'assistant_match' THEN p_segment_ref END,
          CASE WHEN p_target = 'assistant_match' THEN p_message_id END,
          p_reason, p_text, v_user, p_role)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN check_violation THEN
  RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
END
$$;

CREATE FUNCTION app.report_exclusion_restore_add(
  p_assignment_id uuid, p_student_id uuid, p_exclusion_id uuid, p_role text, p_text text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_target text;
  v_at timestamptz;
BEGIN
  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_institution IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM app.report_exclusion_lock(p_assignment_id, p_student_id);
  SELECT e.target INTO v_target FROM evidence.report_exclusion e
   WHERE e.id = p_exclusion_id AND e.institution_id = v_institution
     AND e.assignment_id = p_assignment_id AND e.student_id = p_student_id;
  -- An exclusion of a finding is not read while the switch is off, so it is not restored either.
  IF v_target IS NULL OR (v_target = 'assistant_match' AND NOT app.assistant_match_enabled()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  INSERT INTO evidence.report_exclusion_restore (exclusion_id, institution_id, restore_text, restored_by, restored_by_role)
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

CREATE FUNCTION app.report_exclusions_of(p_assignment_id uuid, p_student_id uuid)
RETURNS TABLE (id uuid, target text, revision bigint, block_id text, start_at integer, end_at integer,
               segment_ref text, message_id uuid, reason text, reason_text text, excluded_by uuid,
               excluded_by_role text, excluded_at timestamptz, restore_text text, restored_by uuid,
               restored_by_role text, restored_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT e.id, e.target, e.revision, e.block_id, e.start_at, e.end_at, e.segment_ref, e.message_id,
         e.reason, e.reason_text, e.excluded_by, e.excluded_by_role, e.excluded_at,
         r.restore_text, r.restored_by, r.restored_by_role, r.restored_at
    FROM app.current_actor() a
    JOIN evidence.report_exclusion e
      ON e.institution_id = a.institution_id AND e.assignment_id = p_assignment_id AND e.student_id = p_student_id
    LEFT JOIN evidence.report_exclusion_restore r ON r.exclusion_id = e.id AND r.institution_id = e.institution_id
   WHERE e.target = 'origin_segment' OR app.assistant_match_enabled()
   ORDER BY e.excluded_at, e.id
$$;

REVOKE ALL ON FUNCTION app.report_exclusion_lock(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_exclusion_add(uuid, uuid, text, text, text, bigint, text, integer, integer, text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_exclusion_restore_add(uuid, uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_exclusions_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_exclusion_add(uuid, uuid, text, text, text, bigint, text, integer, integer, text, uuid, text, text) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.report_exclusion_restore_add(uuid, uuid, uuid, text, text) TO ductus_identity;
GRANT EXECUTE ON FUNCTION app.report_exclusions_of(uuid, uuid) TO ductus_identity;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- The reader of a work: its assignment, its student and the reader role of the
-- caller (teacher, mentor or seminar_teacher). The owner and anyone without the
-- relation read ZD403, as does an unknown or malformed work.
CREATE FUNCTION app.report_exclusion_reader(p_document_id text)
RETURNS TABLE (assignment_id uuid, student_id uuid, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
  v_role text;
BEGIN
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  IF v_access.is_owner IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  v_role := audit.reader_role((SELECT a.institution_id FROM app.current_actor() a),
                              v_access.assignment_id, v_access.student_id);
  IF v_role IS NULL OR v_role NOT IN ('teacher', 'mentor', 'seminar_teacher') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY SELECT v_access.assignment_id, v_access.student_id, v_role;
END
$$;

CREATE FUNCTION app.exclude_from_report(
  p_document_id text, p_target text, p_revision bigint, p_block_id text, p_start integer, p_end integer,
  p_segment_ref text, p_message_id uuid, p_reason text, p_text text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reader record;
  v_bad boolean;
BEGIN
  PERFORM institution.require_actor();
  -- The shape of the item first: exactly the fields of its kind.
  v_bad := CASE p_target
       WHEN 'origin_segment' THEN
         p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991
         OR p_block_id IS NULL OR p_block_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR p_start IS NULL OR p_start NOT BETWEEN 0 AND 9999999
         OR p_end IS NULL OR p_end NOT BETWEEN 1 AND 10000000 OR p_end <= p_start
         OR p_segment_ref IS NOT NULL OR p_message_id IS NOT NULL
       WHEN 'assistant_match' THEN
         p_segment_ref IS NULL OR char_length(p_segment_ref) NOT BETWEEN 1 AND 128 OR p_segment_ref ~ '[[:cntrl:]]'
         OR p_message_id IS NULL
         OR p_revision IS NOT NULL OR p_block_id IS NOT NULL OR p_start IS NOT NULL OR p_end IS NOT NULL
       ELSE true END;
  IF v_bad IS NOT false OR p_reason IS NULL
     OR p_reason NOT IN ('assignment_template', 'own_earlier_work', 'quotation', 'other')
     OR NOT coalesce(collaboration.is_comment_body(p_text), false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_reader FROM app.report_exclusion_reader(p_document_id);
  RETURN app.report_exclusion_add(v_reader.assignment_id, v_reader.student_id, p_document_id, v_reader.role,
                                  p_target, p_revision, p_block_id, p_start, p_end, p_segment_ref, p_message_id,
                                  p_reason, p_text);
END
$$;

CREATE FUNCTION app.restore_to_report(p_document_id text, p_exclusion_id uuid, p_text text)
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
  RETURN app.report_exclusion_restore_add(v_reader.assignment_id, v_reader.student_id, p_exclusion_id,
                                          v_reader.role, p_text);
END
$$;

-- The names come from identity.person_name (null when the provider released
-- none); the account ids never leave the database.
CREATE FUNCTION app.report_exclusions(p_document_id text)
RETURNS TABLE (id uuid, target text, revision bigint, block_id text, start_at integer, end_at integer,
               segment_ref text, message_id uuid, reason text, reason_text text, excluded_by_name text,
               excluded_by_role text, excluded_at timestamptz, restore_text text, restored_by_name text,
               restored_by_role text, restored_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_access record;
BEGIN
  PERFORM institution.require_actor();
  SELECT * INTO v_access FROM app.origin_work_access(p_document_id, false);
  RETURN QUERY
    SELECT x.id, x.target, x.revision, x.block_id, x.start_at, x.end_at, x.segment_ref, x.message_id,
           x.reason, x.reason_text,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n WHERE n.user_id = x.excluded_by),
           x.excluded_by_role, x.excluded_at, x.restore_text,
           (SELECT n.given_name || ' ' || n.family_name FROM identity.person_name n WHERE n.user_id = x.restored_by),
           x.restored_by_role, x.restored_at
      FROM app.report_exclusions_of(v_access.assignment_id, v_access.student_id) x;
END
$$;

REVOKE ALL ON FUNCTION app.report_exclusion_reader(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.exclude_from_report(text, text, bigint, text, integer, integer, text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.restore_to_report(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_exclusions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exclude_from_report(text, text, bigint, text, integer, integer, text, uuid, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.restore_to_report(text, uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.report_exclusions(text) TO ductus_app;

REVOKE REFERENCES ON institution.assignment, identity.user_account FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
REVOKE USAGE ON SCHEMA institution, identity FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity, ductus_evidence;
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.report_exclusions(text);
DROP FUNCTION app.restore_to_report(text, uuid, text);
DROP FUNCTION app.exclude_from_report(text, text, bigint, text, integer, integer, text, uuid, text, text);
DROP FUNCTION app.report_exclusion_reader(text);
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION app.report_exclusions_of(uuid, uuid);
DROP FUNCTION app.report_exclusion_restore_add(uuid, uuid, uuid, text, text);
DROP FUNCTION app.report_exclusion_add(uuid, uuid, text, text, text, bigint, text, integer, integer, text, uuid, text, text);
DROP FUNCTION app.report_exclusion_lock(uuid, uuid);
DROP TABLE evidence.report_exclusion_restore;
DROP TABLE evidence.report_exclusion;
DROP FUNCTION evidence.report_exclusion_append_only();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity, ductus_evidence;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
