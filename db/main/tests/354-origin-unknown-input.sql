-- NF-ORIG-SEDMA-VRSTA (Ductus#2071, after F4; 20261223380000): the kind
-- unknown_input is a kind of origin change of its own. The second composition
-- answers seven kinds with unknown_input on its own; the first keeps six and
-- counts unknown_input as pasted_unknown, so it never reads as typing. A
-- faculty holds no threshold for it (D-343) nor for typed (D-345,
-- 20261227650000): none can be set, one from before does nothing, and neither
-- version of the comparison counts unknown_input as pasting. Access is that of the six (ZD403, ZD401).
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

-- 6. D-343, D-345 (20261227650000): a faculty holds no threshold for two kinds, and none set before acts.
SELECT matches(pg_temp.ask('iva', format($$ SELECT app.origin_threshold_put(%L, %s, %L) $$, k.kind, v.percent, v.strictness)), '^ZD422',
  k.kind || ' holds no threshold: ' || v.percent || ' ' || v.strictness)
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind),
     (VALUES (0, 'hard'), (0, 'soft'), (50, 'hard'), (50, 'soft'), (100, 'hard'), (100, 'soft')) AS v (percent, strictness);
SELECT is((SELECT count(*)::integer FROM institution.origin_threshold) + (SELECT count(*)::integer FROM audit.origin_threshold_event), 0,
  'a refused threshold leaves neither a row nor a trail');
SELECT ok(NOT c.convalidated AND c.conrelid = 'institution.origin_threshold'::regclass,
  'the check of the table stays NOT VALID, so a row from before is kept')
FROM pg_constraint c WHERE c.conname = 'origin_threshold_kinds_without_one';
SELECT throws_ok(
  format($$ INSERT INTO institution.origin_threshold (institution_id, kind, threshold_percent, strictness, updated_by)
            VALUES (%L, %L, 20, 'hard', %L) $$, pg_temp.id('fak_a'), k.kind, pg_temp.id('iva')),
  '23514', NULL, 'the table itself takes no new threshold of ' || k.kind)
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);

-- Thresholds set before the migration, with their trail: the check is put back as the migration adds it.
ALTER TABLE institution.origin_threshold DROP CONSTRAINT origin_threshold_kinds_without_one;
INSERT INTO institution.origin_threshold (institution_id, kind, threshold_percent, strictness, updated_by)
SELECT pg_temp.id('fak_a'), k.kind, 20, 'hard', pg_temp.id('iva') FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);
INSERT INTO audit.origin_threshold_event (institution_id, kind, action, threshold_percent, strictness, actor_id)
SELECT pg_temp.id('fak_a'), k.kind, 'set', 20, 'hard', pg_temp.id('iva') FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);
SELECT lives_ok($$ ALTER TABLE institution.origin_threshold ADD CONSTRAINT origin_threshold_kinds_without_one
  CHECK (kind NOT IN ('typed', 'unknown_input')) NOT VALID $$, 'the check is added over rows from before');
SELECT is(pg_temp.ask('iva', format($$ SELECT count(*) FROM app.%I() $$, f.name)), '0', f.name || ': only thresholds from before, so the list is empty')
FROM (VALUES ('origin_thresholds_read'), ('origin_thresholds_read_v2')) AS f (name);
SELECT is(pg_temp.ask(a.name, format($$ SELECT count(*) FROM app.%I('doc-a') $$, f.name)), '0',
  a.name || ' sees no comparison with them, though both shares are above: ' || f.name)
FROM (VALUES ('ana'), ('vesna')) AS a (name), (VALUES ('work_origin_threshold_status'), ('work_origin_threshold_status_v2')) AS f (name);
SELECT matches(pg_temp.ask('iva', format($$ SELECT app.origin_threshold_put(%L, %s, 'hard') $$, k.kind, v.percent)), '^ZD422',
  k.kind || ': neither its own value nor another is taken again: ' || v.percent)
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind), (VALUES (20), (30)) AS v (percent);

SELECT is(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('pasted_unknown', 15, 'soft') $$), 'true', 'Iva sets a soft threshold of pasted_unknown');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(kind || '=' || threshold_percent || '/' || strictness, ',') FROM app.origin_thresholds_read_v2() $$),
  'pasted_unknown=15.0/soft', 'the second list holds it alone');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(kind || '=' || threshold_percent || '/' || strictness, ',') FROM app.origin_thresholds_read() $$),
  'pasted_unknown=15.0/soft', 'and so does the first');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  'pasted_unknown=in_line/10.0/15.0', 'the second comparison: pasted_unknown with its own share');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status('doc-a') $$),
  'pasted_unknown=in_line/10.0/15.0',
  'the first comparison no longer counts unknown_input as pasting: 10, not the 40 of the first composition');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(kind || '=' || status || '/' || measured_percent || '/' || threshold_percent, ',') FROM app.work_origin_threshold_status_v2('doc-a') $$),
  'the teacher reads the same second comparison as the student');
SELECT is(pg_temp.ask('iva', format($$ SELECT app.origin_threshold_clear(%L) $$, k.kind)), 'true', 'Iva can still remove the old one of ' || k.kind)
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);
SELECT is(pg_temp.ask('iva', format($$ SELECT app.origin_threshold_clear(%L) $$, k.kind)), 'false', 'a second time there is nothing to remove: ' || k.kind)
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);
SELECT is((SELECT string_agg(action || ':' || (actor_id = pg_temp.id('iva'))::text, ',' ORDER BY action) FROM audit.origin_threshold_event WHERE kind = k.kind),
  'cleared:true,set:true', 'the trail of ' || k.kind || ' keeps who set it and gains, once, who removed it')
FROM (VALUES ('typed'), ('unknown_input')) AS k (kind);
SELECT matches(pg_temp.ask('iva', $$ SELECT app.origin_threshold_put('dictated', 20, 'hard') $$), '^ZD422', 'a kind outside the seven is refused');
SELECT matches(pg_temp.ask('vesna', format($$ SELECT app.origin_threshold_put(%L, 20, 'hard') $$, k.kind)), '^ZD403', 'a teacher sets no threshold: ' || k.kind)
FROM (VALUES ('typed'), ('unknown_input'), ('pasted_unknown')) AS k (kind);
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.origin_thresholds_read_v2() $$), '^ZD403', 'a teacher reads no list');

-- 7. Access is unchanged.
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_composition_v2('doc-a') $$), '^ZD403',
  a.name || ' does not read the seven kinds of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.work_origin_threshold_status_v2('doc-a') $$), '^ZD403',
  a.name || ' does not read the second comparison of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM app.work_origin_composition_v2('doc-a') $$), '^ZD401', 'no session reads nothing');

-- 8. D-343, D-345: over 1000 random steps both versions compare the five kinds alike, with the shares the
-- second composition gives, and in_line is exactly X <= Y. The sizes grow, so the shares keep moving.
CREATE FUNCTION pg_temp.random_steps(p_steps integer) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_kinds text[] := ARRAY['typed', 'assistant_inserted', 'assistant_match', 'imported_file', 'pasted_unknown', 'unknown_input'];
  v_first text; v_second text; v_states text := '';
  v_row text := $q$ SELECT string_agg(concat_ws('/', s.kind, s.status, s.measured_percent, s.threshold_percent), ',') FROM app.%I('doc-a') s $q$;
  v_wrong text := $q$ SELECT count(*) FROM app.work_origin_threshold_status('doc-a') s JOIN app.work_origin_composition_v2('doc-a') c ON c.kind = s.kind
    WHERE s.measured_percent <> c.percent OR (s.status = 'in_line') <> (s.measured_percent <= s.threshold_percent) $q$;
BEGIN
  PERFORM setseed(0.2093);
  FOR i IN 1..p_steps LOOP
    PERFORM pg_temp.ask('ana', format('SELECT app.work_origin_record(''doc-a'', %L, %s)',
      v_kinds[1 + floor(random() * 6)::integer], 1 + floor(random() * least(10000000, 400 + i * i * 10))::integer));
    v_first := pg_temp.ask('ana', format(v_row, 'work_origin_threshold_status'));
    v_second := pg_temp.ask('ana', format(v_row, 'work_origin_threshold_status_v2'));
    IF v_first IS DISTINCT FROM v_second OR v_first LIKE '%unknown_input%' OR v_first LIKE '%typed%' OR array_length(string_to_array(v_first, ','), 1) <> 5 THEN
      RETURN format('step %s: %s against %s', i, v_first, v_second);
    END IF;
    IF pg_temp.ask('ana', v_wrong) <> '0' THEN RETURN format('step %s: %s', i, v_first); END IF;
    v_states := v_states || v_first;
  END LOOP;
  IF v_states NOT LIKE '%pasted_unknown/in_line%' OR v_states NOT LIKE '%pasted_unknown/exceeded%' THEN RETURN 'the shares never moved'; END IF;
  RETURN 'alike';
END $$;
SELECT is(pg_temp.ask('iva', format($$ SELECT app.origin_threshold_put(%L, %s, 'hard') $$, k.kind, k.percent)), 'true', 'a threshold of ' || k.kind)
FROM (VALUES ('assistant_inserted', 17), ('assistant_match', 16), ('imported_file', 15), ('pasted_known', 0), ('pasted_unknown', 16)) AS k (kind, percent);
SELECT is(pg_temp.random_steps(1000), 'alike', '1000 random works: the first and the second comparison agree');

SELECT * FROM finish();
ROLLBACK;
