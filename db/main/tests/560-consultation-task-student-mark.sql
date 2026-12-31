-- IDE-R19-SRV (20261231080000): the student marks an agreed task of a consultation as done, in a record of its own
-- with who and when. Only the student of the work writes it; the student and the teacher of the work read the same
-- rows; anyone else is refused as for a work that does not exist (C-23). The mark of the mentor and who may write
-- it stay as they were. Every person, work and text is invented; everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  SELECT d.id, d.institution_id, 1, 0, d.principal_id, d.current_content_hash FROM evidence.document d WHERE d.id = 'doc-a';
RESET ROLE;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić')) AS n (who, given, family);

CREATE FUNCTION pg_temp.mark(p_actor text, p_document text, p_task text, p_done text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT (collaboration.mark_consultation_task_by_student(%L, %s, %s) = %s)::text', p_document, p_task, p_done, p_task))
$$;
-- Position, state, whether it has a time, and who marked it.
CREATE FUNCTION pg_temp.marks(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT string_agg(concat_ws(%L, done, marked_at IS NOT NULL, coalesce(given_name || %L || family_name, %L)), %L ORDER BY n)
       FROM collaboration.list_consultation_task_student_marks(%L) WITH ORDINALITY AS m (task_id, done, marked_at, given_name, family_name, n)',
    ' ', ' ', '-', ', ', p_document))
$$;
CREATE FUNCTION pg_temp.record() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(done::text, ',' ORDER BY created_at, id), '-') FROM collaboration.consultation_task_student_mark
$$;

-- The record: forced RLS, no role but the owner; only the web role executes the two functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole, 'the record has forced row security')
  FROM pg_class c WHERE c.oid = 'collaboration.consultation_task_student_mark'::regclass;
SELECT ok(NOT has_table_privilege(r, 'collaboration.consultation_task_student_mark', p), format('%s has no %s on the record', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f, 'EXECUTE'), r = 'ductus_app', format('%s: %s', r, f))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['collaboration.mark_consultation_task_by_student(text,uuid,boolean)',
                          'collaboration.list_consultation_task_student_marks(text)']) f;

-- A meeting on Ana's work with two agreed tasks.
SELECT is(pg_temp.marks('ana'), NULL, 'a work without agreed tasks has no row');
INSERT INTO ref SELECT 'r1', pg_temp.ask('vesna', $$ SELECT collaboration.create_consultation_record('doc-a', '2026-11-20', 1,
  'Prvi sastanak', 'Izmišljeni dogovor.') $$);
INSERT INTO ref SELECT 't1', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task('doc-a', {r1}, 'Dopuniti popis izvora') $$);
INSERT INTO ref SELECT 't2', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task('doc-a', {r1}, 'Poslati sažetak') $$);
SELECT is(pg_temp.marks(a), 'f f -, f f -', a || ' reads both tasks, none marked by the student')
  FROM unnest(ARRAY['ana', 'vesna']) a;

-- Who may write and read: the student of the work, and to read its teacher.
SELECT is(pg_temp.mark(c.actor, 'doc-a', '{t1}', 'true'), c.answer, format('mark: %s: %s', c.actor, c.answer))
  FROM (VALUES
    ('vesna', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
    ('iva', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
    ('lea', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS c (actor, answer);
SELECT is(pg_temp.marks(c.actor), c.answer, format('read: %s: %s', c.actor, c.answer))
  FROM (VALUES
    ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
    ('nina', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'),
    ('anon', 'ZD401: not authenticated')) AS c (actor, answer);
SELECT is(pg_temp.mark('ana', c.document, c.task, c.done), c.answer, c.what)
  FROM (VALUES
    ('doc-nobody', '{t1}', 'true', 'ZD403: forbidden', 'an unknown work is refused'),
    ('', '{t1}', 'true', 'ZD403: forbidden', 'an empty work id is refused'),
    ('doc-a', '{r1}', 'true', 'ZD403: forbidden', 'an id that is no task is refused'),
    ('doc-a', '{t1}', 'NULL', 'ZD422: invalid input', 'neither done nor not done is invalid')
  ) AS c (document, task, done, answer, what);
SELECT is(pg_temp.record(), '-', 'the refused calls recorded nothing');

-- The student's mark: a record of its own, apart from the mentor's.
SELECT is(pg_temp.mark('ana', 'doc-a', '{t1}', 'false'), 'true', 'not done on a task never marked is accepted');
SELECT is(pg_temp.record(), '-', 'and adds nothing');
SELECT is(pg_temp.mark('ana', 'doc-a', '{t1}', 'true'), 'true', 'Ana marks the first task done');
SELECT is(pg_temp.mark('ana', 'doc-a', '{t1}', 'true'), 'true', 'marking it again is accepted');
SELECT is(pg_temp.record(), 'true', 'and adds nothing');
SELECT is(pg_temp.marks(a), 't t Ana Horvat, f f -', a || ' reads who marked the first task, and that it has a time')
  FROM unnest(ARRAY['ana', 'vesna']) a;
SELECT is((SELECT author_id FROM collaboration.consultation_task_student_mark), pg_temp.id('ana'), 'the mark names its author');
SELECT is(pg_temp.ask(a, $$ SELECT string_agg(concat_ws(' ', done, marked_at IS NOT NULL), ', ' ORDER BY task_position)
                              FROM collaboration.list_consultation_tasks('doc-a') $$), 'f f, f f',
  a || ' reads the mentor''s own marks unchanged') FROM unnest(ARRAY['ana', 'vesna']) a;
SELECT is(pg_temp.ask('ana', $$ SELECT collaboration.mark_consultation_task('doc-a', {t2}, true) $$), 'ZD403: forbidden',
  'the student still cannot write the mentor''s mark');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.mark_consultation_task('doc-a', {t2}, true) = {t2} $$), 'true',
  'the mentor marks the second task');
SELECT is(pg_temp.marks('vesna'), 't t Ana Horvat, f f -', 'which is no mark of the student');
SELECT is(pg_temp.mark('ana', 'doc-a', '{t1}', 'false'), 'true', 'Ana takes her mark back');
SELECT is(pg_temp.record(), 'true,false', 'as a further row; the earlier one stays');
SELECT is(pg_temp.marks('vesna'), 'f t Ana Horvat, f f -', 'the newest row is the state');

-- Graded without names: the teacher reads the mark and its time, never who marked. Ana still reads her name.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.marks('vesna'), 'f t -, f f -', 'while the names are hidden the teacher reads no name');
SELECT is(pg_temp.marks('ana'), 'f t Ana Horvat, f f -', 'and the student reads her own');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'disabled', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.marks('vesna'), 'f t Ana Horvat, f f -', 'the name is back once names are shown');

-- A team's shared work: a current member is its student, and the name says which of them marked.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SELECT isnt(pg_temp.ask('ana', $$ SELECT 'x' FROM app.team_action({z1}, 'create', NULL) $$), NULL, 'Ana creates a team');
SELECT is(pg_temp.ask('dora', format($$ SELECT 'joined' FROM app.team_action({z1}, 'join', %L) $$,
    (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))),
  'joined', 'Dora joins it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$), 'opened doc-a',
  'Ana''s work becomes the document of the team');
SELECT is(pg_temp.mark('dora', 'doc-a', '{t2}', 'true'), 'true', 'Dora, now a student of the work, marks the second task');
SELECT is(pg_temp.marks(a), 'f t Ana Horvat, t t Dora Babić', a || ' reads which member marked which task')
  FROM unnest(ARRAY['ana', 'dora', 'vesna']) a;
SELECT is(pg_temp.ask('dora', $$ SELECT 'left' FROM app.team_action({z1}, 'leave', NULL) $$), 'left', 'Dora leaves the team');
SELECT is(pg_temp.mark('dora', 'doc-a', '{t2}', 'false'), 'ZD403: forbidden', 'and marks nothing any more');
SELECT is(pg_temp.marks('dora'), 'ZD403: forbidden', 'nor reads the marks');
SELECT is(pg_temp.marks('vesna'), 'f t Ana Horvat, t t Dora Babić', 'her mark stays with her name');

-- Append only, also for the owner of the database.
SELECT throws_ok(t.stmt, 'ZD403', NULL, t.what) FROM (VALUES
  ('UPDATE collaboration.consultation_task_student_mark SET done = false', 'a mark is never changed'),
  ('DELETE FROM collaboration.consultation_task_student_mark', 'a mark is never deleted'),
  ('TRUNCATE collaboration.consultation_task_student_mark', 'the record cannot be truncated')
) AS t (stmt, what);

SELECT * FROM finish();
ROLLBACK;
