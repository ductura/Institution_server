-- migrate:up
-- NF-O-POTROSNJA-SRV (orchestrator 6. 12. 2026., answer c.7606101670): the
-- usage of one institution for an operator, for one calendar month in
-- Europe/Zagreb. Only totals of the institution: seats per role (allowed and
-- occupied), assistant requests and their estimated cost per provider, and
-- storage. Never a number per student or teacher, never an identifier, a
-- text or an AI measure of a person; no measure of the writing (PRODUCT §5).
--
-- One definer function, read only, owned by the identity owner (it owns
-- identity.*, platform_operator included, and assistant.* and already reads
-- the role relations for app.my_account). Only an operator reads it: the caller's account has a row
-- in identity.platform_operator that is not revoked (as
-- app.operator_live_sessions, 20261221460000). The server also mounts it only
-- behind an operator path (/api/v1/ops, step 8: the operator list and the
-- second factor); the check here holds even if a route ever calls it
-- elsewhere.
--
--   ZD401  no live session
--   ZD403  any account that is not an operator
--   ZD422  a month that is not the first day of a month, before 2000 or
--          after the current month in Zagreb; NULL is the current month
--   NULL   no institution with that slug (the route answers 404)
--
-- The month ends at the start of the current day in Zagreb at the latest, as
-- the pilot numbers do, so repeated reads during a day never show a single
-- request as it happens.
--
-- Seats and storage have no history: both are the state at the time of the
-- read and are given only for the current month (NULL for an earlier one).
-- Occupied seats count the relations in force (app.my_account): teacher and
-- institution_admin from a confirmed, not revoked institution_role,
-- network_engineer from an active appointment, student from an open student
-- membership or an account with no other role. An account with two roles is
-- counted under both.
--
-- Requests: every assistant request of the month (requested_at), the
-- student's (assistant.request) and the teacher's suggested questions for the
-- conversation about a work (assistant.interview_suggestion_request,
-- 20261221770000), which take the same institution counters; a refused
-- one (state rejected) is counted apart and never under a provider, even when
-- the refusal row names one (the request RPCs keep p_provider_id on a refusal,
-- and a stale reservation turned rejected keeps its provider). The estimated cost (micro-euros)
-- is the settled amount, else the open reservation; a released reservation
-- costs nothing.
--
-- So that a suggestion can be put under its provider, its row now names the
-- provider from the reservation on: assistant.begin_interview_suggestion
-- takes the provider of the server's configuration (text, text) and replaces
-- the one-argument function; without a provider it answers ai_disabled after
-- the relation and writes no row (P6), as the route already answered. The
-- provider is then fixed like the other columns of the reservation. A row
-- written before this migration names no provider and is not in the answer:
-- no server had a provider then (PRODUCTION_ASSISTANT_PROVIDER is null), so
-- every such row was released and cost nothing.
--
-- Storage: databaseBytes is the size of every table of the whole shared
-- database (all institutions; with their indexes and TOAST), named so: one
-- institution's share is not kept apart. pg_database_size() needs CONNECT,
-- which the owner roles do not hold. Object storage has no source in the database yet,
-- so it is always NULL (the evidence payload_bytes is not the storage).
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA app TO ductus_identity;
GRANT CREATE ON SCHEMA assistant TO ductus_identity;

SET LOCAL ROLE ductus_identity;
-- The provider of a suggestion, named at the reservation (the pattern of
-- assistant.request.provider_id); NULL only on a row from before.
ALTER TABLE assistant.interview_suggestion_request
  ADD COLUMN provider_id text CHECK (provider_id ~ '^[a-z0-9][a-z0-9-]{0,63}$');

-- The guard of 20261221770000 with the provider among the columns fixed at
-- the reservation.
CREATE OR REPLACE FUNCTION assistant.guard_interview_suggestion_request() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR OLD.state <> 'reserved' OR NEW.state = 'reserved'
     OR (NEW.id, NEW.institution_id, NEW.requester_id, NEW.assignment_id, NEW.document_id, NEW.budget_day,
         NEW.institution_cap_period_start, NEW.service_cap_period_start, NEW.reserved_micro, NEW.requested_at,
         NEW.provider_id)
        IS DISTINCT FROM
        (OLD.id, OLD.institution_id, OLD.requester_id, OLD.assignment_id, OLD.document_id, OLD.budget_day,
         OLD.institution_cap_period_start, OLD.service_cap_period_start, OLD.reserved_micro, OLD.requested_at,
         OLD.provider_id) THEN
    RAISE EXCEPTION 'interview suggestion request is append-only' USING ERRCODE = 'ZD409';
  END IF;
  RETURN NEW;
END
$$;

-- assistant.begin_interview_suggestion of 20261221770000 with the provider:
-- the same checks in the same order, then a NULL provider is ai_disabled
-- without a row, and the row names the provider. A new argument is a new
-- signature, so the old one is dropped; its only caller is the server's
-- adapter (server/database/interview-question-suggestions), changed with it.
-- squawk-ignore ban-drop-function
DROP FUNCTION assistant.begin_interview_suggestion(text);
CREATE FUNCTION assistant.begin_interview_suggestion(p_document_id text, p_provider_id text)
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
  IF p_document_id IS NULL OR char_length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_provider_id !~ '^[a-z0-9][a-z0-9-]{0,63}$' THEN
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
  -- No provider (P6) or no configuration: nothing to reserve.
  IF p_provider_id IS NULL
     OR v_service.cap_micro IS NULL OR v_inst.cap_micro IS NULL OR v_inst.student_day_micro IS NULL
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
    budget_day, institution_cap_period_start, service_cap_period_start, reserved_micro, state, provider_id)
  VALUES (c.institution_id, c.actor_id, c.assignment_id, p_document_id, v_day, v_inst_period, v_service_period,
          v_inst.reserve_micro, 'reserved', p_provider_id)
  RETURNING q.id INTO v_request;
  RETURN QUERY SELECT v_request, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION assistant.begin_interview_suggestion(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION assistant.begin_interview_suggestion(text, text) TO ductus_app;

CREATE FUNCTION app.institution_usage(p_slug text, p_month date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_today timestamptz := pg_catalog.date_trunc('day', pg_catalog.statement_timestamp(), 'Europe/Zagreb');
  v_current date := (pg_catalog.date_trunc('month', pg_catalog.statement_timestamp() AT TIME ZONE 'Europe/Zagreb'))::date;
  v_from timestamptz;
  v_to timestamptz;
  v_is_current boolean;
  v_seats jsonb;
  v_providers jsonb;
  v_refused bigint;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = 'ZD401';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM identity.platform_operator o
                  WHERE o.user_id = v_actor.user_id AND o.institution_id = v_actor.institution_id
                    AND o.revoked_at IS NULL AND o.created_at <= pg_catalog.now()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'ZD403';
  END IF;
  p_month := coalesce(p_month, v_current);
  IF p_month < DATE '2000-01-01' OR p_month > v_current
     OR p_month <> (pg_catalog.date_trunc('month', p_month))::date THEN
    RAISE EXCEPTION 'invalid month' USING ERRCODE = 'ZD422';
  END IF;
  SELECT i.id INTO v_institution FROM identity.institution i WHERE i.slug = p_slug;
  IF v_institution IS NULL THEN
    RETURN NULL;
  END IF;

  v_is_current := p_month = v_current;
  v_from := p_month::timestamp AT TIME ZONE 'Europe/Zagreb';
  v_to := least((p_month + interval '1 month')::timestamp AT TIME ZONE 'Europe/Zagreb', v_today);

  IF v_is_current THEN
    WITH held AS (
      SELECT ir.user_id, CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
        FROM institution.institution_role ir
       WHERE ir.institution_id = v_institution
         AND ir.confirmed_at IS NOT NULL AND ir.revoked_at IS NULL
      UNION
      SELECT ne.user_id, 'network_engineer'
        FROM identity.network_engineer_appointment ne
       WHERE ne.institution_id = v_institution
         AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
      UNION
      SELECT m.user_id, 'student'
        FROM institution.course_member m
       WHERE m.institution_id = v_institution AND m.role = 'student' AND m.member_to IS NULL
      UNION
      SELECT a.id, 'student'
        FROM identity.user_account a
       WHERE a.institution_id = v_institution
         AND NOT EXISTS (SELECT 1 FROM institution.institution_role ir
                          WHERE ir.user_id = a.id AND ir.institution_id = v_institution
                            AND ir.confirmed_at IS NOT NULL AND ir.revoked_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM identity.network_engineer_appointment ne
                          WHERE ne.user_id = a.id AND ne.institution_id = v_institution
                            AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now())
    )
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'role', r.role,
             'allowed', s.seats,
             'occupied', (SELECT count(*) FROM held h WHERE h.role = r.role))
           ORDER BY r.ord)
      INTO v_seats
      FROM (VALUES ('student', 1), ('teacher', 2), ('network_engineer', 3), ('institution_admin', 4)) r (role, ord)
      LEFT JOIN identity.institution_seat s ON s.institution_id = v_institution AND s.role = r.role;
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'provider', p.provider_id, 'requests', p.requests, 'costMicro', p.cost_micro)
           ORDER BY p.provider_id), '[]'::jsonb)
    INTO v_providers
    FROM (
      SELECT u.provider_id, count(*) AS requests, coalesce(sum(u.cost_micro), 0) AS cost_micro
        FROM (
          SELECT q.provider_id,
                 CASE l.state WHEN 'settled' THEN l.actual_micro
                              WHEN 'reserved' THEN l.reserved_micro
                              ELSE 0 END AS cost_micro
            FROM assistant.request q
            LEFT JOIN assistant.cost_ledger l ON l.request_id = q.id
           WHERE q.institution_id = v_institution AND q.state <> 'rejected'
             AND q.requested_at >= v_from AND q.requested_at < v_to
          UNION ALL
          SELECT s.provider_id,
                 CASE s.state WHEN 'settled' THEN s.actual_micro
                              WHEN 'reserved' THEN s.reserved_micro
                              ELSE 0 END
            FROM assistant.interview_suggestion_request s
           WHERE s.institution_id = v_institution AND s.provider_id IS NOT NULL
             AND s.requested_at >= v_from AND s.requested_at < v_to
        ) u
       GROUP BY u.provider_id
    ) p;
  SELECT count(*) INTO v_refused
    FROM assistant.request q
   WHERE q.institution_id = v_institution AND q.state = 'rejected'
     AND q.requested_at >= v_from AND q.requested_at < v_to;

  RETURN pg_catalog.jsonb_build_object(
    'asOf', v_to,
    'month', pg_catalog.to_char(p_month, 'YYYY-MM'),
    'seats', v_seats,
    'providers', v_providers,
    'refusedRequests', v_refused,
    'databaseBytes', CASE WHEN v_is_current THEN
      (SELECT coalesce(sum(pg_catalog.pg_total_relation_size(c.oid)), 0)
         FROM pg_catalog.pg_class c WHERE c.relkind IN ('r', 'm')) END,
    'objectBytes', NULL
  );
END
$$;
REVOKE ALL ON FUNCTION app.institution_usage(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.institution_usage(text, date) TO ductus_app;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;

-- migrate:down
-- Local only; staging and production migrate forward.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA assistant TO ductus_identity;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.institution_usage(text, date);
-- The begin of 20261221770000 back, without the provider.
-- squawk-ignore ban-drop-function
DROP FUNCTION assistant.begin_interview_suggestion(text, text);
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
REVOKE ALL ON FUNCTION assistant.begin_interview_suggestion(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION assistant.begin_interview_suggestion(text) TO ductus_app;
CREATE OR REPLACE FUNCTION assistant.guard_interview_suggestion_request() RETURNS trigger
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
ALTER TABLE assistant.interview_suggestion_request DROP COLUMN provider_id;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA assistant FROM ductus_identity;
