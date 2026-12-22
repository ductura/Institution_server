-- migrate:up
-- ARH-S8c: while the name is hidden, the answer carries a label per assignment
-- instead of the person's id. This migration adds the key and the functions.
--
--   collaboration.anonymous_grading_key         one random 32-byte secret per time anonymous grading
--                                               was turned on. It never leaves the database: no
--                                               runtime role reads it and no function returns it
--                                               or puts it in an error.
--   collaboration.anonymous_grading_add_key     trigger: every enabled event makes its own key.
--                                               Only the key of the latest one is used, so
--                                               turning it off and on again gives new labels.
--   collaboration.anonymous_grading_label_of    the label: a keyed SHA-256 over the assignment
--                                               and the student in the form of a version 4 uuid.
--                                               The same student has the same label for as long
--                                               as one assignment stays hidden, and another one
--                                               in every other assignment.
--   collaboration.anonymous_grading_shown_ids   what the caller's answer carries for each
--                                               student: the label while the names are hidden
--                                               from the caller, otherwise the id itself.
--   collaboration.anonymous_grading_student     the way back, for a route that takes the id the
--                                               caller was shown. While hidden only a label is
--                                               known: any other value, a real id too, is null,
--                                               which the server answers like an unknown id.
--                                               When the names are shown the id is itself; the
--                                               last label finds its student after the reveal
--                                               only, never after anonymous grading was turned
--                                               off.
--
-- Who may comes from relations only (C-23): the functions decide with
-- collaboration.anonymous_grading_hides, so only a teacher of the assignment gets or resolves a
-- label. For anyone else a value passes through unchanged and the read behind it refuses. A
-- resolved id gives no access: every read still checks the caller's relation to that student.
-- Hidden without a key is an error (ZD500), never a fall back to the id. ZD401 without a session.
-- Retention: the key belongs to the assignment, like its trail (data class 16, Ductus
-- docs/privacy/06-klase-podataka.md); D-30 decides its period.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- event_id is the enabled event's id. It is written only by the trigger and the backfill below,
-- and no foreign key says so: one would answer a TRUNCATE of the trail before its own refusal.
CREATE TABLE collaboration.anonymous_grading_key (
  event_id bigint PRIMARY KEY,
  assignment_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  secret bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
COMMENT ON TABLE collaboration.anonymous_grading_key IS
  'Secret of the labels that stand for students while an assignment is graded anonymously (ARH-S8c), one per enabled event, append-only, read by no runtime role. Data class 16; retention waits for D-30.';
CREATE TRIGGER anonymous_grading_key_append_only
  BEFORE UPDATE OR DELETE ON collaboration.anonymous_grading_key
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER anonymous_grading_key_no_truncate
  BEFORE TRUNCATE ON collaboration.anonymous_grading_key
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();
ALTER TABLE collaboration.anonymous_grading_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE collaboration.anonymous_grading_key FORCE ROW LEVEL SECURITY;
-- Only the owner role, through the functions below; no runtime role has a grant on the table.
CREATE POLICY anonymous_grading_key_owner ON collaboration.anonymous_grading_key
  TO ductus_identity USING (true) WITH CHECK (true);
REVOKE ALL ON collaboration.anonymous_grading_key FROM PUBLIC, ductus_app, ductus_auth;

-- Makes the key of one enabled event. Two random uuids carry 244 random bits; the hash makes
-- them 32 even bytes. Not callable by any runtime role.
CREATE FUNCTION collaboration.anonymous_grading_add_key()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO collaboration.anonymous_grading_key (event_id, assignment_id, institution_id, secret)
  VALUES (NEW.id, NEW.assignment_id, NEW.institution_id,
          pg_catalog.sha256(pg_catalog.uuid_send(pg_catalog.gen_random_uuid())
                            || pg_catalog.uuid_send(pg_catalog.gen_random_uuid())));
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_add_key() FROM PUBLIC;
CREATE TRIGGER anonymous_grading_event_add_key
  AFTER INSERT ON collaboration.anonymous_grading_event
  FOR EACH ROW WHEN (NEW.kind = 'enabled')
  EXECUTE FUNCTION collaboration.anonymous_grading_add_key();

-- Assignments graded anonymously before this migration. The trigger above already holds the
-- table's lock, so no event can come between.
INSERT INTO collaboration.anonymous_grading_key (event_id, assignment_id, institution_id, secret)
SELECT e.id, e.assignment_id, e.institution_id,
       pg_catalog.sha256(pg_catalog.uuid_send(pg_catalog.gen_random_uuid())
                         || pg_catalog.uuid_send(pg_catalog.gen_random_uuid()))
  FROM collaboration.anonymous_grading_event e
 WHERE e.kind = 'enabled';

-- Keyed twice, so a label cannot be extended or recomputed without the 32-byte key; the first 16
-- bytes with the version and variant bits of a version 4 uuid. The purpose names what the id is, so
-- one key gives unrelated labels for a student and for anything labelled later; it is hashed first to
-- keep every part of the input at a fixed length. Not callable by any runtime role.
CREATE FUNCTION collaboration.anonymous_grading_label_of(
  p_secret bytea, p_purpose bytea, p_assignment_id uuid, p_subject_id uuid)
RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
           pg_catalog.set_byte(
             pg_catalog.set_byte(d.b, 6, (pg_catalog.get_byte(d.b, 6) & 15) | 64),
             8, (pg_catalog.get_byte(d.b, 8) & 63) | 128),
           'hex')::uuid
    FROM (SELECT pg_catalog.substring(
                   pg_catalog.sha256(p_secret || pg_catalog.sha256(
                     p_secret || pg_catalog.sha256(p_purpose)
                       || pg_catalog.uuid_send(p_assignment_id) || pg_catalog.uuid_send(p_subject_id))),
                   1, 16) AS b) d
$$;
REVOKE ALL ON FUNCTION collaboration.anonymous_grading_label_of(bytea, bytea, uuid, uuid) FROM PUBLIC;

-- One row per distinct student, in no order the caller can rely on: a list is ordered by
-- shown_id, which follows neither the name nor the enrolment nor the id.
CREATE FUNCTION collaboration.anonymous_grading_shown_ids(p_assignment_id uuid, p_student_ids uuid[])
RETURNS TABLE (student_id uuid, shown_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_secret bytea;
BEGIN
  IF NOT collaboration.anonymous_grading_hides(p_assignment_id) THEN
    RETURN QUERY SELECT DISTINCT s.id, s.id FROM unnest(p_student_ids) AS s(id) WHERE s.id IS NOT NULL;
    RETURN;
  END IF;
  SELECT k.secret INTO v_secret FROM collaboration.anonymous_grading_key k
   WHERE k.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                        WHERE e.assignment_id = p_assignment_id AND e.kind = 'enabled');
  IF v_secret IS NULL THEN
    RAISE EXCEPTION 'anonymous grading key missing' USING ERRCODE = 'ZD500';
  END IF;
  RETURN QUERY
    SELECT s.id, collaboration.anonymous_grading_label_of(v_secret, 'student'::bytea, p_assignment_id, s.id)
      FROM (SELECT DISTINCT u.id FROM unnest(p_student_ids) AS u(id) WHERE u.id IS NOT NULL) s;
END
$$;

-- Every student the course has ever had is a candidate, so the work of a student who left it can
-- still be opened by its label.
CREATE FUNCTION collaboration.anonymous_grading_student(p_assignment_id uuid, p_shown_id uuid)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rel record;
  v_hides boolean;
  v_kind text;
  v_secret bytea;
  v_student uuid;
BEGIN
  IF p_assignment_id IS NULL OR p_shown_id IS NULL THEN
    RETURN p_shown_id;
  END IF;
  SELECT * INTO v_rel FROM collaboration.anonymous_grading_relation(p_assignment_id);
  IF v_rel.relation IS NULL THEN
    RETURN p_shown_id;
  END IF;
  v_hides := collaboration.anonymous_grading_hides(p_assignment_id);
  v_kind := (collaboration.anonymous_grading_latest(p_assignment_id, v_rel.institution_id)).kind;
  IF NOT v_hides AND v_kind IS DISTINCT FROM 'revealed' THEN
    RETURN p_shown_id;
  END IF;
  SELECT k.secret INTO v_secret FROM collaboration.anonymous_grading_key k
   WHERE k.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                        WHERE e.assignment_id = p_assignment_id
                          AND e.institution_id = v_rel.institution_id AND e.kind = 'enabled');
  IF v_secret IS NULL THEN
    IF v_hides THEN
      RAISE EXCEPTION 'anonymous grading key missing' USING ERRCODE = 'ZD500';
    END IF;
    RETURN p_shown_id;
  END IF;
  SELECT m.user_id INTO v_student
    FROM (SELECT DISTINCT c.user_id FROM institution.course_member c
           WHERE c.course_id = v_rel.course_id AND c.institution_id = v_rel.institution_id
             AND c.role = 'student') m
   WHERE collaboration.anonymous_grading_label_of(v_secret, 'student'::bytea, p_assignment_id, m.user_id) = p_shown_id;
  IF v_student IS NULL AND NOT v_hides THEN
    RETURN p_shown_id;
  END IF;
  RETURN v_student;
END
$$;

REVOKE ALL ON FUNCTION
  collaboration.anonymous_grading_shown_ids(uuid, uuid[]),
  collaboration.anonymous_grading_student(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  collaboration.anonymous_grading_shown_ids(uuid, uuid[]),
  collaboration.anonymous_grading_student(uuid, uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA collaboration TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION collaboration.anonymous_grading_student(uuid, uuid);
DROP FUNCTION collaboration.anonymous_grading_shown_ids(uuid, uuid[]);
DROP FUNCTION collaboration.anonymous_grading_label_of(bytea, bytea, uuid, uuid);
DROP TRIGGER anonymous_grading_event_add_key ON collaboration.anonymous_grading_event;
DROP FUNCTION collaboration.anonymous_grading_add_key();
DROP TABLE collaboration.anonymous_grading_key;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA collaboration FROM ductus_identity;
