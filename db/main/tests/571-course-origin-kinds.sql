-- R-122 (20261231200000): a teacher of the course narrows the kinds of origin its works are compared for.
-- The student and the teacher get one answer, a submitted work keeps the kinds of its click, and the
-- thresholds stay the faculty's. Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.narrow(p_kinds text, p_actor text DEFAULT 'vesna', p_course uuid DEFAULT pg_temp.id('k1'))
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(kinds::text, ''all'') FROM app.course_origin_kinds_put(%L, %L)', p_course, p_kinds)) $$;
CREATE FUNCTION pg_temp.kept(p_actor text DEFAULT 'vesna', p_course uuid DEFAULT pg_temp.id('k1')) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(kinds::text, ''all'') FROM app.course_origin_kinds_read(%L)', p_course)) $$;
CREATE FUNCTION pg_temp.seen(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT string_agg(concat_ws(' ', basis, differs, kind, status), ', ')
    FROM app.work_origin_comparison('doc-a') $q$) $$;
CREATE FUNCTION pg_temp.both(p_expected text, p_name text) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT is(pg_temp.seen(a), p_expected, a || ': ' || p_name) FROM unnest(ARRAY['vesna', 'ana']) a $$;
CREATE FUNCTION pg_temp.trail() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM audit.course_origin_kinds_event $$;

-- 1. Catalogue.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole) FROM pg_class c WHERE c.oid = t::regclass),
  't|t|ductus_identity', t || ' has forced RLS and the identity owner')
  FROM unnest(ARRAY['institution.course_origin_kinds', 'audit.course_origin_kinds_event']) t;
SELECT is_empty(
  $$ SELECT r || ':' || t || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention',
                                                        'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['institution.course_origin_kinds', 'audit.course_origin_kinds_event']) t
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, t, p) $$, 'no other role touches the rows');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention', 'public']) r
      CROSS JOIN unnest(ARRAY['app.course_origin_kinds_read(uuid)', 'app.course_origin_kinds_put(uuid,text[])',
                              'app.origin_rules_for_assignment(uuid,uuid)', 'evidence.bind_origin_rules()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_app app.course_origin_kinds_read(uuid)', 'ductus_app app.course_origin_kinds_put(uuid,text[])',
        'ductus_evidence app.origin_rules_for_assignment(uuid,uuid)', 'ductus_evidence evidence.bind_origin_rules()'],
  'the web role reads and replaces the list, the evidence role asks for the rules');
SELECT is_empty(
  $$ SELECT r || ' ' || s FROM unnest(ARRAY['ductus_identity', 'ductus_evidence']) r CROSS JOIN unnest(ARRAY['app', 'audit', 'institution', 'evidence']) s
      WHERE has_schema_privilege(r, s, 'CREATE') $$, 'no CREATE is left');
SELECT bag_eq($$ SELECT source || ' ' || data_class FROM app.institution_exit_sources() WHERE source LIKE '%course_origin_kinds%' $$,
  ARRAY['institution.course_origin_kinds 10', 'audit.course_origin_kinds_event 26'], 'both leave with the institution');

-- 2. Only a teacher of the course, from the relation.
SELECT is(pg_temp.kept(), 'all', 'a course is not narrowed until its teacher narrows it');
SELECT is(concat_ws(' / ', pg_temp.narrow('{}', a), pg_temp.kept(a)), 'ZD403: forbidden / ZD403: forbidden', a || ' may not narrow K1 nor read its list')
  FROM unnest(ARRAY['ana', 'iva', 'dora', 'marko', 'petra']) a;
SELECT is(concat_ws(' / ', pg_temp.narrow('{}', 'vesna', c), pg_temp.kept('vesna', c)), 'ZD403: forbidden / ZD403: forbidden', 'nor may Vesna: ' || n)
  FROM (VALUES (pg_temp.id('k2'), 'another course'), ('00000000-0000-4000-8000-00000000dead'::uuid, 'an unknown course'),
               (NULL::uuid, 'no course')) v(c, n);
SELECT matches(pg_temp.narrow('{}', 'anon'), '^ZD401', 'no session: nothing is written');
SELECT matches(pg_temp.kept('anon'), '^ZD401', 'and nothing read');

-- 3. The list is closed.
SELECT is(pg_temp.narrow(k), 'ZD422: invalid input', 'not a list: ' || k)
  FROM unnest(ARRAY['{typed}', '{unknown_input}', '{other}', '{NULL}', '{pasted_known,pasted_known}', '{pasted_known,NULL}', '{""}']) k;
SELECT is(pg_temp.trail() + (SELECT count(*) FROM institution.course_origin_kinds), 0::bigint, 'no refused call left a row');

-- 4. Before the submission the comparison follows the list, one answer for both.
SELECT is(pg_temp.ask('ana', format($$ SELECT 'ok' FROM app.work_origin_record('doc-a', %L, %s) $$, k, n)), 'ok', 'fixture: ' || k)
  FROM (VALUES ('typed', 700), ('pasted_unknown', 200), ('imported_file', 100)) v(k, n);
SELECT is(pg_temp.ask('iva', format('SELECT app.origin_threshold_put(%L, 5, ''hard'')::text', k)), 'true', 'fixture: the faculty allows 5 of ' || k)
  FROM unnest(ARRAY['pasted_unknown', 'imported_file']) k;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT pg_temp.both('current imported_file exceeded, current pasted_unknown exceeded', 'not narrowed, every kind with a threshold');
SELECT is(pg_temp.narrow('{pasted_unknown,assistant_match}'), '{assistant_match,pasted_unknown}', 'Vesna leaves two kinds, kept in order');
SELECT is(pg_temp.kept(), '{assistant_match,pasted_unknown}', 'and reads them');
SELECT pg_temp.both('current pasted_unknown exceeded', 'imported_file is not compared, and a kind without a threshold gets none');
SELECT is(pg_temp.ask(a, format($$ SELECT string_agg(kind, ',') FROM app.%I('doc-a') $$, f)), 'pasted_unknown', f || ' follows it for ' || a)
  FROM unnest(ARRAY['work_origin_threshold_status', 'work_origin_threshold_status_v2']) f CROSS JOIN unnest(ARRAY['vesna', 'ana']) a;
SELECT is(pg_temp.narrow('{assistant_match,pasted_unknown}'), '{assistant_match,pasted_unknown}', 'the same list in another order');
SELECT is(pg_temp.trail(), 1::bigint, 'is no change');
SELECT is(pg_temp.narrow('{}'), '{}', 'none');
SELECT pg_temp.both('current', 'nothing is compared');
SELECT is(pg_temp.narrow(NULL), 'all', 'no longer narrowed');
SELECT is(pg_temp.kept(), 'all', 'and says so');
SELECT pg_temp.both('current imported_file exceeded, current pasted_unknown exceeded', 'everything again');
SELECT is(pg_temp.narrow(NULL), 'all', 'again');
SELECT is((SELECT array_agg(coalesce(kinds::text, 'all') ORDER BY kinds::text COLLATE "C") FROM audit.course_origin_kinds_event
            WHERE course_id = pg_temp.id('k1') AND actor_id = pg_temp.id('vesna') AND institution_id = pg_temp.id('fak_a')),
  ARRAY['{assistant_match,pasted_unknown}', '{}', 'all'], 'each change is in the trail once, with who made it');
SELECT is((SELECT count(*) FROM institution.origin_threshold), 2::bigint, 'the thresholds of the faculty are untouched');

-- 5. The click binds the list; later changes reach no submitted work.
SELECT is(pg_temp.narrow('{imported_file}'), '{imported_file}', 'one kind');
SELECT is((SELECT thresholds FROM app.origin_rules_for_assignment(pg_temp.id('fak_a'), pg_temp.id('z1'))),
  '[{"kind": "imported_file", "percent": 5, "strictness": "hard"}]'::jsonb, 'the rules of an assignment of K1');
SELECT is((SELECT jsonb_array_length(thresholds) FROM app.origin_rules_for_assignment(pg_temp.id('fak_a'), NULL)), 2,
  'an assignment without the course is not narrowed');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'Ana clicks');
SELECT is((SELECT thresholds FROM evidence.submission_request_origin_rules),
  '[{"kind": "imported_file", "percent": 5, "strictness": "hard"}]'::jsonb, 'the narrowed rules are bound');
SELECT ok((SELECT r.in_force_since >= (SELECT max(e.occurred_at) FROM audit.course_origin_kinds_event e)
             FROM evidence.submission_request_origin_rules r), 'with the time they hold from');
SELECT pg_temp.both('submission f imported_file exceeded', 'the submitted work is compared for that kind');
SELECT is(pg_temp.narrow('{pasted_unknown}'), '{pasted_unknown}', 'Vesna changes the list');
SELECT pg_temp.both('submission t imported_file exceeded', 'the submitted work keeps its kinds, and it is said that the rules changed');
SELECT is(pg_temp.narrow(NULL), 'all', 'and takes it away');
SELECT pg_temp.both('submission t imported_file exceeded', 'still');
SELECT is(pg_temp.narrow('{imported_file,assistant_match}'), '{assistant_match,imported_file}', 'a kind without a threshold beside it');
SELECT pg_temp.both('submission f imported_file exceeded', 'leaves the same rules');

-- 6. The trail is append-only.
SELECT matches(pg_temp.ask_as('ductus_identity', 'anon', s), '^ZD403: append-only row', s)
  FROM unnest(ARRAY['UPDATE audit.course_origin_kinds_event SET kinds = NULL', 'DELETE FROM audit.course_origin_kinds_event']) s;
SELECT throws_ok('TRUNCATE audit.course_origin_kinds_event', 'ZD403', NULL, 'nor truncated');

SELECT * FROM finish();
ROLLBACK;
