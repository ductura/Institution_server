-- migrate:up
-- STU-PRODUZENJE-ZAHTJEV (Ductus#2071; Daniel 11. 12. 2026): the student asks for a longer
-- deadline with a reason from the closed list of N-13 and a short note, only while the deadline
-- that holds for the student lasts, and reads the own requests with their state; the teacher of
-- the assignment lists them and approves (the extension of SRV-1108 is made, so the deadline in
-- force of SRV-1509 moves) or declines with a note. No new kind of request: these are the
-- requests of kind extension of NF-S-PRODULJ-SRV (20261221860000), with the reason id beside the
-- note, and the approval is its decide_deadline_request.
--
--   institution.deadline_request.reason_id       new column: the student's reason from N-13
--                                                (justified, technical, agreement; "all" is the
--                                                teacher's scope, not a reason); null on a request
--                                                made without one and on kind late_exception
--   audit.deadline_request_event                 the request's trail: requested, approved,
--                                                declined, withdrawn, written by a trigger in the
--                                                same statement as the request (either route);
--                                                append-only, removed only with the requests by
--                                                app.delete_deadline_requests (D-12)
--   institution.request_deadline_extension       the student asks: only while the deadline that
--                                                holds lasts (exactly at it is still in time, as
--                                                a submission); at most one open request of any
--                                                kind per student and assignment
--   institution.request_deadline_change          as 20261221860000, and the same lock and rule: a
--                                                request of either kind is refused while one is open
--   institution.student_deadline_extension_requests  the caller's own, oldest first
--   institution.deadline_extension_requests      the requests of an assignment, for its teacher
--   institution.decide_deadline_extension_request    the teacher approves (with the given reason
--                                                or else the student's) or declines one
--
-- Only through the RPCs: no role but the owner holds a privilege on either table. Who may ask,
-- read or decide comes from the relation to the work (institution.work_relation and the teacher's
-- boundary), never from a role (C-23); the same refusal for everything not one's own (ZD403).
-- Nothing approves or declines a request but a teacher: no automatic decision. The trail holds
-- codes, ids and times only, no text; it is the record of the process of the request, not part of
-- the process summary, the evidence or the submission (PRODUCT §5 rule 3).
--
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD409 an open request exists or the
-- request is no longer pending, ZD410 the deadline that holds has passed or there is none,
-- ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

ALTER TABLE institution.deadline_request
  ADD COLUMN reason_id text
    CHECK (reason_id IS NULL OR (kind = 'extension' AND reason_id IN ('justified', 'technical', 'agreement')));

-- As 20261221860000, with the reason id among what never changes.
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

CREATE TABLE audit.deadline_request_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  -- No foreign key: app.delete_deadline_requests removes the request and its trail together.
  request_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('extension', 'late_exception')),
  action text NOT NULL CHECK (action IN ('requested', 'approved', 'declined', 'withdrawn')),
  -- The student for requested and withdrawn, the deciding teacher for approved and declined.
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (request_id, action),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX deadline_request_event_assignment_idx
  ON audit.deadline_request_event (assignment_id, institution_id, seq);
CREATE INDEX deadline_request_event_student_idx ON audit.deadline_request_event (student_id, institution_id);
CREATE INDEX deadline_request_event_actor_idx ON audit.deadline_request_event (actor_id, institution_id);

ALTER TABLE audit.deadline_request_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.deadline_request_event FORCE ROW LEVEL SECURITY;
CREATE POLICY deadline_request_event_owner ON audit.deadline_request_event TO ductus_identity
  USING (true) WITH CHECK (true);

-- Append-only: no change, and removal only inside app.delete_deadline_requests; TRUNCATE never.
CREATE FUNCTION audit.deadline_request_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ductus.deadline_request_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'deadline request event is append-only' USING ERRCODE = 'ZD403';
END
$$;
CREATE TRIGGER deadline_request_event_guard BEFORE UPDATE OR DELETE ON audit.deadline_request_event
  FOR EACH ROW EXECUTE FUNCTION audit.deadline_request_event_guard();
CREATE TRIGGER deadline_request_event_no_truncate BEFORE TRUNCATE ON audit.deadline_request_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.deadline_request_event_guard();

-- The trail of every request, whichever route wrote it: a new request is requested; leaving
-- pending is approved, declined or withdrawn, at the time of the decision.
CREATE FUNCTION institution.deadline_request_trail() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit.deadline_request_event
      (institution_id, assignment_id, student_id, request_id, kind, action, actor_id, occurred_at)
    VALUES (NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.id, NEW.kind, 'requested',
            NEW.student_id, NEW.created_at);
  ELSIF OLD.state = 'pending' AND NEW.state <> 'pending' THEN
    INSERT INTO audit.deadline_request_event
      (institution_id, assignment_id, student_id, request_id, kind, action, actor_id, occurred_at)
    VALUES (NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.id, NEW.kind, NEW.state,
            coalesce(NEW.decided_by, NEW.student_id), NEW.decided_at);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER deadline_request_trail AFTER INSERT OR UPDATE ON institution.deadline_request
  FOR EACH ROW EXECUTE FUNCTION institution.deadline_request_trail();

-- The requests made before this migration get their trail too.
INSERT INTO audit.deadline_request_event
  (institution_id, assignment_id, student_id, request_id, kind, action, actor_id, occurred_at)
SELECT r.institution_id, r.assignment_id, r.student_id, r.id, r.kind, 'requested', r.student_id, r.created_at
  FROM institution.deadline_request r
UNION ALL
SELECT r.institution_id, r.assignment_id, r.student_id, r.id, r.kind, r.state,
       coalesce(r.decided_by, r.student_id), r.decided_at
  FROM institution.deadline_request r WHERE r.state <> 'pending';

-- As 20261221860000, and the trail of the removed requests with them.
CREATE OR REPLACE FUNCTION app.delete_deadline_requests(p_assignment_id uuid, p_student_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM set_config('ductus.deadline_request_purge', 'on', true);
  DELETE FROM audit.deadline_request_event e
   WHERE e.assignment_id = p_assignment_id
     AND (p_student_id IS NULL OR e.student_id = p_student_id);
  DELETE FROM institution.deadline_request r
   WHERE r.assignment_id = p_assignment_id
     AND (p_student_id IS NULL OR r.student_id = p_student_id);
  PERFORM set_config('ductus.deadline_request_purge', '', true);
END
$$;

-- As 20261221860000, with the rule of this migration: at most one open request of any kind per
-- student and assignment, for both routes alike. The index deadline_request_one_pending holds one
-- of a kind; across the kinds, both RPCs take the same advisory lock of the student and the
-- assignment before they look for an open request, so neither order nor a concurrent call of the
-- two leaves two open (ZD409).
CREATE OR REPLACE FUNCTION institution.request_deadline_change(p_assignment_id uuid, p_kind text,
                                                               p_proposed_at timestamptz, p_reason text)
RETURNS TABLE (id uuid, kind text, proposed_at timestamptz, reason text, state text, response text,
               created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_reason text := btrim(p_reason, E' \t\n\r');
  v_floor timestamptz;
  v_id uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  IF NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR p_proposed_at IS NULL OR NOT isfinite(p_proposed_at)
     OR NOT coalesce(char_length(v_reason) BETWEEN 1 AND 500, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_floor := greatest(statement_timestamp(), institution.effective_due_at(p_assignment_id, v_user));
  IF p_kind = 'late_exception' THEN
    v_floor := greatest(v_floor, (SELECT max(e.until_at) FROM institution.late_submission_exception e
                                   WHERE e.assignment_id = p_assignment_id AND e.student_id = v_user
                                     AND e.institution_id = v_institution));
  END IF;
  IF p_proposed_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The lock of institution.request_deadline_extension: one ask of a student on an assignment at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended('deadline_request:' || p_assignment_id || ':' || v_user, 0));
  IF EXISTS (SELECT 1 FROM institution.deadline_request r
              WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id
                AND r.student_id = v_user AND r.state = 'pending') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  BEGIN
    INSERT INTO institution.deadline_request AS r
      (institution_id, assignment_id, student_id, kind, proposed_at, reason)
    VALUES (v_institution, p_assignment_id, v_user, p_kind, p_proposed_at, v_reason)
    RETURNING r.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  RETURN QUERY
    SELECT r.id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = v_id;
END
$$;

-- The student asks for a longer deadline. The deadline that holds for the student must not have
-- passed (ZD410), the proposed time must be later than it (ZD422), and no request of the student
-- on the assignment may be open, of either kind (ZD409). The note is trimmed, 1 to 500 characters.
CREATE FUNCTION institution.request_deadline_extension(p_assignment_id uuid, p_reason_id text, p_note text,
                                                       p_proposed_at timestamptz)
RETURNS TABLE (id uuid, reason_id text, note text, proposed_at timestamptz, state text, response text,
               created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_note text := btrim(p_note, E' \t\n\r');
  v_due timestamptz;
  v_id uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  IF NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false)
     OR p_proposed_at IS NULL OR NOT isfinite(p_proposed_at)
     OR NOT coalesce(char_length(v_note) BETWEEN 1 AND 500, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- One ask of a student on an assignment at a time, so "no open request" holds when it is written.
  PERFORM pg_advisory_xact_lock(hashtextextended('deadline_request:' || p_assignment_id || ':' || v_user, 0));
  v_due := institution.effective_due_at(p_assignment_id, v_user);
  IF v_due IS NULL OR statement_timestamp() > v_due THEN
    RAISE EXCEPTION 'not open' USING ERRCODE = 'ZD410';
  END IF;
  IF p_proposed_at <= v_due THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF EXISTS (SELECT 1 FROM institution.deadline_request r
              WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id
                AND r.student_id = v_user AND r.state = 'pending') THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  BEGIN
    INSERT INTO institution.deadline_request AS r
      (institution_id, assignment_id, student_id, kind, proposed_at, reason, reason_id)
    VALUES (v_institution, p_assignment_id, v_user, 'extension', p_proposed_at, v_note, p_reason_id)
    RETURNING r.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  RETURN QUERY
    SELECT r.id, r.reason_id, r.reason, r.proposed_at, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = v_id;
END
$$;

-- The caller's own requests for a longer deadline on an assignment, oldest first.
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

-- The requests for a longer deadline of an assignment, oldest first, for its teacher: only those
-- of students inside the teacher's boundary, as institution.deadline_requests.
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

-- The teacher decides a pending request for a longer deadline through decide_deadline_request:
-- approve with p_reason_id or else the student's reason (none: ZD422), decline with no reason.
-- A request of another kind is not one of these (ZD403).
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
  -- The boundary, the input, the state and the extension itself are decide_deadline_request's.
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

REVOKE ALL ON FUNCTION institution.deadline_request_trail() FROM PUBLIC;
REVOKE ALL ON FUNCTION audit.deadline_request_event_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.request_deadline_extension(uuid, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.student_deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.deadline_extension_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.decide_deadline_extension_request(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.request_deadline_extension(uuid, text, text, timestamptz) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.student_deadline_extension_requests(uuid) TO ductus_app;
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
DROP FUNCTION institution.student_deadline_extension_requests(uuid);
DROP FUNCTION institution.request_deadline_extension(uuid, text, text, timestamptz);
-- As 20261221860000: one pending request of a kind, no lock.
CREATE OR REPLACE FUNCTION institution.request_deadline_change(p_assignment_id uuid, p_kind text,
                                                    p_proposed_at timestamptz, p_reason text)
RETURNS TABLE (id uuid, kind text, proposed_at timestamptz, reason text, state text, response text,
               created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_reason text := btrim(p_reason, E' \t\n\r');
  v_floor timestamptz;
  v_id uuid;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  IF NOT coalesce(p_kind IN ('extension', 'late_exception'), false)
     OR p_proposed_at IS NULL OR NOT isfinite(p_proposed_at)
     OR NOT coalesce(char_length(v_reason) BETWEEN 1 AND 500, false) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_floor := greatest(statement_timestamp(), institution.effective_due_at(p_assignment_id, v_user));
  IF p_kind = 'late_exception' THEN
    v_floor := greatest(v_floor, (SELECT max(e.until_at) FROM institution.late_submission_exception e
                                   WHERE e.assignment_id = p_assignment_id AND e.student_id = v_user
                                     AND e.institution_id = v_institution));
  END IF;
  IF p_proposed_at <= v_floor THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  BEGIN
    INSERT INTO institution.deadline_request AS r
      (institution_id, assignment_id, student_id, kind, proposed_at, reason)
    VALUES (v_institution, p_assignment_id, v_user, p_kind, p_proposed_at, v_reason)
    RETURNING r.id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END;
  RETURN QUERY
    SELECT r.id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = v_id;
END
$$;
CREATE OR REPLACE FUNCTION app.delete_deadline_requests(p_assignment_id uuid, p_student_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM set_config('ductus.deadline_request_purge', 'on', true);
  DELETE FROM institution.deadline_request r
   WHERE r.assignment_id = p_assignment_id
     AND (p_student_id IS NULL OR r.student_id = p_student_id);
  PERFORM set_config('ductus.deadline_request_purge', '', true);
END
$$;
DROP TRIGGER deadline_request_trail ON institution.deadline_request;
DROP FUNCTION institution.deadline_request_trail();
DROP TABLE audit.deadline_request_event;
DROP FUNCTION audit.deadline_request_event_guard();
CREATE OR REPLACE FUNCTION institution.deadline_request_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('ductus.deadline_request_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state = 'pending' AND NEW.state <> 'pending'
     AND (NEW.id, NEW.seq, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.kind, NEW.proposed_at,
          NEW.reason, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.seq, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.kind, OLD.proposed_at,
          OLD.reason, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'deadline request changes only once, out of pending' USING ERRCODE = 'ZD403';
END
$$;
ALTER TABLE institution.deadline_request DROP COLUMN reason_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit FROM ductus_identity;
