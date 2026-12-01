BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('exercise', '00000000-0000-4000-8000-000000307a01');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
VALUES (pg_temp.id('exercise'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
VALUES (pg_temp.id('exercise'), 1, 'Vježba', 'Izmišljena uputa.', 'essay', now(),
        now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-exercise', pg_temp.id('fak_a'), pg_temp.id('exercise'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-exercise', pg_temp.id('fak_a'), 'project-exercise', pg_temp.id('ana'), pg_temp.h('d')),
       ('doc-exercise-peer', pg_temp.id('fak_a'), 'project-exercise', pg_temp.id('ana'), pg_temp.h('e'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-exercise', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('d')),
       ('doc-exercise-peer', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('e'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

CREATE FUNCTION pg_temp.publish(p_actor text, p_doc text, p_version integer, p_levels jsonb, p_feedback text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT rubric_version || '/' || selected_levels::text || '/' || coalesce(feedback, '-')
          FROM collaboration.publish_exercise_rubric(%L, %L, %L, %L) $q$,
    p_doc, p_version, p_levels, p_feedback));
$$;

CREATE FUNCTION pg_temp.read_publication(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT rubric_version || '/' || selected_levels::text || '/' || coalesce(feedback, '-')
          FROM collaboration.read_exercise_rubric(%L) $q$, p_doc));
$$;

CREATE FUNCTION pg_temp.read_definition(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $definition$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT version || '/' || criteria::text
          FROM collaboration.read_exercise_rubric_definition(%L) $q$, p_doc));
$definition$;

CREATE FUNCTION pg_temp.criterion(p_id text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'title', 'Izmišljeni kriterij', 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Niže', 'descriptor', ''),
    jsonb_build_object('label', 'Srednje', 'descriptor', ''),
    jsonb_build_object('label', 'Više', 'descriptor', '')));
$$;

SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          'published feedback has forced RLS under the identity role')
  FROM pg_class WHERE oid = 'collaboration.exercise_rubric_publication'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'collaboration.exercise_rubric_publication', p) $$,
  'runtime roles cannot read or modify publication storage directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.publish_exercise_rubric(text,integer,jsonb,text)',
         'collaboration.read_exercise_rubric(text)',
         'collaboration.read_exercise_rubric_definition(text)']) f WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.publish_exercise_rubric(text,integer,jsonb,text)'),
            ('ductus_app:collaboration.read_exercise_rubric(text)'),
            ('ductus_app:collaboration.read_exercise_rubric_definition(text)') $$,
  'only the application role can call through to the relationship checks');

SELECT is(pg_temp.ask('vesna', $$ SELECT note
    FROM collaboration.save_work_rubric_mark('doc-exercise', 'topic', 2::smallint, 'Privatno.') $$),
  'Privatno.', 'teacher may still save her private rubric mark');
SELECT is(pg_temp.read_definition('vesna', 'doc-exercise'), '0/[]',
  'teacher reads the default practice definition without the private mark');
SELECT is(pg_temp.read_definition(actor, 'doc-exercise'), 'ZD403: forbidden',
  actor || ' may not read the definition of this practice work')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('nina'), ('petra'), ('tomo')) AS actors(actor);
SELECT is(pg_temp.read_definition('vesna', doc), 'ZD403: forbidden', 'no definition for ' || doc)
  FROM (VALUES ('doc-a'), ('doc-missing')) AS docs(doc);
SELECT matches(pg_temp.read_definition('expired', 'doc-exercise'), '^ZD401',
  'reading a definition needs an active session');
SELECT is(pg_temp.read_publication('ana', 'doc-exercise'), NULL,
  'private teacher mark is absent from the student publication before explicit publication');
SELECT is(pg_temp.publish('vesna', 'doc-a', 0, '[{"criterionId":"topic","level":0}]', NULL),
  'ZD403: forbidden', 'teacher cannot publish on an ordinary assignment');
SELECT is(pg_temp.read_publication('ana', 'doc-a'),
  'ZD403: forbidden', 'student cannot read this exercise surface on an ordinary assignment');
SELECT is(pg_temp.publish('vesna', 'doc-missing', 0, '[{"criterionId":"topic","level":0}]', NULL),
  'ZD403: forbidden', 'nonexistent work is refused');
SELECT is(pg_temp.publish(actor, 'doc-exercise', 0, '[{"criterionId":"topic","level":0}]', NULL),
  'ZD403: forbidden', actor || ' may not publish on the exercise')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('nina'), ('petra'), ('tomo')) AS actors(actor);
SELECT matches(pg_temp.publish('anon', 'doc-exercise', 0, '[]', 'Bilješka.'),
  '^ZD401', 'publication needs an active session');
SELECT matches(pg_temp.read_publication('expired', 'doc-exercise'), '^ZD401', 'reading needs an active session');

SELECT is(pg_temp.publish('vesna', 'doc-exercise', 0, data, feedback),
  'ZD422: invalid input', 'invalid explicit publication refused: ' || what)
  FROM (VALUES ('null JSON', 'null'::jsonb, 'Bilješka.'),
               ('no feedback or level', '[]'::jsonb, NULL),
               ('empty feedback', '[]'::jsonb, '  '),
               ('rank in input', '[{"criterionId":"topic","level":1,"rank":1}]'::jsonb, NULL),
               ('unexpected criterion', '[{"criterionId":"drugo","level":1}]'::jsonb, NULL),
               ('unexpected level', '[{"criterionId":"topic","level":"1"}]'::jsonb, NULL),
               ('missing level', '[{"criterionId":"topic"}]'::jsonb, NULL),
               ('duplicate criterion', '[{"criterionId":"topic","level":0},{"criterionId":"topic","level":1}]'::jsonb, NULL))
       AS bad(what, data, feedback);

SELECT is(pg_temp.publish('vesna', 'doc-exercise', 0,
    '[{"criterionId":"sources","level":1},{"criterionId":"topic","level":0}]', 'Objavljena povratna informacija.'),
  '0/[{"level": 0, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Objavljena povratna informacija.',
  'explicit selections are published in rubric order, using supplied feedback instead of a private note');
SELECT is(pg_temp.read_publication('ana', 'doc-exercise'),
  '0/[{"level": 0, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Objavljena povratna informacija.',
  'student owner sees exactly the selected levels and separate public feedback');
SELECT is(pg_temp.read_publication('ana', 'doc-exercise-peer'), NULL,
  'publication is scoped to the exact work of this student and exercise');
SELECT is(pg_temp.read_publication(actor, 'doc-exercise'),
  'ZD403: forbidden', actor || ' may not read the student publication')
  FROM (VALUES ('dora'), ('vesna'), ('nina'), ('petra'), ('tomo')) AS actors(actor);
SELECT is(pg_temp.ask('vesna', $$ SELECT level || '/' || note
    FROM collaboration.list_work_rubric('doc-exercise') WHERE criterion_id = 'topic' $$),
  '2/Privatno.', 'explicit publication does not alter the private mark');
CREATE TEMP TABLE before_retry AS SELECT published_at
  FROM collaboration.exercise_rubric_publication WHERE document_id = 'doc-exercise';
SELECT is(pg_temp.publish('vesna', 'doc-exercise', 0,
    '[{"criterionId":"topic","level":0},{"criterionId":"sources","level":1}]', 'Objavljena povratna informacija.'),
  '0/[{"level": 0, "criterionId": "topic"}, {"level": 1, "criterionId": "sources"}]/Objavljena povratna informacija.',
  'a same-content retry keeps the original response even if levels arrive in another order');
SELECT is((SELECT published_at FROM collaboration.exercise_rubric_publication WHERE document_id = 'doc-exercise'),
  (SELECT published_at FROM before_retry), 'same-content retry leaves publication time unchanged');

SELECT is(pg_temp.ask('vesna', format(
    $$ SELECT version FROM app.publish_assignment_rubric({exercise}, 0, %L::jsonb) $$,
    jsonb_build_array(pg_temp.criterion('tema')))), '1', 'teacher creates a newer rubric definition');
SELECT is(pg_temp.publish('vesna', 'doc-exercise', 0, '[]', 'Zastarjela povratna informacija.'),
  'ZD409: conflict', 'publication refuses a stale rubric version');
SELECT matches(pg_temp.read_publication('ana', 'doc-exercise'), '^0/',
  'the previous publication is still tied to its rubric while nothing newer is published');
SELECT is(pg_temp.publish('vesna', 'doc-exercise', 1, '[{"criterionId":"tema","level":2}]', NULL),
  '1/[{"level": 2, "criterionId": "tema"}]/-', 'selected levels can be published without feedback');
SELECT is(pg_temp.ask('vesna', format(
    $$ SELECT version FROM app.publish_assignment_rubric({exercise}, 1, %L::jsonb) $$,
    jsonb_build_array(pg_temp.criterion('ton')))), '2', 'teacher replaces the rubric with a different criterion');
SELECT is(pg_temp.read_definition('vesna', 'doc-exercise'),
  '2/' || jsonb_build_array(pg_temp.criterion('ton'))::text,
  'the exercise definition reads only the current criterion version');
SELECT is(pg_temp.ask('ana', $$ SELECT rubric_version || '/' || (criteria -> 0 ->> 'id')
    FROM collaboration.read_exercise_rubric('doc-exercise') $$),
  '1/tema', 'latest publication returns the immutable historical definition it used');
SELECT is(pg_temp.publish('vesna', 'doc-exercise', 2, '[]', 'Samo povratna informacija.'),
  '2/[]/Samo povratna informacija.', 'separate feedback can be published without selecting levels');
SELECT is(pg_temp.read_publication('ana', 'doc-exercise'),
  '2/[]/Samo povratna informacija.', 'student reads the latest explicitly published version');

-- A seminar teacher gets the same work-specific access as for private marks.
INSERT INTO ref VALUES ('exercise-g1', '00000000-0000-4000-8000-000000307b01'),
                       ('exercise-g2', '00000000-0000-4000-8000-000000307b02');
UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now()
 WHERE user_id = pg_temp.id('nina') AND role = 'teacher';
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Prva grupa', pg_temp.id('vesna')),
       (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Druga grupa', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna')),
       (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna')),
       (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
SELECT is(pg_temp.publish('marko', 'doc-exercise', 2, '[{"criterionId":"ton","level":1}]', 'Objava grupe.'),
  '2/[{"level": 1, "criterionId": "ton"}]/Objava grupe.',
  'a teacher of the work through its seminar group can publish without course teacher membership');
SELECT is(pg_temp.read_definition('marko', 'doc-exercise'),
  '2/' || jsonb_build_array(pg_temp.criterion('ton'))::text,
  'seminar teacher reads the current rubric through the exact work');
SELECT is(pg_temp.read_definition(actor, 'doc-exercise'), 'ZD403: forbidden',
  actor || ' may not read the definition through another group or institution')
  FROM (VALUES ('nina'), ('petra')) AS actors(actor);
SELECT is(pg_temp.read_publication('ana', 'doc-exercise'),
  '2/[{"level": 1, "criterionId": "ton"}]/Objava grupe.', 'the owner sees the seminar group publication');
SELECT is(pg_temp.publish(actor, 'doc-exercise', 2, '[]', 'Nedopuštena objava.'),
  'ZD403: forbidden', actor || ' cannot publish through another group or institution')
  FROM (VALUES ('nina'), ('petra')) AS actors(actor);
SELECT is(pg_temp.publish('marko', 'doc-a', 0, '[]', 'Nedopuštena objava.'),
  'ZD403: forbidden', 'a seminar teacher cannot publish feedback on an ordinary work');
UPDATE institution.seminar_group_teacher SET valid_to = now()
 WHERE group_id = pg_temp.id('exercise-g1') AND user_id = pg_temp.id('marko') AND valid_to IS NULL;
SELECT is(pg_temp.publish('marko', 'doc-exercise', 2, '[]', 'Nedopuštena objava.'),
  'ZD403: forbidden', 'ending the teacher group place removes publication access');
SELECT is(pg_temp.read_definition('marko', 'doc-exercise'), 'ZD403: forbidden',
  'ending the teacher group place removes definition access');
INSERT INTO institution.seminar_group_teacher (
  group_id, course_id, institution_id, user_id, assigned_by, valid_from
)
VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'),
        pg_temp.id('vesna'), now() + interval '1 second');
SELECT is(pg_temp.publish('marko', 'doc-exercise', 2, '[]', 'Nedopuštena objava.'),
  'ZD403: forbidden', 'a later group place cannot reach older work');
SELECT is(pg_temp.read_definition('marko', 'doc-exercise'), 'ZD403: forbidden',
  'a later group place cannot read the definition of older work');

-- An active mentor has the same definition projection for an actual practice work.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('exercise-mentorship', '00000000-0000-4000-8000-000000307c01'),
                       ('exercise-mentor-assignment', '00000000-0000-4000-8000-000000307c02');
INSERT INTO institution.faculty_work_rule (
  institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed
)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 'prohibited', '{}', 'basic', false);
INSERT INTO institution.faculty_rule_version (
  institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin
)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 1, 'prohibited', '{}', 'basic', false, 'operator');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('exercise-mentorship'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('ana'), 'master_thesis');
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by, is_practice)
VALUES (pg_temp.id('exercise-mentor-assignment'), pg_temp.id('exercise-mentorship'),
        pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
VALUES (pg_temp.id('exercise-mentor-assignment'), 1, 'Vježba s mentorom', 'Izmišljena uputa.', 'master_thesis',
        now(), now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-exercise-mentor', pg_temp.id('fak_a'), pg_temp.id('exercise-mentor-assignment'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-exercise-mentor', pg_temp.id('fak_a'), 'project-exercise-mentor', pg_temp.id('ana'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-exercise-mentor', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('d'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.read_definition('vesna', 'doc-exercise-mentor'), '0/[]',
  'an active mentor reads the definition of the named practice work');
SELECT is(pg_temp.read_definition('ana', 'doc-exercise-mentor'), 'ZD403: forbidden',
  'the owner has no teacher definition access for a mentorship work');
UPDATE institution.mentorship SET ended_at = now() + interval '1 second'
 WHERE id = pg_temp.id('exercise-mentorship');
SELECT is(pg_temp.read_definition('vesna', 'doc-exercise-mentor'), 'ZD403: forbidden',
  'an ended mentorship no longer grants definition access');

-- A hold on a work, an owner, or the assignment of a publication protects
-- that work's other collaboration records as well.
INSERT INTO collaboration.exercise_rubric_publication (
  institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels, feedback
)
SELECT pg_temp.id('fak_a'), document_id, pg_temp.id(assignment_name), pg_temp.id(owner_name),
       pg_temp.id(author_name), 0, '[]'::jsonb, 'Izmišljena objava.'
  FROM (VALUES
    ('doc-publication-free', 'exercise', 'ana', 'vesna'),
    ('doc-publication-held-work', 'exercise', 'ana', 'vesna'),
    ('doc-publication-held-owner', 'exercise', 'dora', 'vesna'),
    ('doc-publication-held-assignment', 'z2', 'nina', 'marko')
  ) AS orphan(document_id, assignment_name, owner_name, author_name);
INSERT INTO collaboration.work_item_seen (institution_id, document_id, item_kind, item_id, viewer_id)
VALUES (pg_temp.id('fak_a'), 'doc-publication-held-assignment', 'message',
        '00000000-0000-4000-8000-000000307a02', pg_temp.id('boris'));

INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'work', 'doc-publication-held-work', 'Predmet 307/1', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 307/2', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'assignment', pg_temp.id('z2')::text, 'Predmet 307/3', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '1', 'purge counts and removes the unheld orphan publication');
SELECT bag_eq(
  $$ SELECT document_id FROM collaboration.exercise_rubric_publication WHERE document_id LIKE 'doc-publication-%' $$,
  $$ VALUES ('doc-publication-held-work'), ('doc-publication-held-owner'), ('doc-publication-held-assignment') $$,
  'work, student, and assignment holds protect each orphan publication');
SELECT is((SELECT count(*) FROM collaboration.work_item_seen WHERE document_id = 'doc-publication-held-assignment'),
  1::bigint, 'a hold matched through the publication also protects the other work records');

UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 307',
  release_reason = 'Predmet zatvoren.' WHERE case_reference LIKE 'Predmet 307/%';
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '4', 'after release, purge counts three publications and the other work record');
SELECT is_empty(
  $$ SELECT document_id FROM collaboration.exercise_rubric_publication WHERE document_id LIKE 'doc-publication-%' $$,
  'no orphan publications remain');
SELECT matches(pg_temp.read_publication('ana', 'doc-exercise'), '^2/',
  'the publication of an existing work stays readable');

SELECT * FROM finish();
ROLLBACK;
