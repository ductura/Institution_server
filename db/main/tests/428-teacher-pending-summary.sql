-- NTE-PLO-1-SRV (20261227100000): what waits for a teacher, for "Što danas". Only the teacher of
-- the work reads it (C-23): another teacher, the student, another institution, a role without a
-- confirmation and no session get nothing. An anonymously graded assignment gives no name. No
-- message text and no student account id is returned, and a read writes nothing. Every person,
-- document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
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

-- 4. A submitted work waits, also with a grade the student does not see yet.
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

-- 7. One submission of a student's work: requested an hour ago, against the deadline of the
-- current version of the assignment. A first attempt also makes the document.
CREATE FUNCTION pg_temp.submit(p_document text, p_assignment text, p_student text, p_attempt integer DEFAULT 1)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_version integer;
  v_due timestamptz;
  v_request uuid := gen_random_uuid();
BEGIN
  SELECT v.version_no, v.due_at INTO STRICT v_version, v_due
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE a.id = pg_temp.id(p_assignment);
  SET CONSTRAINTS ALL DEFERRED;
  IF p_attempt = 1 THEN
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES ('project-' || p_document, pg_temp.id('fak_a'), pg_temp.id(p_assignment), pg_temp.id(p_student));
    INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
    VALUES (p_document, pg_temp.id('fak_a'), 'project-' || p_document, pg_temp.id(p_student), pg_temp.h('d'));
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
    VALUES (p_document, pg_temp.id('fak_a'), 0, NULL, pg_temp.id(p_student), pg_temp.h('d')),
           (p_document, pg_temp.id('fak_a'), 1, 0, pg_temp.id(p_student), pg_temp.h('e'));
  END IF;
  INSERT INTO evidence.submission_request (
    id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
    revision, content_hash, requested_at, attempt)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id(p_assignment), v_version, 'project-' || p_document,
          p_document, pg_temp.id(p_student), 1, pg_temp.h('e'), now() - interval '1 hour', p_attempt);
  INSERT INTO evidence.submission (
    submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
    artifact_hash, requested_at, due_at, recorded_at)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id(p_student), pg_temp.id(p_assignment), v_version, 1,
          pg_temp.h('e'), now() - interval '1 hour', v_due, now() - interval '59 minutes');
  SET CONSTRAINTS ALL IMMEDIATE;
END
$$;
CREATE FUNCTION pg_temp.works(p_actor text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, $$ SELECT coalesce(string_agg(document_id, ',' ORDER BY document_id), '-')
    FROM app.teacher_pending_works() $$)
$f$;
CREATE FUNCTION pg_temp.questions(p_actor text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, $$ SELECT coalesce(string_agg(document_id, ',' ORDER BY document_id), '-')
    FROM app.teacher_pending_questions() $$)
$f$;

-- 8. A leader of a seminar group reads the works and questions of the group only: Marko leads the
-- group of Ana; Dora studies in the same course outside it.
SELECT pg_temp.submit('doc-dora', 'z1', 'dora');
SELECT is(pg_temp.ask('dora', $$ SELECT sender_role FROM collaboration.create_work_message('doc-dora', 'Izmišljeno pitanje izvan grupe?') $$),
  'student', 'Dora asks');
INSERT INTO ref VALUES ('ga', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.assign_group_student({ga}, {ana}) $$), '1',
  'fixture: Ana is in the group');
SELECT is(pg_temp.works('marko') || ' ' || pg_temp.questions('marko'), '- -', 'before he leads it, Marko reads nothing');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.assign_group_teacher({ga}, {marko}) $$), '1',
  'fixture: Marko leads the group');
SELECT is(pg_temp.works('marko'), 'doc-a', 'the group leader reads the work of the group, not of Dora');
SELECT is(pg_temp.questions('marko'), 'doc-a', 'and the question of the group, not of Dora');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM institution.teacher_pending_deadline_requests() $$), '0',
  'the deadline requests stay with the teacher of the course');
SELECT is(pg_temp.works('vesna') || ' ' || pg_temp.questions('vesna'), 'doc-a,doc-dora doc-a,doc-dora',
  'the teacher of the course reads both');

-- 9. A published grade takes the work off the list; the other work still waits.
WITH shown AS (
  INSERT INTO collaboration.assessment_publication (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels, feedback)
  VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1, '[]', 'Izmišljeno obrazloženje.')
  RETURNING id)
INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id, grade, published, assessment_publication_id)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), '4', true, id FROM shown;
SELECT is(pg_temp.works('vesna'), 'doc-dora', 'a work with a published grade no longer waits');
SELECT is(pg_temp.works('marko'), '-', 'nor for the group leader');

-- 10. A withdrawn submission does not wait, the next one does, and a returned one does not.
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
INSERT INTO evidence.submission_withdrawal (
  id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at, due_at, key_id, key_version,
  signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), s.due_at, 'key-a', '1',
       now(), '{}', pg_temp.sha('{}')
  FROM evidence.submission s WHERE s.principal_id = pg_temp.id('dora');
SELECT is(pg_temp.works('vesna'), '-', 'a withdrawn work does not wait');
SELECT pg_temp.submit('doc-dora', 'z1', 'dora', 2);
SELECT is(pg_temp.works('vesna'), 'doc-dora', 'submitted again, it waits once');
INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-dora', pg_temp.id('vesna'), 'Izmišljena napomena.'
  FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
 WHERE s.principal_id = pg_temp.id('dora') AND q.attempt = 2;
SELECT is(pg_temp.works('vesna'), '-', 'a work returned for revision does not wait');

-- 11. A practice is not graded, so its submitted work does not wait; a graded assignment beside it does.
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
INSERT INTO ref VALUES ('zp', '00000000-0000-4000-8000-000000428a01'), ('zg', '00000000-0000-4000-8000-000000428a02');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
SELECT pg_temp.id(a.name), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), a.practice
  FROM (VALUES ('zp', true), ('zg', false)) AS a (name, practice);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
SELECT pg_temp.id(n), 1, upper(n), 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
       'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
  FROM unnest(ARRAY['zp', 'zg']) AS n;
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT pg_temp.submit('doc-practice', 'zp', 'dora');
SELECT pg_temp.submit('doc-graded', 'zg', 'dora');
SELECT is(pg_temp.works('vesna'), 'doc-graded', 'the practice does not wait, the graded work does');

-- 12. A mentor reads the work and question of the own mentorship; submitted after the deadline it is late.
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('zm1'), 2, 'ZM1', 'Upute za izmišljeni mentorski rad.', 'master_thesis', now() - interval '2 days',
        now() - interval '1 day', 'partially_allowed', '{proofreading}', 'extended', false, pg_temp.id('marko'));
UPDATE institution.assignment SET current_version = 2 WHERE id = pg_temp.id('zm1');
SELECT pg_temp.submit('doc-thesis', 'zm1', 'ana');
SELECT is(pg_temp.ask('ana', $$ SELECT sender_role FROM collaboration.create_work_message('doc-thesis', 'Izmišljeno pitanje mentoru?') $$),
  'student', 'Ana asks her mentor');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(document_id || ':' || after_deadline, ',') FROM app.teacher_pending_works() $$),
  'doc-thesis:true', 'the mentor reads the thesis, submitted after its deadline');
SELECT is(pg_temp.questions('marko'), 'doc-a,doc-thesis', 'and its question, beside the one of the group');
SELECT is(pg_temp.works('vesna'), 'doc-graded', 'a teacher who does not mentor it reads no thesis');
UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.works('marko'), '-', 'an ended mentorship gives nothing');

SELECT * FROM finish();
ROLLBACK;
