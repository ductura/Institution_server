-- OC-54 (razgovor o radu): a teacher of the work links a question of the
-- interview preparation to a criterion of the assignment's rubric by hand; the
-- student reads the criterion only while it is in the rubric they read.
-- Every person, course and document below is invented (fixtures/institution.inc;
-- the documents are those of 222).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 0, pg_temp.id('tomo'), repeat('c', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- 1. Catalogue: who may call what; the link is whole or absent and holds nothing else.
SELECT is_empty(
  $$ SELECT r.rolname || ' may use ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['institution.set_work_interview_question_criterion(text,uuid,integer,text)',
                             'institution.work_interview_question_criterion(institution.work_interview_question)',
                             'institution.rubric_criterion_title(uuid,integer,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the RPC');
SELECT ok(has_function_privilege('ductus_app', 'institution.set_work_interview_question_criterion(text,uuid,integer,text)', 'EXECUTE'),
  'the web role calls the RPC');
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not call ' || f)
FROM unnest(ARRAY['institution.work_interview_question_criterion(institution.work_interview_question)',
                  'institution.rubric_criterion_title(uuid,integer,text)']) f;

INSERT INTO ref SELECT q.name, pg_temp.ask('vesna', format(
  $$ SELECT (institution.add_work_interview_question('doc-a', NULL, %L))->>'id' $$, q.text))
FROM (VALUES ('q1', 'Kako si birala izvore?'), ('q2', 'Što bi promijenila u radu?')) AS q (name, text);
SELECT throws_ok(format($$ UPDATE institution.work_interview_question SET criterion_id = 'topic' WHERE id = %L $$, pg_temp.id('q1')),
  '23514', NULL, 'half a link cannot be stored');

-- 2. Who links: a teacher of the work only, before the invitation the author of the question.
SELECT is(pg_temp.ask(a.name, $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, 0, 'sources') $$),
  'ZD403: forbidden', a.name || ' links no question of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('tomo'), ('petra'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, 0, 'sources') $$),
  '^ZD401', 'a link with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT institution.set_work_interview_question_criterion(%L, %s, 0, 'sources') $$, w.doc, w.question)),
  'ZD403: forbidden', w.what)
FROM (VALUES ('doc-a', $$'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'$$, 'an unknown question reads as a forbidden one'),
             ('doc-b', '{q1}', 'a work of another institution reads as a forbidden one'),
             ('doc-nema', '{q1}', 'a missing work reads as a forbidden one')) AS w (doc, question, what);

-- 3. Only a criterion of the rubric version in force.
SELECT is(pg_temp.ask('vesna', format($$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, %s, %s) $$, w.version, w.criterion)),
  'ZD422: invalid input', w.what || ' is refused')
FROM (VALUES ('0', $$'nema'$$, 'an unknown criterion'), ('1', $$'sources'$$, 'a version that is not there'),
             ('NULL', $$'sources'$$, 'a criterion without a version'), ('0', 'NULL', 'a version without a criterion')) AS w (version, criterion, what);
SELECT is((SELECT count(*)::text FROM institution.work_interview_question WHERE criterion_id IS NOT NULL), '0',
  'no refused link left a trace');

-- 4. The link, read by the teacher and, after the invitation, by the student: the default criteria are theirs to read.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, 0, 'sources')->'criterion' $$)::jsonb,
  '{"rubricVersion": 0, "criterionId": "sources", "title": "workingCriteria.sources"}'::jsonb, 'Vesna links a question to a default criterion');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, 0, 'sources')->>'id' $$),
  '^[0-9a-f-]{36}$', 'the same link again is accepted');
SELECT is((SELECT string_agg(kind, ',') FROM audit.work_interview_event), 'criterion_linked', 'and is on the trail once');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.invite_work_interview('doc-a')->>'invitedAt' $$), '^20', 'Vesna invites Ana');
CREATE FUNCTION pg_temp.criteria(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_name, $q$ SELECT string_agg(coalesce(q->'criterion'->>'title', CASE WHEN q ? 'criterion' THEN '?' ELSE '-' END), ',' ORDER BY q->>'questionText')
                                   FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') q $q$)
$$;
SELECT is(pg_temp.criteria(a.name), 'workingCriteria.sources,-', a.name || ' reads the linked criterion; the other question carries none')
FROM (VALUES ('vesna'), ('ana')) AS a (name);

-- 5. A rubric of the teacher's own: a criterion the student no longer reads is not in their answer.
SELECT is(pg_temp.ask('vesna', $q$ SELECT version FROM app.publish_assignment_rubric({z1}, 0, '[{"id":"sources","title":"Izvori rada","levels":[{"label":"Nisko","descriptor":""},{"label":"Srednje","descriptor":""},{"label":"Visoko","descriptor":""}]}]') $q$), '1',
  'Vesna sets her own rubric');
SELECT is(pg_temp.criteria('vesna'), 'workingCriteria.sources,-', 'the teacher still reads the link of the earlier version');
SELECT is(pg_temp.criteria('ana'), '-,-', 'the student does not: that criterion is not in the rubric she reads');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg((q ? 'criterion')::text, ',') FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') q $$),
  'false,false', 'nothing in her answer says that there is a link');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q2}, 0, 'sources') $$),
  'ZD422: invalid input', 'an earlier version is no longer linked to');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q1}, 1, 'sources')->'criterion'->>'title' $$),
  'Izvori rada', 'the question moves to the criterion of the version in force');
SELECT is(pg_temp.criteria('ana'), 'Izvori rada,-', 'the student reads it again');
SELECT is(pg_temp.ask('vesna', $q$ SELECT version FROM app.publish_assignment_rubric({z1}, 1, '[{"id":"sources","title":"Izvori rada","levels":[{"label":"Nisko","descriptor":""},{"label":"Srednje","descriptor":""},{"label":"Visoko","descriptor":""}]}]') $q$), '2',
  'a version with the same criterion');
SELECT is(pg_temp.criteria('ana'), 'Izvori rada,-', 'the student still reads the same criterion');
SELECT is(pg_temp.ask('vesna', $q$ SELECT version FROM app.publish_assignment_rubric({z1}, 2, '[{"id":"sources","title":"Literatura","levels":[{"label":"Nisko","descriptor":""},{"label":"Srednje","descriptor":""},{"label":"Visoko","descriptor":""}]}]') $q$), '3',
  'a version with the criterion reworded');
SELECT is(pg_temp.criteria('ana'), '-,-', 'the earlier wording is not in what the student reads');

-- 6. The link touches no mark, is removed by hand, and does not change on a closed question.
SELECT is((SELECT count(*)::text FROM collaboration.work_rubric_level), '0', 'a link writes no mark');
SELECT is(pg_temp.ask('vesna', $$ SELECT (institution.set_work_interview_question_criterion('doc-a', {q1}, NULL, NULL) ? 'criterion')::text $$),
  'false', 'Vesna removes the link');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q2}, 3, 'sources')->'criterion'->>'title' $$),
  'Literatura', 'Vesna links the other question');
SELECT is((SELECT string_agg(kind, ',' ORDER BY kind) FROM audit.work_interview_event),
  'criterion_linked,criterion_linked,criterion_linked,criterion_unlinked,invited', 'every change of a link is on the trail');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.close_work_interview_question('doc-a', {q2}, false, 'Objašnjenje je dovoljno.')->'criterion'->>'title' $$),
  'Literatura', 'a closed question keeps its criterion');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_interview_question_criterion('doc-a', {q2}, NULL, NULL) $$),
  'ZD409: not allowed', 'the link of a closed question does not change');

SELECT * FROM finish();
ROLLBACK;
