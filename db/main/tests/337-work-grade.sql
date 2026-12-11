-- NF-N-OCJENA-SRV: the working grade of a graded work (collaboration.work_grade). Only the teacher
-- of the work sets it, only after submission, by the course's grade scale (1 to 5 while the course
-- has none); a change needs a reason and is a new row of the history, which the teacher reads
-- whole. The student owner reads nothing before the first publication and then only the published
-- rows; a publication needs a published justification. Another teacher, a co-mentor by work
-- grant, an administrator and a student of another course are refused and see no value. The
-- grade is never computed from the rubric or the evidence, and grading changes neither.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 is not.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000337e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000337e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Boris is a student of another course (K2) and a co-mentor of Ana's Z1 work by work grant.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
RESET ROLE;

CREATE FUNCTION pg_temp.put(p_actor text, p_doc text, p_grade text, p_reason text, p_publish boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT collaboration.put_work_grade(%L, %L, %L, %L)::text $q$,
    p_doc, p_grade, p_reason, p_publish));
$$;

-- The teacher's history: previous>grade/reason/published, oldest first.
CREATE FUNCTION pg_temp.history(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(coalesce(previous_grade, '-') || '>' || grade || '/' || coalesce(reason, '-')
                          || '/' || published, ' ' ORDER BY recorded_at, id)
          FROM collaboration.read_work_grade_history(%L) $q$, p_doc));
$$;

-- The student's published history: previous>grade/reason, oldest first.
CREATE FUNCTION pg_temp.read(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(coalesce(previous_grade, '-') || '>' || grade || '/' || coalesce(reason, '-'),
                          ' ' ORDER BY published_at, id)
          FROM collaboration.read_work_grade(%L) $q$, p_doc));
$$;

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.document_revision) AS revisions,
       (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') AS doc_hash;

-- Storage: forced RLS, no runtime grant on the table, only the three entry points callable.
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          'work grades have forced RLS under the identity role')
  FROM pg_class WHERE oid = 'collaboration.work_grade'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'collaboration.work_grade', p) $$,
  'runtime roles cannot read or modify work grades directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.put_work_grade(text,text,text,boolean)',
         'collaboration.read_work_grade_history(text)',
         'collaboration.read_work_grade(text)',
         'collaboration.work_grade_teacher(text)',
         'collaboration.work_grade_chain(text,uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.put_work_grade(text,text,text,boolean)'),
            ('ductus_app:collaboration.read_work_grade_history(text)'),
            ('ductus_app:collaboration.read_work_grade(text)') $$,
  'only the application role calls the entry points; the helpers are closed');

-- Before any grade nobody reads a value.
SELECT is(pg_temp.history('vesna', 'doc-a'), NULL, 'before a grade the teacher reads an empty history');
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'before a grade the student reads nothing');

-- Refusals: no relation, no value (C-23).
SELECT is(pg_temp.put(actor, 'doc-a', '4', NULL, false), 'ZD403: forbidden', actor || ' may not grade the work')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea'))
       AS actors(actor);
SELECT is(pg_temp.put('vesna', 'doc-missing', '4', NULL, false), 'ZD403: forbidden',
  'an unknown work is refused the same way');
SELECT is(pg_temp.put('vesna', 'doc-b', '4', NULL, false), 'ZD403: forbidden',
  'a work of another institution is refused the same way');
SELECT matches(pg_temp.put('anon', 'doc-a', '4', NULL, false), '^ZD401', 'grading needs an active session');
SELECT is(pg_temp.put('vesna', 'doc-d', '4', NULL, false), 'ZD409: not submitted',
  'a work that is not submitted is not graded');
SELECT is(pg_temp.put('vesna', 'doc-a', grade, reason, publish), 'ZD422: invalid input',
  'invalid grade refused: ' || what)
  FROM (VALUES ('grade 0', '0', NULL::text, false), ('grade 6', '6', NULL, false),
               ('decimal grade', '4.5', NULL, false), ('points', '87', NULL, false),
               ('null grade', NULL, NULL, false), ('null publish', '4', NULL, NULL::boolean),
               ('pass on a 1 to 5 scale', 'pass', NULL, false), ('blank reason', '4', '   ', false))
       AS bad(what, grade, reason, publish);

-- A rubric mark is never turned into a grade.
SELECT is(pg_temp.ask('vesna', $$ SELECT level::text
    FROM collaboration.save_work_rubric_mark('doc-a', 'topic', 2::smallint, NULL) $$),
  '2', 'the teacher marks a rubric level');
SELECT is((SELECT count(*) FROM collaboration.work_grade), 0::bigint,
  'no grade is computed from the rubric or from refused calls');

-- The first grade is a working draft: the student does not see it.
SELECT is(pg_temp.put('vesna', 'doc-a', '4', NULL, false), 'true', 'the teacher sets a first grade without a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', 'Drugi razlog.', false), 'false', 'the same grade again is a retry');
SELECT is(pg_temp.history('vesna', 'doc-a'), '->4/-/false', 'the teacher reads the draft grade');
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'the student sees no grade before its publication');
SELECT is(pg_temp.history(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read the history')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra')) AS actors(actor);
SELECT is(pg_temp.read(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read the student grade')
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS actors(actor);

-- A change needs a reason.
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, false), 'ZD422: invalid input', 'a change without a reason is refused');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', 'Izmišljeni razlog promjene.', false), 'true', 'a change with a reason is stored');

-- Publication needs a published justification.
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, true), 'ZD409: no justification',
  'the grade is not published without a published justification');
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'a refused publication shows nothing');
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'the teacher publishes the justification');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, true), 'true', 'the grade is published with the justification');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, true), 'false', 'publishing again is a retry');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, false), 'false', 'a published grade is not withdrawn by a draft');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3/-', 'the student reads the published grade');
SELECT is(pg_temp.ask('ana', $$ SELECT (assessment_publication_id = (
      SELECT id FROM collaboration.read_assessment_publication('doc-a')))::text
    FROM collaboration.read_work_grade('doc-a') $$),
  'true', 'the published grade names the justification it was published with');

-- A later draft stays with the teacher; its publication needs a reason against the shown grade.
SELECT is(pg_temp.put('vesna', 'doc-a', '5', 'Ponovni pregled.', false), 'true', 'the teacher drafts a new grade');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3/-', 'the student still reads only the published grade');
SELECT is(pg_temp.put('vesna', 'doc-a', '5', NULL, true), 'ZD422: invalid input',
  'publishing a different grade than the shown one needs a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '5', 'Ispravak nakon pregleda.', true), 'true',
  'the corrected grade is published with a reason');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3/- 3>5/Ispravak nakon pregleda.',
  'the student reads the published history: old and new value and the reason');
SELECT is(pg_temp.history('vesna', 'doc-a'),
  '->4/-/false 4>3/Izmišljeni razlog promjene./false 3>3/-/true 3>5/Ponovni pregled./false 5>5/Ispravak nakon pregleda./true',
  'the teacher reads the whole history, drafts included');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(DISTINCT author_id)::text || '/' || bool_and(author_id = {vesna})::text
    FROM collaboration.read_work_grade_history('doc-a') $$),
  '1/true', 'every row names who wrote it');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.read_work_grade('doc-a')
    WHERE reason LIKE '%Ponovni pregled%' $$), '0', 'an unpublished draft reason never reaches the student');
SELECT throws_ok(
  $$ UPDATE collaboration.work_grade SET grade = '1' WHERE document_id = 'doc-a' $$,
  'ZD409', 'work grade is append-only', 'even the owner role cannot change a grade row');

-- The course's grade scale decides the allowed values.
INSERT INTO institution.course_assessment (institution_id, course_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'));
INSERT INTO institution.course_grade_band (institution_id, course_id, grade, min_points)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 'pass', NULL), (pg_temp.id('fak_a'), pg_temp.id('k1'), 'fail', NULL);
SELECT is(pg_temp.put('vesna', 'doc-a', '4', 'Ljestvica.', false), 'ZD422: invalid input',
  'a grade outside the course scale is refused');
SELECT is(pg_temp.put('vesna', 'doc-a', 'pass', 'Prolaz po ljestvici kolegija.', false), 'true',
  'a grade of the course scale is stored');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3/- 3>5/Ispravak nakon pregleda.', 'the draft is not shown');

-- A seminar group teacher of the work grades; a teacher of another group does not.
INSERT INTO ref VALUES ('g1', '00000000-0000-4000-8000-000000337b01');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Prva grupa', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
SELECT is(pg_temp.put('marko', 'doc-a', 'fail', 'Nedopušteno.', false), 'ZD403: forbidden',
  'the seminar teacher of another group may not grade');
SELECT is(pg_temp.history('marko', 'doc-a'), 'ZD403: forbidden', 'nor read the history');

-- Grading changed neither the submission nor the evidence.
SELECT ok((SELECT count(*) FROM evidence.submission) = u.submissions
          AND (SELECT count(*) FROM evidence.document_revision) = u.revisions
          AND (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') = u.doc_hash,
          'the submission and the evidence are as they were')
  FROM untouched u;

-- The orphan sweep removes the grades of a work that is gone, unless held.
INSERT INTO collaboration.work_grade (
  institution_id, document_id, assignment_id, owner_id, author_id, grade, published
)
SELECT pg_temp.id('fak_a'), document_id, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), '4', false
  FROM (VALUES ('doc-grade-free'), ('doc-grade-held')) AS orphan(document_id);
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'work', 'doc-grade-held', 'Predmet 337/1', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '1', 'the sweep counts and removes the unheld orphan grade');
SELECT bag_eq(
  $$ SELECT document_id FROM collaboration.work_grade WHERE document_id LIKE 'doc-grade-%' $$,
  $$ VALUES ('doc-grade-held') $$, 'a hold on the work protects its grade');
SELECT is((SELECT count(*) FROM collaboration.work_grade WHERE document_id = 'doc-a'), 6::bigint,
  'the grades of an existing work stay');

SELECT * FROM finish();
ROLLBACK;
