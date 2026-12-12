-- NF-N-PRIGOVOR-SRV: the student's objection to the published assessment of an own graded work
-- (collaboration.assessment_objection) and the teacher's one answer
-- (collaboration.assessment_objection_answer), with the trail audit.assessment_objection_event and
-- the notifications of the kind assessment_objection. Every cell of 20261223180000 is here: forced
-- RLS and no runtime grant on the three tables, only the student owner objects and reads the own,
-- only against the latest publication and within the faculty's period, one open objection at a
-- time, only the teacher of the work reads and answers, an administrator reads only the trail (that
-- an objection exists, never its text), nothing is ever changed, and an objection changes neither
-- the publication nor the submission. Every person, course and text is invented
-- (fixtures/institution.inc: Vesna teaches K1, Marko K2, Ana and Dora study in K1, Boris in K2,
-- Iva administers fak-a, Lea fak-b, Petra and Tomo are of fak-b).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Ana's doc-a on Z1 (K1, Vesna) is submitted; Dora's doc-d on Z1 exists (not submitted).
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
VALUES ('00000000-0000-4000-8000-000000345e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at,
       (SELECT z1_due FROM due),
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000345e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');

-- Helpers: the value of one statement as the actor, or "SQLSTATE: message".
CREATE FUNCTION pg_temp.object(p_actor text, p_doc text, p_publication text, p_body text,
                               p_criterion text, p_node text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT state || '/' || coalesce(criterion_id, '-') || '/' || coalesce(node_id::text, '-')
          FROM collaboration.post_assessment_objection(%L, %L::uuid, %L, %L, %L::uuid) $q$,
    p_doc, p_publication, p_body, p_criterion, p_node));
$$;
CREATE FUNCTION pg_temp.own(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(state || ':' || coalesce(answer, '-'), ' ' ORDER BY created_at, id), '')
          FROM collaboration.student_assessment_objections(%L) $q$, p_doc));
$$;
CREATE FUNCTION pg_temp.teacher_list(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(document_id || ':' || state, ' ' ORDER BY created_at, id), '')
          FROM collaboration.teacher_assessment_objections({%s}) $q$, p_assignment));
$$;
CREATE FUNCTION pg_temp.answer(p_actor text, p_assignment text, p_objection uuid, p_outcome text,
                               p_body text, p_correction uuid)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT state || '/' || answer || '/' || (corrected_publication_id IS NOT NULL)
          FROM collaboration.answer_assessment_objection({%s}, %L::uuid, %L, %L, %L::uuid) $q$,
    p_assignment, p_objection, p_outcome, p_body, p_correction));
$$;
CREATE FUNCTION pg_temp.latest(p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT p.id::text FROM collaboration.assessment_publication p
   WHERE p.document_id = p_doc
     AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_publication n WHERE n.replaces_id = p.id);
$$;
CREATE FUNCTION pg_temp.open_objection(p_doc text) RETURNS uuid LANGUAGE sql AS $$
  SELECT o.id FROM collaboration.assessment_objection o
   WHERE o.document_id = p_doc
     AND NOT EXISTS (SELECT 1 FROM collaboration.assessment_objection_answer a WHERE a.objection_id = o.id);
$$;

-- Storage: forced RLS under the identity role, no runtime grant, only the entry points callable.
SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
          relname || ' has forced RLS under the identity role')
  FROM pg_class WHERE oid IN ('collaboration.assessment_objection'::regclass,
                              'collaboration.assessment_objection_answer'::regclass,
                              'audit.assessment_objection_event'::regclass);
SELECT is_empty(
  $$ SELECT r || ':' || t || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.assessment_objection', 'collaboration.assessment_objection_answer',
                               'audit.assessment_objection_event']) t
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, t, p) $$,
  'runtime roles cannot read or modify objections, answers or their trail directly');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['collaboration.post_assessment_objection(text,uuid,text,text,uuid)',
         'collaboration.student_assessment_objections(text)',
         'collaboration.assessment_objection_window(text)',
         'collaboration.teacher_assessment_objections(uuid)',
         'collaboration.answer_assessment_objection(uuid,uuid,text,text,uuid)',
         'institution.list_assessment_objection_notifications(uuid)',
         'institution.assessment_objection_trail(uuid)',
         'collaboration.latest_assessment_publication(text,uuid)',
         'collaboration.assessment_objection_until(uuid,timestamp with time zone)',
         'collaboration.objection_owner_scope(text)',
         'collaboration.own_assessment_objection_rows(text,uuid,uuid,uuid)',
         'collaboration.objection_teacher_gate(uuid)',
         'collaboration.teacher_assessment_objection_rows(uuid,uuid,uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.post_assessment_objection(text,uuid,text,text,uuid)'),
            ('ductus_app:collaboration.student_assessment_objections(text)'),
            ('ductus_app:collaboration.assessment_objection_window(text)'),
            ('ductus_app:collaboration.teacher_assessment_objections(uuid)'),
            ('ductus_app:collaboration.answer_assessment_objection(uuid,uuid,text,text,uuid)'),
            ('ductus_app:institution.list_assessment_objection_notifications(uuid)'),
            ('ductus_app:institution.assessment_objection_trail(uuid)') $$,
  'only the application role calls the entry points; the helpers are closed');
SELECT is_empty(
  $$ SELECT 1 WHERE pg_get_function_result('institution.assessment_objection_trail(uuid)'::regprocedure)
                    ~ '(body|answer|owner|student|document)' $$,
  'the administrator''s trail has no text, student or work column');
SELECT is((SELECT assessment_objection_days FROM institution.institution_settings
            WHERE institution_id = pg_temp.id('fak_a')), 8, 'the faculty''s period defaults to 8 days');

CREATE TEMP TABLE untouched AS
SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
       (SELECT count(*) FROM evidence.document_revision) AS revisions;

-- Before any publication there is nothing to object to.
SELECT is(pg_temp.object('ana', 'doc-a', '00000000-0000-4000-8000-000000345f01', 'Prigovor.', NULL, NULL),
  'ZD403: forbidden', 'nothing published: no objection');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.assessment_objection_window('doc-a') $$),
  '0', 'nothing published: no period');

SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment('doc-a', 0,
    '[{"criterionId":"topic","level":1},{"criterionId":"sources","level":2}]', 'Izmišljeno obrazloženje.') $$),
  'true', 'the teacher publishes the assessment of doc-a');
CREATE TEMP TABLE pub AS SELECT pg_temp.latest('doc-a') AS first_id,
  (SELECT count(*) FROM collaboration.assessment_publication) AS publications;
GRANT SELECT ON pub TO PUBLIC;

-- Who may not object: everyone but the student owner, the same refusal as an unknown work.
SELECT is(pg_temp.object(actor, 'doc-a', (SELECT first_id FROM pub), 'Prigovor.', NULL, NULL),
  'ZD403: forbidden', actor || ' may not object to Ana''s assessment')
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo'))
       AS actors(actor);
SELECT is(pg_temp.object('ana', 'doc-missing', (SELECT first_id FROM pub), 'Prigovor.', NULL, NULL),
  'ZD403: forbidden', 'an unknown work is refused the same way');
SELECT matches(pg_temp.object('anon', 'doc-a', (SELECT first_id FROM pub), 'Prigovor.', NULL, NULL),
  '^ZD401', 'an objection needs an active session');

-- Invalid input and a publication that is not the latest one.
SELECT is(pg_temp.object('ana', 'doc-a', (SELECT first_id FROM pub), body, criterion, NULL),
  'ZD422: invalid input', 'invalid objection refused: ' || what)
  FROM (VALUES ('blank text', '   ', NULL), ('no text', NULL, NULL),
               ('control character', E'Prigovor\u0007.', NULL),
               ('too long', repeat('a', 2001), NULL),
               ('malformed criterion', 'Prigovor.', 'Tema!'),
               ('criterion not in the publication', 'Prigovor.', 'method')) AS bad(what, body, criterion);
SELECT is(pg_temp.object('ana', 'doc-a', '00000000-0000-4000-8000-000000345f01', 'Prigovor.', NULL, NULL),
  'ZD409: conflict', 'an objection must name the latest publication');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.student_assessment_objections('doc-a') $$),
  '0', 'refused objections store nothing');

-- The student objects, tied to a criterion and a paragraph.
SELECT is(pg_temp.object('ana', 'doc-a', (SELECT first_id FROM pub), 'Smatram da je izvor naveden.', 'sources',
                         '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'),
  'received/sources/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', 'the student owner objects to a criterion and a paragraph');
SELECT ok(pg_temp.ask('ana', $$ SELECT (open_until > now())::text FROM collaboration.assessment_objection_window('doc-a') $$)
          = 'true', 'the period of the latest publication is still open');
SELECT is(pg_temp.object('ana', 'doc-a', (SELECT first_id FROM pub), 'Još jedan prigovor.', NULL, NULL),
  'ZD409: conflict', 'one open objection of a work at a time');
SELECT is(pg_temp.own('ana', 'doc-a'), 'received:-', 'the student reads the own objection as received');
SELECT is(pg_temp.own(actor, 'doc-a'), 'ZD403: forbidden', actor || ' may not read Ana''s objections')
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('iva'), ('boris'), ('tomo')) AS actors(actor);

-- The teachers of the work are told; nobody else.
SELECT bag_eq(
  $$ SELECT u.name FROM institution.notification n JOIN person u ON pg_temp.id(u.name) = n.recipient_id
      WHERE n.kind = 'assessment_objection' $$,
  $$ VALUES ('vesna') $$, 'only the teacher of the work is told of the objection');
SELECT is(pg_temp.ask('vesna', $$ SELECT event || ':' || document_id
    FROM institution.list_assessment_objection_notifications(NULL) $$),
  'filed:doc-a', 'the teacher lists the notification of the new objection');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM institution.list_assessment_objection_notifications(NULL) $$),
  '0', 'a teacher of another course has no such notification');

-- Only the teacher of the work reads the objection; the others of no relation get ZD404.
SELECT is(pg_temp.teacher_list('vesna', 'z1'), 'doc-a:received', 'the teacher of the work lists the objection');
SELECT is(pg_temp.ask('vesna', $$ SELECT body || '/' || criterion_id
    FROM collaboration.teacher_assessment_objections({z1}) $$),
  'Smatram da je izvor naveden./sources', 'the teacher reads the text and the criterion');
SELECT is(pg_temp.teacher_list(actor, 'z1'), 'ZD404: not found', actor || ' may not list the objections of Z1')
  FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('boris'), ('nina'), ('lea'), ('tomo')) AS actors(actor);
SELECT is(pg_temp.teacher_list('vesna', 'z2'), 'ZD404: not found', 'the teacher of K1 may not list another course''s');
SELECT is(pg_temp.teacher_list('vesna', 'z3'), 'ZD404: not found', 'nor another institution''s');

-- The administrator sees that it exists, never what it says.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(action, ',') FROM institution.assessment_objection_trail(NULL) $$),
  'filed', 'the administrator sees that an objection was filed');
SELECT is(pg_temp.ask(actor, $$ SELECT count(*)::text FROM institution.assessment_objection_trail(NULL) $$),
  'ZD403: forbidden', actor || ' may not read the trail')
  FROM (VALUES ('vesna'), ('ana'), ('marko')) AS actors(actor);
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM institution.assessment_objection_trail(NULL) $$),
  '0', 'another institution''s administrator sees nothing of it');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM institution.assessment_objection_trail(
    '00000000-0000-4000-8000-000000345f02') $$), 'ZD404: not found', 'an unknown cursor is refused');

-- The answer: only the teacher of the work, valid, once.
SELECT is(pg_temp.answer(actor, 'z1', pg_temp.open_objection('doc-a'), 'answered', 'Odgovor.', NULL),
  'ZD404: not found', actor || ' may not answer')
  FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('tomo')) AS actors(actor);
SELECT is(pg_temp.answer('vesna', 'z2', pg_temp.open_objection('doc-a'), 'answered', 'Odgovor.', NULL),
  'ZD404: not found', 'the objection of another assignment is not found');
SELECT is(pg_temp.answer('vesna', 'z1', '00000000-0000-4000-8000-000000345f03', 'answered', 'Odgovor.', NULL),
  'ZD404: not found', 'an unknown objection is not found');
SELECT is(pg_temp.answer('vesna', 'z1', pg_temp.open_objection('doc-a'), outcome, body, correction),
  'ZD422: invalid input', 'invalid answer refused: ' || what)
  FROM (VALUES ('unknown outcome', 'rejected', 'Odgovor.', NULL::uuid),
               ('blank text', 'answered', '  ', NULL),
               ('answered with a correction', 'answered', 'Odgovor.', (SELECT first_id FROM pub)::uuid),
               ('corrected without a publication', 'corrected', 'Odgovor.', NULL),
               ('corrected with the objected publication', 'corrected', 'Odgovor.', (SELECT first_id FROM pub)::uuid),
               ('corrected with an unknown publication', 'corrected', 'Odgovor.', '00000000-0000-4000-8000-000000345f04'))
       AS bad(what, outcome, body, correction);
SELECT is(pg_temp.answer('vesna', 'z1', pg_temp.open_objection('doc-a'), 'answered', 'Izvor nije naveden u popisu.', NULL),
  'answered/Izvor nije naveden u popisu./false', 'the teacher answers the objection');
SELECT is(pg_temp.answer('vesna', 'z1', (SELECT id FROM collaboration.assessment_objection WHERE document_id = 'doc-a'),
                         'answered', 'Drugi odgovor.', NULL),
  'ZD409: conflict', 'an objection is answered once');
SELECT is(pg_temp.own('ana', 'doc-a'), 'answered:Izvor nije naveden u popisu.', 'the student reads the answer');
SELECT is(pg_temp.ask('ana', $$ SELECT event FROM institution.list_assessment_objection_notifications(NULL) $$),
  'answered', 'the student is told of the answer');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM institution.list_assessment_objection_notifications(NULL) $$),
  '0', 'another student is told nothing');

-- A second objection, then a corrected assessment linked by the answer.
SELECT is(pg_temp.object('ana', 'doc-a', (SELECT first_id FROM pub), 'Ponovo prigovaram.', 'topic', NULL),
  'received/topic/-', 'after the answer the student may object again');
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment('doc-a', 0,
    '[{"criterionId":"topic","level":2},{"criterionId":"sources","level":2}]', 'Ispravljeno obrazloženje.') $$),
  'true', 'the teacher publishes a correction by hand');
-- The order of corrections is read from the replaces_id chain, never from published_at: a
-- concurrent publication may carry an earlier statement time. Each probe adds a forged row and
-- answers inside a subtransaction that is undone, so nothing of it stays.
CREATE FUNCTION pg_temp.answer_forged(p_replaces uuid, p_at timestamptz) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_pub uuid := '00000000-0000-4000-8000-000000345f05';
  v_result text;
BEGIN
  BEGIN
    INSERT INTO collaboration.assessment_publication (id, institution_id, document_id, assignment_id,
      owner_id, author_id, rubric_version, selected_levels, feedback, replaces_id, published_at)
    SELECT v_pub, p.institution_id, p.document_id, p.assignment_id, p.owner_id, p.author_id,
           p.rubric_version, p.selected_levels, p.feedback, p_replaces, p_at
      FROM collaboration.assessment_publication p WHERE p.id = pg_temp.latest('doc-a')::uuid;
    v_result := pg_temp.answer('vesna', 'z1', pg_temp.open_objection('doc-a'), 'corrected',
                               'Ispravljeno.', v_pub);
    RAISE EXCEPTION 'undo' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    RETURN v_result;
  END;
END
$$;
SELECT is(pg_temp.answer_forged(pg_temp.latest('doc-a')::uuid,
    (SELECT published_at - interval '1 day' FROM collaboration.assessment_publication
      WHERE id = (SELECT first_id FROM pub)::uuid)),
  'corrected/Ispravljeno./true', 'a later link of the chain corrects even with an earlier time');
SELECT is(pg_temp.answer_forged(NULL, statement_timestamp() + interval '1 day'),
  'ZD422: invalid input', 'a publication outside the chain is no correction even with a later time');
SELECT is(pg_temp.open_objection('doc-a') IS NOT NULL, true, 'the probes left the objection open');
SELECT is(pg_temp.answer('vesna', 'z1', pg_temp.open_objection('doc-a'), 'corrected', 'Ispravljeno.',
                         pg_temp.latest('doc-a')::uuid),
  'corrected/Ispravljeno./true', 'the answer links the corrected publication');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(state, ',' ORDER BY created_at, id)
    FROM collaboration.student_assessment_objections('doc-a') $$),
  'answered,corrected', 'the student reads both states');
SELECT is(pg_temp.object('ana', 'doc-a', (SELECT first_id FROM pub), 'Stari prigovor.', NULL, NULL),
  'ZD409: conflict', 'the superseded publication may no longer be objected to');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(action, ',' ORDER BY occurred_at, action)
    FROM institution.assessment_objection_trail(NULL) $$),
  'filed,answered,filed,corrected', 'the trail holds every step');

-- An objection never changes anything else: only the teacher's own correction added a publication.
SELECT is((SELECT count(*) FROM collaboration.assessment_publication), (SELECT publications + 1 FROM pub),
  'objections and answers added no publication');
SELECT ok((SELECT count(*) FROM evidence.submission) = u.submissions
          AND (SELECT count(*) FROM evidence.document_revision) = u.revisions,
          'the submission and the evidence are as they were')
  FROM untouched u;

-- Never changed, never removed by hand.
SELECT throws_ok($$ UPDATE collaboration.assessment_objection SET body = 'Izmijenjeno.' $$,
  'ZD409', 'assessment objection is append-only', 'an objection is never changed');
SELECT throws_ok($$ UPDATE collaboration.assessment_objection_answer SET body = 'Izmijenjeno.' $$,
  'ZD409', 'assessment objection is append-only', 'an answer is never changed');
SELECT throws_ok($$ UPDATE audit.assessment_objection_event SET action = 'filed' $$,
  'ZD403', 'assessment objection event is append-only', 'the trail is never changed');
SELECT throws_ok($$ DELETE FROM audit.assessment_objection_event $$,
  'ZD403', 'assessment objection event is append-only', 'the trail is never removed');
SELECT throws_ok($$ TRUNCATE audit.assessment_objection_event $$,
  'ZD403', 'assessment objection event is append-only', 'the trail is never truncated');

-- The faculty's period: a publication older than it may no longer be objected to.
INSERT INTO collaboration.assessment_publication (
  institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels,
  feedback, published_at
)
VALUES (pg_temp.id('fak_a'), 'doc-d', pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.id('vesna'), 0,
        '[]'::jsonb, 'Staro obrazloženje.', now() - interval '9 days');
SELECT is(pg_temp.object('dora', 'doc-d', pg_temp.latest('doc-d'), 'Prekasno.', NULL, NULL),
  'ZD410: not open', 'after the faculty''s period the objection is refused');
UPDATE institution.institution_settings SET assessment_objection_days = 10
 WHERE institution_id = pg_temp.id('fak_a');
SELECT is(pg_temp.object('dora', 'doc-d', pg_temp.latest('doc-d'), 'Na vrijeme.', NULL, NULL),
  'received/-/-', 'a longer period of the faculty lets it in');
SELECT is(pg_temp.teacher_list('vesna', 'z1'), 'doc-a:answered doc-a:corrected doc-d:received',
  'the teacher lists every objection of the assignment');
SELECT throws_ok($$ UPDATE institution.institution_settings SET assessment_objection_days = 0
                     WHERE institution_id = pg_temp.id('fak_a') $$,
  '23514', NULL, 'the period is at least one day');

-- A seminar group teacher of the work reads its objection; not the others of the assignment.
INSERT INTO ref VALUES ('g1', '00000000-0000-4000-8000-000000345b01');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Prva grupa', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
SELECT is(pg_temp.teacher_list('marko', 'z1'), 'doc-d:received',
  'the seminar teacher lists only the objection of a student of the group');
SELECT is(pg_temp.answer('marko', 'z1', (SELECT id FROM collaboration.assessment_objection WHERE document_id = 'doc-a'
                                          ORDER BY created_at LIMIT 1), 'answered', 'Odgovor.', NULL),
  'ZD404: not found', 'the seminar teacher may not answer for another group''s student');
SELECT is(pg_temp.answer('vesna', 'z1', pg_temp.open_objection('doc-d'), 'answered', 'Odgovor Dori.', NULL),
  'answered/Odgovor Dori./false', 'the course teacher answers Dora''s objection');
SELECT is(pg_temp.object('dora', 'doc-d', pg_temp.latest('doc-d'), 'Novi prigovor.', NULL, NULL),
  'received/-/-', 'Dora objects again');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(event || ':' || document_id, ',')
    FROM institution.list_assessment_objection_notifications(NULL) $$),
  'filed:doc-d', 'the seminar teacher of the student''s group is told of the new objection');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM institution.list_assessment_objection_notifications(NULL)
    WHERE document_id = 'doc-a' $$), '0', 'and nothing of another group''s student');

-- The orphan sweep removes the objections and answers of a work that is gone, the trail stays.
INSERT INTO collaboration.assessment_publication (
  id, institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, selected_levels, feedback
)
VALUES ('00000000-0000-4000-8000-000000345c01', pg_temp.id('fak_a'), 'doc-objection-gone', pg_temp.id('z1'),
        pg_temp.id('ana'), pg_temp.id('vesna'), 0, '[]'::jsonb, 'Izmišljena objava.');
INSERT INTO collaboration.assessment_objection (
  id, institution_id, document_id, assignment_id, owner_id, publication_id, body
)
VALUES ('00000000-0000-4000-8000-000000345c02', pg_temp.id('fak_a'), 'doc-objection-gone', pg_temp.id('z1'),
        pg_temp.id('ana'), '00000000-0000-4000-8000-000000345c01', 'Izmišljeni prigovor.');
INSERT INTO collaboration.assessment_objection_answer (
  institution_id, objection_id, document_id, author_id, outcome, body
)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-000000345c02', 'doc-objection-gone', pg_temp.id('vesna'),
        'answered', 'Izmišljeni odgovor.');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '3', 'the sweep counts and removes the orphan publication, objection and answer');
SELECT is((SELECT count(*) FROM collaboration.assessment_objection WHERE document_id = 'doc-objection-gone'),
  0::bigint, 'the orphan objection is gone');
SELECT is((SELECT count(*) FROM audit.assessment_objection_event
            WHERE objection_id = '00000000-0000-4000-8000-000000345c02'), 2::bigint,
  'the trail of the removed objection stays');
SELECT is(pg_temp.own('ana', 'doc-a'), 'answered:Izvor nije naveden u popisu. corrected:Ispravljeno.',
  'the objections of an existing work stay');


-- A student who left the course no longer lists the notices of the work.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.list_assessment_objection_notifications(NULL) $$),
  '2', 'the student lists the notices of both answers');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND role = 'student';
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.list_assessment_objection_notifications(NULL) $$),
  '0', 'after leaving the course the student lists none of them');

SELECT * FROM finish();
ROLLBACK;
