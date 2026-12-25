-- NF-NAS-6-SRV (Ductus#2064; Daniel 8 Dec 2026): the composition of a work also
-- answers the characters and the number of the changes of each kind, and the
-- comparison with the thresholds the share measured (X) and the threshold (Y)
-- its word follows from (20261221760000). The basis is all the changes recorded
-- in the work; every share is round(100 * characters / sum, 1). The student and
-- the teacher read the same answer; access is as before (ZD403, ZD401). All
-- people are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. Catalogue: the new columns, the same signatures and the same executors.
SELECT is(
  (SELECT string_agg(a.name || ':' || format_type(a.type, NULL), ',' ORDER BY a.ord)
   FROM pg_proc p, unnest(p.proallargtypes, p.proargnames, p.proargmodes) WITH ORDINALITY AS a (type, name, mode, ord)
   WHERE p.oid = 'app.work_origin_composition(text)'::regprocedure AND a.mode = 't'),
  'kind:text,percent:numeric,characters:bigint,changes:bigint', 'the composition answers the counts per kind');
SELECT is(
  (SELECT string_agg(a.name || ':' || format_type(a.type, NULL), ',' ORDER BY a.ord)
   FROM pg_proc p, unnest(p.proallargtypes, p.proargnames, p.proargmodes) WITH ORDINALITY AS a (type, name, mode, ord)
   WHERE p.oid = 'app.work_origin_threshold_status(text)'::regprocedure AND a.mode = 't'),
  'kind:text,status:text,measured_percent:numeric,threshold_percent:numeric', 'the comparison answers X and Y');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_origin_composition(text)', 'app.work_origin_threshold_status(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
       AND rolname NOT IN ('ductus_evidence', 'ductus_identity') UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.origin_composition_of(uuid,uuid)', 'EXECUTE') $$,
  'the inner composition stays the identity''s alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration no role keeps CREATE on app');

-- 2. Nothing recorded: every kind is 0, with 0 characters and 0 changes.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') $$),
  'typed=0/0/0,assistant_inserted=0/0/0,assistant_match=0/0/0,imported_file=0/0/0,pasted_known=0/0/0,pasted_unknown=0/0/0',
  'nothing recorded: all six kinds at 0');

-- 3. Ana records changes; the counts are the sums per kind.
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 400) $$);
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 200) $$);
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'assistant_inserted', 200) $$);
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'imported_file', 100) $$);
SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_unknown', 1) $$);
CREATE TEMP TABLE chg AS SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_unknown', 2) $$) AS id;
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') $$),
  'typed=600/2,assistant_inserted=200/1,assistant_match=0/0,imported_file=100/1,pasted_known=0/0,pasted_unknown=3/2',
  'characters and changes per kind, in the order of the list');
SELECT is(pg_temp.ask('ana', $$ SELECT sum(characters) || '/' || sum(changes) FROM app.work_origin_composition('doc-a') $$),
  '903/6', 'the basis is all the changes recorded in the work');
SELECT is(pg_temp.ask('ana', $$
    SELECT count(*) FROM (SELECT percent, characters, sum(characters) OVER () AS basis FROM app.work_origin_composition('doc-a')) c
    WHERE c.percent <> round(100 * c.characters::numeric / c.basis, 1) $$),
  '0', 'every share is round(100 * characters / basis, 1)');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || percent || '/' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') $$),
  'the teacher reads the same counts as the student');

-- 4. An explained paste moves its characters and its change to pasted_known.
SELECT is(pg_temp.ask('ana', format($$ SELECT app.work_origin_explain('doc-a', %L) $$, (SELECT id FROM chg))), 'true', 'Ana explains the paste of 2');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || characters || '/' || changes, ',') FROM app.work_origin_composition('doc-a') WHERE kind LIKE 'pasted%' $$),
  'pasted_known=2/1,pasted_unknown=1/1', 'the explained paste counts under pasted_known');

-- 5. The comparison carries X and Y, and the word follows from them.
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('assistant_inserted', 20, 'hard') $$), 'true', 'Iva sets a hard threshold');
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('imported_file', 11.1, 'hard') $$), 'true', 'a hard one at the share itself');
SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('pasted_known', 0.1, 'soft') $$), 'true', 'and a soft one under the share of explained pastes');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status('doc-a') $$),
  'assistant_inserted=exceeded/22.1/20.0,imported_file=in_line/11.1/11.1,pasted_known=for_review/0.2/0.1',
  'X and Y beside each word; X equal to Y is in line');
SELECT is(pg_temp.ask('ana', $$
    SELECT count(*) FROM app.work_origin_threshold_status('doc-a') s
    JOIN app.work_origin_composition('doc-a') c USING (kind)
    WHERE s.measured_percent <> c.percent OR (s.status = 'in_line') <> (s.measured_percent <= s.threshold_percent) $$),
  '0', 'X is the share of the composition and in_line is exactly X <= Y');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status('doc-a') $$),
  'the teacher reads the same X and Y as the student');

-- 6. Access is unchanged.
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_composition('doc-a') $$), '^ZD403',
  a.name || ' does not read the composition of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_threshold_status('doc-a') $$), '^ZD403',
  a.name || ' does not read the comparison of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM app.work_origin_composition('doc-a') $$), '^ZD401', 'no session reads nothing');

SELECT * FROM finish();
ROLLBACK;
