-- PROC-RAZGOVOR-SRV (Ductus#2064): the cost side of the suggested questions
-- for the conversation about a submitted work (20261221770000). Only the
-- teacher or mentor of the work reserves; the reservation stays inside the
-- institution's published limits and the four existing counters; only the
-- requester ends it. The table is the owner's alone and holds no text.
-- Every person, course, document and amount below is invented
-- (fixtures/institution.inc; the documents are those of 222).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

INSERT INTO ref VALUES ('operator', '00000000-0000-4000-8000-0000000326d1');

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000326e1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000326e2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 0, pg_temp.id('tomo'), repeat('c', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- One statement as the owner role; its SQLSTATE, or ok.
CREATE FUNCTION pg_temp.own(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text := 'ok';
BEGIN
  SET LOCAL ROLE ductus_identity;
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    v := SQLSTATE;
  END;
  RESET ROLE;
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.used(p_scope text, p_key text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(used_micro), 0)::bigint FROM assistant.budget_counter WHERE scope = p_scope AND scope_key = p_key
$$;
-- The four counters a request of Vesna on z1 moves, in the order of begin.
CREATE FUNCTION pg_temp.counters() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(',',
    pg_temp.used('service_cap', ''),
    pg_temp.used('institution_cap', pg_temp.id('fak_a')::text),
    pg_temp.used('student_day', pg_temp.id('fak_a') || ':' || pg_temp.id('vesna')),
    pg_temp.used('student_assignment_day', pg_temp.id('fak_a') || ':' || pg_temp.id('vesna') || ':' || pg_temp.id('z1')))
$$;
CREATE FUNCTION pg_temp.rows() RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM assistant.interview_suggestion_request
$$;
-- The provider of the server's configuration (20261222140000); NULL is none.
CREATE FUNCTION pg_temp.begin_as(p_actor text, p_document text, p_provider text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(request_id::text, reason) FROM assistant.begin_interview_suggestion(%L, %L) $q$,
    p_document, p_provider))
$$;
CREATE FUNCTION pg_temp.begin(p_actor text, p_document text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.begin_as(p_actor, p_document, 'provider-test-a')
$$;
CREATE FUNCTION pg_temp.finish(p_actor text, p_request text, p_sent boolean, p_actual bigint) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT assistant.finish_interview_suggestion(%L::uuid, %L::boolean, %L::bigint) $q$,
    p_request, p_sent, p_actual))
$$;

-- 1. Catalogue: the table, its RLS, the trail of grants.
SELECT table_owner_is('assistant', 'interview_suggestion_request', 'ductus_identity',
  'the request table is owned by the owner role');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'assistant.interview_suggestion_request'::regclass),
  'interview_suggestion_request: ENABLE and FORCE ROW LEVEL SECURITY');
SELECT bag_eq(
  $$ SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
      WHERE schemaname = 'assistant' AND tablename = 'interview_suggestion_request' $$,
  ARRAY['interview_suggestion_request_owner ALL to ductus_identity'],
  'only the owner''s policy: no role reaches the table but through the functions');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'public']) r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'assistant.interview_suggestion_request', p) $$,
  'the web role, the worker and PUBLIC hold no privilege on the table');
SELECT is_empty(
  $$ SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'assistant' AND table_name = 'interview_suggestion_request'
        AND column_name ~* '(text|question|answer|response|paragraph|paste|import|event|grade|score|suspicion|outcome)' $$,
  'no column holds a text, a question, an answer, anything of the writing process or a judgement');
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND p.proowner = 'ductus_identity'::regrole
    AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': definer RPC with an empty path, only for the application')
  FROM (VALUES ('assistant.begin_interview_suggestion(text,text)'),
               ('assistant.finish_interview_suggestion(uuid,boolean,bigint)')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);
SELECT ok(NOT p.prosecdef AND 'search_path=""' = ANY(p.proconfig)
    AND NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
    AND NOT has_function_privilege('ductus_worker', p.oid, 'EXECUTE'),
  f.signature || ': private to the owner')
  FROM (VALUES ('assistant.interview_suggestions_today(uuid,uuid)'),
               ('assistant.guard_interview_suggestion_request()')) f(signature)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(f.signature);

-- 2. The relation: only the teacher of the work. The student who owns it, a
-- student of the course, another course's teacher, another institution, an
-- unknown work and no session are refused, before the configuration is read.
SELECT is(left(pg_temp.begin(c.actor, c.document), 5), c.result,
  format('%s on %s: %s', c.actor, c.document, c.result))
FROM (VALUES
  ('ana', 'doc-a', 'ZD403'), ('dora', 'doc-a', 'ZD403'), ('marko', 'doc-a', 'ZD403'),
  ('iva', 'doc-a', 'ZD403'), ('boris', 'doc-a', 'ZD403'), ('nina', 'doc-a', 'ZD403'),
  ('petra', 'doc-a', 'ZD403'), ('tomo', 'doc-a', 'ZD403'), ('vesna', 'doc-b', 'ZD403'),
  ('vesna', 'nema-ga', 'ZD403'), ('anon', 'doc-a', 'ZD401'), ('vesna', '', 'ZD422')
) AS c (actor, document, result);
-- NF-O-POTROSNJA-SRV: a provider outside the pattern is invalid input; a
-- missing one never hides the relation.
SELECT is(left(pg_temp.begin_as('vesna', 'doc-a', p.provider), 5), 'ZD422',
  format('provider %L: ZD422', p.provider))
FROM (VALUES ('Provider-A'), (''), ('-a'), (repeat('a', 65))) AS p (provider);
SELECT is(left(pg_temp.begin_as('ana', 'doc-a', NULL), 5), 'ZD403', 'no provider: the relation is still decided first');

-- 3. Without a published configuration the teacher's request is ai_disabled,
-- and a refusal writes no row and moves no counter.
SELECT is(pg_temp.begin('vesna', 'doc-a'), 'ai_disabled', 'no configuration: ai_disabled');
SELECT is(pg_temp.rows(), 0::bigint, 'a refusal writes no row');
SELECT is(pg_temp.counters(), '0,0,0,0', 'a refusal moves no counter');

-- The configuration as the operator and the administrator publish it; the
-- trail rows belong to 171, so its check is off here.
ALTER TABLE assistant.cost_config_version DISABLE TRIGGER cost_config_version_has_event;
SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.cost_config_version (institution_id, version_no, cap_micro, cap_period, published_by) VALUES
  (NULL, 1, 1000, 'month', pg_temp.id('operator'));
INSERT INTO assistant.cost_config_version (institution_id, version_no, cap_micro, cap_period, student_day_micro,
  student_assignment_day_micro, reserve_micro, published_by) VALUES
  (pg_temp.id('fak_a'), 1, 100, 'day', 20, 10, 7, pg_temp.id('iva'));
RESET ROLE;

-- NF-O-POTROSNJA-SRV: with the configuration but without a provider (P6),
-- ai_disabled, no row and no counter.
SELECT is(pg_temp.begin_as('vesna', 'doc-a', NULL), 'ai_disabled', 'no provider: ai_disabled');
SELECT is(pg_temp.rows(), 0::bigint, 'no provider writes no row');
SELECT is(pg_temp.counters(), '0,0,0,0', 'no provider moves no counter');

-- 4. A reservation of reserve_micro in each of the four counters.
INSERT INTO ref SELECT 'r1', pg_temp.begin('vesna', 'doc-a');
SELECT matches((SELECT val FROM ref WHERE name = 'r1'), '^[0-9a-f-]{36}$', 'Vesna reserves a request');
SELECT is(pg_temp.counters(), '7,7,7,7', 'the reservation moves the four counters by reserve_micro');
SELECT is((SELECT state || ' ' || reserved_micro || ' ' || requester_id::text || ' ' || document_id
             FROM assistant.interview_suggestion_request WHERE id = pg_temp.id('r1')),
  'reserved 7 ' || pg_temp.id('vesna') || ' doc-a', 'the row holds the requester, the work and the reservation');
SELECT is((SELECT provider_id FROM assistant.interview_suggestion_request WHERE id = pg_temp.id('r1')),
  'provider-test-a', 'and the provider it goes to (NF-O-POTROSNJA-SRV)');
-- A second one would take the account's assignment day to 14 > 10.
SELECT is(pg_temp.begin('vesna', 'doc-a'), 'budget_exceeded', 'over the account''s assignment day: budget_exceeded');
SELECT is(pg_temp.counters(), '7,7,7,7', 'a refused reservation rolls every counter back');
SELECT is(pg_temp.rows(), 1::bigint, 'and writes no row');

-- 5. Only the requester ends it; the end is final.
SELECT is(left(pg_temp.finish(c.actor, pg_temp.id('r1')::text, true, 3), 5), 'ZD403',
  format('%s may not end Vesna''s request', c.actor))
FROM (VALUES ('ana'), ('marko'), ('iva'), ('tomo')) AS c (actor);
SELECT is(left(pg_temp.finish('anon', pg_temp.id('r1')::text, true, 3), 5), 'ZD401', 'no session: ZD401');
SELECT is(left(pg_temp.finish('vesna', pg_temp.id('r1')::text, false, 3), 5), 'ZD422',
  'not sent with an amount is invalid');
SELECT is(left(pg_temp.finish('vesna', pg_temp.id('r1')::text, true, -1), 5), 'ZD422', 'a negative amount is invalid');
SELECT is(pg_temp.finish('vesna', pg_temp.id('r1')::text, true, 3), 'settled', 'Vesna settles at the amount spent');
SELECT is(pg_temp.counters(), '3,3,3,3', 'the counters hold the amount spent');
SELECT is(pg_temp.finish('vesna', pg_temp.id('r1')::text, false, NULL), 'settled', 'a settled request stays settled');
SELECT is(pg_temp.counters(), '3,3,3,3', 'and nothing moves again');

-- Not sent: released, nothing spent.
INSERT INTO ref SELECT 'r2', pg_temp.begin('vesna', 'doc-a');
SELECT is(pg_temp.counters(), '10,10,10,10', 'a new reservation fits exactly');
SELECT is(pg_temp.own(format($$ UPDATE assistant.interview_suggestion_request
    SET state = 'released', finished_at = greatest(now(), requested_at), provider_id = 'provider-test-b' WHERE id = %L $$,
  pg_temp.id('r2'))), 'ZD409', 'the end never changes the provider of the reservation');
SELECT is(pg_temp.finish('vesna', pg_temp.id('r2')::text, false, NULL), 'released', 'not sent: released');
SELECT is(pg_temp.counters(), '3,3,3,3', 'the release gives the reservation back');

-- Sent without a reported amount: the whole reservation.
INSERT INTO ref SELECT 'r3', pg_temp.begin('vesna', 'doc-a');
SELECT is(pg_temp.finish('vesna', pg_temp.id('r3')::text, true, NULL), 'settled', 'outcome unknown: settled');
SELECT is((SELECT actual_micro FROM assistant.interview_suggestion_request WHERE id = pg_temp.id('r3')), 7::bigint,
  'at the reservation');
SELECT is(pg_temp.counters(), '10,10,10,10', 'the counters keep the reservation');

-- 6. The daily number of requests per account and assignment, when set.
SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.cost_config_version (institution_id, version_no, cap_micro, cap_period, student_day_micro,
  student_assignment_day_micro, reserve_micro, student_assignment_day_requests, published_by) VALUES
  (pg_temp.id('fak_a'), 2, 1000, 'day', 1000, 1000, 7, 3, pg_temp.id('iva'));
RESET ROLE;
SELECT is(pg_temp.begin('vesna', 'doc-a'), 'budget_exceeded', 'three requests today: the fourth is budget_exceeded');
SELECT is(pg_temp.counters(), '10,10,10,10', 'without moving a counter');

-- 7. The table: no direct access for the web role, and no rewrite of a row.
SELECT is(left(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM assistant.interview_suggestion_request $$), 5),
  '42501', 'the web role cannot read the table');
SELECT is(left(pg_temp.ask('vesna',
  $$ SELECT assistant.interview_suggestions_today({vesna}::uuid, {z1}::uuid)::text $$), 5),
  '42501', 'the web role cannot run the private counter');
SELECT is(pg_temp.own(format($$ UPDATE assistant.interview_suggestion_request SET actual_micro = 0 WHERE id = %L $$,
  pg_temp.id('r1'))), 'ZD409', 'a settled row is never changed');
SELECT is(pg_temp.own(format($$ DELETE FROM assistant.interview_suggestion_request WHERE id = %L $$,
  pg_temp.id('r2'))), 'ZD409', 'no row is deleted');
SELECT is(pg_temp.own($$ TRUNCATE assistant.interview_suggestion_request $$), 'ZD409', 'the table is never truncated');

ALTER TABLE assistant.cost_config_version ENABLE TRIGGER cost_config_version_has_event;
SELECT * FROM finish();
ROLLBACK;
