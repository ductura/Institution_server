-- migrate:up
-- NF-N-ISVU-OCJ-SRV (Ductus#2071; contract docs/contracts/isvu-v1.md §3): the
-- export of a course's grades to the TRIAL ISVU source, in two steps under the
-- teacher's confirmation (teacher.isvu-grades-preview.post and
-- teacher.isvu-grades-confirm.post).
--
-- Ductura keeps NO grade (PG-10). The grades the teacher typed live only in
-- the server's memory until the preview expires; this migration keeps what
-- the audit trail needs and nothing derived from a grade:
--
--   institution.isvu_grade_export      one row per preview: course, optional
--                                      assignment, who and when, the number of
--                                      rows, the expiry, and once confirmed:
--                                      who, when, the request key and how many
--                                      grades were sent. No value, no digest of
--                                      values, no student;
--   audit.isvu_grade_export_event      append-only: who sent how many grades
--                                      of which course and when;
--   app.isvu_grade_export_preview      a teacher of the course opens a preview
--                                      and learns which of the named students
--                                      are open students of the course, with
--                                      their AAI@EduHr identifier (for the
--                                      source; the route does not answer it);
--   app.isvu_grade_export_confirm      the same teacher confirms it, once:
--                                      idempotent by the request key.
--
-- Who: only a teacher of the course (institution.require_course_teacher,
-- holder or member of the teaching team with a confirmed teacher role). An
-- administrator, a student and a teacher of another course are refused
-- (ZD403); the relation decides, never the role alone (C-23). A course of
-- another institution, or none, is ZD404, as is an export of another course
-- or of another teacher. A practice assignment is never exported.
--
-- Errors carry no input: ZD401 no session; ZD403 no relation; ZD404 not the
-- caller's; ZD422 invalid input. The domain answers (practice_assignment,
-- expired, already_confirmed) are outcomes of the answer, not errors.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.isvu_grade_export (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  course_id uuid NOT NULL,
  assignment_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 1000),
  confirmed_by uuid,
  confirmed_at timestamptz,
  request_key uuid,
  sent_count integer CHECK (sent_count BETWEEN 0 AND row_count),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (created_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (confirmed_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  UNIQUE (id, institution_id),
  CHECK (expires_at > created_at),
  CHECK (
    (confirmed_at IS NULL AND confirmed_by IS NULL AND request_key IS NULL AND sent_count IS NULL)
    OR (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL AND request_key IS NOT NULL
        AND sent_count IS NOT NULL)
  )
);
CREATE INDEX isvu_grade_export_course_idx ON institution.isvu_grade_export (course_id, institution_id);
CREATE INDEX isvu_grade_export_assignment_idx ON institution.isvu_grade_export (assignment_id, institution_id);
CREATE INDEX isvu_grade_export_created_by_idx ON institution.isvu_grade_export (created_by, institution_id);
CREATE INDEX isvu_grade_export_confirmed_by_idx ON institution.isvu_grade_export (confirmed_by, institution_id);

CREATE TABLE audit.isvu_grade_export_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  export_id uuid NOT NULL,
  course_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  sent_count integer NOT NULL CHECK (sent_count BETWEEN 0 AND 1000),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (export_id),
  FOREIGN KEY (export_id, institution_id) REFERENCES institution.isvu_grade_export (id, institution_id),
  FOREIGN KEY (course_id, institution_id) REFERENCES institution.course (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX isvu_grade_export_event_course_idx
  ON audit.isvu_grade_export_event (institution_id, course_id, occurred_at);
CREATE INDEX isvu_grade_export_event_actor_idx
  ON audit.isvu_grade_export_event (actor_id, institution_id);
CREATE TRIGGER isvu_grade_export_event_append_only
  BEFORE UPDATE OR DELETE ON audit.isvu_grade_export_event
  FOR EACH ROW EXECUTE FUNCTION audit.reject_change();
CREATE TRIGGER isvu_grade_export_event_no_truncate
  BEFORE TRUNCATE ON audit.isvu_grade_export_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_change();

-- As every institution table: forced RLS and only the owner's policy, so no
-- other role reads or writes a row; the application only through the two
-- functions below, which decide by the relation to the course.
ALTER TABLE institution.isvu_grade_export ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.isvu_grade_export FORCE ROW LEVEL SECURITY;
CREATE POLICY isvu_grade_export_owner ON institution.isvu_grade_export
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE audit.isvu_grade_export_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.isvu_grade_export_event FORCE ROW LEVEL SECURITY;
CREATE POLICY isvu_grade_export_event_owner ON audit.isvu_grade_export_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- The export changes only by its one confirmation.
CREATE FUNCTION institution.refuse_isvu_grade_export_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP = 'UPDATE' THEN
    IF OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL
       AND (NEW.id, NEW.institution_id, NEW.course_id, NEW.assignment_id, NEW.created_by,
            NEW.created_at, NEW.expires_at, NEW.row_count)
           IS NOT DISTINCT FROM
           (OLD.id, OLD.institution_id, OLD.course_id, OLD.assignment_id, OLD.created_by,
            OLD.created_at, OLD.expires_at, OLD.row_count) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'isvu grade export is fixed' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER isvu_grade_export_fixed BEFORE UPDATE OR DELETE ON institution.isvu_grade_export
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_isvu_grade_export_change();
CREATE TRIGGER isvu_grade_export_no_truncate BEFORE TRUNCATE ON institution.isvu_grade_export
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_isvu_grade_export_change();

-- The limits, named once (server/contracts/routes/isvu-source.ts holds the same).
CREATE FUNCTION institution.isvu_grade_export_max_rows() RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 1000 $$;
CREATE FUNCTION institution.isvu_grade_export_valid_for() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '30 minutes' $$;

-- The caller as a teacher of a course of their own institution: ZD404 for a
-- course that is not the institution's (or none), ZD403 without the relation.
CREATE FUNCTION institution.isvu_grade_export_teacher(p_course_id uuid, OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT a.user_id, a.institution_id INTO user_id, institution_id FROM institution.require_actor() a;
  PERFORM 1 FROM institution.course c
   WHERE c.id = p_course_id AND c.institution_id = isvu_grade_export_teacher.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM institution.require_course_teacher(p_course_id);
END
$$;

-- p_student_ids: 1 to 1000 distinct ids, the students the teacher typed a
-- grade for (the grades themselves never reach the database). p_assignment_id:
-- null for the grade of the course, or an assignment of the course; a practice
-- assignment is never exported. The answer:
--   {outcome: 'practice_assignment'}  nothing written;
--   {outcome: 'previewed', export_id, expires_at,
--    students: [{student_id, identifier}]}
-- students: only the named ids that are open students of the course, each with
-- the AAI@EduHr identifier of the account, in lower case. Any other id (a
-- student of another course, a teacher, an unknown id) is simply absent, so
-- the answer says nothing about it.
CREATE FUNCTION app.isvu_grade_export_preview(p_course_id uuid, p_assignment_id uuid, p_student_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_practice boolean;
  v_export uuid;
  v_expires timestamptz;
  v_students jsonb;
BEGIN
  PERFORM institution.require_actor();
  IF p_course_id IS NULL OR p_student_ids IS NULL
     OR pg_catalog.cardinality(p_student_ids) NOT BETWEEN 1 AND institution.isvu_grade_export_max_rows()
     OR pg_catalog.array_position(p_student_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT s) FROM pg_catalog.unnest(p_student_ids) s) <> pg_catalog.cardinality(p_student_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_actor FROM institution.isvu_grade_export_teacher(p_course_id);
  IF p_assignment_id IS NOT NULL THEN
    SELECT a.is_practice INTO v_practice FROM institution.assignment a
     WHERE a.id = p_assignment_id AND a.course_id = p_course_id
       AND a.institution_id = v_actor.institution_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
    END IF;
    IF v_practice THEN
      RETURN jsonb_build_object('outcome', 'practice_assignment');
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('student_id', u.id,
                                               'identifier', lower(u.hr_edu_person_unique_id))
                            ORDER BY u.id), '[]'::jsonb)
    INTO v_students
    FROM identity.user_account u
   WHERE u.id = ANY (p_student_ids) AND u.institution_id = v_actor.institution_id
     AND u.hr_edu_person_unique_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM institution.course_member m
                  WHERE m.course_id = p_course_id AND m.institution_id = v_actor.institution_id
                    AND m.user_id = u.id AND m.role = 'student' AND m.member_to IS NULL);

  v_expires := now() + institution.isvu_grade_export_valid_for();
  INSERT INTO institution.isvu_grade_export (institution_id, course_id, assignment_id, created_by, expires_at, row_count)
  VALUES (v_actor.institution_id, p_course_id, p_assignment_id, v_actor.user_id, v_expires,
          pg_catalog.cardinality(p_student_ids))
  RETURNING id INTO v_export;

  RETURN jsonb_build_object(
    'outcome', 'previewed',
    'export_id', v_export,
    'expires_at', to_char(v_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'students', v_students
  );
END
$$;

-- Confirms the caller's own preview of this course once. p_sent: how many
-- grades the server is about to send, or null when the server no longer holds
-- the preview (it lives only in memory); then the preview counts as expired.
-- The answer, {outcome, sent_count, confirmed_at}:
--   confirmed          now; the row and the audit event are written. The
--                      server sends the grades in the same transaction and
--                      rolls it back if the source refuses them;
--   replayed           confirmed before with the same request key: the first
--                      result, nothing written, nothing sent again;
--   already_confirmed  confirmed before with another request key;
--   expired            not confirmed and past its expiry (or not held).
CREATE FUNCTION app.isvu_grade_export_confirm(p_course_id uuid, p_export_id uuid, p_request_key uuid, p_sent integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_export institution.isvu_grade_export;
  v_at timestamptz;
BEGIN
  PERFORM institution.require_actor();
  IF p_course_id IS NULL OR p_export_id IS NULL OR p_request_key IS NULL
     OR (p_sent IS NOT NULL AND p_sent NOT BETWEEN 0 AND institution.isvu_grade_export_max_rows()) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_actor FROM institution.isvu_grade_export_teacher(p_course_id);
  SELECT * INTO v_export FROM institution.isvu_grade_export e
   WHERE e.id = p_export_id AND e.course_id = p_course_id
     AND e.institution_id = v_actor.institution_id AND e.created_by = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  IF v_export.confirmed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'outcome', CASE WHEN v_export.request_key = p_request_key THEN 'replayed' ELSE 'already_confirmed' END,
      'sent_count', v_export.sent_count,
      'confirmed_at', to_char(v_export.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  END IF;
  IF p_sent IS NULL OR statement_timestamp() >= v_export.expires_at THEN
    RETURN jsonb_build_object('outcome', 'expired', 'sent_count', NULL, 'confirmed_at', NULL);
  END IF;
  IF p_sent > v_export.row_count THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_at := statement_timestamp();
  UPDATE institution.isvu_grade_export
     SET confirmed_by = v_actor.user_id, confirmed_at = v_at, request_key = p_request_key, sent_count = p_sent
   WHERE id = p_export_id;
  INSERT INTO audit.isvu_grade_export_event (institution_id, export_id, course_id, actor_id, sent_count, occurred_at)
  VALUES (v_actor.institution_id, p_export_id, p_course_id, v_actor.user_id, p_sent, v_at);
  RETURN jsonb_build_object(
    'outcome', 'confirmed',
    'sent_count', p_sent,
    'confirmed_at', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END
$$;

REVOKE ALL ON FUNCTION institution.refuse_isvu_grade_export_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.isvu_grade_export_max_rows() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.isvu_grade_export_valid_for() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.isvu_grade_export_teacher(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.isvu_grade_export_preview(uuid, uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.isvu_grade_export_confirm(uuid, uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.isvu_grade_export_preview(uuid, uuid, uuid[]) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.isvu_grade_export_confirm(uuid, uuid, uuid, integer) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.isvu_grade_export_confirm(uuid, uuid, uuid, integer);
DROP FUNCTION app.isvu_grade_export_preview(uuid, uuid, uuid[]);
DROP FUNCTION institution.isvu_grade_export_teacher(uuid);
DROP FUNCTION institution.isvu_grade_export_valid_for();
DROP FUNCTION institution.isvu_grade_export_max_rows();
DROP TABLE audit.isvu_grade_export_event;
DROP TABLE institution.isvu_grade_export;
DROP FUNCTION institution.refuse_isvu_grade_export_change();
