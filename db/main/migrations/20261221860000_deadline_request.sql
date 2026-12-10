-- migrate:up
-- NF-S-PRODULJ-SRV (Ductus#2064; orchestrator 6. 12. 2026): the student asks the teacher of an
-- assignment for a longer deadline (kind extension) or for a late submission (kind
-- late_exception), with a proposed time and a short reason. Until now the student could only read
-- the extensions (SRV-1108) and the exceptions (SRV-NF4-IZNIMKA-ZAPIS) and was told the teacher
-- "may grant one", with no way to ask.
--
--   institution.deadline_request            the requests; forced RLS, owner only. A row changes
--                                           once, from pending to approved, declined or
--                                           withdrawn; only the retention role removes it (trigger).
--   institution.request_deadline_change     the student asks; at most one pending request of a
--                                           kind per student and assignment (ZD409)
--   institution.student_deadline_requests   the caller's own requests, oldest first
--   institution.withdraw_deadline_request   the student withdraws an own pending request
--   institution.deadline_requests           the requests of an assignment, for its teacher
--   institution.decide_deadline_request     the teacher approves or declines one
--   app.delete_deadline_requests            the retention role removes a work's requests (D-12)
--
-- An approval goes the existing way to the deadline, in the same transaction: it calls
-- institution.extend_assignment_deadline (kind extension) or
-- institution.grant_late_submission_exception (kind late_exception) with the proposed time and
-- the teacher's reason from the closed list of N-13, and keeps the id of the record it made. If
-- that call refuses (the time is no longer later than the deadline in force, the student is no
-- longer a student of the assignment) nothing is written and the request stays pending. A
-- declined or withdrawn request changes nothing else.
--
-- Only through the RPCs: no role but the owner holds a privilege on the table. Who may ask, read
-- or decide comes from the relation to the work (institution.work_relation and the teacher's
-- boundary, institution.actor_course_work / actor_group_work), never from a role (C-23). An
-- administrator or an operator has no relation and reads nothing, the reason included. Another
-- student, another teacher, another institution, an unknown assignment or request are the same
-- refusal (ZD403). The institution, the student and the teacher come from the session, never a
-- parameter.
--
-- PRODUCT §5 (rule 3, unknown is not guilt; §11 no automatic refusal or penalty): a request and
-- its decision are not part of the process summary, the evidence or the submission; nothing here
-- reads or writes them, and nothing declines a request but a teacher. The reason is personal data
-- kept as long as the assignment; no medical document is asked for.
--
-- Errors carry no input: ZD401 no session, ZD403 no relation, ZD409 a pending request of the kind
-- already exists or the request is no longer pending, ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.deadline_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The order of the requests.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('extension', 'late_exception')),
  proposed_at timestamptz NOT NULL CHECK (isfinite(proposed_at)),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason, E' \t\n\r')),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'declined', 'withdrawn')),
  response text CHECK (char_length(response) BETWEEN 1 AND 500 AND response = btrim(response, E' \t\n\r')),
  decided_by uuid,
  decided_at timestamptz,
  -- No foreign key: institution.deadline_extension has no (id, institution_id) key and refuses a
  -- TRUNCATE by its own trigger, which a referencing table would pre-empt. Only
  -- decide_deadline_request sets it, to the id extend_assignment_deadline just returned.
  extension_id uuid,
  exception_id uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  -- Pending has no end; every other state has its time.
  CHECK ((state = 'pending') = (decided_at IS NULL)),
  -- Only a teacher's decision has an author and a response.
  CHECK ((state IN ('approved', 'declined')) = (decided_by IS NOT NULL)),
  CHECK (response IS NULL OR state IN ('approved', 'declined')),
  -- An approval names the record it made, of its own kind; nothing else names one.
  CHECK ((state = 'approved' AND kind = 'extension') = (extension_id IS NOT NULL)),
  CHECK ((state = 'approved' AND kind = 'late_exception') = (exception_id IS NOT NULL)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (decided_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (exception_id, institution_id) REFERENCES institution.late_submission_exception (id, institution_id)
);
-- At most one pending request of a kind per student and assignment.
CREATE UNIQUE INDEX deadline_request_one_pending
  ON institution.deadline_request (assignment_id, student_id, kind) WHERE state = 'pending';
CREATE INDEX deadline_request_assignment_idx ON institution.deadline_request (assignment_id, seq);
CREATE INDEX deadline_request_student_idx ON institution.deadline_request (student_id);
CREATE INDEX deadline_request_decided_by_idx ON institution.deadline_request (decided_by);
CREATE INDEX deadline_request_extension_idx ON institution.deadline_request (extension_id);
CREATE INDEX deadline_request_exception_idx ON institution.deadline_request (exception_id);

ALTER TABLE institution.deadline_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.deadline_request FORCE ROW LEVEL SECURITY;
CREATE POLICY deadline_request_owner ON institution.deadline_request TO ductus_identity
  USING (true) WITH CHECK (true);

-- A request changes once, out of pending, and only its state, response, author, time and record.
-- It is removed only by app.delete_deadline_requests, the retention role's delete, which
-- marks its own transaction for that one statement; nothing else removes a row, and TRUNCATE never.
CREATE FUNCTION institution.deadline_request_guard() RETURNS trigger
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
CREATE TRIGGER deadline_request_guard BEFORE UPDATE OR DELETE ON institution.deadline_request
  FOR EACH ROW EXECUTE FUNCTION institution.deadline_request_guard();
CREATE TRIGGER deadline_request_no_truncate BEFORE TRUNCATE ON institution.deadline_request
  FOR EACH STATEMENT EXECUTE FUNCTION institution.deadline_request_guard();

-- The caller as a student of the assignment, or ZD403.
CREATE FUNCTION institution.deadline_request_student(p_assignment_id uuid,
                                                     OUT user_id uuid, OUT institution_id uuid)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
BEGIN
  SELECT r.user_id, r.institution_id INTO user_id, institution_id FROM institution.require_actor() r;
  IF p_assignment_id IS NULL
     OR institution.work_relation(user_id, p_assignment_id) IS DISTINCT FROM 'student'
     OR NOT EXISTS (SELECT 1 FROM institution.assignment a
                     WHERE a.id = p_assignment_id AND a.institution_id = deadline_request_student.institution_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
END
$$;

-- The student asks. The proposed time must be later than now and than the deadline that holds for
-- the student; for a late submission also later than the student's latest exception (as the
-- teacher's own commands require). The reason is trimmed, 1 to 500 characters.
CREATE FUNCTION institution.request_deadline_change(p_assignment_id uuid, p_kind text,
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

-- The caller's own requests on an assignment, oldest first. Nothing of another student.
CREATE FUNCTION institution.student_deadline_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, kind text, proposed_at timestamptz, reason text, state text, response text,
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
    SELECT r.id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id AND r.student_id = v_user
     ORDER BY r.seq;
END
$$;

-- The student withdraws an own pending request; one that is no longer pending is ZD409.
CREATE FUNCTION institution.withdraw_deadline_request(p_assignment_id uuid, p_request_id uuid)
RETURNS TABLE (id uuid, kind text, proposed_at timestamptz, reason text, state text, response text,
               created_at timestamptz, decided_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_state text;
BEGIN
  SELECT s.user_id, s.institution_id INTO v_user, v_institution
    FROM institution.deadline_request_student(p_assignment_id) s;
  SELECT r.state INTO v_state FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id
     AND r.student_id = v_user
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF v_state <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  UPDATE institution.deadline_request r SET state = 'withdrawn', decided_at = statement_timestamp()
   WHERE r.id = p_request_id;
  RETURN QUERY
    SELECT r.id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.created_at, r.decided_at
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

-- The requests of an assignment, oldest first, for its teacher: only those of students inside
-- the teacher's boundary. record_id is the extension or exception an approval made.
CREATE FUNCTION institution.deadline_requests(p_assignment_id uuid)
RETURNS TABLE (id uuid, student_id uuid, kind text, proposed_at timestamptz, reason text, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, record_id uuid)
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
    SELECT r.id, r.student_id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, coalesce(r.extension_id, r.exception_id)
      FROM institution.deadline_request r
     WHERE r.institution_id = v_institution AND r.assignment_id = p_assignment_id
       AND (institution.actor_course_work(p_assignment_id, r.student_id)
            OR institution.actor_group_work(p_assignment_id, r.student_id))
     ORDER BY r.seq;
END
$$;

-- The teacher decides one pending request. approve: the existing command makes the extension or
-- the exception with the proposed time and p_reason_id, in this transaction; decline: nothing else
-- changes. A response of 1 to 500 characters is optional.
CREATE FUNCTION institution.decide_deadline_request(p_assignment_id uuid, p_request_id uuid, p_decision text,
                                                    p_reason_id text, p_response text)
RETURNS TABLE (id uuid, student_id uuid, kind text, proposed_at timestamptz, reason text, state text,
               response text, decided_by uuid, created_at timestamptz, decided_at timestamptz, record_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_institution uuid;
  v_response text := nullif(btrim(p_response, E' \t\n\r'), '');
  v_request institution.deadline_request;
  v_record uuid;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  IF institution.work_relation(v_user, p_assignment_id) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  SELECT r.* INTO v_request FROM institution.deadline_request r
   WHERE r.id = p_request_id AND r.institution_id = v_institution AND r.assignment_id = p_assignment_id
     FOR UPDATE;
  IF NOT FOUND OR NOT (institution.actor_course_work(p_assignment_id, v_request.student_id)
                       OR institution.actor_group_work(p_assignment_id, v_request.student_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF NOT coalesce(p_decision IN ('approve', 'decline'), false)
     OR (p_decision = 'approve' AND NOT coalesce(p_reason_id IN ('justified', 'technical', 'agreement'), false))
     OR (p_decision = 'decline' AND p_reason_id IS NOT NULL)
     OR char_length(v_response) > 500 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  IF v_request.state <> 'pending' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  IF p_decision = 'approve' AND v_request.kind = 'extension' THEN
    SELECT e.id INTO v_record FROM institution.extend_assignment_deadline(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  ELSIF p_decision = 'approve' THEN
    SELECT e.id INTO v_record FROM institution.grant_late_submission_exception(
      p_assignment_id, v_request.student_id, v_request.proposed_at, p_reason_id) e;
  END IF;
  UPDATE institution.deadline_request r
     SET state = CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'declined' END,
         response = v_response, decided_by = v_user, decided_at = statement_timestamp(),
         extension_id = CASE WHEN v_request.kind = 'extension' THEN v_record END,
         exception_id = CASE WHEN v_request.kind = 'late_exception' THEN v_record END
   WHERE r.id = p_request_id;
  RETURN QUERY
    SELECT r.id, r.student_id, r.kind, r.proposed_at, r.reason, r.state, r.response, r.decided_by,
           r.created_at, r.decided_at, coalesce(r.extension_id, r.exception_id)
      FROM institution.deadline_request r WHERE r.id = p_request_id;
END
$$;

-- For the retention role only (D-12), as collaboration.delete_work_messages: called in the same
-- transaction as deleting a work under its retention rule or on a student's withdrawal, so the
-- student's reasons go with the work. p_student_id null: every request of the assignment (the
-- assignment itself goes). No institution is an input (U1): the assignment's id names one row of
-- one institution. No rows: nothing happens. Takes and returns no text; the extensions and exceptions an approval made stay,
-- as they hold no free text.
CREATE FUNCTION app.delete_deadline_requests(p_assignment_id uuid, p_student_id uuid) RETURNS void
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

REVOKE ALL ON FUNCTION institution.deadline_request_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.delete_deadline_requests(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delete_deadline_requests(uuid, uuid) TO ductus_retention;
REVOKE ALL ON FUNCTION institution.deadline_request_student(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.request_deadline_change(uuid, text, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.student_deadline_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.withdraw_deadline_request(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.deadline_requests(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.decide_deadline_request(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution.request_deadline_change(uuid, text, timestamptz, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.student_deadline_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.withdraw_deadline_request(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.deadline_requests(uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION institution.decide_deadline_request(uuid, uuid, text, text, text) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA institution, app TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.delete_deadline_requests(uuid, uuid);
DROP FUNCTION institution.decide_deadline_request(uuid, uuid, text, text, text);
DROP FUNCTION institution.deadline_requests(uuid);
DROP FUNCTION institution.withdraw_deadline_request(uuid, uuid);
DROP FUNCTION institution.student_deadline_requests(uuid);
DROP FUNCTION institution.request_deadline_change(uuid, text, timestamptz, text);
DROP FUNCTION institution.deadline_request_student(uuid);
DROP TABLE institution.deadline_request;
DROP FUNCTION institution.deadline_request_guard();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app FROM ductus_identity;
