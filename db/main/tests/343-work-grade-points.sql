-- OCJ-BODOVI-SRV: points next to the working grade (collaboration.work_grade.points and
-- max_points). Only the teacher of the work writes them, explicitly, 0 to 1000 with at most one
-- decimal and never above the most; they are never computed from the rubric or the evidence. They
-- share the grade's append-only history: the first points need no reason, a change or removal
-- does; the four-argument call keeps the latest points. The student sees points only on published
-- rows; an administrator, another teacher, a co-mentor and a student of another course see none,
-- and a practice work is refused like for the grade.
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
VALUES ('00000000-0000-4000-8000-000000343e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000343e01';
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

CREATE FUNCTION pg_temp.put(p_actor text, p_doc text, p_grade text, p_reason text, p_publish boolean,
                            p_points numeric, p_max numeric)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT collaboration.put_work_grade(%L, %L, %L, %L, %L::numeric, %L::numeric)::text $q$,
    p_doc, p_grade, p_reason, p_publish, p_points, p_max));
$$;
-- The four-argument call, without points.
CREATE FUNCTION pg_temp.put4(p_actor text, p_doc text, p_grade text, p_reason text, p_publish boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT collaboration.put_work_grade(%L, %L, %L, %L)::text $q$,
    p_doc, p_grade, p_reason, p_publish));
$$;

-- The teacher's history: previous points>grade points/published, oldest first; '-' for none.
CREATE FUNCTION pg_temp.history(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(coalesce(previous_points || '/' || previous_max_points, '-') || '>' || grade
                          || ' ' || coalesce(points || '/' || max_points, '-') || '/' || published,
                          ' | ' ORDER BY recorded_at, id)
          FROM collaboration.read_work_grade_history(%L) $q$, p_doc));
$$;

-- The student's published history, the same shape without published.
CREATE FUNCTION pg_temp.read(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(coalesce(previous_points || '/' || previous_max_points, '-') || '>' || grade
                          || ' ' || coalesce(points || '/' || max_points, '-'),
                          ' | ' ORDER BY published_at, id)
          FROM collaboration.read_work_grade(%L) $q$, p_doc));
$$;

-- Storage and entry points: the new columns are on the closed table; only the application role
-- calls the six-argument entry point and nobody the shared writer.
SELECT ok(relrowsecurity AND relforcerowsecurity, 'work grades with points keep forced RLS')
  FROM pg_class WHERE oid = 'collaboration.work_grade'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) p
      WHERE has_column_privilege(r, 'collaboration.work_grade', 'points', p)
         OR has_column_privilege(r, 'collaboration.work_grade', 'max_points', p) $$,
  'runtime roles cannot read or write points directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.put_work_grade(text,text,text,boolean,numeric,numeric)',
         'collaboration.put_work_grade(text,text,text,boolean)',
         'collaboration.write_work_grade(text,text,text,boolean,boolean,numeric,numeric)',
         'collaboration.work_grade_chain(text,uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.put_work_grade(text,text,text,boolean,numeric,numeric)'),
            ('ductus_app:collaboration.put_work_grade(text,text,text,boolean)') $$,
  'only the application role calls the entry points; the writer and the chain are closed');

-- Refusals: no relation, no value (C-23); before submission nothing is stored.
SELECT is(pg_temp.put(actor, 'doc-a', '4', NULL, false, 12, 20), 'ZD403: forbidden',
  actor || ' may not write points')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea'))
       AS actors(actor);
SELECT is(pg_temp.put('vesna', 'doc-missing', '4', NULL, false, 12, 20), 'ZD403: forbidden',
  'an unknown work is refused the same way');
SELECT is(pg_temp.put('vesna', 'doc-b', '4', NULL, false, 12, 20), 'ZD403: forbidden',
  'a work of another institution is refused the same way');
SELECT matches(pg_temp.put('anon', 'doc-a', '4', NULL, false, 12, 20), '^ZD401', 'points need an active session');
SELECT is(pg_temp.put('vesna', 'doc-d', '4', NULL, false, 12, 20), 'ZD409: not submitted',
  'a work that is not submitted gets no points');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', NULL, false, points, max), 'ZD422: invalid input',
  'invalid points refused: ' || what)
  FROM (VALUES ('points without most', 12::numeric, NULL::numeric), ('most without points', NULL, 20),
               ('negative points', -1, 20), ('above the most', 21, 20), ('most zero', 0, 0),
               ('most above 1000', 10, 1000.5), ('two decimals', 12.25, 20),
               ('most with two decimals', 12, 20.05)) AS bad(what, points, max);

-- A rubric mark is never turned into points.
SELECT is(pg_temp.ask('vesna', $$ SELECT level::text
    FROM collaboration.save_work_rubric_mark('doc-a', 'topic', 2::smallint, NULL) $$),
  '2', 'the teacher marks a rubric level');
SELECT is((SELECT count(*) FROM collaboration.work_grade), 0::bigint,
  'no grade or points are computed from the rubric or from refused calls');

-- The first points need no reason, also next to a grade already written.
SELECT is(pg_temp.put4('vesna', 'doc-a', '4', NULL, false), 'true', 'the teacher sets a grade without points');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', NULL, false, 17.5, 20), 'true',
  'the first points need no reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', 'Ponovo.', false, 17.50, 20.0), 'false',
  'the same grade and points again are a retry');
SELECT is(pg_temp.put4('vesna', 'doc-a', '4', NULL, false), 'false',
  'the call without points keeps them, so the same grade is a retry');
SELECT is(pg_temp.history('vesna', 'doc-a'), '->4 -/false | ->4 17.5/20.0/false',
  'the teacher reads the points as written, with the history');
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'the student sees no points before a publication');
SELECT is(pg_temp.history(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read the points')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra')) AS actors(actor);
SELECT is(pg_temp.read(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read the student view')
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS actors(actor);

-- A change or removal of points needs a reason; the call without points keeps them.
SELECT is(pg_temp.put('vesna', 'doc-a', '4', NULL, false, 18, 20), 'ZD422: invalid input',
  'a change of points without a reason is refused');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', NULL, false, 17.5, 25), 'ZD422: invalid input',
  'a change of the most without a reason is refused');
SELECT is(pg_temp.put('vesna', 'doc-a', '4', 'Izmišljeni ispravak bodova.', false, 18, 20), 'true',
  'a change of points with a reason is stored');
SELECT is(pg_temp.put4('vesna', 'doc-a', '3', 'Izmišljena promjena ocjene.', false), 'true',
  'a grade change without points is stored');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, false, NULL, NULL), 'ZD422: invalid input',
  'removing points without a reason is refused');

-- Publication: the student reads the points of published rows only.
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'the teacher publishes the justification');
SELECT is(pg_temp.put4('vesna', 'doc-a', '3', NULL, true), 'true', 'the grade is published with its points');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3 18.0/20.0', 'the student reads the published points');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', 'Ponovni pregled.', false, 19.5, 20), 'true',
  'the teacher drafts new points');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3 18.0/20.0', 'the student does not see draft points');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, true, 19.5, 20), 'ZD422: invalid input',
  'publishing other points than the shown ones needs a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', 'Ispravak bodova.', true, 19.5, 20), 'true',
  'the corrected points are published with a reason');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', 'Bodovi se ne vode.', true, NULL, NULL), 'true',
  'the teacher removes the points with a reason');
SELECT is(pg_temp.read('ana', 'doc-a'), '->3 18.0/20.0 | 18.0/20.0>3 19.5/20.0 | 19.5/20.0>3 -',
  'the student reads the published history: old and new points');
SELECT is(pg_temp.history('vesna', 'doc-a'),
  '->4 -/false | ->4 17.5/20.0/false | 17.5/20.0>4 18.0/20.0/false | 18.0/20.0>3 18.0/20.0/false | '
  '18.0/20.0>3 18.0/20.0/true | 18.0/20.0>3 19.5/20.0/false | 19.5/20.0>3 19.5/20.0/true | '
  '19.5/20.0>3 -/true',
  'the teacher reads the whole history of grade and points, drafts included');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.read_work_grade('doc-a')
    WHERE reason LIKE '%Ponovni pregled%' $$), '0', 'an unpublished draft reason never reaches the student');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', NULL, false, 1000, 1000), 'true',
  'after a removal the next points are first points again, up to 1000');
SELECT is(pg_temp.put('vesna', 'doc-a', '3', 'Najmanje.', false, 0, 0.1), 'true',
  'zero points of a tenth are allowed');

-- Rows are append-only and the table itself bounds the points.
SELECT throws_ok(
  $$ UPDATE collaboration.work_grade SET points = 1 WHERE document_id = 'doc-a' $$,
  'ZD409', 'work grade is append-only', 'even the owner role cannot change points');
SELECT throws_ok(
  $$ INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id,
       author_id, grade, published, points, max_points)
     VALUES (pg_temp.id('fak_a'), 'doc-x', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
             '4', false, 21, 20) $$,
  '23514', NULL, 'points above the most are refused by the table');

-- Nothing is ever computed from points: no function of the schema reads them but the chain.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace
        AND p.prosrc ~ '\mmax_points\M'
        AND p.proname NOT IN ('work_grade_chain', 'write_work_grade', 'read_work_grade_history',
                              'read_work_grade', 'put_work_grade') $$,
  'no other function reads the points (no sum, average or rank)');

-- A practice work is refused like for the grade.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM collaboration.read_work_grade_history('doc-a') $$),
  '10', 'the graded work has its history');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('practice', '00000000-0000-4000-8000-000000343a01');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
VALUES (pg_temp.id('practice'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
VALUES (pg_temp.id('practice'), 1, 'Vježba', 'Izmišljena uputa.', 'essay', now(),
        now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-practice', pg_temp.id('fak_a'), pg_temp.id('practice'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-practice', pg_temp.id('fak_a'), 'project-practice', pg_temp.id('ana'), pg_temp.h('p'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-practice', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('p'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.put('vesna', 'doc-practice', '3', NULL, false, 5, 10), 'ZD403: forbidden',
  'a practice work gets no points');
SELECT is(pg_temp.history('vesna', 'doc-practice'), 'ZD403: forbidden', 'nor are points read on it');
SELECT is(pg_temp.read('ana', 'doc-practice'), 'ZD403: forbidden', 'nor does its student read points');

SELECT * FROM finish();
ROLLBACK;
