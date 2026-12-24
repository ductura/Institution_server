-- ARH-D4: of the teachers of the student's seminar group, those who reach the
-- work (institution.actor_group_work) are told of an objection to its
-- assessment, and no other. The objection itself is in 345. Invented data only.
--
--   Ana and four teachers are in one group of K1: Marko was there before her
--   work began, Nina came later, Boris was once in the team whose shared
--   document it is, and Iva's place as an assistant was revoked. Then Vesna, who
--   holds K1, hands it over to Nina. Last, Iva becomes a teacher of K1, after the
--   work began, so she reaches it through the group alone.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
  principal_id, revision, content_hash, requested_at)
VALUES ('00000000-0000-4000-8000-000000434e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
  revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, now() + interval '30 days', q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000434e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(n), 'teacher', pg_temp.id('iva'), now() FROM (VALUES ('boris'), ('iva')) AS v (n);
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
INSERT INTO ref VALUES ('ga', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'), now() - interval '1 day');
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
SELECT pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(n), pg_temp.id('vesna'), now() + since
FROM (VALUES ('marko', interval '-1 day'), ('nina', interval '1 second'), ('boris', interval '-1 day'), ('iva', interval '-1 day')) AS v (n, since);
INSERT INTO institution.course_assistant (course_id, institution_id, user_id, revoked_at)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('iva'), now());
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000000434', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000434', pg_temp.id(e.who), e.action, pg_temp.id('vesna'), 'teacher'
  FROM (VALUES (1, 'ana', 'join'), (2, 'boris', 'join'), (3, 'boris', 'leave')) AS e (n, who, action) ORDER BY e.n;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000434', pg_temp.id('ana'));
RESET ROLE;

SELECT is(pg_temp.ask(c.actor, $$ SELECT institution.can('read', 'doc-a')::text $$), c.want, c.actor || ' reads the work: ' || c.want)
FROM (VALUES ('vesna', 'true'), ('marko', 'true'), ('nina', 'false'), ('boris', 'false'), ('iva', 'false')) AS c (actor, want);
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text FROM collaboration.publish_assessment('doc-a', 0,
    '[{"criterionId":"topic","level":1},{"criterionId":"sources","level":2}]', 'Izmišljeno obrazloženje.') $$),
  'true', 'Vesna publishes the assessment');
SELECT is(pg_temp.ask('ana', format($$ SELECT state FROM collaboration.post_assessment_objection('doc-a', %L, 'Prigovor.', NULL, NULL) $$,
    (SELECT p.id FROM collaboration.assessment_publication p WHERE p.document_id = 'doc-a'))),
  'received', 'Ana objects');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.notification n JOIN person p ON p.id = n.recipient_id
    WHERE n.kind = 'assessment_objection'),
  'marko vesna', 'the teachers who reach the work are told of the objection, and no other');

-- After a handover of the course the new holder is told, the previous one is not.
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok', 'Vesna holds K1');
SELECT is(pg_temp.ask('vesna', format($$ SELECT 'answered' FROM collaboration.answer_assessment_objection({z1}, %L, 'answered', 'Izmišljen odgovor.', NULL) $$,
    (SELECT o.id FROM collaboration.assessment_objection o WHERE o.document_id = 'doc-a'))),
  'answered', 'Vesna answers the first objection');
SELECT matches(pg_temp.ask('iva', $$ SELECT institution.hand_over_course({k1}, {nina}, {vesna})::text $$), '^[0-9a-f-]{36}$', 'K1 is handed over to Nina');
SELECT is(pg_temp.ask(c.actor, $$ SELECT institution.can('read', 'doc-a')::text $$), c.want, c.actor || ' reads the work after the handover: ' || c.want)
FROM (VALUES ('nina', 'true'), ('vesna', 'false')) AS c (actor, want);
-- Iva becomes a teacher of the course after the work began: the group gives her the
-- work again, the course does not.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('iva'), 'teacher', now() + interval '1 second');
SELECT is(pg_temp.ask(c.actor, $$ SELECT institution.can('read', 'doc-a')::text $$), c.want, c.actor || ' reads the work at the second objection: ' || c.want)
FROM (VALUES ('iva', 'true'), ('marko', 'true'), ('nina', 'true'), ('vesna', 'false'), ('boris', 'false')) AS c (actor, want);
SELECT is((SELECT count(*) FROM institution.work_teachers(pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('ana')) w
            WHERE w.user_id = pg_temp.id('iva')), 0::bigint, 'the course alone does not give iva the earlier work');
INSERT INTO ref VALUES ('second', pg_temp.ask('ana', format($$ SELECT id::text FROM collaboration.post_assessment_objection('doc-a', %L, 'Drugi prigovor.', NULL, NULL) $$,
    (SELECT p.id FROM collaboration.assessment_publication p WHERE p.document_id = 'doc-a'))));
SELECT matches((SELECT val FROM ref WHERE name = 'second'), '^[0-9a-f-]{36}$', 'Ana objects again');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.notification n JOIN person p ON p.id = n.recipient_id
    WHERE n.kind = 'assessment_objection' AND n.target_id = pg_temp.id('second')),
  'iva marko nina', 'the new holder and the teacher of the group with a new place in the course are told of the second objection, the previous holder is not');

SELECT * FROM finish();
ROLLBACK;
