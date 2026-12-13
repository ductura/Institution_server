-- NF-O-PRIJAVE-SRV (Ductus#2071; orchestrator 6. 12. 2026.): the operator's
-- inbox of problem reports across every institution
-- (20261223500000_operator_problem_report_inbox.sql). Only the platform
-- operator (a row in identity.platform_operator in force; Lea below) lists the
-- inbox and changes the state and the assignment of a report in it: the
-- technical reports of every institution and the reports an institution
-- escalated. A confirmed administrator escalates a report of her own
-- institution that reaches her as administrator; the reporter reads her own
-- reports with the operator's state, never the assignment. Every escalation
-- and change is an append-only trail row; every change by the operator also
-- one row of audit.operator_action_log. The routing of the institutions'
-- inboxes is in 232-problem-report-routing.sql. All people and texts are
-- invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: tables, owner, forced RLS, the owner's policy alone, no right
-- for any other role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.oid::regclass || ' has forced RLS and the identity owner')
  FROM pg_class c
 WHERE c.oid IN ('identity.operator_problem_report'::regclass, 'audit.operator_problem_report_event'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                             ORDER BY tablename)
             FROM pg_policies
            WHERE (schemaname, tablename) IN (('identity', 'operator_problem_report'),
                                              ('audit', 'operator_problem_report_event'))),
  'operator_problem_report operator_problem_report_owner ALL ductus_identity | '
  || 'operator_problem_report_event operator_problem_report_event_owner ALL ductus_identity',
  'the owner''s policy is the only one on each table');
SELECT is_empty($$ SELECT r.rolname || ' ' || t.tbl || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['identity.operator_problem_report', 'audit.operator_problem_report_event']) t (tbl)
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, t.tbl, p.priv) $$,
  'no role but the owner holds a right on either table');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.operator_problem_report $$),
  '42501: permission denied for table operator_problem_report', 'the web role cannot read the cases');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO identity.operator_problem_report (report_id, institution_id)
                                 VALUES (gen_random_uuid(), {fak_a}) RETURNING 'x' $$),
  '42501: permission denied for table operator_problem_report', 'nor write one');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.operator_problem_report_event $$),
  '42501: permission denied for schema audit', 'the web role cannot read the trail');
SELECT is(pg_temp.ask('iva', $$ INSERT INTO audit.operator_problem_report_event
                                   (report_id, institution_id, kind, actor_id, actor_role)
                                 VALUES (gen_random_uuid(), {fak_a}, 'escalated', {iva}, 'institution_admin') RETURNING 'x' $$),
  '42501: permission denied for schema audit', 'nor write to it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE'),
  'after the migration the owner keeps no CREATE on app, identity or audit');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_problem_reports(integer)', 'app.operator_problem_report_update(text,text,uuid)',
        'app.escalate_problem_report(text)', 'app.my_problem_reports(integer)',
        'identity.operator_problem_report_guard()']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_problem_reports(integer)', 'ductus_app app.operator_problem_report_update(text,text,uuid)',
        'ductus_app app.escalate_problem_report(text)', 'ductus_app app.my_problem_reports(integer)',
        'ductus_identity app.operator_problem_reports(integer)',
        'ductus_identity app.operator_problem_report_update(text,text,uuid)',
        'ductus_identity app.escalate_problem_report(text)', 'ductus_identity app.my_problem_reports(integer)',
        'ductus_identity identity.operator_problem_report_guard()'],
  'the web role executes the four RPCs only; the guard is the owner''s alone');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace
        AND p.proname IN ('operator_problem_reports', 'operator_problem_report_update', 'escalate_problem_report',
                          'my_problem_reports')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the four RPCs are SECURITY DEFINER of the identity role with an empty search_path');
SELECT is((SELECT count(*) FROM pg_proc p
            WHERE p.pronamespace = 'app'::regnamespace
              AND p.proname IN ('operator_problem_reports', 'operator_problem_report_update', 'escalate_problem_report',
                                'my_problem_reports')), 4::bigint, 'and there are exactly four of them');
SELECT ok(NOT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""'],
  'the guard is SECURITY INVOKER of the identity role with an empty search_path')
  FROM pg_proc p WHERE p.oid = 'identity.operator_problem_report_guard()'::regprocedure;
-- No column ranks or scores a report (PRODUCT §5).
SELECT is_empty(
  $$ SELECT table_schema || '.' || table_name || '.' || column_name FROM information_schema.columns
      WHERE (table_schema, table_name) IN (('identity', 'operator_problem_report'),
                                           ('audit', 'operator_problem_report_event'))
        AND column_name ~ '(score|risk|percent|suspic|rank)' $$,
  'no column of either table names a score, a risk, a share, a suspicion or a ranking');
SELECT ok(pg_get_function_result(f.fn::regprocedure) !~* '(score|risk|percent|suspic|rank)',
  f.fn || ' returns no score, risk, share, suspicion or ranking')
  FROM unnest(ARRAY['app.operator_problem_reports(integer)', 'app.operator_problem_report_update(text,text,uuid)',
                    'app.escalate_problem_report(text)', 'app.my_problem_reports(integer)']) f (fn);
-- What the operator reads is the closed technical context: never the
-- description, the reporter or her role (PRODUCT §3).
SELECT ok(pg_get_function_result('app.operator_problem_reports(integer)'::regprocedure)
            !~* '(description|user_id|reporter|actor)',
  'the inbox has no column for the description or the reporter');
SELECT ok(pg_get_function_result('app.my_problem_reports(integer)'::regprocedure) !~* '(assignee|actor|operator_id)',
  'the reporter''s list has no column for the assignment or who changed a state');

-- 2. Lea (administrator of fak-b) is the platform operator, made by the
-- superuser of this test as the owner of the platform would.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));

-- Reports, each in its own statement (its own time of sending). Ana: technical,
-- account and one about K1; Dora: account and a course report naming no
-- course; Tomo (fak-b): technical and account.
CREATE FUNCTION pg_temp.report(p_actor text, p_category text, p_text text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT identity.submit_problem_report(%L, %L, NULL, ''1.0.0'', ''other'', NULL, NULL)', p_category, p_text))
$$;
INSERT INTO ref VALUES ('t1', pg_temp.report('ana', 'technical', 'Izmišljeni opis: ne sprema se.'));
INSERT INTO ref VALUES ('a1', pg_temp.report('ana', 'account', 'Izmišljeni opis: ne vidim ulogu.'));
INSERT INTO ref VALUES ('c1', pg_temp.ask('ana',
  $$ SELECT identity.submit_course_problem_report({k1}, 'Izmišljeni opis: rok zadatka.', NULL, '1.0.0', 'other', NULL, NULL) $$));
INSERT INTO ref VALUES ('a2', pg_temp.report('dora', 'account', 'Izmišljeni opis: prijava ne radi.'));
INSERT INTO ref VALUES ('c0', pg_temp.report('dora', 'course', 'Izmišljeni opis: koji kolegij?'));
INSERT INTO ref VALUES ('tb', pg_temp.report('tomo', 'technical', 'Izmišljeni opis druge ustanove.'));
INSERT INTO ref VALUES ('ab', pg_temp.report('tomo', 'account', 'Izmišljeni opis računa druge ustanove.'));
SELECT ok((SELECT bool_and(val ~ '^PR-[0-9A-F]{10}$') FROM ref WHERE name IN ('t1', 'a1', 'c1', 'a2', 'c0', 'tb', 'ab')),
  'all seven reports are accepted');

CREATE FUNCTION pg_temp.trail(p_kind text DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.operator_problem_report_event WHERE p_kind IS NULL OR kind = p_kind $$;
CREATE FUNCTION pg_temp.log() RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT count(*) FROM audit.operator_action_log $$;
CREATE FUNCTION pg_temp.inbox() RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('lea', $q$ SELECT string_agg(r.name || ':' || o.state || ':' || coalesce(n.name, '-'), ','
                                                  ORDER BY o.ord)
                                  FROM app.operator_problem_reports(10) WITH ORDINALITY o (reference, institution_id,
                                         category, escalated_at, route, app_version, browser_family, browser_major,
                                         sync_state, api_version, created_at, state, assignee_id, state_changed_at, ord)
                                  JOIN ref r ON r.val = o.reference
                                  LEFT JOIN ref n ON n.val = o.assignee_id::text AND n.name IN (SELECT name FROM person) $q$)
$$;

-- 3. Who may call the operator RPCs: the operator only; without a session nobody.
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD403: forbidden',
  format('%s: %s -> forbidden', a.actor, q.call))
FROM (VALUES ('vesna'), ('iva'), ('boris'), ('petra'), ('tomo'), ('ana')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_problem_reports(10)'),
  ('app.operator_problem_report_update({t1}, ''in_progress'', NULL)')
) AS q (call);
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD401: not authenticated',
  format('%s: %s without a session', a.actor, q.call))
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor)
CROSS JOIN (VALUES
  ('app.operator_problem_reports(10)'), ('app.operator_problem_report_update({t1}, ''in_progress'', NULL)'),
  ('app.escalate_problem_report({a1})'), ('app.my_problem_reports(10)')
) AS q (call);
-- A revoked operator is no operator.
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_problem_reports(10)'),
  'ZD403: forbidden', 'a revoked operator reads no inbox');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_problem_report_update({t1}, 'in_progress', NULL) $$),
  'ZD403: forbidden', 'nor changes a report');
UPDATE identity.platform_operator SET revoked_at = NULL WHERE user_id = pg_temp.id('lea');
SELECT is(pg_temp.trail(), 0::bigint, 'the refused calls left no trail row');
SELECT is(pg_temp.log(), 0::bigint, 'nor a row of the operator''s log');
SELECT is((SELECT count(*) FROM identity.operator_problem_report), 0::bigint, 'nor a case');

-- 4. The inbox: the technical reports of both institutions, newest first,
-- open and unassigned without a case row; no account or course report.
SELECT is(pg_temp.inbox(), 'tb:open:-,t1:open:-', 'the technical reports of fak-b and fak-a, newest first');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(o.category || ':' || (o.institution_id = {fak_a}::uuid)::text || ':'
                                                  || (o.escalated_at IS NULL)::text || ':' || (o.state_changed_at IS NULL)::text
                                                  || ':' || o.app_version || ':' || o.browser_family, ',' ORDER BY r.name)
                                  FROM app.operator_problem_reports(10) o JOIN ref r ON r.val = o.reference $$),
  'technical:true:true:true:1.0.0:other,technical:false:true:true:1.0.0:other',
  'each with its institution and its closed context, never escalated or changed yet');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_problem_reports(%s)', c.lim)), c.result,
  format('inbox with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('-1', 'ZD422: invalid input'), ('1', '1'), ('1001', '2')) AS c (lim, result);

-- 5. Escalation: a confirmed administrator, her own institution's report that
-- reaches her as administrator, once.
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.escalate_problem_report({a1})'), 'ZD403: forbidden',
  format('%s, no administrator, escalates nothing', a.actor))
FROM (VALUES ('vesna'), ('marko'), ('ana'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (actor);
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.escalate_problem_report(%s)', c.ref)), c.result, c.why)
FROM (VALUES
  ('NULL', 'ZD422: invalid input', 'a null reference: invalid input'),
  ($$'pr-1'$$, 'ZD422: invalid input', 'a malformed reference: invalid input'),
  ($$'PR-00000000ab'$$, 'ZD422: invalid input', 'a reference in lower case: invalid input'),
  ($$'PR-0000000000'$$, 'ZD404: not found', 'an unknown reference: not found'),
  ('{ab}', 'ZD404: not found', 'Tomo''s account report of fak-b: not found (only the own institution)'),
  ('{tb}', 'ZD404: not found', 'nor his technical report'),
  ('{c1}', 'ZD404: not found', 'a course report about K1 reaches only the course team: not found')
) AS c (ref, result, why);
SELECT is(pg_temp.trail(), 0::bigint, 'the refused escalations left no trail row');
SELECT is(pg_temp.ask('iva', $$ SELECT e.changed::text || ' ' || (e.reference = {a1})::text || ' ' || (e.escalated_at IS NOT NULL)::text
                                  FROM app.escalate_problem_report({a1}) e $$),
  'true true true', 'Iva escalates Ana''s account report of her institution');
SELECT is(pg_temp.ask('iva', $$ SELECT e.changed::text || ' ' || e.escalated_at::text FROM app.escalate_problem_report({a1}) e $$),
  'false ' || (SELECT date_trunc('milliseconds', c.escalated_at)::text FROM identity.operator_problem_report c),
  'a second escalation changes nothing and keeps the time of the first');
SELECT is((SELECT date_trunc('milliseconds', c.escalated_at) IS NOT NULL AND c.state = 'open' AND c.assignee_id IS NULL
                  AND c.changed_at IS NULL AND c.institution_id = pg_temp.id('fak_a')
             FROM identity.operator_problem_report c JOIN identity.problem_report p ON p.id = c.report_id
            WHERE p.reference = (SELECT val FROM ref WHERE name = 'a1')),
  true, 'the case is escalated, open, unassigned and of fak-a');
SELECT is((SELECT string_agg(e.kind || ':' || e.actor_role || ':' || (e.actor_id = pg_temp.id('iva'))::text || ':'
                             || (e.institution_id = pg_temp.id('fak_a'))::text || ':' || coalesce(e.state, '-') || ':'
                             || coalesce(e.assignee_id::text, '-'), ',')
             FROM audit.operator_problem_report_event e),
  'escalated:institution_admin:true:true:-:-', 'one trail row: escalated by the administrator of fak-a');
SELECT is(pg_temp.log(), 0::bigint, 'an escalation is not the operator''s action');
SELECT is(pg_temp.inbox(), 'tb:open:-,a1:open:-,t1:open:-', 'the escalated account report is now in the inbox');
SELECT is(pg_temp.ask('lea', $$ SELECT (o.escalated_at IS NOT NULL)::text || ' ' || o.category
                                  FROM app.operator_problem_reports(10) o WHERE o.reference = {a1} $$),
  'true account', 'with the time of its escalation');

-- 6. The operator's changes.
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_problem_report_update(%s)', c.args)), c.result,
  format('update(%s): %s', c.args, c.result))
FROM (VALUES
  ('NULL, ''in_progress'', NULL', 'ZD422: invalid input'),
  ('''pr-1'', ''in_progress'', NULL', 'ZD422: invalid input'),
  ('{tb}, NULL, NULL', 'ZD422: invalid input'),
  ('{tb}, ''closed'', NULL', 'ZD422: invalid input'),
  ('{tb}, ''in_progress'', {iva}', 'ZD422: invalid input'),
  ('{tb}, ''in_progress'', {nobody}', 'ZD422: invalid input'),
  ('''PR-0000000000'', ''in_progress'', NULL', 'ZD404: not found'),
  ('{a2}, ''in_progress'', NULL', 'ZD404: not found'),
  ('{c0}, ''in_progress'', NULL', 'ZD404: not found'),
  ('{ab}, ''in_progress'', NULL', 'ZD404: not found')
) AS c (args, result);
SELECT is(pg_temp.trail(), 1::bigint, 'the refused changes left no trail row');
SELECT is(pg_temp.log(), 0::bigint, 'nor a row of the operator''s log');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_problem_report_update({tb}, 'open', NULL) $$), '1',
  'open and unassigned again on a technical report without a case');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text || ' ' || (u.state_changed_at IS NULL)::text
                                  FROM app.operator_problem_report_update({tb}, 'open', NULL) u $$),
  'false true', 'changes nothing and makes no case');
SELECT is((SELECT count(*) FROM identity.operator_problem_report), 1::bigint, 'only the escalated report has a case');

SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text || ' ' || u.state || ' ' || (u.institution_id = {fak_b}::uuid)::text
                                       || ' ' || (u.assignee_id IS NULL)::text || ' ' || (u.state_changed_at IS NOT NULL)::text
                                  FROM app.operator_problem_report_update({tb}, 'in_progress', NULL) u $$),
  'true in_progress true true true', 'the operator takes Tomo''s technical report into work');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text FROM app.operator_problem_report_update({tb}, 'in_progress', NULL) u $$),
  'false', 'the same state again changes nothing');
SELECT is(pg_temp.trail('state'), 1::bigint, 'one state row in the trail');
SELECT is(pg_temp.log(), 1::bigint, 'one row in the operator''s log: the repeat added none');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text || ' ' || (u.assignee_id = {lea}::uuid)::text
                                  FROM app.operator_problem_report_update({tb}, 'in_progress', {lea}) u $$),
  'true true', 'the operator assigns it to herself');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text FROM app.operator_problem_report_update({tb}, 'in_progress', {lea}) u $$),
  'false', 'the same assignment again changes nothing');
SELECT is(pg_temp.trail('assignee'), 1::bigint, 'one assignment row in the trail');
SELECT is(pg_temp.log(), 2::bigint, 'two rows in the operator''s log');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text || ' ' || u.state || ' ' || (u.assignee_id IS NULL)::text
                                  FROM app.operator_problem_report_update({tb}, 'resolved', NULL) u $$),
  'true resolved true', 'the operator resolves it and takes the assignment back in one call');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text || ' ' || u.state || ' ' || (u.institution_id = {fak_a}::uuid)::text
                                  FROM app.operator_problem_report_update({a1}, 'in_progress', {lea}) u $$),
  'true in_progress true', 'the operator takes the escalated account report of fak-a and assigns it');
SELECT is((SELECT string_agg(r.name || ':' || e.kind || ':' || coalesce(e.state, '-') || ':'
                             || coalesce(CASE WHEN e.assignee_id = pg_temp.id('lea') THEN 'lea' END, '-') || ':'
                             || e.actor_role || ':' || (e.actor_id = CASE e.actor_role WHEN 'operator' THEN pg_temp.id('lea')
                                                                                      ELSE pg_temp.id('iva') END)::text
                             || ':' || (e.institution_id = p.institution_id)::text,
                             ',' ORDER BY e.occurred_at, e.kind DESC)
             FROM audit.operator_problem_report_event e
             JOIN identity.problem_report p ON p.id = e.report_id
             JOIN ref r ON r.val = p.reference),
  'a1:escalated:-:-:institution_admin:true:true,tb:state:in_progress:-:operator:true:true,'
  || 'tb:assignee:-:lea:operator:true:true,tb:state:resolved:-:operator:true:true,tb:assignee:-:-:operator:true:true,'
  || 'a1:state:in_progress:-:operator:true:true,a1:assignee:-:lea:operator:true:true',
  'the trail holds every escalation and change in order, with the account, its role and the report''s institution');
SELECT is((SELECT string_agg(l.action || ':' || l.outcome || ':' || (l.operator_id = pg_temp.id('lea'))::text || ':'
                             || CASE l.institution_id WHEN pg_temp.id('fak_a') THEN 'fak_a'
                                                      WHEN pg_temp.id('fak_b') THEN 'fak_b' ELSE '-' END,
                             ',' ORDER BY l.occurred_at)
             FROM audit.operator_action_log l),
  'support_access:succeeded:true:fak_b,support_access:succeeded:true:fak_b,support_access:succeeded:true:fak_b,'
  || 'support_access:succeeded:true:fak_a',
  'every change is one support_access row of the operator''s log with the report''s institution');
SELECT is((SELECT count(*) FROM audit.operator_action_log l
            WHERE l.occurred_at IN (SELECT e.occurred_at FROM audit.operator_problem_report_event e
                                     WHERE e.actor_role = 'operator')), 4::bigint,
  'each log row has the time of its trail rows');
SELECT is(pg_temp.inbox(), 'a1:in_progress:lea,t1:open:-,tb:resolved:-',
  'the reports not resolved first, newest first, then the resolved one');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_problem_reports(1) o WHERE o.state = ''in_progress'''),
  '1', 'a limit of 1 shows the first one');

-- A revoked operator is no assignee.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'));
SELECT is(pg_temp.ask('lea', $$ SELECT (u.assignee_id = {iva}::uuid)::text FROM app.operator_problem_report_update({tb}, 'resolved', {iva}) u $$),
  'true', 'another operator in force can be assigned');
UPDATE identity.platform_operator SET revoked_at = now() WHERE user_id = pg_temp.id('iva');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_problem_report_update({tb}, 'in_progress', {iva}) $$),
  'ZD422: invalid input', 'a revoked operator cannot be assigned');
SELECT is(pg_temp.ask('lea', $$ SELECT u.changed::text FROM app.operator_problem_report_update({tb}, 'resolved', NULL) u $$),
  'true', 'but can be unassigned');
SELECT is(pg_temp.log(), 6::bigint, 'six rows in the operator''s log');
DELETE FROM identity.platform_operator WHERE user_id = pg_temp.id('iva');

-- An escalation of a report that already has a case keeps the operator's
-- state: Lea, as administrator of fak-b, escalates Tomo's resolved technical report.
SELECT is(pg_temp.ask('lea', $$ SELECT e.changed::text FROM app.escalate_problem_report({tb}) e $$),
  'true', 'the administrator of fak-b escalates a technical report of her institution');
SELECT is(pg_temp.ask('lea', $$ SELECT o.state || ' ' || (o.escalated_at IS NOT NULL)::text
                                  FROM app.operator_problem_reports(10) o WHERE o.reference = {tb} $$),
  'resolved true', 'it stays resolved, now with its escalation');

-- 7. The reporter's own reports: hers alone, the institution's state, the
-- operator's state for a report of the inbox, never the assignment.
SELECT is(pg_temp.ask('iva', $$ SELECT (identity.set_problem_report_status({a1}, 'resolved') IS NOT NULL)::text $$),
  'true', 'Iva resolves the account report in her institution''s inbox');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(r.name || ':' || m.category || ':' || m.status || ':' || m.escalated::text
                                                  || ':' || coalesce(m.operator_state, '-') || ':'
                                                  || (m.operator_state_changed_at IS NOT NULL)::text, ',' ORDER BY r.name)
                                  FROM app.my_problem_reports(10) m JOIN ref r ON r.val = m.reference $$),
  'a1:account:resolved:true:in_progress:true,c1:course:received:false:-:false,t1:technical:received:false:open:false',
  'Ana reads her three reports: the account report in work, the course report not the operator''s, the technical one open and untouched');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(r.name, ',' ORDER BY m.ord)
                                  FROM app.my_problem_reports(10) WITH ORDINALITY m (reference, category, created_at, status,
                                         status_changed_at, escalated, operator_state, operator_state_changed_at, ord)
                                  JOIN ref r ON r.val = m.reference $$),
  'c1,a1,t1', 'newest first');
SELECT is(pg_temp.ask('ana', $$ SELECT (m.status_changed_at IS NOT NULL)::text FROM app.my_problem_reports(10) m
                                 WHERE m.reference = {a1} $$),
  'true', 'with the time the institution changed the state');
SELECT is(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(r.name || ':' || coalesce(m.operator_state, '-'), ',' ORDER BY r.name), '')
                                    FROM app.my_problem_reports(10) m JOIN ref r ON r.val = m.reference $$), c.result,
  format('%s reads %s', c.actor, c.why))
FROM (VALUES
  ('dora', 'a2:-,c0:-', 'only her own two reports, neither in the operator''s inbox'),
  ('tomo', 'ab:-,tb:resolved', 'only his own, the technical one resolved by the operator'),
  ('vesna', '', 'nothing: she sent no report'),
  ('lea', '', 'nothing: the operator sent no report')
) AS c (actor, result, why);
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM app.my_problem_reports(%s)', c.lim)), c.result,
  format('own reports with a limit of %s: %s', c.lim, c.result))
FROM (VALUES ('0', 'ZD422: invalid input'), ('1002', 'ZD422: invalid input'), ('NULL', 'ZD422: invalid input'),
             ('1', '1'), ('1001', '3')) AS c (lim, result);

-- 8. Nothing is changed behind the RPCs: not by the owner either.
SELECT is(left(pg_temp.ask_as('ductus_identity', 'anon', c.sql), 5), c.code, c.why)
FROM (VALUES
  ($$ WITH u AS (UPDATE audit.operator_problem_report_event SET state = 'open' WHERE kind = 'state' RETURNING 1)
      SELECT count(*)::text FROM u $$, 'ZD403', 'a trail row cannot be changed'),
  ($$ WITH d AS (DELETE FROM audit.operator_problem_report_event RETURNING 1) SELECT count(*)::text FROM d $$,
   'ZD403', 'nor removed'),
  ($$ TRUNCATE audit.operator_problem_report_event $$, 'ZD403', 'nor truncated'),
  ($$ WITH u AS (UPDATE identity.operator_problem_report SET escalated_at = escalated_at - interval '1 day'
                  WHERE escalated_at IS NOT NULL RETURNING 1) SELECT count(*)::text FROM u $$,
   'ZD409', 'an escalation is not moved'),
  ($$ WITH u AS (UPDATE identity.operator_problem_report SET escalated_at = NULL
                  WHERE escalated_at IS NOT NULL RETURNING 1) SELECT count(*)::text FROM u $$,
   'ZD409', 'nor taken back'),
  ($$ WITH u AS (UPDATE identity.operator_problem_report SET report_id = gen_random_uuid() RETURNING 1)
      SELECT count(*)::text FROM u $$, 'ZD409', 'a case keeps its report'),
  ($$ WITH u AS (UPDATE identity.operator_problem_report SET institution_id = {fak_b} RETURNING 1)
      SELECT count(*)::text FROM u $$, 'ZD409', 'and its institution'),
  ($$ INSERT INTO audit.operator_problem_report_event (report_id, institution_id, kind, state, actor_id, actor_role)
      VALUES (gen_random_uuid(), {fak_a}, 'escalated', 'open', gen_random_uuid(), 'institution_admin') RETURNING 'x' $$,
   '23514', 'an escalation names no state'),
  ($$ INSERT INTO audit.operator_problem_report_event (report_id, institution_id, kind, actor_id, actor_role)
      VALUES (gen_random_uuid(), {fak_a}, 'state', gen_random_uuid(), 'operator') RETURNING 'x' $$,
   '23514', 'a change of state names the state'),
  ($$ INSERT INTO audit.operator_problem_report_event (report_id, institution_id, kind, state, actor_id, actor_role)
      VALUES (gen_random_uuid(), {fak_a}, 'state', 'open', gen_random_uuid(), 'institution_admin') RETURNING 'x' $$,
   '23514', 'only the operator changes a state')
) AS c (sql, code, why);
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
    $$ WITH u AS (UPDATE identity.operator_problem_report SET state = state RETURNING 1) SELECT count(*)::text FROM u $$),
  '2', 'the owner may touch a case without changing its report, institution or escalation');
SELECT is(pg_temp.trail(), 10::bigint, 'the trail still holds its ten rows');

-- 9. The purge after 180 days removes a report with its case; the trail stays.
UPDATE identity.problem_report SET created_at = now() - interval '200 days'
 WHERE reference = (SELECT val FROM ref WHERE name = 'a1');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT identity.purge_problem_reports(now() - interval '180 days')::text $$),
  '1', 'the purge removes the escalated report older than 180 days');
SELECT is((SELECT count(*) FROM identity.problem_report WHERE reference = (SELECT val FROM ref WHERE name = 'a1')), 0::bigint,
  'the report is gone');
SELECT is((SELECT count(*) FROM identity.operator_problem_report c
            WHERE NOT EXISTS (SELECT 1 FROM identity.problem_report p WHERE p.id = c.report_id)), 0::bigint,
  'with its case');
SELECT is((SELECT count(*) FROM identity.operator_problem_report), 1::bigint, 'the case of the younger report stays');
SELECT is(pg_temp.trail(), 10::bigint, 'the trail keeps every row, the purged report''s too');
SELECT is(pg_temp.inbox(), 't1:open:-,tb:resolved:-', 'the purged report left the inbox');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_problem_report_update({a1}, 'resolved', NULL) $$),
  'ZD404: not found', 'and cannot be changed any more');

SELECT * FROM finish();
ROLLBACK;
