-- FUN-ASISTENT-POVRATNA-BAZA (Daniel 29. 11. 2026., FUN2-P4 to P7): feedback
-- of the assistant on a practice assignment (20261221150000). The switch is
-- per assignment, off by default, held to practice assignments by a CHECK,
-- and only a teacher of the course sets and reads it; every change leaves an
-- append-only audit row in the same call. A request for the purpose goes
-- through assistant.begin_request and is recorded in assistant.request like
-- every other request, refused or reserved. Access matrix of the new RPCs and
-- the trail; all people are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Practice assignments of this file: P1 in K1 (partially allowed, proofreading
-- listed), P2 in K1 prohibited, P3 in K1 "summary only", P4 in K3 of fak-b.
INSERT INTO ref VALUES
  ('p1', '00000000-0000-4000-8000-000000303b01'), ('p2', '00000000-0000-4000-8000-000000303b02'),
  ('p3', '00000000-0000-4000-8000-000000303b03'), ('p4', '00000000-0000-4000-8000-000000303b04');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice, ai_summary_only)
SELECT pg_temp.id(a.name), c.id, c.institution_id, 1, pg_temp.id(a.teacher), true, a.summary_only
FROM (VALUES ('p1', 'k1', 'vesna', false), ('p2', 'k1', 'vesna', false), ('p3', 'k1', 'vesna', true),
             ('p4', 'k3', 'petra', false)) AS a (name, course, teacher, summary_only)
JOIN institution.course c ON c.id = pg_temp.id(a.course);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
SELECT pg_temp.id(v.name), 1, upper(v.name), 'Upute za izmišljenu vježbu.', 'essay', now(),
       now() + interval '30 days', v.ai_policy, v.ai_purposes::text[], 'basic', true, pg_temp.id(v.teacher)
FROM (VALUES ('p1', 'partially_allowed', '{proofreading}', 'vesna'), ('p2', 'prohibited', '{}', 'vesna'),
             ('p3', 'partially_allowed', '{}', 'vesna'), ('p4', 'encouraged', '{translation}', 'petra')
) AS v (name, ai_policy, ai_purposes, teacher);

CREATE FUNCTION pg_temp.key(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-000000303' || lpad(p_n::text, 3, '0'))::uuid
$$;
-- Ana's request: "state|reason".
CREATE FUNCTION pg_temp.begin(p_n integer, p_assignment text, p_purpose text DEFAULT 'practice_feedback',
                              p_catalog integer DEFAULT 1) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    $q$ SELECT state || '|' || coalesce(reason, '-') FROM assistant.begin_request(%L, %L, NULL, %s, %L,
        'Izmišljeni odlomak vježbe.', 'provider-test-a', 'model-test-1', 'test-1') $q$,
    pg_temp.key(p_n), pg_temp.id(p_assignment), p_catalog, p_purpose))
$$;
CREATE FUNCTION pg_temp.switch(p_actor text, p_assignment text, p_enabled text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT enabled::text FROM app.assignment_practice_feedback_switch(%s, %s) $q$,
                                     p_assignment, p_enabled))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT is_practice || '/' || enabled FROM app.assignment_practice_feedback_read(%s) $q$, p_assignment))
$$;
CREATE FUNCTION pg_temp.available(p_actor text DEFAULT 'ana', p_assignment text DEFAULT '{p1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT outcome || '/' || coalesce(available::text, '-') FROM app.my_practice_feedback_available(%s) $q$, p_assignment))
$$;
CREATE FUNCTION pg_temp.requests() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(state || '|' || coalesce(reason, '-') || '|' || purpose_catalog_version, ','
                             ORDER BY requested_at, idempotency_key), 'none')
    FROM assistant.request WHERE purpose_key = 'practice_feedback'
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT a.attnotnull::text || ' ' || pg_get_expr(d.adbin, d.adrelid)
     FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'institution.assignment'::regclass AND a.attname = 'practice_feedback_enabled'),
  'true false', 'the switch is NOT NULL and off by default');
SELECT is((SELECT count(*) FROM institution.assignment WHERE practice_feedback_enabled), 0::bigint,
  'no assignment has it on');
SELECT is((SELECT convalidated FROM pg_constraint
            WHERE conrelid = 'institution.assignment'::regclass AND conname = 'assignment_practice_feedback_check'),
  true, 'the practice CHECK is validated');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.assignment_practice_feedback_switch(uuid,boolean)',
       'app.assignment_practice_feedback_read(uuid)', 'app.my_practice_feedback_available(uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs of the switch');
SELECT ok(has_function_privilege('ductus_app', 'app.assignment_practice_feedback_switch(uuid,boolean)', 'EXECUTE')
    AND has_function_privilege('ductus_app', 'app.assignment_practice_feedback_read(uuid)', 'EXECUTE')
    AND has_function_privilege('ductus_app', 'app.my_practice_feedback_available(uuid)', 'EXECUTE'),
  'the web role executes the three RPCs');
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.practice_feedback_teacher_assignment(uuid)', 'EXECUTE') $$,
  'the helper belongs to no role but the owner');
SELECT ok(p.prosecdef AND 'search_path=""' = ANY (p.proconfig) AND p.proowner = 'ductus_identity'::regrole,
  p.oid::regprocedure::text || ': definer with an empty path, owned by ductus_identity')
FROM pg_proc p
WHERE p.oid IN ('app.assignment_practice_feedback_switch(uuid,boolean)'::regprocedure,
                'app.assignment_practice_feedback_read(uuid)'::regprocedure,
                'app.my_practice_feedback_available(uuid)'::regprocedure,
                'app.practice_feedback_teacher_assignment(uuid)'::regprocedure);
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
               WHERE p.schemaname = 'audit' AND p.tablename = c.relname
                 AND p.roles = ARRAY['ductus_identity'::name] AND p.cmd = 'ALL') = ARRAY['assistant_practice_feedback_event_owner']
    AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'audit' AND p.tablename = c.relname) = 1,
  'the trail has forced RLS and only the identity owner''s policy')
FROM pg_class c WHERE c.oid = 'audit.assistant_practice_feedback_event'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p.privilege
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p (privilege)
     WHERE has_table_privilege(r.rolname, 'audit.assistant_practice_feedback_event', p.privilege) $$,
  'no role but the owner has any privilege on the trail');
SELECT ok(NOT has_column_privilege('ductus_app', 'institution.assignment', 'practice_feedback_enabled', 'INSERT,UPDATE')
    AND NOT has_table_privilege('ductus_app', 'institution.assignment', 'INSERT,UPDATE,DELETE'),
  'the web role does not write the switch directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE')
    AND NOT has_schema_privilege('ductus_identity', 'assistant', 'CREATE'),
  'after the migration ductus_identity keeps no CREATE it was lent');

-- 2. Off by default; Vesna, teacher of K1, reads it.
SELECT is(pg_temp.read('vesna', '{p1}'), 'true/false', 'P1 is a practice assignment with the switch off');
SELECT is(pg_temp.read('vesna', '{z1}'), 'false/false', 'Z1 is not a practice assignment, off');

-- 3. Negative controls: nobody but the course's teacher sets or reads it.
SELECT matches(pg_temp.switch(a.name, '{p1}', 'true'), '^ZD403', a.name || ' does not set the switch of P1')
FROM (VALUES ('ana'), ('dora'), ('boris'), ('marko'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read(a.name, '{p1}'), '^ZD403', a.name || ' does not read the switch of P1')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra')) AS a (name);
SELECT matches(pg_temp.switch('vesna', '{p4}', 'true'), '^ZD403', 'Vesna does not set P4 of another institution');
SELECT matches(pg_temp.read('vesna', '{p4}'), '^ZD403', 'nor read it');
SELECT matches(pg_temp.switch('vesna', '{z2}', 'false'), '^ZD403', 'Vesna does not set Z2 of K2');
SELECT matches(pg_temp.switch('vesna', '{nobody}', 'true'), '^ZD403', 'an unknown assignment: ZD403');
SELECT matches(pg_temp.switch('vesna', 'NULL', 'true'), '^ZD403', 'no assignment: ZD403');
SELECT matches(pg_temp.switch('vesna', '{p1}', 'NULL'), '^ZD422', 'no state: ZD422');
SELECT matches(pg_temp.switch('vesna', '{z1}', 'true'), '^ZD422', 'P5: Z1 is not a practice assignment, ZD422');
SELECT matches(pg_temp.switch('vesna', '{z1}', 'false'), '^ZD422', 'and not even off is written on it');
SELECT matches(pg_temp.switch(t.name, '{p1}', 'true'), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.available(t.name), '^ZD401', 'session ' || t.name || ' reads no availability')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is((SELECT count(*) FROM institution.assignment WHERE practice_feedback_enabled), 0::bigint,
  'no refused call switched anything on');
SELECT is((SELECT count(*) FROM audit.assistant_practice_feedback_event), 0::bigint, 'and no audit row');

-- 4. Direct writes: the web role has no grant, and even the owner cannot put
-- the switch on an assignment that is not a practice one.
SELECT matches(pg_temp.ask('vesna', format($$ UPDATE institution.assignment SET practice_feedback_enabled = true
    WHERE id = %L RETURNING 'written' $$, pg_temp.id('p1'))), '^42501', 'the web role writes no switch directly');
SELECT throws_ok($$ UPDATE institution.assignment SET practice_feedback_enabled = true WHERE id = pg_temp.id('z1') $$,
  '23514', NULL, 'the CHECK refuses the switch on an assignment that is not a practice one');

-- 5. Who reads the availability of P1: its students only.
SELECT is(pg_temp.available(a.name), 'not_found/-', a.name || ' reads no availability of P1')
FROM (VALUES ('vesna'), ('marko'), ('boris'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.available('ana', '{nobody}'), 'not_found/-', 'an unknown assignment: not_found');
SELECT is(pg_temp.available('ana', 'NULL'), 'not_found/-', 'no assignment: not_found');
SELECT is(pg_temp.available('ana', '{p4}'), 'not_found/-', 'Ana reads no availability of P4 in fak-b');
SELECT is(pg_temp.available('tomo', '{p4}'), 'found/false', 'Tomo, a student of P4, reads it off');

-- 6. P7: the cost configuration is published, so a refusal below is the policy's.
SELECT is(pg_temp.ask('iva', $$ SELECT outcome || ':' || version_no FROM assistant.publish_cost_config(0, 30, 30, 7) $$),
  'published:1', 'the administrator publishes the student limits and the reservation');
SELECT is(assistant.publish_cost_cap(pg_temp.id('fak_a'), 1, 100, 'day', 'Zahtjev 1/2026'), 2,
  'the operator publishes the cap of the institution');
SELECT is(assistant.publish_cost_cap(NULL, (SELECT coalesce(max(version_no), 0) FROM assistant.cost_config_version WHERE institution_id IS NULL),
  1000000, 'month', 'Zahtjev 2/2026') > 0, true, 'the operator publishes the cap of the service');

SELECT is(pg_temp.available(), 'found/false', 'P4: off by default, Ana reads it not available');
SELECT is(pg_temp.begin(1, 'p1'), 'rejected|purpose_not_allowed', 'off: the request is refused');
SELECT is(pg_temp.requests(), 'rejected|purpose_not_allowed|1', 'P7: and recorded in assistant.request');
SELECT is(pg_temp.begin(2, 'z1'), 'rejected|purpose_not_allowed', 'P5: on Z1, not a practice one, refused');

SELECT is(pg_temp.switch('vesna', '{p1}', 'true'), 'true', 'Vesna switches feedback on for P1');
SELECT is(pg_temp.read('vesna', '{p1}'), 'true/true', 'and reads it on');
SELECT is(pg_temp.available(), 'found/true', 'Ana reads it available');
SELECT is(pg_temp.available('dora'), 'found/true', 'Dora, also a student of P1, reads the same');
SELECT is(pg_temp.begin(3, 'p1'), 'reserved|-', 'on: the request is reserved');
SELECT is(pg_temp.begin(3, 'p1'), 'reserved|-', 'the same key replays it');
SELECT is(pg_temp.begin(4, 'p1', 'practice_feedback', 2), 'rejected|purpose_not_allowed',
  'a request that names another catalogue than the assignment''s is refused');
SELECT is(pg_temp.requests(),
  'rejected|purpose_not_allowed|1,rejected|purpose_not_allowed|1,reserved|-|1,rejected|purpose_not_allowed|2',
  'P7: every request for the purpose is recorded, refused or reserved, once per key');
SELECT is((SELECT count(*) FROM assistant.cost_ledger l JOIN assistant.request q ON q.id = l.request_id
            WHERE q.purpose_key = 'practice_feedback'), 1::bigint, 'the reserved one has its ledger row as every request');

-- Every other purpose passes exactly as before.
SELECT is(pg_temp.begin(5, 'p1', 'proofreading'), 'reserved|-', 'proofreading, listed on P1, still passes');
SELECT is(pg_temp.begin(6, 'p1', 'formatting'), 'rejected|purpose_not_allowed', 'formatting, not listed, is still refused');
SELECT is(pg_temp.begin(7, 'z1', 'proofreading'), 'reserved|-', 'and a regular assignment is unchanged');

-- The other rules of the assignment still hold over the switch.
SELECT is(pg_temp.switch('vesna', '{p2}', 'true'), 'true', 'Vesna switches it on for P2');
SELECT is(pg_temp.available('ana', '{p2}'), 'found/false', 'P2 is prohibited: not available');
SELECT is(pg_temp.switch('vesna', '{p3}', 'true'), 'true', 'Vesna switches it on for P3');
SELECT is(pg_temp.available('ana', '{p3}'), 'found/false', 'P3 is summary only: not available');
SELECT is(pg_temp.ask('vesna', format($$ SELECT enabled::text FROM app.course_assistant_switch(%L, false) $$, pg_temp.id('k1'))),
  'false', 'Vesna switches the assistant of K1 off');
SELECT is(pg_temp.available(), 'found/false', 'P1: not available in a course switched off');
SELECT is(pg_temp.ask('vesna', format($$ SELECT enabled::text FROM app.course_assistant_switch(%L, true) $$, pg_temp.id('k1'))),
  'true', 'and on again');

-- Off again: refused from the next request.
SELECT is(pg_temp.switch('vesna', '{p1}', 'false'), 'false', 'Vesna switches feedback off for P1');
SELECT is(pg_temp.switch('vesna', '{p1}', 'false'), 'false', 'switching off again answers the same');
SELECT is(pg_temp.available(), 'found/false', 'Ana reads it not available again');
SELECT is(pg_temp.begin(8, 'p1'), 'rejected|purpose_not_allowed', 'off: the next request is refused and recorded');
SELECT is((SELECT count(*) FROM assistant.request WHERE purpose_key = 'practice_feedback'), 5::bigint,
  'five requests for the purpose are recorded');
SELECT is((SELECT string_agg(e.assignment_id::text || ':' || e.enabled || ':' || (e.actor_id = pg_temp.id('vesna'))::text, ','
                             ORDER BY e.assignment_id, e.enabled DESC)
             FROM audit.assistant_practice_feedback_event e),
  format('%s:true:true,%s:false:true,%s:true:true,%s:true:true', pg_temp.id('p1'), pg_temp.id('p1'), pg_temp.id('p2'), pg_temp.id('p3')),
  'every change has one audit row, by Vesna; repeating the state in force writes none');
SELECT is((SELECT institution_id FROM audit.assistant_practice_feedback_event LIMIT 1), pg_temp.id('fak_a'),
  'the trail carries the institution of the assignment');

-- 7. The trail is append-only.
SELECT throws_ok($$ UPDATE audit.assistant_practice_feedback_event SET enabled = NOT enabled $$, NULL, NULL, 'the trail refuses an update');
SELECT throws_ok($$ DELETE FROM audit.assistant_practice_feedback_event $$, NULL, NULL, 'the trail refuses a delete');
SELECT throws_ok($$ TRUNCATE audit.assistant_practice_feedback_event $$, NULL, NULL, 'the trail refuses a truncate');

SELECT * FROM finish();
ROLLBACK;
