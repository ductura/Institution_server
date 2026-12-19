-- NTE-KLG-1-SRV (20261225510000): app.assignment_work_activity gives, per work
-- of an assignment the caller may read, the minute of the current revision and
-- whether a grade entry exists. Only the readers app.assignment_works allows
-- (C-23); the owner, a classmate, another institution and no session get
-- nothing. No text, hash or grade value; no access-log row. Every person,
-- document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE log_before AS SELECT count(*) AS n FROM audit.access_log;
GRANT SELECT ON log_before TO PUBLIC;

-- 1. Catalogue: the helper is not the web role's; the read is, and both are definers.
SELECT ok(NOT has_function_privilege('ductus_app', 'app.assignment_work_heads(uuid)', 'EXECUTE'),
  'the web role does not call the heads helper');
SELECT ok(has_function_privilege('ductus_app', 'app.assignment_work_activity(uuid)', 'EXECUTE'),
  'the web role calls the activity read');
SELECT ok(NOT has_function_privilege('ductus_test_stranger', 'app.assignment_work_activity(uuid)', 'EXECUTE'),
  'a stranger role does not');
SELECT is((SELECT array_agg(prosecdef ORDER BY proname) FROM pg_proc
            WHERE proname IN ('assignment_work_heads', 'assignment_work_activity')),
  ARRAY[true, true], 'both run as their owner');

-- 2. Vesna, the course teacher, reads Ana's work: a minute, no grade yet.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(document_id || ':' || graded, ',' ORDER BY document_id)
                                    FROM app.assignment_work_activity({z1}) $$),
  'doc-a:false', 'the course teacher sees each work of the assignment, ungraded');
SELECT is(pg_temp.ask('vesna', $$ SELECT (last_activity_at = date_trunc('minute', last_activity_at))::text
                                    FROM app.assignment_work_activity({z1}) WHERE document_id = 'doc-a' $$),
  'true', 'the time is cut to the minute');
SELECT is(pg_temp.ask('vesna', $$ SELECT last_activity_at::text FROM app.assignment_work_activity({z1}) WHERE document_id = 'doc-a' $$),
  (SELECT date_trunc('minute', r.created_at)::text FROM evidence.document_revision r
     JOIN evidence.document d ON d.id = r.document_id AND r.revision = d.current_revision WHERE d.id = 'doc-a'),
  'and is that of the current revision');

-- 3. A grade entry, published or not, makes graded true.
INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade, published)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), '4', false);
SELECT is(pg_temp.ask('vesna', $$ SELECT graded::text FROM app.assignment_work_activity({z1}) WHERE document_id = 'doc-a' $$),
  'true', 'an unpublished working grade counts as graded');

-- 4. No one else: the owner, a classmate, another institution, no session.
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM app.assignment_work_activity({z1}) $$), '0',
  a.name || ' gets no row')
FROM (VALUES ('ana'), ('dora'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM app.assignment_work_activity({z1}) $$), '^ZD401',
  'reading needs a session');
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.assignment_work_heads({z1}) $$), '^42501',
  'the web role cannot call the helper directly');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.assignment_work_activity('00000000-0000-4000-8000-0000000000ff') $$), '0',
  'an unknown assignment gives no row');

-- 5. A read of a list without content writes no access-log row.
SELECT is((SELECT count(*) FROM audit.access_log), (SELECT n FROM log_before),
  'the read leaves no access-log row');

SELECT * FROM finish();
ROLLBACK;
