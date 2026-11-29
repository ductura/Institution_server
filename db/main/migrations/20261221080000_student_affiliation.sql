-- migrate:up
-- F4S-V4-STUDENT (Ductus#2059, order of 29 Nov 2026; owner decision of the
-- same day: the rule applies strictly). A student role rests on the student
-- affiliation of the login, as the teacher role rests on the staff
-- affiliation (20261126100000): hrEduPersonAffiliation `student` gives a
-- student, `djelatnik` a teacher, anything else no role (orchestrator answer
-- of 24 Nov 2026). The server reads the attribute (server/external/srce-auth/
-- affiliation.ts) and sends only the fact.
--
--   identity.student_affiliation  one row per account whose last login
--                   released the student affiliation, with the time of that
--                   login; never the value. One row means "student", no row
--                   means "not". Like every identity table, only
--                   ductus_identity holds a privilege on it, and nothing but
--                   the login writes it. The foreign key does not cascade,
--                   as for staff_affiliation.
--   identity.open_session, eleven arguments  the ten-argument form, then the
--                   student fact: true keeps the row, false or NULL removes
--                   it. The older forms stay as they are and never write it.
--   institution.enroll_with_code  the body of 20261119120000 with one check
--                   first: a caller without the row is refused with ZD403
--                   (the 403 forbidden both enrolment routes already list),
--                   before any code is read and without counting an attempt.
--   institution.roster_import_ineligible  an account without the row is
--                   ineligible_account in the preview and skipped at the
--                   confirmation, as an administrator's account is.
--   app.actor_student_affiliated  whether the caller holds the row; owned by
--                   ductus_identity and run only by ductus_evidence, as
--                   app.lock_student_assignment is, so ductus_evidence still
--                   holds no right in identity.*.
--   app.open_student_work  the body of 20261220590000 with one check after
--                   the session: a caller without the row reads not_found
--                   (404, already in the contract), for a new work and for
--                   one already started.
--
-- No row exists before the first login through the new form: a person keeps
-- every course they are in, enrols in a new one and opens a work only after
-- the next login with the student affiliation.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA identity, institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE identity.student_affiliation (
  user_id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);

ALTER TABLE identity.student_affiliation ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.student_affiliation FORCE ROW LEVEL SECURITY;
CREATE POLICY student_affiliation_owner ON identity.student_affiliation TO ductus_identity
  USING (true) WITH CHECK (true);

-- The login the server sends from F4S-V4-STUDENT on. The ten-argument form
-- runs first, so every refusal is the same refusal and nothing changes for a
-- login that fails; the student fact is then kept or removed here.
CREATE FUNCTION identity.open_session(
  p_issuer text,
  p_subject text,
  p_unique_id text,
  p_home_org text,
  p_token_hash bytea,
  p_given_name text,
  p_family_name text,
  p_sid text,
  p_affiliation_source text,
  p_affiliation_scope text,
  p_student_affiliated boolean
) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_expires timestamptz;
  v_user uuid;
  v_institution uuid;
BEGIN
  v_expires := identity.open_session(
    p_issuer, p_subject, p_unique_id, p_home_org, p_token_hash, p_given_name, p_family_name, p_sid,
    p_affiliation_source, p_affiliation_scope
  );

  SELECT u.id, u.institution_id INTO STRICT v_user, v_institution
  FROM identity.user_account u
  WHERE u.oidc_issuer = p_issuer AND u.hr_edu_person_unique_id = p_unique_id;

  -- Only true keeps the fact; false and NULL take it away.
  IF p_student_affiliated IS TRUE THEN
    INSERT INTO identity.student_affiliation (user_id, institution_id)
    VALUES (v_user, v_institution)
    ON CONFLICT (user_id) DO UPDATE
      SET institution_id = EXCLUDED.institution_id, confirmed_at = pg_catalog.statement_timestamp();
  ELSE
    DELETE FROM identity.student_affiliation WHERE user_id = v_user;
  END IF;
  RETURN v_expires;
END
$$;

REVOKE ALL ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean) TO ductus_auth;

CREATE OR REPLACE FUNCTION institution.enroll_with_code(p_code text, OUT outcome text, OUT enrolled_course_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  settings record;
  v_code text;
  v_course uuid;
  v_valid boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The count below must see what a parallel request has just committed.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  SELECT s.enrollment_attempt_limit AS attempt_limit, s.enrollment_attempt_window AS attempt_window
    INTO settings
    FROM institution.institution_settings s WHERE s.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'institution is not configured' USING ERRCODE = 'ZD503';
  END IF;

  -- F4S-V4-STUDENT: only a person whose last login released the student
  -- affiliation is enrolled as a student. Anyone else is refused before any
  -- code is read or any attempt is counted, so the refusal says nothing about
  -- a code.
  IF NOT EXISTS (SELECT 1 FROM identity.student_affiliation s
                  WHERE s.user_id = actor.user_id AND s.institution_id = actor.institution_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  -- One attempt of a user at a time, so parallel requests cannot pass the limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.enroll_with_code:' || actor.user_id, 0));
  DELETE FROM institution.enrollment_attempt t
   WHERE t.user_id = actor.user_id AND t.attempted_at <= now() - settings.attempt_window;
  IF (SELECT count(*) FROM institution.enrollment_attempt t WHERE t.user_id = actor.user_id)
     >= settings.attempt_limit THEN
    outcome := 'too_many_attempts';
    RETURN;
  END IF;

  -- Spaces, hyphens and letter case do not matter; only the hash is compared.
  IF length(p_code) <= 64 THEN
    v_code := regexp_replace(p_code, '[\s-]', '', 'g');
  END IF;
  IF v_code ~ '^[0-9A-Za-z]{8,32}$' THEN
    v_code := upper(v_code);
    SELECT c.id, e.active AND e.valid_until > now()
      INTO v_course, v_valid
      FROM institution.course_enrollment_code e
      JOIN institution.course c ON c.id = e.course_id
     WHERE e.code_hash = sha256(convert_to(v_code, 'UTF8'))
       AND c.institution_id = actor.institution_id
       AND NOT EXISTS (
         SELECT 1 FROM institution.course_member m
          WHERE m.course_id = c.id AND m.user_id = actor.user_id
            AND m.removed_by IS NOT NULL AND m.return_allowed_at IS NULL
       );
  END IF;

  IF v_course IS NOT NULL THEN
    -- A member who enters the code again is told so, even after the code
    -- expired: the course is already theirs to read.
    IF institution.actor_course_role(v_course) IS NOT NULL THEN
      outcome := 'already_enrolled';
      enrolled_course_id := v_course;
      RETURN;
    END IF;
    IF v_valid THEN
      enrolled_course_id := v_course;
      -- A student who comes back to the course may still hold an open place in
      -- one of its seminar groups (#1372, repair round 4); held FOR SHARE
      -- before the membership is written, as in 20261104100000.
      PERFORM 1 FROM institution.seminar_group g
        JOIN institution.seminar_group_member s ON s.group_id = g.id AND s.institution_id = g.institution_id
       WHERE s.course_id = enrolled_course_id AND s.institution_id = actor.institution_id
         AND s.user_id = actor.user_id AND s.valid_to IS NULL
       ORDER BY g.id
         FOR SHARE OF g;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (enrolled_course_id, actor.institution_id, actor.user_id, 'student')
      ON CONFLICT (course_id, user_id) WHERE member_to IS NULL DO NOTHING;
      IF institution.actor_course_role(enrolled_course_id) IS NOT NULL THEN
        outcome := CASE
          WHEN EXISTS (SELECT 1 FROM institution.assignment a WHERE a.course_id = enrolled_course_id)
            THEN 'enrolled'
          ELSE 'enrolled_no_assignment'
        END;
        RETURN;
      END IF;
      -- An open membership the actor cannot use (a teacher whose role was
      -- revoked): refused as a wrong code, as before.
      enrolled_course_id := NULL;
    ELSE
      INSERT INTO institution.enrollment_attempt (user_id) VALUES (actor.user_id);
      outcome := 'expired_code';
      RETURN;
    END IF;
  END IF;
  INSERT INTO institution.enrollment_attempt (user_id) VALUES (actor.user_id);
  outcome := 'invalid_code';
END
$$;

CREATE OR REPLACE FUNCTION institution.roster_import_ineligible(p_user uuid, p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_user = p_actor
      OR EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = p_user AND r.role = 'admin' AND r.revoked_at IS NULL)
      OR EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                  WHERE n.user_id = p_user AND n.revoked_at IS NULL)
      OR NOT EXISTS (SELECT 1 FROM identity.student_affiliation s WHERE s.user_id = p_user)
$$;

CREATE FUNCTION app.actor_student_affiliated() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM app.current_actor() a
                   JOIN identity.student_affiliation s
                     ON s.user_id = a.user_id AND s.institution_id = a.institution_id)
$$;
REVOKE ALL ON FUNCTION app.actor_student_affiliated() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.actor_student_affiliated() TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, institution, app FROM ductus_identity;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
RETURNS TABLE (
  outcome text, document_id text, evidence_profile_id text, current_revision bigint,
  document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.open_student_work(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_student_work(uuid, boolean) TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
-- The bodies of 20261119120000, 20261215120000 and 20261220590000, unchanged.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
RETURNS TABLE (
  outcome text, document_id text, evidence_profile_id text, current_revision bigint,
  document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.open_student_work(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.open_student_work(uuid, boolean) TO ductus_app;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_evidence;
GRANT CREATE ON SCHEMA identity, institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.actor_student_affiliated();

CREATE OR REPLACE FUNCTION institution.enroll_with_code(p_code text, OUT outcome text, OUT enrolled_course_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  settings record;
  v_code text;
  v_course uuid;
  v_valid boolean;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  -- The count below must see what a parallel request has just committed.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required' USING ERRCODE = 'ZD500';
  END IF;
  SELECT s.enrollment_attempt_limit AS attempt_limit, s.enrollment_attempt_window AS attempt_window
    INTO settings
    FROM institution.institution_settings s WHERE s.institution_id = actor.institution_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'institution is not configured' USING ERRCODE = 'ZD503';
  END IF;

  -- One attempt of a user at a time, so parallel requests cannot pass the limit.
  PERFORM pg_advisory_xact_lock(hashtextextended('institution.enroll_with_code:' || actor.user_id, 0));
  DELETE FROM institution.enrollment_attempt t
   WHERE t.user_id = actor.user_id AND t.attempted_at <= now() - settings.attempt_window;
  IF (SELECT count(*) FROM institution.enrollment_attempt t WHERE t.user_id = actor.user_id)
     >= settings.attempt_limit THEN
    outcome := 'too_many_attempts';
    RETURN;
  END IF;

  -- Spaces, hyphens and letter case do not matter; only the hash is compared.
  IF length(p_code) <= 64 THEN
    v_code := regexp_replace(p_code, '[\s-]', '', 'g');
  END IF;
  IF v_code ~ '^[0-9A-Za-z]{8,32}$' THEN
    v_code := upper(v_code);
    SELECT c.id, e.active AND e.valid_until > now()
      INTO v_course, v_valid
      FROM institution.course_enrollment_code e
      JOIN institution.course c ON c.id = e.course_id
     WHERE e.code_hash = sha256(convert_to(v_code, 'UTF8'))
       AND c.institution_id = actor.institution_id
       AND NOT EXISTS (
         SELECT 1 FROM institution.course_member m
          WHERE m.course_id = c.id AND m.user_id = actor.user_id
            AND m.removed_by IS NOT NULL AND m.return_allowed_at IS NULL
       );
  END IF;

  IF v_course IS NOT NULL THEN
    -- A member who enters the code again is told so, even after the code
    -- expired: the course is already theirs to read.
    IF institution.actor_course_role(v_course) IS NOT NULL THEN
      outcome := 'already_enrolled';
      enrolled_course_id := v_course;
      RETURN;
    END IF;
    IF v_valid THEN
      enrolled_course_id := v_course;
      -- A student who comes back to the course may still hold an open place in
      -- one of its seminar groups (#1372, repair round 4); held FOR SHARE
      -- before the membership is written, as in 20261104100000.
      PERFORM 1 FROM institution.seminar_group g
        JOIN institution.seminar_group_member s ON s.group_id = g.id AND s.institution_id = g.institution_id
       WHERE s.course_id = enrolled_course_id AND s.institution_id = actor.institution_id
         AND s.user_id = actor.user_id AND s.valid_to IS NULL
       ORDER BY g.id
         FOR SHARE OF g;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (enrolled_course_id, actor.institution_id, actor.user_id, 'student')
      ON CONFLICT (course_id, user_id) WHERE member_to IS NULL DO NOTHING;
      IF institution.actor_course_role(enrolled_course_id) IS NOT NULL THEN
        outcome := CASE
          WHEN EXISTS (SELECT 1 FROM institution.assignment a WHERE a.course_id = enrolled_course_id)
            THEN 'enrolled'
          ELSE 'enrolled_no_assignment'
        END;
        RETURN;
      END IF;
      -- An open membership the actor cannot use (a teacher whose role was
      -- revoked): refused as a wrong code, as before.
      enrolled_course_id := NULL;
    ELSE
      INSERT INTO institution.enrollment_attempt (user_id) VALUES (actor.user_id);
      outcome := 'expired_code';
      RETURN;
    END IF;
  END IF;
  INSERT INTO institution.enrollment_attempt (user_id) VALUES (actor.user_id);
  outcome := 'invalid_code';
END
$$;

CREATE OR REPLACE FUNCTION institution.roster_import_ineligible(p_user uuid, p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p_user = p_actor
      OR EXISTS (SELECT 1 FROM institution.institution_role r
                  WHERE r.user_id = p_user AND r.role = 'admin' AND r.revoked_at IS NULL)
      OR EXISTS (SELECT 1 FROM identity.network_engineer_appointment n
                  WHERE n.user_id = p_user AND n.revoked_at IS NULL)
$$;

DROP FUNCTION identity.open_session(text, text, text, text, bytea, text, text, text, text, text, boolean);
DROP TABLE identity.student_affiliation;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA identity, institution, app FROM ductus_identity;
