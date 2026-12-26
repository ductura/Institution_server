-- migrate:up
-- STE-KAL-1-SRV: the calendar link of a student for chosen courses only. Until
-- now a link (20261223000000) always held the deadlines of every course and
-- mentorship of the student; it still does when no courses are named.
--
--   institution.student_calendar_feed.course_ids   the chosen courses; NULL is
--                                                  every course and mentorship, as before
--   institution.calendar_feed_rotate               as before; it clears the choice
--   institution.calendar_feed_rotate_courses       makes or replaces the caller's
--                                                  link for the given courses
--   institution.calendar_feed_events               as before; a link with a choice
--                                                  answers those courses only
--
-- The institution and the student come from the session, never from a
-- parameter. Every given course must be one the caller is a student of now, in
-- the institution of the session; a course they left, only teach, of another
-- student, of another institution or unknown is one and the same ZD404, and
-- nothing is written. ZD422: a hash that is not 32 bytes, no course, more than
-- 100, a NULL or a course twice. ZD401 no session.
--
-- The choice only narrows. The membership is still read at every read of the
-- feed, so a course the student leaves drops out of the link by itself, and a
-- stored id never opens a course. A chosen course that an administrator merged
-- into another (20261221280000) stands for the course it was merged into, since
-- its members moved there. A mentored work belongs to no course, so a
-- link with a choice leaves it out.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.student_calendar_feed
  ADD COLUMN course_ids uuid[]
  CHECK (course_ids IS NULL OR (pg_catalog.cardinality(course_ids) BETWEEN 1 AND 100
    AND pg_catalog.array_ndims(course_ids) = 1
    AND pg_catalog.array_position(course_ids, NULL) IS NULL));

-- The body of 20261223000000; the new link is for every course again.
CREATE OR REPLACE FUNCTION institution.calendar_feed_rotate(p_token_sha256 bytea) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.student_calendar_feed AS f (institution_id, user_id, token_sha256, created_at)
  VALUES (v_institution, v_user, p_token_sha256, pg_catalog.clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE
    SET token_sha256 = EXCLUDED.token_sha256, created_at = EXCLUDED.created_at, course_ids = NULL
  RETURNING f.created_at INTO v_created;
  RETURN v_created;
END
$$;

-- Makes the caller's link for the given courses or replaces the one they have;
-- the old token stops working at once. Answers the time of the new token.
CREATE FUNCTION institution.calendar_feed_rotate_courses(p_token_sha256 bytea, p_course_ids uuid[]) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32
     -- array_ndims is NULL for NULL and for an empty array.
     OR pg_catalog.array_ndims(p_course_ids) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_course_ids) > 100
     OR pg_catalog.array_position(p_course_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT c.id) FROM pg_catalog.unnest(p_course_ids) AS c (id)) <> pg_catalog.cardinality(p_course_ids) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_course_ids) AS c (id)
              WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                                 WHERE m.course_id = c.id AND m.user_id = v_user AND m.institution_id = v_institution
                                   AND m.role = 'student' AND m.member_to IS NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  INSERT INTO institution.student_calendar_feed AS f (institution_id, user_id, token_sha256, created_at, course_ids)
  VALUES (v_institution, v_user, p_token_sha256, pg_catalog.clock_timestamp(), p_course_ids)
  ON CONFLICT (user_id) DO UPDATE
    SET token_sha256 = EXCLUDED.token_sha256, created_at = EXCLUDED.created_at, course_ids = EXCLUDED.course_ids
  RETURNING f.created_at INTO v_created;
  RETURN v_created;
END
$$;

-- The body of 20261224320000; a link with a choice answers only those courses.
CREATE OR REPLACE FUNCTION institution.calendar_feed_events(p_token_sha256 bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_courses uuid[];
  v_since timestamptz := pg_catalog.statement_timestamp() - interval '90 days';
BEGIN
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RETURN NULL;
  END IF;
  SELECT f.user_id, f.institution_id, f.course_ids INTO v_user, v_institution, v_courses
    FROM institution.student_calendar_feed f
   WHERE f.token_sha256 = p_token_sha256;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_courses IS NOT NULL THEN
    WITH RECURSIVE chosen (id) AS (
      SELECT pg_catalog.unnest(v_courses)
      UNION
      SELECT e.target_course_id FROM chosen ch
        JOIN audit.teacher_course_event e
          ON e.course_id = ch.id AND e.institution_id = v_institution AND e.kind = 'merged'
    )
    SELECT pg_catalog.array_agg(ch.id) INTO v_courses FROM chosen ch;
  END IF;
  RETURN (
    WITH student_work AS (
      SELECT a.id AS w_id, c.name AS w_course_name, v.title AS w_title,
             institution.effective_due_at(a.id, v_user) AS w_due
        FROM institution.course_member m
        JOIN institution.course c ON c.id = m.course_id AND c.institution_id = v_institution
        JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE m.user_id = v_user AND m.institution_id = v_institution
         AND m.role = 'student' AND m.member_to IS NULL
         AND (v_courses IS NULL OR m.course_id = ANY (v_courses))
      UNION ALL
      SELECT a.id, NULL::text, v.title, institution.effective_due_at(a.id, v_user)
        FROM institution.mentorship s
        JOIN institution.institution_role r
          ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
         AND institution.role_in_force(r)
        JOIN institution.assignment a
          ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
         AND v_courses IS NULL
    ), newest AS (
      SELECT w.w_id, w.w_course_name, w.w_title, w.w_due
        FROM student_work w
       WHERE w.w_due >= v_since
       ORDER BY w.w_due, w.w_id
       LIMIT 500
    )
    SELECT pg_catalog.jsonb_build_object('events', COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('assignmentId', n.w_id, 'courseName', n.w_course_name,
                                      'title', n.w_title, 'dueAt', n.w_due)
        ORDER BY n.w_due, n.w_id),
      '[]'::pg_catalog.jsonb))
      FROM newest n
  );
END
$$;

REVOKE ALL ON FUNCTION institution.calendar_feed_rotate_courses(bytea, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.calendar_feed_rotate_courses(bytea, uuid[]) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.calendar_feed_rotate_courses(bytea, uuid[]);
CREATE OR REPLACE FUNCTION institution.calendar_feed_rotate(p_token_sha256 bytea) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_created timestamptz;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  INSERT INTO institution.student_calendar_feed AS f (institution_id, user_id, token_sha256, created_at)
  VALUES (v_institution, v_user, p_token_sha256, pg_catalog.clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE
    SET token_sha256 = EXCLUDED.token_sha256, created_at = EXCLUDED.created_at
  RETURNING f.created_at INTO v_created;
  RETURN v_created;
END
$$;

CREATE OR REPLACE FUNCTION institution.calendar_feed_events(p_token_sha256 bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_since timestamptz := pg_catalog.statement_timestamp() - interval '90 days';
BEGIN
  IF p_token_sha256 IS NULL OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RETURN NULL;
  END IF;
  SELECT f.user_id, f.institution_id INTO v_user, v_institution
    FROM institution.student_calendar_feed f
   WHERE f.token_sha256 = p_token_sha256;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN (
    WITH student_work AS (
      SELECT a.id AS w_id, c.name AS w_course_name, v.title AS w_title,
             institution.effective_due_at(a.id, v_user) AS w_due
        FROM institution.course_member m
        JOIN institution.course c ON c.id = m.course_id AND c.institution_id = v_institution
        JOIN institution.assignment a ON a.course_id = c.id AND a.institution_id = v_institution
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE m.user_id = v_user AND m.institution_id = v_institution
         AND m.role = 'student' AND m.member_to IS NULL
      UNION ALL
      SELECT a.id, NULL::text, v.title, institution.effective_due_at(a.id, v_user)
        FROM institution.mentorship s
        JOIN institution.institution_role r
          ON r.user_id = s.mentor_id AND r.institution_id = s.institution_id AND r.role = 'teacher'
         AND institution.role_in_force(r)
        JOIN institution.assignment a
          ON a.mentorship_id = s.id AND a.institution_id = v_institution AND a.course_id IS NULL
        JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
       WHERE s.student_id = v_user AND s.institution_id = v_institution AND s.ended_at IS NULL
    ), newest AS (
      SELECT w.w_id, w.w_course_name, w.w_title, w.w_due
        FROM student_work w
       WHERE w.w_due >= v_since
       ORDER BY w.w_due, w.w_id
       LIMIT 500
    )
    SELECT pg_catalog.jsonb_build_object('events', COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('assignmentId', n.w_id, 'courseName', n.w_course_name,
                                      'title', n.w_title, 'dueAt', n.w_due)
        ORDER BY n.w_due, n.w_id),
      '[]'::pg_catalog.jsonb))
      FROM newest n
  );
END
$$;

ALTER TABLE institution.student_calendar_feed DROP COLUMN course_ids;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
