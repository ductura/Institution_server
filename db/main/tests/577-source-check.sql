-- R-8: the recorded checks of the sources of a work (20270101010000). The access matrix of
-- app.source_check_subject, app.record_source_check and app.work_source_checks: the student whose work it is
-- asks and records; the student, the teacher of the course and the mentor read; everyone else gets ZD403, no
-- session ZD401. All people, works and sources are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS ALL DEFERRED;
\ir fixtures/mentorship.inc
SELECT no_plan();

INSERT INTO ref VALUES ('s1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), ('s2', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ('s3', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
INSERT INTO ref SELECT 'work', pg_temp.ask('ana', $$ SELECT document_id FROM app.open_student_work({zm1}) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'work'), '^[0-9a-f-]{36}$', 'Ana opens the mentored work');

CREATE FUNCTION pg_temp.source_record(p_id text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', p_id, 'type', 'book', 'year', 2026, 'title', 'Izmišljeni priručnik',
    'place', 'Zagreb', 'publisher', 'Naklada Zeleni oblak',
    'authors', '[{"kind":"organization","name":"Izmišljeno društvo"}]'::jsonb)
$$;
CREATE FUNCTION pg_temp.save(p_assignment text, p_source text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT %L FROM institution.save_work_source({%s}, %L::jsonb)', 'ok', p_assignment,
    pg_temp.source_record((SELECT val FROM ref WHERE name = p_source))))
$$;
CREATE FUNCTION pg_temp.subject(p_actor text, p_doc text, p_source text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT concat_ws(%L, record->>%L, coalesce(doi, %L)) FROM app.source_check_subject(%L, %L)',
    '|', 'title', 'none', p_doc, (SELECT val FROM ref WHERE name = p_source)))
$$;
CREATE FUNCTION pg_temp.record_check(p_actor text, p_doc text, p_source text, p_outcome text, p_retraction text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT CASE WHEN app.record_source_check(%L, %L, %L, %L) > now() - interval %L THEN %L END',
    p_doc, (SELECT val FROM ref WHERE name = p_source), p_outcome, p_retraction, '1 minute', 'recorded'))
$$;
CREATE FUNCTION pg_temp.checks(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(concat_ws('|', left(source_id::text, 4), outcome, retraction), ',' ORDER BY n), 'none')
          FROM app.work_source_checks(%L) WITH ORDINALITY AS c (source_id, checked_at, outcome, retraction, n) $q$, p_doc))
$$;

SELECT is(pg_temp.save(s.assignment, s.source), 'ok', 'Ana saves ' || s.source || ' in ' || s.assignment)
FROM (VALUES ('zm1', 's1'), ('zm1', 's2'), ('z1', 's3')) AS s (assignment, source);

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT r.rolname, f.name
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r,
       (VALUES ('app.source_check_subject(text, uuid)'), ('app.record_source_check(text, uuid, text, text)'),
         ('app.work_source_checks(text)')) AS f (name)
     WHERE has_function_privilege(r.rolname, f.name, 'EXECUTE') $$,
  'only the web role (and the owner) execute the three RPCs');
SELECT ok(p.prosecdef AND p.provolatile = f.volatile::"char" AND p.proconfig @> ARRAY['search_path=""']
    AND p.proowner = 'ductus_identity'::regrole AND has_function_privilege('ductus_app', p.oid, 'EXECUTE'),
  f.name || ' is a SECURITY DEFINER function of the identity role with an empty search_path')
  FROM (VALUES ('app.source_check_subject(text, uuid)', 's'), ('app.record_source_check(text, uuid, text, text)', 'v'),
    ('app.work_source_checks(text)', 's')) AS f (name, volatile)
  JOIN pg_proc p ON p.oid = f.name::regprocedure;
SELECT ok(NOT has_function_privilege('ductus_app', f.name, 'EXECUTE'), 'the web role does not execute ' || f.name)
FROM (VALUES ('institution.source_check_fits(uuid, uuid, uuid)'), ('institution.reject_source_check_change()')) AS f (name);
SELECT ok(NOT has_schema_privilege('ductus_identity', s.name, 'CREATE'), 'after the migration the role keeps no CREATE on ' || s.name)
FROM (VALUES ('app'), ('institution')) AS s (name);
SELECT ok(relrowsecurity AND relforcerowsecurity, 'the table has enabled and forced RLS')
  FROM pg_class WHERE oid = 'institution.source_check'::regclass;

-- 2. Who asks and records.
SELECT is(pg_temp.subject('ana', (SELECT val FROM ref WHERE name = 'work'), 's1'), 'Izmišljeni priručnik|none',
  'Ana reads what a check of her source asks');
SELECT matches(pg_temp.subject(a.name, (SELECT val FROM ref WHERE name = 'work'), 's1'), a.code, a.name || ' asks nothing')
FROM (VALUES ('marko', '^ZD403'), ('vesna', '^ZD403'), ('dora', '^ZD403'), ('boris', '^ZD403'), ('tomo', '^ZD403'),
  ('petra', '^ZD403'), ('iva', '^ZD403'), ('anon', '^ZD401'), ('expired', '^ZD401'), ('closed', '^ZD401')) AS a (name, code);
SELECT matches(pg_temp.record_check(a.name, (SELECT val FROM ref WHERE name = 'work'), 's1', 'found'), a.code,
  a.name || ' records nothing')
FROM (VALUES ('marko', '^ZD403'), ('vesna', '^ZD403'), ('dora', '^ZD403'), ('boris', '^ZD403'), ('tomo', '^ZD403'),
  ('petra', '^ZD403'), ('iva', '^ZD403'), ('anon', '^ZD401'), ('expired', '^ZD401'), ('closed', '^ZD401')) AS a (name, code);
SELECT is(pg_temp.checks('ana', (SELECT val FROM ref WHERE name = 'work')), 'none', 'before the first check there is none');
SELECT is(pg_temp.record_check('ana', (SELECT val FROM ref WHERE name = 'work'), c.source, c.outcome, c.retraction), 'recorded',
  'Ana records ' || c.outcome)
FROM (VALUES (1, 's1', 'not_found', NULL), (2, 's1', 'unavailable', NULL), (3, 's2', 'weak', NULL),
  (4, 's2', 'not_indexed', NULL), (5, 's1', 'found', 'retracted')) AS c (n, source, outcome, retraction);
SELECT matches(pg_temp.record_check('ana', (SELECT val FROM ref WHERE name = 'work'), 's1', c.outcome, c.retraction), '^ZD422', c.what)
FROM (VALUES ('probable', NULL, 'an unknown outcome'), (NULL, NULL, 'no outcome'),
  ('found', 'withdrawn', 'an unknown retraction'), ('weak', 'concern', 'a retraction of a source that was not found')
) AS c (outcome, retraction, what);
SELECT matches(pg_temp.record_check('ana', c.doc, c.source, 'found'), '^ZD403', c.what)
FROM (VALUES ('doc-a', 's1', 'a source of another work of the same student'), ('doc-nema', 's1', 'an unknown work'),
  (NULL, 's1', 'no work'), ('doc-a', 'work', 'an unknown source')) AS c (doc, source, what);

-- 3. Who reads.
SELECT is(pg_temp.checks(a.name, (SELECT val FROM ref WHERE name = 'work')),
  'aaaa|not_found,aaaa|unavailable,bbbb|weak,bbbb|not_indexed,aaaa|found|retracted', a.name || ' reads every check, oldest first')
FROM (VALUES ('ana'), ('marko')) AS a (name);
SELECT matches(pg_temp.checks(a.name, (SELECT val FROM ref WHERE name = 'work')), a.code, a.name || ' reads nothing')
FROM (VALUES ('vesna', '^ZD403'), ('dora', '^ZD403'), ('boris', '^ZD403'), ('tomo', '^ZD403'), ('petra', '^ZD403'),
  ('iva', '^ZD403'), ('anon', '^ZD401'), ('expired', '^ZD401'), ('closed', '^ZD401'), ('unknown', '^ZD401')) AS a (name, code);
SELECT is(pg_temp.record_check('ana', 'doc-a', 's3', 'found'), 'recorded', 'Ana checks a source of her course work');
SELECT is(pg_temp.checks(a.name, 'doc-a'), 'cccc|found', a.name || ' reads the checks of the course work')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT matches(pg_temp.checks(a.name, 'doc-a'), '^ZD403', a.name || ' reads no checks of the course work')
FROM (VALUES ('marko'), ('dora'), ('boris'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT matches(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.source_check'), '^42501', a.name || ' has no direct read')
FROM (VALUES ('ana'), ('marko'), ('iva')) AS a (name);

-- 4. A check is not changed, and outlives its source.
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', c.statement), 'ZD409: source check is immutable', c.what)
FROM (VALUES ($$ UPDATE institution.source_check SET outcome = 'found' RETURNING 'x' $$, 'no check is changed'),
  ($$ DELETE FROM institution.source_check RETURNING 'x' $$, 'no check is deleted')) AS c (statement, what);
SELECT throws_ok('TRUNCATE institution.source_check', 'ZD409', 'source check is immutable', 'the table is not truncated');
SELECT is(pg_temp.ask('ana', 'SELECT institution.delete_work_source({zm1}, {s2})::text'), 'true', 'Ana removes a source');
SELECT is(pg_temp.checks('marko', (SELECT val FROM ref WHERE name = 'work')),
  'aaaa|not_found,aaaa|unavailable,bbbb|weak,bbbb|not_indexed,aaaa|found|retracted', 'its checks stay');
SELECT matches(pg_temp.record_check('ana', (SELECT val FROM ref WHERE name = 'work'), 's2', 'found'), '^ZD403', 'it cannot be checked again');

-- 5. The bounds: 50 checks of a source, 2000 of a work.
CREATE FUNCTION pg_temp.fill(p_source uuid, p_count integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO institution.source_check (institution_id, assignment_id, student_id, source_id, outcome)
    SELECT c.institution_id, c.assignment_id, c.student_id, p_source, 'weak'
      FROM (SELECT * FROM institution.source_check WHERE source_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' LIMIT 1) c,
        generate_series(1, p_count);
  RESET ROLE;
END
$$;
SELECT pg_temp.fill('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 48);
SELECT is(pg_temp.record_check('ana', 'doc-a', 's3', 'found'), 'recorded', 'the 50th check of a source is recorded');
SELECT matches(pg_temp.record_check('ana', 'doc-a', 's3', 'found'), '^ZD422', 'the 51st is not');
SELECT matches(pg_temp.subject('ana', 'doc-a', 's3'), '^ZD422', 'and nothing is asked for it');
INSERT INTO ref VALUES ('s4', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd');
SELECT is(pg_temp.save('z1', 's4'), 'ok', 'Ana saves another source');
SELECT pg_temp.fill('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 1949);
SELECT is(pg_temp.record_check('ana', 'doc-a', 's4', 'found'), 'recorded', 'the 2000th check of a work is recorded');
SELECT matches(pg_temp.record_check('ana', 'doc-a', 's4', 'found'), '^ZD422', 'the 2001st is not');
SELECT is(pg_temp.record_check('ana', (SELECT val FROM ref WHERE name = 'work'), 's1', 'found'), 'recorded', 'another work is not affected');

-- 6. The exit package of the institution holds the table.
SELECT matches(pg_get_functiondef('app.institution_exit_sources()'::regprocedure), 'institution\.source_check''', 'the exit package names the table');

SELECT * FROM finish();
ROLLBACK;
