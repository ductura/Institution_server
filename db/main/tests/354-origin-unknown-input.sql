-- NF-ORIG-SEDMA-VRSTA (Ductus#2071, after F4; 20261223380000): the kind
-- unknown_input is a kind of origin change of its own. The second composition
-- answers seven kinds with unknown_input on its own; the first keeps six and
-- counts unknown_input as pasted_unknown, so it never reads as typing. The
-- faculty sets a threshold of unknown_input; the first version of the list and
-- of the comparison never shows it. Access is that of the six (ZD403, ZD401).
-- All people are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. Catalogue: owners, signatures and executors of the new readers.
SELECT is(
  (SELECT string_agg(a.name || ':' || format_type(a.type, NULL), ',' ORDER BY a.ord)
   FROM pg_proc p, unnest(p.proallargtypes, p.proargnames, p.proargmodes) WITH ORDINALITY AS a (type, name, mode, ord)
   WHERE p.oid = 'app.work_origin_composition_v2(text)'::regprocedure AND a.mode = 't'),
  'kind:text,percent:numeric,characters:bigint,changes:bigint', 'the second composition answers the counts per kind');
SELECT is(
  (SELECT string_agg(a.name || ':' || format_type(a.type, NULL), ',' ORDER BY a.ord)
   FROM pg_proc p, unnest(p.proallargtypes, p.proargnames, p.proargmodes) WITH ORDINALITY AS a (type, name, mode, ord)
   WHERE p.oid = 'app.work_origin_threshold_status_v2(text)'::regprocedure AND a.mode = 't'),
  'kind:text,status:text,measured_percent:numeric,threshold_percent:numeric', 'the second comparison answers X and Y');
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proowner = o.owner::regrole,
  p.oid::regprocedure::text || ' is SECURITY DEFINER with an empty search_path, owned by ' || o.owner)
  FROM (VALUES ('app.work_origin_composition_v2(text)', 'ductus_identity'),
               ('app.origin_thresholds_read_v2()', 'ductus_identity'),
               ('app.work_origin_threshold_status_v2(text)', 'ductus_identity'),
               ('app.origin_composition_v2_of(uuid,uuid)', 'ductus_evidence')) AS o (f, owner)
  JOIN pg_proc p ON p.oid = o.f::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_origin_composition_v2(text)', 'app.origin_thresholds_read_v2()',
                             'app.work_origin_threshold_status_v2(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the new RPCs');
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
       AND rolname NOT IN ('ductus_evidence', 'ductus_identity') UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.origin_composition_v2_of(uuid,uuid)', 'EXECUTE') $$,
  'the inner composition of the seven stays the identity''s alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration no role keeps CREATE on app');

-- 2. Nothing recorded: seven kinds at 0, unknown_input last.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition_v2('doc-a') $$),
  'typed=0/0/0,assistant_inserted=0/0/0,assistant_match=0/0/0,imported_file=0/0/0,pasted_known=0/0/0,pasted_unknown=0/0/0,unknown_input=0/0/0',
  'nothing recorded: all seven kinds at 0');

-- 3. Ana records unknown_input; pasted_known stays refused and so does a kind outside the list.
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 600) $$);
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_unknown', 100) $$);
CREATE TEMP TABLE unk AS SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'unknown_input', 200) $$) AS id;
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'unknown_input', 100) $$);
SELECT matches((SELECT id FROM unk), '^[0-9a-f-]{36}$', 'a change of kind unknown_input is recorded');
SELECT matches(pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_known', 5) $$), '^ZD422',
  'pasted_known is still only reached by the explanation');
SELECT matches(pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'dictated', 5) $$), '^ZD422',
  'a kind outside the seven is refused');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.work_origin_record('doc-a', 'unknown_input', 5) $$), '^ZD403',
  'the teacher records no change in Ana''s work');

-- 4. The second composition counts unknown_input on its own; the first counts it as pasted_unknown.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition_v2('doc-a') $$),
  'typed=60.0/600/1,assistant_inserted=0.0/0/0,assistant_match=0.0/0/0,imported_file=0.0/0/0,pasted_known=0.0/0/0,pasted_unknown=10.0/100/1,unknown_input=30.0/300/2',
  'seven kinds, unknown_input on its own');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') $$),
  'typed=60.0/600/1,assistant_inserted=0.0/0/0,assistant_match=0.0/0/0,imported_file=0.0/0/0,pasted_known=0.0/0/0,pasted_unknown=40.0/400/3',
  'the six kinds count unknown_input as pasted_unknown, never as typed');
SELECT is(pg_temp.ask('ana', $$ SELECT sum(characters) || '/' || sum(changes) FROM app.work_origin_composition('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT sum(characters) || '/' || sum(changes) FROM app.work_origin_composition_v2('doc-a') $$),
  'both versions have the same basis');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition_v2('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition_v2('doc-a') $$),
  'the teacher reads the same seven kinds as the student');

-- 5. unknown_input is never explained; a paste still is.
SELECT is(pg_temp.ask('ana', format($$ SELECT app.work_origin_explain('doc-a', %L) $$, (SELECT id FROM unk))), 'false',
  'a change of unknown_input is not a paste to explain');
SELECT is(pg_temp.ask('ana', $$ SELECT characters::text FROM app.work_origin_composition_v2('doc-a') WHERE kind = 'unknown_input' $$),
  '300', 'and its characters stay unknown_input');

-- 6. The faculty sets a threshold of unknown_input; v1 neither lists nor compares it.
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('unknown_input', 20, 'hard') $$), 'true', 'Iva sets a hard threshold of unknown_input');
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('pasted_unknown', 15, 'soft') $$), 'true', 'and a soft one of pasted_unknown');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(kind || '=' || threshold_percent || '/' || strictness, ',') FROM app.origin_thresholds_read_v2() $$),
  'pasted_unknown=15.0/soft,unknown_input=20.0/hard', 'the second list holds both, in the order of the seven');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(kind || '=' || threshold_percent || '/' || strictness, ',') FROM app.origin_thresholds_read() $$),
  'pasted_unknown=15.0/soft', 'the first list never shows unknown_input');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  'pasted_unknown=in_line/10.0/15.0,unknown_input=exceeded/30.0/20.0',
  'the second comparison: each kind with its own share');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status('doc-a') $$),
  'pasted_unknown=for_review/40.0/15.0',
  'the first comparison: no unknown_input, pasted_unknown with the share of the first composition');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  'the teacher reads the same second comparison as the student');
SELECT is((SELECT count(*)::integer FROM audit.origin_threshold_event WHERE kind = 'unknown_input' AND action = 'set'), 1,
  'the threshold of unknown_input is in the audit trail');
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_clear('unknown_input') $$), 'true', 'Iva removes it');
SELECT is((SELECT count(*)::integer FROM audit.origin_threshold_event WHERE kind = 'unknown_input' AND action = 'cleared'), 1,
  'and the removal is in the audit trail');
SELECT matches(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('dictated', 20, 'hard') $$), '^ZD422', 'a kind outside the seven is refused');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.origin_threshold_put('unknown_input', 20, 'hard') $$), '^ZD403', 'a teacher sets no threshold');
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.origin_thresholds_read_v2() $$), '^ZD403', 'a teacher reads no list');

-- 7. Access is unchanged.
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_composition_v2('doc-a') $$), '^ZD403',
  a.name || ' does not read the seven kinds of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_threshold_status_v2('doc-a') $$), '^ZD403',
  a.name || ' does not read the second comparison of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM app.work_origin_composition_v2('doc-a') $$), '^ZD401', 'no session reads nothing');

SELECT * FROM finish();
ROLLBACK;
