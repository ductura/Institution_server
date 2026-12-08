-- migrate:up
-- PROC-RAZGOVOR-SRV (Ductus#2064; Daniel 8. 12. 2026.): the teacher or mentor
-- of a submitted work asks the assistant to suggest questions for a short oral
-- conversation about the work (contract docs/contracts/interview-question-
-- suggestions-v1.md). The suggestion is never stored here: the teacher edits
-- it and saves what is kept through the existing interview preparation
-- (institution.add_work_interview_question, 20261212110000), which the student
-- then reads as it always did (C-4, D-249).
--
-- What this migration adds is only the cost side, inside the existing limits
-- of the institution (WEB-1208: assistant.cost_config_version):
--
--   assistant.interview_suggestion_request   one row per request: who, which
--         work, the reservation and its end. No text, no question, no answer,
--         no time of the writing process (N-2, C-32).
--   assistant.begin_interview_suggestion(document)   the relation check (the
--         teacher or mentor of the work, as the interview preparation decides
--         it: institution.work_interview_context role teacher), then the
--         institution's published configuration, the daily request number and
--         one reservation of reserve_micro in the same four counters and the
--         same fixed order as assistant.begin_request. A missing configuration
--         is ai_disabled, a counter or the request number over its bound is
--         budget_exceeded; a refusal writes no row.
--   assistant.finish_interview_suggestion(request, sent, actual)   the caller's
--         own reserved row only: not sent releases the reservation; sent with
--         an amount settles at that amount; sent without one (a timeout or an
--         abort) settles at the reservation. A row that is no longer reserved
--         answers its state and changes nothing.
--
-- The per-account counters keep their names from 20261122100000
-- (student_day, student_assignment_day); for this request the account in the
-- key is the teacher's, so a teacher is bound by the same daily amount per
-- account and per assignment as any account of the institution, and every
-- request of the institution counts against its cap and the service cap.
-- The counters are then the sum of coalesce(actual, reserved) of the reserved
-- and settled rows of assistant.cost_ledger and of this table.
--
-- Access: the table is the owner's alone (forced RLS, one owner policy); the
-- web role only executes the two definer functions. Errors carry no input:
-- ZD401 no session, ZD403 no relation (also an unknown work and the student
-- who owns it), ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA assistant TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE assistant.interview_suggestion_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  requester_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  document_id text NOT NULL CHECK (char_length(document_id) BETWEEN 1 AND 256),
  budget_day date NOT NULL,
  institution_cap_period_start date NOT NULL,
  service_cap_period_start date NOT NULL,
  reserved_micro bigint NOT NULL CHECK (reserved_micro > 0),
  actual_micro bigint CHECK (actual_micro >= 0),
  state text NOT NULL CHECK (state IN ('reserved', 'settled', 'released')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((finished_at IS NULL) = (state = 'reserved')),
  CHECK ((actual_micro IS NOT NULL) = (state = 'settled')),
  CHECK (finished_at >= requested_at),
  CHECK (institution_cap_period_start <= budget_day AND service_cap_period_start <= budget_day),
  FOREIGN KEY (requester_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id)
);
CREATE INDEX interview_suggestion_request_day_idx
  ON assistant.interview_suggestion_request (requester_id, assignment_id, requested_at);

ALTER TABLE assistant.interview_suggestion_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant.interview_suggestion_request FORCE ROW LEVEL SECURITY;
CREATE POLICY interview_suggestion_request_owner ON assistant.interview_suggestion_request TO ductus_identity
  USING (true) WITH CHECK (true);

-- No row is removed, and a row changes only from reserved to its end, in the
-- columns of that end.
CREATE FUNCTION assistant.guard_interview_suggestion_request() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.state <> 'reserved' OR NEW.state = 'reserved'
     OR (NEW.id, NEW.institution_id, NEW.requester_id, NEW.assignment_id, NEW.document_id, NEW.budget_day,
         NEW.institution_cap_period_start, NEW.service_cap_period_start, NEW.reserved_micro, NEW.requested_at)
        IS DISTINCT FROM
        (OLD.id, OLD.institution_id, OLD.requester_id, OLD.assignment_id, OLD.document_id, OLD.budget_day,
         OLD.institution_cap_period_start, OLD.service_cap_period_start, OLD.reserved_micro, OLD.requested_at) THEN
    RAISE EXCEPTION 'interview suggestion request is append-only' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER interview_suggestion_request_guard
  BEFORE UPDATE OR DELETE ON assistant.interview_suggestion_request
  FOR EACH ROW EXECUTE FUNCTION assistant.guard_interview_suggestion_request();
CREATE TRIGGER interview_suggestion_request_no_truncate
  BEFORE TRUNCATE ON assistant.interview_suggestion_request
  FOR EACH STATEMENT EXECUTE FUNCTION assistant.guard_interview_suggestion_request();

-- Today's requests of one account for one assignment that kept a reservation
-- (Europe/Zagreb, assistant.budget_day), as assistant.requests_today.
CREATE FUNCTION assistant.interview_suggestions_today(p_requester_id uuid, p_assignment_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT count(*)::integer FROM assistant.interview_suggestion_request q
   WHERE q.requester_id = p_requester_id AND q.assignment_id = p_assignment_id
     AND q.requested_at >= (assistant.budget_day(now())::timestamp AT TIME ZONE 'Europe/Zagreb')
$$;

CREATE FUNCTION assistant.begin_interview_suggestion(p_document_id text)
RETURNS TABLE (request_id uuid, reason text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  c record;
  v_service assistant.cost_config_version;
  v_inst assistant.cost_config_version;
  v_day date;
  v_inst_period date;
  v_service_period date;
  v_scope record;
  v_request uuid;
BEGIN
  IF p_document_id IS NULL OR char_length(p_document_id) NOT BETWEEN 1 AND 256 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  -- The relation, decided as for every write to the interview preparation:
  -- the teacher or mentor of the work. The student owner, a stranger and an
  -- unknown work are the same ZD403.
  SELECT * INTO c FROM institution.work_interview_context(p_document_id);
  IF c.role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;

  SELECT * INTO v_service FROM assistant.cost_config_version v
   WHERE v.institution_id IS NULL ORDER BY v.version_no DESC LIMIT 1;
  SELECT * INTO v_inst FROM assistant.cost_config_version v
   WHERE v.institution_id = c.institution_id ORDER BY v.version_no DESC LIMIT 1;
  IF v_service.cap_micro IS NULL OR v_inst.cap_micro IS NULL OR v_inst.student_day_micro IS NULL
     OR v_inst.student_assignment_day_micro IS NULL OR v_inst.reserve_micro IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, 'ai_disabled'::text;
    RETURN;
  END IF;

  -- The daily number of requests per account and assignment, when the
  -- institution set one; one counter per account and assignment at a time.
  IF v_inst.student_assignment_day_requests IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'assistant.interview_suggestion_count:' || c.actor_id::text || ':' || c.assignment_id::text, 0));
    IF assistant.interview_suggestions_today(c.actor_id, c.assignment_id) >= v_inst.student_assignment_day_requests THEN
      RETURN QUERY SELECT NULL::uuid, 'budget_exceeded'::text;
      RETURN;
    END IF;
  END IF;

  v_day := assistant.budget_day(now());
  v_inst_period := assistant.period_start(v_day, v_inst.cap_period);
  v_service_period := assistant.period_start(v_day, v_service.cap_period);
  -- The scopes in the fixed order of assistant.begin_request; one failure
  -- rolls every counter of this call back.
  BEGIN
    FOR v_scope IN
      SELECT * FROM (VALUES
        (1, 'service_cap', '', NULL::uuid, v_service_period, v_service.cap_micro),
        (2, 'institution_cap', c.institution_id::text, c.institution_id, v_inst_period, v_inst.cap_micro),
        (3, 'student_day', c.institution_id || ':' || c.actor_id, c.institution_id, v_day,
         least(v_inst.student_day_micro, v_inst.cap_micro)),
        (4, 'student_assignment_day', c.institution_id || ':' || c.actor_id || ':' || c.assignment_id,
         c.institution_id, v_day, least(v_inst.student_assignment_day_micro, v_inst.cap_micro))
      ) AS s (n, scope, scope_key, institution_id, period_start, bound) ORDER BY n
    LOOP
      INSERT INTO assistant.budget_counter (scope, scope_key, institution_id, period_start, used_micro)
      VALUES (v_scope.scope, v_scope.scope_key, v_scope.institution_id, v_scope.period_start, 0)
      ON CONFLICT ON CONSTRAINT budget_counter_pkey DO NOTHING;
      UPDATE assistant.budget_counter b SET used_micro = b.used_micro + v_inst.reserve_micro
       WHERE b.scope = v_scope.scope AND b.scope_key = v_scope.scope_key
         AND b.period_start = v_scope.period_start AND b.used_micro + v_inst.reserve_micro <= v_scope.bound;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'budget' USING ERRCODE = 'ZD429';
      END IF;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'ZD429' THEN
    RETURN QUERY SELECT NULL::uuid, 'budget_exceeded'::text;
    RETURN;
  END;

  INSERT INTO assistant.interview_suggestion_request AS q (institution_id, requester_id, assignment_id, document_id,
    budget_day, institution_cap_period_start, service_cap_period_start, reserved_micro, state)
  VALUES (c.institution_id, c.actor_id, c.assignment_id, p_document_id, v_day, v_inst_period, v_service_period,
          v_inst.reserve_micro, 'reserved')
  RETURNING q.id INTO v_request;
  RETURN QUERY SELECT v_request, NULL::text;
END
$$;

CREATE FUNCTION assistant.finish_interview_suggestion(p_request_id uuid, p_sent boolean, p_actual_micro bigint)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor record;
  r assistant.interview_suggestion_request;
  v_final bigint;
  v_delta bigint;
BEGIN
  SELECT * INTO actor FROM institution.require_actor();
  IF p_request_id IS NULL OR p_sent IS NULL OR p_actual_micro < 0 OR (NOT p_sent AND p_actual_micro IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO r FROM assistant.interview_suggestion_request q
   WHERE q.id = p_request_id AND q.institution_id = actor.institution_id AND q.requester_id = actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  IF r.state <> 'reserved' THEN
    RETURN r.state;
  END IF;
  -- Not sent: nothing was spent. Sent: the amount reported, or the whole
  -- reservation when the outcome is not known.
  v_final := CASE WHEN NOT p_sent THEN 0 ELSE coalesce(p_actual_micro, r.reserved_micro) END;
  v_delta := v_final - r.reserved_micro;
  IF v_delta <> 0 THEN
    UPDATE assistant.budget_counter b SET used_micro = greatest(b.used_micro + v_delta, 0)
     WHERE (b.scope = 'service_cap' AND b.scope_key = '' AND b.period_start = r.service_cap_period_start)
        OR (b.scope = 'institution_cap' AND b.scope_key = r.institution_id::text
            AND b.period_start = r.institution_cap_period_start)
        OR (b.scope = 'student_day' AND b.scope_key = r.institution_id || ':' || r.requester_id
            AND b.period_start = r.budget_day)
        OR (b.scope = 'student_assignment_day'
            AND b.scope_key = r.institution_id || ':' || r.requester_id || ':' || r.assignment_id
            AND b.period_start = r.budget_day);
  END IF;
  UPDATE assistant.interview_suggestion_request q
     SET state = CASE WHEN p_sent THEN 'settled' ELSE 'released' END,
         actual_micro = CASE WHEN p_sent THEN v_final END,
         finished_at = greatest(now(), q.requested_at)
   WHERE q.id = r.id;
  RETURN CASE WHEN p_sent THEN 'settled' ELSE 'released' END;
END
$$;

REVOKE ALL ON TABLE assistant.interview_suggestion_request FROM PUBLIC;
REVOKE ALL ON FUNCTION assistant.guard_interview_suggestion_request() FROM PUBLIC;
REVOKE ALL ON FUNCTION assistant.interview_suggestions_today(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION assistant.begin_interview_suggestion(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION assistant.finish_interview_suggestion(uuid, boolean, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION assistant.begin_interview_suggestion(text) TO ductus_app;
GRANT EXECUTE ON FUNCTION assistant.finish_interview_suggestion(uuid, boolean, bigint) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA assistant TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION assistant.finish_interview_suggestion(uuid, boolean, bigint);
DROP FUNCTION assistant.begin_interview_suggestion(text);
DROP FUNCTION assistant.interview_suggestions_today(uuid, uuid);
DROP TABLE assistant.interview_suggestion_request;
DROP FUNCTION assistant.guard_interview_suggestion_request();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;
