-- NF-N-OBRAZ-SRV: published rubric levels and justification of a graded work
-- (collaboration.assessment_publication). Only the teacher of the work publishes, only after
-- submission; only the student owner reads, and nothing before the first publication. A
-- publication is appended, never changed: a correction names the one it replaces. Private
-- marks and notes (D-130) never reach the student; the submission and the evidence stay as
-- they were. Another teacher, a co-mentor by work grant, an administrator and a student of
-- another course are refused.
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
       ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('e')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000336e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at,
       (SELECT z1_due FROM due),
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000336e01';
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

CREATE FUNCTION pg_temp.publish(p_actor text, p_doc text, p_version integer, p_levels jsonb, p_feedback text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT rubric_version || '/' || selected_levels::text || '/' || coalesce(feedback, '-')
               || '/' || created
          FROM collaboration.publish_assessment(%L, %L, %L, %L) $q$,
    p_doc, p_version, p_levels, p_feedback));
$$;

CREATE FUNCTION pg_temp.drafts(p_actor text, p_assignment text, p_version integer, p_items jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(document_id || ':' || selected_levels::text || '/' || coalesce(feedback, '-')
                          || '/' || created, ' ')
          FROM collaboration.publish_assessment_drafts({%s}, %L, %L) $q$,
    p_assignment, p_version, p_items));
$$;

CREATE FUNCTION pg_temp.read(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT rubric_version || '/' || selected_levels::text || '/' || coalesce(feedback, '-')
               || '/' || (replaces_id IS NOT NULL)
          FROM collaboration.read_assessment_publication(%L) $q$, p_doc));
$$;

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.submission_request) AS requests,
       (SELECT count(*) FROM evidence.document_revision) AS revisions,
       (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') AS doc_hash;

-- Storage: forced RLS, no runtime grant on the table, only the three entry points callable.
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          'assessment publications have forced RLS under the identity role')
  FROM pg_class WHERE oid = 'collaboration.assessment_publication'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'collaboration.assessment_publication', p) $$,
  'runtime roles cannot read or modify assessment publications directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.publish_assessment(text,integer,jsonb,text)',
         'collaboration.publish_assessment_drafts(uuid,integer,jsonb)',
         'collaboration.read_assessment_publication(text)',
         'collaboration.publish_assessment_one(text,integer,jsonb,text)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.publish_assessment(text,integer,jsonb,text)'),
            ('ductus_app:collaboration.publish_assessment_drafts(uuid,integer,jsonb)'),
            ('ductus_app:collaboration.read_assessment_publication(text)') $$,
  'only the application role calls the entry points; the shared body is closed');

-- A private mark with a private note (D-130): the teacher's draft level.
SELECT is(pg_temp.ask('vesna', $$ SELECT note
    FROM collaboration.save_work_rubric_mark('doc-a', 'topic', 2::smallint, 'Privatna bilješka.') $$),
  'Privatna bilješka.', 'the teacher saves a private mark on the graded work');

-- Before any publication the student reads nothing.
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'before publication the student sees nothing');

-- Refusals of the publication.
SELECT is(pg_temp.publish(actor, 'doc-a', 0, '[{"criterionId":"topic","level":1}]', 'Obrazloženje.'),
  'ZD403: forbidden', actor || ' may not publish on the work')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'))
       AS actors(actor);
SELECT is(pg_temp.publish('vesna', 'doc-missing', 0, '[]', 'Obrazloženje.'),
  'ZD403: forbidden', 'an unknown work is refused the same way');
SELECT matches(pg_temp.publish('anon', 'doc-a', 0, '[]', 'Obrazloženje.'), '^ZD401',
  'publication needs an active session');
SELECT is(pg_temp.publish('vesna', 'doc-d', 0, '[]', 'Obrazloženje.'),
  'ZD409: not submitted', 'a work that is not submitted is not published');
SELECT is(pg_temp.publish('vesna', 'doc-a', 0, data, feedback),
  'ZD422: invalid input', 'invalid publication refused: ' || what)
  FROM (VALUES ('null JSON', 'null'::jsonb, 'Obrazloženje.'),
               ('no level or justification', '[]'::jsonb, NULL),
               ('blank justification', '[]'::jsonb, '  '),
               ('points in input', '[{"criterionId":"topic","level":1,"points":3}]'::jsonb, NULL),
               ('unknown criterion', '[{"criterionId":"drugo","level":1}]'::jsonb, NULL),
               ('level as text', '[{"criterionId":"topic","level":"1"}]'::jsonb, NULL),
               ('level out of range', '[{"criterionId":"topic","level":3}]'::jsonb, NULL),
               ('repeated criterion', '[{"criterionId":"topic","level":0},{"criterionId":"topic","level":1}]'::jsonb, NULL))
       AS bad(what, data, feedback);
SELECT is(pg_temp.publish('vesna', 'doc-a', 1, '[]', 'Obrazloženje.'),
  'ZD409: conflict', 'a rubric version that is not the current one is refused');
SELECT is(pg_temp.read('ana', 'doc-a'), NULL, 'refused publications leave nothing for the student');

-- A practice work stays on its own path.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('practice', '00000000-0000-4000-8000-000000336a01');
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
SELECT is(pg_temp.publish('vesna', 'doc-practice', 0, '[]', 'Obrazloženje.'),
  'ZD403: forbidden', 'a practice work is not published as an assessment');
SELECT is(pg_temp.read('ana', 'doc-practice'), 'ZD403: forbidden',
  'a practice work is not read as an assessment');
SELECT is(pg_temp.ask('vesna', $$ SELECT rubric_version::text
    FROM collaboration.publish_exercise_rubric('doc-practice', 0, '[]', 'Vježba.') $$),
  '0', 'the practice publication still works on its own path');

-- The first publication, in rubric order, with the teacher's own justification.
SELECT is(pg_temp.publish('vesna', 'doc-a', 0,
    '[{"criterionId":"sources","level":1},{"criterionId":"topic","level":2}]', 'Prvo obrazloženje.'),
  '0/[{"level": 2, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Prvo obrazloženje./true',
  'the teacher publishes selected levels and the justification in rubric order');
SELECT is(pg_temp.read('ana', 'doc-a'),
  '0/[{"level": 2, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Prvo obrazloženje./false',
  'the student owner reads exactly the published levels and justification');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.read_assessment_publication('doc-a')
    WHERE selected_levels::text LIKE '%Privatna%' OR feedback LIKE '%Privatna%' $$),
  '0', 'the private note never reaches the student');
SELECT is(pg_temp.read(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read the publication')
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS actors(actor);
SELECT matches(pg_temp.read('expired', 'doc-a'), '^ZD401', 'reading needs an active session');

-- A retry with the same content adds nothing.
SELECT is(pg_temp.publish('vesna', 'doc-a', 0,
    '[{"criterionId":"topic","level":2},{"criterionId":"sources","level":1}]', 'Prvo obrazloženje.'),
  '0/[{"level": 2, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Prvo obrazloženje./false',
  'the same content again is a retry, whatever the order of the levels');
SELECT is((SELECT count(*) FROM collaboration.assessment_publication WHERE document_id = 'doc-a'),
  1::bigint, 'a retry stores nothing new');

-- A correction is a new publication that names the earlier one; the earlier one stays.
SELECT is(pg_temp.publish('vesna', 'doc-a', 0, '[{"criterionId":"topic","level":1}]', 'Ispravljeno obrazloženje.'),
  '0/[{"level": 1, "criterionId": "topic"}]/Ispravljeno obrazloženje./true', 'the teacher publishes a correction');
SELECT is(pg_temp.read('ana', 'doc-a'),
  '0/[{"level": 1, "criterionId": "topic"}]/Ispravljeno obrazloženje./true',
  'the student reads the latest publication, marked as a correction');
SELECT is((SELECT count(*) FROM collaboration.assessment_publication a
            JOIN collaboration.assessment_publication b ON b.id = a.replaces_id
           WHERE a.document_id = 'doc-a' AND b.feedback = 'Prvo obrazloženje.'),
  1::bigint, 'the correction names the earlier publication, which is kept');
SELECT throws_ok(
  $$ UPDATE collaboration.assessment_publication SET feedback = 'Izmijenjeno.' WHERE document_id = 'doc-a' $$,
  'ZD409', 'assessment publication is append-only', 'even the owner role cannot change a publication');
SELECT is(pg_temp.ask('vesna', $$ SELECT level || '/' || note
    FROM collaboration.list_work_rubric('doc-a') WHERE criterion_id = 'topic' $$),
  '2/Privatna bilješka.', 'publishing leaves the private mark as it was');

-- Several prepared drafts at once: the teacher's marked levels and the justification sent.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000336e02', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-d',
        'doc-d', pg_temp.id('dora'), 1, pg_temp.h('e'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at,
       (SELECT z1_due FROM due),
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000336e02';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
-- The practice work above and this submission are the test's own rows.
UPDATE untouched SET submissions = submissions + 1, requests = requests + 1, revisions = revisions + 1;
SELECT is(pg_temp.ask('vesna', $$ SELECT note
    FROM collaboration.save_work_rubric_mark('doc-d', 'method', 0::smallint, 'Samo za mene.') $$),
  'Samo za mene.', 'the teacher saves a private mark on the second work');
SELECT is(pg_temp.drafts(actor, 'z1', 0, '[{"documentId":"doc-d","feedback":"Obrazloženje."}]'),
  'ZD403: forbidden', actor || ' may not publish drafts')
  FROM (VALUES ('ana'), ('marko'), ('iva'), ('boris'), ('petra')) AS actors(actor);
SELECT is(pg_temp.drafts('vesna', 'z2', 0, '[{"documentId":"doc-d","feedback":"Obrazloženje."}]'),
  'ZD403: forbidden', 'a work of another assignment is refused');
SELECT is(pg_temp.drafts('vesna', 'z1', 0, items),
  'ZD422: invalid input', 'invalid drafts refused: ' || what)
  FROM (VALUES ('empty list', '[]'::jsonb), ('not a list', '{}'::jsonb),
               ('extra key', '[{"documentId":"doc-d","feedback":null,"grade":5}]'::jsonb),
               ('missing justification key', '[{"documentId":"doc-d"}]'::jsonb),
               ('repeated work', '[{"documentId":"doc-d","feedback":null},{"documentId":"doc-d","feedback":null}]'::jsonb))
       AS bad(what, items);
SELECT is(pg_temp.drafts('vesna', 'z1', 0,
    '[{"documentId":"doc-d","feedback":"Obrazloženje za Doru."},{"documentId":"doc-missing","feedback":null}]'),
  'ZD403: forbidden', 'one work that may not be published refuses all');
SELECT is(pg_temp.read('dora', 'doc-d'), NULL, 'a refused call publishes nothing');
SELECT is(pg_temp.drafts('vesna', 'z1', 0,
    '[{"documentId":"doc-d","feedback":"Obrazloženje za Doru."},{"documentId":"doc-a","feedback":"Ispravljeno obrazloženje."}]'),
  'doc-d:[{"level": 0, "criterionId": "method"}]/Obrazloženje za Doru./true doc-a:[{"level": 2, "criterionId": "topic"}]/Ispravljeno obrazloženje./true',
  'drafts publish the marked levels without the private notes, each work once');
SELECT is(pg_temp.drafts('vesna', 'z1', 0,
    '[{"documentId":"doc-d","feedback":"Obrazloženje za Doru."},{"documentId":"doc-a","feedback":"Ispravljeno obrazloženje."}]'),
  'doc-d:[{"level": 0, "criterionId": "method"}]/Obrazloženje za Doru./false doc-a:[{"level": 2, "criterionId": "topic"}]/Ispravljeno obrazloženje./false',
  'the same drafts again are idempotent');
SELECT is((SELECT count(*) FROM collaboration.assessment_publication WHERE document_id IN ('doc-a', 'doc-d')),
  4::bigint, 'the retry of the drafts stored nothing new');
SELECT is(pg_temp.read('dora', 'doc-d'), '0/[{"level": 0, "criterionId": "method"}]/Obrazloženje za Doru./false',
  'the second student reads her own publication');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM collaboration.read_assessment_publication('doc-d')
    WHERE feedback LIKE '%Samo za mene%' $$), '0', 'the private note of the draft stays private');
SELECT is(pg_temp.drafts('vesna', 'z1', 0, '[{"documentId":"doc-a","feedback":null}]'),
  'doc-a:[{"level": 2, "criterionId": "topic"}]/-/true', 'a draft can be published without a justification');

-- Publishing changed neither the submission nor the evidence.
SELECT ok((SELECT count(*) FROM evidence.submission) = u.submissions
          AND (SELECT count(*) FROM evidence.submission_request) = u.requests
          AND (SELECT count(*) FROM evidence.document_revision) = u.revisions
          AND (SELECT current_content_hash FROM evidence.document WHERE id = 'doc-a') = u.doc_hash,
          'the submission and the evidence are as they were')
  FROM untouched u;

-- A newer rubric version: the student keeps reading the version the publication was made on.
SELECT is(pg_temp.ask('vesna', format(
    $$ SELECT version FROM app.publish_assignment_rubric({z1}, 0, %L::jsonb) $$,
    jsonb_build_array(jsonb_build_object('id', 'tema', 'title', 'Izmišljeni kriterij', 'levels',
      jsonb_build_array(jsonb_build_object('label', 'Niže', 'descriptor', ''),
                        jsonb_build_object('label', 'Srednje', 'descriptor', ''),
                        jsonb_build_object('label', 'Više', 'descriptor', '')))))), '1',
  'the teacher sets a new rubric version');
SELECT is(pg_temp.publish('vesna', 'doc-a', 0, '[]', 'Zastarjelo.'), 'ZD409: conflict',
  'a publication on the old version is refused');
SELECT is(pg_temp.publish('vesna', 'doc-a', 1, '[{"criterionId":"tema","level":2}]', NULL),
  '1/[{"level": 2, "criterionId": "tema"}]/-/true', 'levels on the new version are published');
SELECT is(pg_temp.ask('ana', $$ SELECT rubric_version || '/' || (criteria -> 0 ->> 'id')
    FROM collaboration.read_assessment_publication('doc-a') $$),
  '1/tema', 'the student reads the criteria of the version the publication was made on');

-- A seminar group teacher of the work publishes; another group's teacher does not.
INSERT INTO ref VALUES ('g1', '00000000-0000-4000-8000-000000336b01');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Prva grupa', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
SELECT is(pg_temp.publish('marko', 'doc-d', 1, '[]', 'Obrazloženje grupe.'),
  '1/[]/Obrazloženje grupe./true', 'the seminar teacher of the work publishes');
SELECT is(pg_temp.publish('marko', 'doc-a', 1, '[]', 'Nedopušteno.'),
  'ZD403: forbidden', 'the seminar teacher of another group may not publish');

-- The orphan sweep removes the publications of a work that is gone, unless held.
INSERT INTO collaboration.assessment_publication (
  institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels, feedback
)
SELECT pg_temp.id('fak_a'), document_id, pg_temp.id('z1'), pg_temp.id(owner_name), pg_temp.id('vesna'),
       0, '[]'::jsonb, 'Izmišljena objava.'
  FROM (VALUES ('doc-assessment-free', 'ana'), ('doc-assessment-held', 'ana')) AS orphan(document_id, owner_name);
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'work', 'doc-assessment-held', 'Predmet 336/1', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '1', 'the sweep counts and removes the unheld orphan publication');
SELECT bag_eq(
  $$ SELECT document_id FROM collaboration.assessment_publication WHERE document_id LIKE 'doc-assessment-%' $$,
  $$ VALUES ('doc-assessment-held') $$, 'a hold on the work protects its publication');
SELECT matches(pg_temp.read('ana', 'doc-a'), '^1/', 'the publication of an existing work stays');

SELECT * FROM finish();
ROLLBACK;
