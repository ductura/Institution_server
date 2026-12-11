-- NF-O-POTROSNJA-SRV: the operator's usage of one institution per month.
-- Only totals of the institution, never an identifier or a number per person;
-- seats and storage only for the current month; the month ends at the start
-- of the current day in Zagreb. Requests are invented and written with
-- foreign keys off (session_replication_role), so only the counted columns
-- matter. Personas of institution.inc: in fak-a Iva administrator, Vesna and
-- Marko teachers, Ana and Dora students, Boris and Nina (unconfirmed teacher)
-- with no role in force, so students.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- Privileges: a read-only definer with an empty path; only the web role (and
-- the owner) executes it, and within it only an operator reads.
SELECT ok(p.prosecdef AND p.provolatile = 's' AND 'search_path=""' = ANY(p.proconfig),
  'usage: a stable definer with an empty path')
  FROM pg_proc p WHERE p.oid = to_regprocedure('app.institution_usage(text,date)');
SELECT is(pg_get_userbyid(p.proowner)::text, 'ductus_identity', 'usage: owned by the identity owner')
  FROM pg_proc p WHERE p.oid = to_regprocedure('app.institution_usage(text,date)');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.institution_usage(text,date)', 'EXECUTE') $$,
  'usage: only ductus_app and the owner execute it'
);

CREATE FUNCTION pg_temp.month(p_back int) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT (date_trunc('month', now() AT TIME ZONE 'Europe/Zagreb') - p_back * interval '1 month')::date
$$;
CREATE FUNCTION pg_temp.usage(p_actor text, p_slug text, p_month date) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.institution_usage(%L, %L)::text', p_slug, p_month))
$$;

-- Session and operator. Only an account with a row in
-- identity.platform_operator that is in force reads the usage; the check is
-- the database's own, not only step 8 of the server. Before any operator
-- exists every account with a session is ZD403, for its own institution, the
-- other one and an unknown slug alike (nothing tells which slugs exist).
SELECT is(pg_temp.usage(a, 'fak-a', pg_temp.month(0)), 'ZD401: not authenticated',
  'usage: without a live session (' || a || ') ZD401')
  FROM unnest(ARRAY['anon', 'closed', 'unknown']) a;
SELECT is(pg_temp.usage(a, s, pg_temp.month(0)), 'ZD403: forbidden',
  format('usage: %s, not an operator, is ZD403 for %s', a, s))
  FROM unnest(ARRAY['iva', 'lea', 'vesna', 'marko', 'petra', 'ana', 'dora', 'boris', 'nina', 'tomo']) a
  CROSS JOIN unnest(ARRAY['fak-a', 'fak-b', 'nema-je']) s;
SELECT is(pg_temp.usage('iva', 'fak-a', DATE '1999-12-01'), 'ZD403: forbidden',
  'usage: a non-operator is ZD403 before the month is checked');
-- Petra (fak-b) becomes an operator, as a superuser (the only writer). Tomo's
-- row is revoked and Lea's starts tomorrow: neither is in force.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('petra'), pg_temp.id('fak_b'));
INSERT INTO identity.platform_operator (user_id, institution_id, created_at, revoked_at)
VALUES (pg_temp.id('tomo'), pg_temp.id('fak_b'), now() - interval '2 days', now() - interval '1 day');
INSERT INTO identity.platform_operator (user_id, institution_id, created_at)
VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'), now() + interval '1 day');
SELECT is(pg_temp.usage(a, 'fak-a', pg_temp.month(0)), 'ZD403: forbidden',
  'usage: ' || a || ', whose operator row is not in force, is ZD403')
  FROM unnest(ARRAY['tomo', 'lea']) a;
SELECT is(pg_temp.usage(a, 'fak-a', pg_temp.month(0)), 'ZD403: forbidden',
  'usage: ' || a || ' is still ZD403 once another account is an operator')
  FROM unnest(ARRAY['iva', 'vesna', 'ana', 'dora']) a;

-- Month and institution, read by the operator.
SELECT is(pg_temp.usage('petra', 'fak-a', m), 'ZD422: invalid month', 'usage: month ' || coalesce(m::text, 'NULL') || ' is ZD422')
  FROM unnest(ARRAY[pg_temp.month(0) + 1, pg_temp.month(-1), DATE '1999-12-01']) m;
SELECT is(pg_temp.usage('petra', 'fak-a', NULL)::jsonb ->> 'month', to_char(pg_temp.month(0), 'YYYY-MM'),
  'usage: without a month the current one in Zagreb');
SELECT is(pg_temp.usage('petra', 'nema-je', pg_temp.month(0)), NULL, 'usage: an unknown slug is NULL');
SELECT is(pg_temp.usage('petra', 'fak-a', pg_temp.month(0)) IS NOT NULL, true,
  'usage: the operator reads another institution by slug');
SELECT is(pg_temp.usage('petra', 'fak-b', pg_temp.month(0)) IS NOT NULL, true,
  'usage: the operator reads the own institution by slug');

-- Seats of the current month: allowed from institution_seat, occupied from the
-- relations in force. Boris becomes a network engineer, so no longer a student.
INSERT INTO identity.institution_seat (institution_id, role, seats)
VALUES (pg_temp.id('fak_a'), 'student', 200), (pg_temp.id('fak_a'), 'teacher', 20),
       (pg_temp.id('fak_a'), 'institution_admin', 2);
INSERT INTO identity.network_engineer_appointment (institution_id, user_id, appointed_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), pg_temp.id('iva'));
SELECT is(
  pg_temp.usage('petra', 'fak-a', pg_temp.month(0))::jsonb -> 'seats',
  '[{"role": "student", "allowed": 200, "occupied": 3},
    {"role": "teacher", "allowed": 20, "occupied": 2},
    {"role": "network_engineer", "allowed": null, "occupied": 1},
    {"role": "institution_admin", "allowed": 2, "occupied": 1}]'::jsonb,
  'usage: seats per role, allowed and occupied; no row is no allowance'
);
SELECT is(
  (pg_temp.usage('petra', 'fak-b', pg_temp.month(0))::jsonb -> 'seats' -> 0 ->> 'occupied'), '1',
  'usage: the other institution counts only its own student'
);
SELECT ok(
  (pg_temp.usage('petra', 'fak-a', pg_temp.month(0))::jsonb ->> 'databaseBytes')::bigint > 0,
  'usage: the current month carries the size of the shared database'
);

-- Requests: p_state is a ledger state; 'rejected' is a refusal as the request
-- RPCs write it (the provider kept when given, no ledger); 'rejected_reserved'
-- a reservation turned rejected (request_outcome_unknown), whose provider stays
-- and whose ledger row is released.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.req(p_faculty text, p_provider text, p_state text, p_reserved bigint, p_actual bigint,
  p_at timestamptz) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_inst uuid := pg_temp.id(p_faculty);
  v_student uuid := gen_random_uuid();
BEGIN
  INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version, conversation_id,
    idempotency_key, request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version,
    state, reason, requested_at, sent_at, finished_at)
  VALUES (v_id, v_inst, v_student, pg_temp.id('z1'), 1,
    CASE WHEN p_state <> 'rejected' THEN gen_random_uuid() END, gen_random_uuid(), repeat('a', 64), 1,
    'proofreading',
    p_provider,
    CASE WHEN p_provider IS NOT NULL THEN 'izmisljeni-model' END,
    CASE WHEN p_provider IS NOT NULL THEN 'v1' END,
    CASE WHEN p_state IN ('rejected', 'rejected_reserved') THEN 'rejected'
         WHEN p_state = 'reserved' THEN 'sent' ELSE 'settled' END,
    CASE p_state WHEN 'rejected' THEN 'budget_exceeded' WHEN 'rejected_reserved' THEN 'request_outcome_unknown' END,
    p_at,
    CASE WHEN p_state NOT IN ('rejected', 'rejected_reserved') THEN p_at END,
    CASE WHEN p_state IN ('rejected', 'rejected_reserved', 'settled', 'released') THEN p_at END);
  IF p_state = 'rejected' THEN RETURN; END IF;
    INSERT INTO assistant.cost_ledger (request_id, institution_id, student_id, assignment_id, budget_day,
      institution_cap_period_start, service_cap_period_start, reserved_micro, actual_micro, state, reserved_at,
      settled_at)
    VALUES (v_id, v_inst, v_student, pg_temp.id('z1'), p_at::date, p_at::date, p_at::date, p_reserved,
      CASE WHEN p_state = 'settled' THEN p_actual END,
      CASE WHEN p_state = 'rejected_reserved' THEN 'released' ELSE p_state END, p_at,
      CASE WHEN p_state <> 'reserved' THEN p_at END);
END
$$;
CREATE FUNCTION pg_temp.at(p_back int, p_day int) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT (pg_temp.month(p_back) + (p_day - 1) * interval '1 day' + interval '10 hours')::timestamp
         AT TIME ZONE 'Europe/Zagreb'
$$;

SELECT pg_temp.req('fak_a', 'izmisljeni-a', 'settled', 900, 700, pg_temp.at(2, 3));
SELECT pg_temp.req('fak_a', 'izmisljeni-a', 'reserved', 500, NULL, pg_temp.at(2, 4));
SELECT pg_temp.req('fak_a', 'izmisljeni-a', 'released', 400, NULL, pg_temp.at(2, 5));
SELECT pg_temp.req('fak_a', 'izmisljeni-b', 'settled', 300, 250, pg_temp.at(2, 28));
SELECT pg_temp.req('fak_a', NULL, 'rejected', NULL, NULL, pg_temp.at(2, 6));
-- Refusals that name a provider, as the RPCs write them: refused, never the
-- provider's requests or cost.
SELECT pg_temp.req('fak_a', 'izmisljeni-a', 'rejected', NULL, NULL, pg_temp.at(2, 7));
SELECT pg_temp.req('fak_a', 'izmisljeni-b', 'rejected_reserved', 600, NULL, pg_temp.at(2, 8));
-- Another month, another institution: not counted.
SELECT pg_temp.req('fak_a', 'izmisljeni-a', 'settled', 900, 800, pg_temp.at(1, 1));
SELECT pg_temp.req('fak_b', 'izmisljeni-a', 'settled', 900, 800, pg_temp.at(2, 3));
-- Today: after the cutoff of the current month, not counted yet.
SELECT pg_temp.req('fak_a', 'izmisljeni-c', 'settled', 900, 800, now());

SELECT is(
  pg_temp.usage('petra', 'fak-a', pg_temp.month(2))::jsonb - 'asOf',
  jsonb_build_object(
    'month', to_char(pg_temp.month(2), 'YYYY-MM'),
    'seats', NULL,
    'providers', '[{"provider": "izmisljeni-a", "requests": 3, "costMicro": 1200},
                   {"provider": "izmisljeni-b", "requests": 1, "costMicro": 250}]'::jsonb,
    'refusedRequests', 3,
    'databaseBytes', NULL,
    'objectBytes', NULL),
  'usage: a past month: requests and estimated cost per provider, refusals apart even with a provider, no seats and no storage'
);
-- The teacher's suggested questions for the conversation about a work
-- (assistant.interview_suggestion_request) take the same institution counters,
-- so they are requests of the month under the provider of their reservation:
-- settled at the amount, reserved at the reservation, released at nothing. A
-- row from before 20261222140000 names no provider and is not counted (every
-- such row was released: no server had a provider).
CREATE FUNCTION pg_temp.sug(p_faculty text, p_provider text, p_state text, p_reserved bigint, p_actual bigint,
  p_at timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO assistant.interview_suggestion_request (institution_id, requester_id, assignment_id, document_id,
    budget_day, institution_cap_period_start, service_cap_period_start, reserved_micro, actual_micro, state,
    requested_at, finished_at, provider_id)
  VALUES (pg_temp.id(p_faculty), gen_random_uuid(), pg_temp.id('z1'), 'izmisljeni-rad', p_at::date, p_at::date,
    p_at::date, p_reserved, p_actual, p_state, p_at, CASE WHEN p_state <> 'reserved' THEN p_at END, p_provider)
$$;
SELECT pg_temp.sug('fak_a', 'izmisljeni-a', 'settled', 90, 15, pg_temp.at(2, 9));
SELECT pg_temp.sug('fak_a', 'izmisljeni-a', 'reserved', 70, NULL, pg_temp.at(2, 10));
SELECT pg_temp.sug('fak_a', 'izmisljeni-c', 'released', 70, NULL, pg_temp.at(2, 11));
SELECT pg_temp.sug('fak_a', NULL, 'released', 70, NULL, pg_temp.at(2, 12));
-- Another month, another institution, today: not counted.
SELECT pg_temp.sug('fak_a', 'izmisljeni-b', 'settled', 90, 40, pg_temp.at(1, 2));
SELECT pg_temp.sug('fak_b', 'izmisljeni-a', 'settled', 90, 40, pg_temp.at(2, 9));
SELECT pg_temp.sug('fak_a', 'izmisljeni-d', 'settled', 90, 40, now());
SELECT is(
  pg_temp.usage('petra', 'fak-a', pg_temp.month(2))::jsonb -> 'providers',
  '[{"provider": "izmisljeni-a", "requests": 5, "costMicro": 1285},
    {"provider": "izmisljeni-b", "requests": 1, "costMicro": 250},
    {"provider": "izmisljeni-c", "requests": 1, "costMicro": 0}]'::jsonb,
  'usage: the suggested questions count under their provider with their cost, beside the student''s requests'
);
SELECT is(
  (pg_temp.usage('petra', 'fak-a', pg_temp.month(2))::jsonb ->> 'refusedRequests')::int, 3,
  'usage: a suggestion is never a refusal'
);

SELECT is(
  (pg_temp.usage('petra', 'fak-a', pg_temp.month(2))::jsonb ->> 'asOf')::timestamptz,
  pg_temp.month(1)::timestamp AT TIME ZONE 'Europe/Zagreb',
  'usage: a past month ends at its end in Zagreb'
);
SELECT is(
  (pg_temp.usage('petra', 'fak-a', pg_temp.month(0))::jsonb ->> 'asOf')::timestamptz,
  date_trunc('day', now(), 'Europe/Zagreb'),
  'usage: the current month ends at the start of today in Zagreb'
);
SELECT is(
  pg_temp.usage('petra', 'fak-a', pg_temp.month(0))::jsonb -> 'providers', '[]'::jsonb,
  'usage: a request of today is not counted before tomorrow'
);
SELECT is(
  (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(pg_temp.usage('petra', 'fak-a', pg_temp.month(0))::jsonb) k),
  ARRAY['asOf', 'databaseBytes', 'month', 'objectBytes', 'providers', 'refusedRequests', 'seats'],
  'usage: only totals of the institution, no identifier'
);

SELECT * FROM finish();
ROLLBACK;
