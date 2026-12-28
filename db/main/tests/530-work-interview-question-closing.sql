-- OC-55 (razgovor o radu): a teacher of the work closes one question of the
-- interview preparation with a reason, after answering whether the cause is a
-- system error. Final, after the invitation only, and read by the student.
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

-- 1. Catalogue: who may call what; the closing is whole or absent.
SELECT is_empty(
  $$ SELECT r.rolname || ' may use ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['institution.close_work_interview_question(text,uuid,boolean,text)',
                             'institution.work_interview_question_json(institution.work_interview_question,uuid)',
                             'institution.work_interview_question_for_change(record,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the RPC');
SELECT ok(has_function_privilege('ductus_app', 'institution.close_work_interview_question(text,uuid,boolean,text)', 'EXECUTE'),
  'the web role calls the RPC');
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not call ' || f)
FROM unnest(ARRAY['institution.work_interview_question_json(institution.work_interview_question,uuid)',
                  'institution.work_interview_question_for_change(record,uuid)']) f;

INSERT INTO ref SELECT q.name, pg_temp.ask('vesna', format(
  $$ SELECT (institution.add_work_interview_question('doc-a', NULL, %L))->>'id' $$, q.text))
FROM (VALUES ('q1', 'Kako si došla do ovog zaključka?'), ('q2', 'Zašto u radu nedostaje odlomak?'),
             ('q3', 'Koje izvore bi dodala?')) AS q (name, text);
SELECT throws_ok(format($$ UPDATE institution.work_interview_question SET closed_at = now() WHERE id = %L $$, pg_temp.id('q1')),
  '23514', NULL, 'half a closing cannot be stored');

-- 2. Before the invitation nothing is closed: the author removes a draft instead.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.close_work_interview_question('doc-a', {q1}, false, 'Razlog.') $$),
  'ZD409: not allowed', 'a question the student has not read is not closed');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.close_work_interview_question('doc-a', {q1}, false, 'Razlog.') $$),
  'ZD403: forbidden', 'the student closes nothing before the invitation');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.invite_work_interview('doc-a')->>'invitedAt' $$), '^20', 'Vesna invites Ana');

-- 3. Who closes: a teacher of the work only.
SELECT is(pg_temp.ask(a.name, $$ SELECT institution.close_work_interview_question('doc-a', {q1}, false, 'Razlog.') $$),
  'ZD403: forbidden', a.name || ' closes no question of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('tomo'), ('petra'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT institution.close_work_interview_question('doc-a', {q1}, false, 'Razlog.') $$),
  '^ZD401', 'a closing with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT institution.close_work_interview_question(%L, %s, false, 'Razlog.') $$, w.doc, w.question)),
  'ZD403: forbidden', w.what)
FROM (VALUES ('doc-a', $$'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'$$, 'an unknown question reads as a forbidden one'),
             ('doc-b', '{q1}', 'a work of another institution reads as a forbidden one'),
             ('doc-nema', '{q1}', 'a missing work reads as a forbidden one')) AS w (doc, question, what);

-- 4. The first step is the check for a system error: no answer, no closing; and no closing without a reason.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.close_work_interview_question('doc-a', {q1}, NULL, 'Razlog.') $$),
  'ZD422: invalid input', 'a closing without the answer to the check is refused');
SELECT is(pg_temp.ask('vesna', format($$ SELECT institution.close_work_interview_question('doc-a', {q1}, true, %L) $$, r.reason)),
  'ZD422: invalid input', 'a closing with ' || r.what || ' is refused')
FROM (VALUES (NULL, 'no reason'), ('', 'an empty reason'), ('   ', 'a blank reason'),
             (repeat('a', 2001), 'a reason over the limit')) AS r (reason, what);
SELECT is((SELECT count(*)::text FROM institution.work_interview_question WHERE closed_at IS NOT NULL), '0',
  'no refused closing left a trace');

-- 5. The closing, with either answer.
SELECT is(pg_temp.ask('vesna', $$ SELECT (institution.close_work_interview_question('doc-a', {q1}, false, 'Objašnjenje je dovoljno.')->'closing') - 'closedAt'::text $$)::jsonb,
  '{"systemError": false, "reason": "Objašnjenje je dovoljno."}'::jsonb, 'Vesna closes a question; the cause was no system error');
SELECT is(pg_temp.ask('vesna', $$ SELECT (institution.close_work_interview_question('doc-a', {q2}, true, 'Odlomak je izgubljen pri uvozu.')->'closing') - 'closedAt'::text $$)::jsonb,
  '{"systemError": true, "reason": "Odlomak je izgubljen pri uvozu."}'::jsonb, 'Vesna closes a question caused by a system error');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.close_work_interview_question('doc-a', {q1}, true, 'Drugi razlog.') $$),
  'ZD409: not allowed', 'a closed question is not closed again');
SELECT is((SELECT closed_reason || ' ' || (closed_by = pg_temp.id('vesna')) FROM institution.work_interview_question WHERE id = pg_temp.id('q1')),
  'Objašnjenje je dovoljno. true', 'the first closing and its author stay');
SELECT is((SELECT string_agg(kind, ',' ORDER BY kind) FROM audit.work_interview_event), 'invited,question_closed,question_closed',
  'each closing is on the trail once');

-- 6. The student reads the closing as the teacher does; an open question carries none.
SELECT is(pg_temp.ask('ana', $$ SELECT jsonb_agg(q - 'mine'::text) FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') q $$),
  pg_temp.ask('vesna', $$ SELECT jsonb_agg(q - 'mine'::text) FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') q $$),
  'what the teacher side reads of a closing, the student reads');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg((q ? 'closing')::text, ',' ORDER BY q ? 'closing')
                                  FROM jsonb_array_elements(institution.work_interview_get('doc-a')->'questions') q $$),
  'false,true,true', 'only the closed questions carry a closing');

-- 7. A closed question stays; the student may still explain it; closing does not wait for the interview.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.remove_work_interview_question('doc-a', {q1}) $$),
  'ZD403: forbidden', 'a closed question is not removed');
SELECT matches(pg_temp.ask('ana', $$ SELECT institution.add_work_interview_explanation('doc-a', {q1}, 'Još jedno objašnjenje.')->>'id' $$),
  '^[0-9a-f-]{36}$', 'Ana still explains a closed question');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.mark_work_interview_held('doc-a', current_date)->>'heldOn' $$),
  to_char(current_date, 'YYYY-MM-DD'), 'the interview is held');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.close_work_interview_question('doc-a', {q3}, false, 'Razgovor je održan.')->'closing'->>'reason' $$),
  'Razgovor je održan.', 'a question is closed after the interview too');

SELECT * FROM finish();
ROLLBACK;
