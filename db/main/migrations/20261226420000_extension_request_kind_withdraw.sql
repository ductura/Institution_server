-- migrate:up
-- ARH-E1 (ductura/.github docs/plan/ARHITEKTURA-ULOGA.md, phase 5): the routes extension-request*
-- become the one way to ask for a deadline. Two routes wrote the same table institution.deadline_request
-- (20261221860000 and 20261223010000); the extension-request RPCs now carry what only the old ones had:
-- the kind late_exception and the withdrawal, and the reason of N-13 is kept for both kinds.
--
--   institution.deadline_request.reason_id   the reason of N-13 for either kind (was: extension only)
--   institution.deadline_request.request_key new column: the student's optional idempotency key; one
--                                            row per student, assignment and key
--   institution.request_deadline_extension   new overload with the kind and the key: the same key
--                                            with the same request answers the same row, with
--                                            another request ZD409. Extension: as 20261223010000.
--                                            Late exception: the proposed time must be later than
--                                            now, the deadline that holds and any exception already
--                                            granted, as institution.request_deadline_change.
--                                            The four-argument form stays as it was.
--   institution.student_deadline_extension_requests  both kinds, with the kind
--   institution.deadline_extension_requests          both kinds, with the kind and the exception
--   institution.decide_deadline_extension_request    both kinds; the record is the extension or
--                                                    the late-submission exception
--   institution.withdraw_deadline_extension_request  the student withdraws an own pending request
--                                                    (institution.withdraw_deadline_request)
--
-- Who may ask, read, withdraw or decide still comes only from the relation to the work
-- (institution.deadline_request_student, institution.work_relation and the teacher's boundary),
-- never from a role (C-23). Errors carry no input: ZD401 no session, ZD403 no relation or not one's
-- own, ZD409 an open request exists, the key was used for another request or the request is no
-- longer pending, ZD410 the deadline that holds has passed or there is none, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

-- The old check held reason_id null for every late_exception request; the new one only keeps it
-- in the catalogue. The table is small, so the scan of the new check is short.
ALTER TABLE institution.deadline_request
  -- squawk-ignore ban-drop-constraint
  DROP CONSTRAINT deadline_request_check5,
  -- squawk-ignore constraint-missing-not-valid
  ADD CONSTRAINT deadline_request_reason_id_check
    CHECK (reason_id IS NULL OR reason_id IN ('justified', 'technical', 'agreement')),
  ADD COLUMN request_key uuid;
-- squawk-ignore require-concurrent-index-creation
CREATE UNIQUE INDEX deadline_request_key ON institution.deadline_request (student_id, assignment_id, request_key)
  WHERE request_key IS NOT NULL;

-- As 20261223010000, with the key among what never changes.
CREATE OR REPLACE FUNCTION institution.deadline_request_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ductus.deadline_request_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'pending' AND NEW.state <> 'pending'
     AND (NEW.id, NEW.seq, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.kind, NEW.proposed_at,
          NEW.reason, NEW.reason_id, NEW.request_key, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.seq, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.kind, OLD.proposed_at,
          OLD.reason, OLD.reason_id, OLD.request_key, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'deadline request changes only once, out of pending' USING ERRCODE = 'ZD403';
END
$$;

-- The student asks for a longer deadline or for a late submission, with a reason of N-13 and a note
-- (trimmed, 1 to 500 characters). At most one open request of any kind per student and assignment.
CREATE FUNCTION institution.request_deadline_extension(p_assignment_id uuid, p_kind text, p_reason_id text,
                                                       p_note text, p_proposed_at timestamptz,
                                                       p_request_key uuid)
RETURNS TABLE (id uuid, kind text, reason_id text, note text, proposed_at timestamptz, state text,
               response text, created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_note text := btrim(p_note, E' \t\n\r');
  v_due timestamptz;
  v_floor timestamptz;
  v_same institution.deadline_request;
  v_id uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  IF NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR p_proposed_at IS NULL OR NOT isfinite(p_proposed_at)
     OR NOT coalesce(char_length(v_note) BETWEEN 1 AND 500, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The lock of 20261223010000: one ask of a student on an assignment at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('deadline_request:' || p_assignment_id || ':' || v_user, 0));
  IF p_request_key IS NOT NULL THEN
    SELECT r.* INTO v_same FROM institution.deadline_request r
     WHERE r.student_id = v_user AND r.assignment_id = p_assignment_id AND r.request_key = p_request_key;
    IF FOUND THEN
      IF (v_same.kind, v_same.reason_id, v_same.reason, v_same.proposed_at)
         IS DISTINCT FROM (p_kind, p_reason_id, v_note, p_proposed_at) THEN
        RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
      END IF;
      RETURN QUERY
        SELECT r.id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at,
               r.decided_at
          FROM institution.deadline_request r WHERE r.id = v_same.id;
      RETURN;
    END IF;
  END IF;
  v_due := institution.effective_due_at(p_assignment_id, v_user);
  IF p_kind = 'extension' THEN
    IF v_due IS NULL OR statement_timestamp() > v_due THEN
      RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
    END IF;
    v_floor := v_due;
  ELSE
    v_floor := greatest(statement_timestamp(), v_due,
                        (SELECT max(e.until_at) FROM institution.late_submission_exception e
                          WHERE e.assignment_id = p_assignment_id AND e.student_id = v_user
                            AND e.institution_id = v_institution));
  END IF;
  IF p_proposed_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.deadline_request r
              WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id
                AND r.student_id = v_user AND r.state = 'pending') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  BEGIN
    INSERT INTO institution.deadline_request AS r
      (institution_id, assignment_id, student_id, kind, proposed_at, reason, reason_id, request_key)
    VALUES (v_institution, p_assignment_id, v_user, p_kind, p_proposed_at, v_note, p_reason_id, p_request_key)
    RETURNING r.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  RETURN QUERY
    SELECT r.id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = v_id;
END
$$;

-- The caller's own requests on an assignment, of both kinds, oldest first.
-- The return shape gains columns, so it is dropped and recreated with its grant.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.student_deadline_extension_requests(uuid);
CREATE FUNCTION institution.student_deadline_extension_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, kind text, reason_id text, note text, proposed_at timestamptz, state text,
               response text, created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  RETURN QUERY
    SELECT r.id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id AND r.student_id = v_user
     ORDER BY r.seq;
END
$$;

-- The student withdraws an own pending request (institution.withdraw_deadline_request: not one's
-- own ZD403, no longer pending ZD409).
CREATE FUNCTION institution.withdraw_deadline_extension_request(p_assignment_id uuid, p_request_id uuid)
RETURNS TABLE (id uuid, kind text, reason_id text, note text, proposed_at timestamptz, state text,
               response text, created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  PERFORM 1 FROM institution.withdraw_deadline_request(p_assignment_id, p_request_id);
  RETURN QUERY
    SELECT r.id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

-- The requests of an assignment, of both kinds, oldest first, for its teacher: only those of
-- students inside the teacher's boundary, as 20261223010000.
-- The return shape gains columns, so it is dropped and recreated with its grant.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.deadline_extension_requests(uuid);
CREATE FUNCTION institution.deadline_extension_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, student_id uuid, kind text, reason_id text, note text, proposed_at timestamptz,
               state text, response text, decided_by uuid, created_at timestamptz, decided_at timestamptz,
               extension_id uuid, exception_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT r.id, r.student_id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, r.extension_id, r.exception_id
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id
       AND (institution.actor_course_work(p_assignment_id, r.student_id)
            OR institution.actor_group_work(p_assignment_id, r.student_id))
     ORDER BY r.seq;
END
$$;

-- The teacher decides a pending request of either kind through decide_deadline_request: approve
-- with p_reason_id or else the student's reason (none: ZD422), decline with no reason.
-- The return shape gains columns, so it is dropped and recreated with its grant.
-- squawk-ignore ban-drop-function
DROP FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text);
CREATE FUNCTION institution.decide_deadline_extension_request(p_assignment_id uuid, p_request_id uuid,
                                                              p_decision text, p_reason_id text, p_response text)
RETURNS TABLE (id uuid, student_id uuid, kind text, reason_id text, note text, proposed_at timestamptz,
               state text, response text, decided_by uuid, created_at timestamptz, decided_at timestamptz,
               extension_id uuid, exception_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_reason text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.reason_id INTO v_reason FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id;
  -- The boundary, the input, the state and the record itself are decide_deadline_request's.
  PERFORM 1 FROM institution.decide_deadline_request(
    p_assignment_id, p_request_id, p_decision,
    CASE WHEN p_decision = 'approve' THEN coalesce(p_reason_id, v_reason) ELSE p_reason_id END,
    p_response);
  RETURN QUERY
    SELECT r.id, r.student_id, r.kind, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, r.extension_id, r.exception_id
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

REVOKE ALL ON FUNCTION institution.request_deadline_extension(uuid, text, text, text, timestamptz, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.student_deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.withdraw_deadline_extension_request(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.request_deadline_extension(uuid, text, text, text, timestamptz, uuid)
  TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.student_deadline_extension_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.withdraw_deadline_extension_request(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.deadline_extension_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text);
DROP FUNCTION institution.deadline_extension_requests(uuid);
DROP FUNCTION institution.withdraw_deadline_extension_request(uuid, uuid);
DROP FUNCTION institution.student_deadline_extension_requests(uuid);
DROP FUNCTION institution.request_deadline_extension(uuid, text, text, text, timestamptz, uuid);
CREATE FUNCTION institution.student_deadline_extension_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, reason_id text, note text, proposed_at timestamptz, state text, response text,
               created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  RETURN QUERY
    SELECT r.id, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id AND r.student_id = v_user
       AND r.kind = 'extension'
     ORDER BY r.seq;
END
$$;
CREATE FUNCTION institution.deadline_extension_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, student_id uuid, reason_id text, note text, proposed_at timestamptz, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, extension_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  RETURN QUERY
    SELECT r.id, r.student_id, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, r.extension_id
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id AND r.kind = 'extension'
       AND (institution.actor_course_work(p_assignment_id, r.student_id)
            OR institution.actor_group_work(p_assignment_id, r.student_id))
     ORDER BY r.seq;
END
$$;
CREATE FUNCTION institution.decide_deadline_extension_request(p_assignment_id uuid, p_request_id uuid,
                                                              p_decision text, p_reason_id text, p_response text)
RETURNS TABLE (id uuid, student_id uuid, reason_id text, note text, proposed_at timestamptz, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, extension_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_kind text;
  v_reason text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.kind, r.reason_id INTO v_kind, v_reason FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id;
  IF v_kind IS DISTINCT FROM 'extension' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  PERFORM 1 FROM institution.decide_deadline_request(
    p_assignment_id, p_request_id, p_decision,
    CASE WHEN p_decision = 'approve' THEN coalesce(p_reason_id, v_reason) ELSE p_reason_id END,
    p_response);
  RETURN QUERY
    SELECT r.id, r.student_id, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, r.extension_id
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;
REVOKE ALL ON FUNCTION institution.student_deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.student_deadline_extension_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.deadline_extension_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text) TO ductus_app;
CREATE OR REPLACE FUNCTION institution.deadline_request_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ductus.deadline_request_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'pending' AND NEW.state <> 'pending'
     AND (NEW.id, NEW.seq, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.kind, NEW.proposed_at,
          NEW.reason, NEW.reason_id, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.seq, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.kind, OLD.proposed_at,
          OLD.reason, OLD.reason_id, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'deadline request changes only once, out of pending' USING ERRCODE = 'ZD403';
END
$$;
DROP INDEX institution.deadline_request_key;
-- Rows of kind late_exception with a reason id cannot go back under the old check; local only.
ALTER TABLE institution.deadline_request DISABLE TRIGGER deadline_request_guard;
UPDATE institution.deadline_request SET reason_id = NULL WHERE kind = 'late_exception' AND reason_id IS NOT NULL;
ALTER TABLE institution.deadline_request ENABLE TRIGGER deadline_request_guard;
ALTER TABLE institution.deadline_request
  DROP COLUMN request_key,
  DROP CONSTRAINT deadline_request_reason_id_check,
  ADD CONSTRAINT deadline_request_check5
    CHECK (reason_id IS NULL OR (kind = 'extension' AND reason_id IN ('justified', 'technical', 'agreement')));
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit FROM ductus_identity;
