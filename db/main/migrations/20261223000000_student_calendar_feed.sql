-- migrate:up
-- STU-KALENDAR-VEZA (Ductus#2071; Design Studio c.7630015676, owner 11. 12.): the permanent ICS
-- subscription of a student (Google Calendar, Outlook). The feed shows the
-- deadlines of the student's own assignments and nothing else: no name of a
-- person, no id of a person, no state of a submission, no institution id.
--
--   institution.student_calendar_feed   one row per student: the SHA-256 of the
--                                       secret token of the feed; forced RLS
--   institution.calendar_feed_state     whether the caller has a feed, and since when
--   institution.calendar_feed_rotate    makes or replaces the caller's token hash
--   institution.calendar_feed_revoke    removes the caller's feed
--   institution.calendar_feed_events    the public read: the events of the feed
--                                       whose token hash is given
--
-- The server makes the token (32 random bytes, base64url) and passes only its
-- SHA-256 (32 bytes) on: the database never sees the token. A rotation
-- replaces the hash in the same statement, so the old token stops working at
-- once; a revoke deletes the row. Only through the RPCs: no role but the owner
-- holds a privilege on the table. The institution and the student of state,
-- rotate and revoke come from the session (institution.require_actor), never
-- from a parameter. Errors carry no input: ZD401 no session, ZD422 a hash
-- that is NULL or not 32 bytes.
--
-- calendar_feed_events is the one function of the four that runs without a
-- session: the HTTP route is public and the token is in its URL, so it never
-- calls institution.require_actor and never reads the session. A NULL hash, a
-- hash of the wrong length and an unknown hash all answer SQL NULL (one
-- answer, so a probe learns nothing). Otherwise it answers {"events": [...]}
-- with at most 500 events, each {"assignmentId", "courseName", "title",
-- "dueAt"}, for exactly the assignments where the owner of the feed is a
-- student, read as the student_work part of institution.upcoming_deadlines
-- (20261221190000) reads them: an open membership with the role student in a
-- course of the feed's institution, or an open mentorship with a confirmed,
-- unrevoked teacher as the mentor (courseName is null there). The title is
-- the current version's; the deadline is the student's effective one
-- (institution.effective_due_at, an extension included). The state of a
-- submission is not exposed: a submitted work stays in the feed. Only
-- deadlines from 90 days back on; ordered by deadline, then assignment id.
--
-- No account marker: identity.user_account has no deactivated or erased
-- column, and no function deletes an account, so a feed of an inactive
-- account is not told apart. A student with no open membership or mentorship
-- gets {"events": []}.
--
-- The foreign key to identity.user_account (user_id, institution_id) is the
-- one every per-user table has (identity.user_pins, institution.course_member);
-- it does not cascade and nothing deletes an account, so it cannot make an
-- erasure fail (app.erasure_append erases evidence data classes only).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.student_calendar_feed (
  institution_id uuid NOT NULL,
  user_id uuid NOT NULL,
  token_sha256 bytea NOT NULL CHECK (octet_length(token_sha256) = 32),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id),
  UNIQUE (token_sha256),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE institution.student_calendar_feed ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.student_calendar_feed FORCE ROW LEVEL SECURITY;
CREATE POLICY student_calendar_feed_owner ON institution.student_calendar_feed TO ductus_identity
  USING (true) WITH CHECK (true);
REVOKE ALL ON institution.student_calendar_feed FROM PUBLIC, ductus_app;

-- The caller's own feed: no row or one.
CREATE FUNCTION institution.calendar_feed_state() RETURNS TABLE (created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  -- ZD401 without a live session.
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  RETURN QUERY
  SELECT f.created_at
    FROM institution.student_calendar_feed f
   WHERE f.user_id = v_user AND f.institution_id = v_institution;
END
$$;

-- Makes the caller's feed or replaces its token hash; the old token stops
-- working at once. Answers the time of the new token.
CREATE FUNCTION institution.calendar_feed_rotate(p_token_sha256 bytea) RETURNS timestamptz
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

-- Removes the caller's feed; whether there was one.
CREATE FUNCTION institution.calendar_feed_revoke() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  DELETE FROM institution.student_calendar_feed f
   WHERE f.user_id = v_user AND f.institution_id = v_institution;
  RETURN FOUND;
END
$$;

-- The public read. No session: never institution.require_actor.
CREATE FUNCTION institution.calendar_feed_events(p_token_sha256 bytea) RETURNS jsonb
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
         AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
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

REVOKE ALL ON FUNCTION institution.calendar_feed_state(), institution.calendar_feed_rotate(bytea),
  institution.calendar_feed_revoke(), institution.calendar_feed_events(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.calendar_feed_state(), institution.calendar_feed_rotate(bytea),
  institution.calendar_feed_revoke(), institution.calendar_feed_events(bytea) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.calendar_feed_events(bytea);
DROP FUNCTION institution.calendar_feed_revoke();
DROP FUNCTION institution.calendar_feed_rotate(bytea);
DROP FUNCTION institution.calendar_feed_state();
DROP TABLE institution.student_calendar_feed;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution FROM ductus_identity;
