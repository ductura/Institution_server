-- NTE-PLO-1-SRV (20261227100000): what waits for a teacher, for "Što danas". Only the teacher of
-- the work reads it (C-23): another teacher, the student, another institution, a role without a
-- confirmation and no session get nothing. An anonymously graded assignment gives no name. No
-- message text and no student account id is returned, and a read writes nothing. Every person,
-- document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. Catalogue: definers; the helpers are not the web role's, the three reads are.
SELECT is((SELECT count(*) FROM pg_proc WHERE pronamespace IN ('app'::regnamespace, 'institution'::regnamespace) AND prosecdef
            AND proname IN ('submitted_works_of_assignment', 'teacher_pending_assignments',
              'teacher_pending_works', 'teacher_pending_deadline_requests', 'teacher_pending_questions')),
  5::bigint, 'all five run as their owner');
SELECT ok(NOT has_function_privilege('ductus_app', 'app.submitted_works_of_assignment(uuid)', 'EXECUTE')
      AND NOT has_function_privilege('ductus_app', 'app.teacher_pending_assignments()', 'EXECUTE'),
  'the web role calls neither helper');
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE')
      AND NOT has_function_privilege('ductus_test_stranger', f, 'EXECUTE'), f || ': the web role only')
  FROM unnest(ARRAY['app.teacher_pending_works()', 'institution.teacher_pending_deadline_requests()',
                    'app.teacher_pending_questions()']) AS f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
      AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'no owner keeps CREATE after the migration');

-- 2. Nothing waits yet. A student's question and a pending request appear.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.teacher_pending_works() $$), '0',
  'no submission, no work to grade');
SELECT is(pg_temp.ask('ana', $$ SELECT sender_role FROM collaboration.create_work_message('doc-a', 'Izmišljeno pitanje?') $$),
  'student', 'Ana asks');
INSERT INTO institution.deadline_request (institution_id, assignment_id, student_id, kind, proposed_at, reason)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'extension', now() + interval '40 days',
        'Izmišljeni razlog.');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(document_id, ',') FROM app.teacher_pending_questions() $$),
  'doc-a', 'the teacher sees the unanswered conversation');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || ':' || title, ',') FROM institution.teacher_pending_deadline_requests() $$),
  'extension:Z1', 'and the pending request with the title of the current version');

-- 3. An answer closes the question; a later message opens it again.
SELECT is(pg_temp.ask('vesna', $$ SELECT sender_role FROM collaboration.create_work_message('doc-a', 'Izmišljeni odgovor.') $$),
  'teacher', 'Vesna answers');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.teacher_pending_questions() $$), '0',
  'an answered conversation does not wait');
SELECT is(pg_temp.ask('ana', $$ SELECT sender_role FROM collaboration.create_work_message('doc-a', 'Još jedno izmišljeno pitanje?') $$),
  'student', 'Ana asks again');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.teacher_pending_questions() $$), '1',
  'it waits again');

-- 4. A submitted work waits until its grade is published.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at)
VALUES ('00000000-0000-4000-8000-000000428e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000428e01';
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.ask('vesna', $$ SELECT document_id || ':' || after_deadline || ':' || grade_draft FROM app.teacher_pending_works() $$),
  'doc-a:false:false', 'the submitted work waits');
INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade, published)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), '4', false);
SELECT is(pg_temp.ask('vesna', $$ SELECT grade_draft::text FROM app.teacher_pending_works() $$), 'true',
  'an unpublished grade still waits, marked as a draft');

-- 5. Nobody else reads a row: another teacher, the student, a classmate, another institution.
SELECT is(pg_temp.ask('marko', format($q$ SELECT count(*) FROM %s() $q$, f)), '0', 'marko gets nothing from ' || f)
  FROM unnest(ARRAY['app.teacher_pending_works', 'institution.teacher_pending_deadline_requests', 'app.teacher_pending_questions']) AS f;
SELECT is(pg_temp.ask('petra', format($q$ SELECT count(*) FROM %s() $q$, f)), '0', 'petra gets nothing from ' || f)
  FROM unnest(ARRAY['app.teacher_pending_works', 'institution.teacher_pending_deadline_requests', 'app.teacher_pending_questions']) AS f;
SELECT matches(pg_temp.ask(a, format($q$ SELECT count(*) FROM %s() $q$, f)), '^ZD403', a || ' is refused by ' || f)
  FROM unnest(ARRAY['ana', 'dora', 'tomo', 'nina']) AS a
 CROSS JOIN unnest(ARRAY['app.teacher_pending_works', 'institution.teacher_pending_deadline_requests', 'app.teacher_pending_questions']) AS f;
SELECT matches(pg_temp.ask('anon', format($q$ SELECT count(*) FROM %s() $q$, f)), '^ZD401', f || ' needs a session')
  FROM unnest(ARRAY['app.teacher_pending_works', 'institution.teacher_pending_deadline_requests', 'app.teacher_pending_questions']) AS f;

-- 6. Anonymous grading hides the name in all three.
CREATE FUNCTION pg_temp.names() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask('vesna', $$
    SELECT string_agg(coalesce(x.given_name, '-'), ',') FROM (
      SELECT given_name FROM app.teacher_pending_works()
      UNION ALL SELECT given_name FROM institution.teacher_pending_deadline_requests()
      UNION ALL SELECT given_name FROM app.teacher_pending_questions()) x $$)
$f$;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'Ana', 'Izmišljena')
ON CONFLICT DO NOTHING;
SELECT is(pg_temp.names(), 'Ana,Ana,Ana', 'the names are there while grading is not anonymous');
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.names(), '-,-,-', 'and are gone while it is');

SELECT * FROM finish();
ROLLBACK;
