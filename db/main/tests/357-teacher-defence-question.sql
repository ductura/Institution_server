-- SRV-PREDANO-2 (Ductus#2071, LAB-EDITOR c.7667121802): the questions a mentor
-- prepares for the defence (20261223540000). The access matrix of the table:
-- only the author reads a question, and only while a teacher of the work; the
-- student of the work, another teacher of the same work, a stranger, an
-- administrator and another institution never do. Nothing here touches the
-- document, its hash chain or the access log, and the questions go with the
-- document. Every person, document and text below is invented; the documents
-- are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}');

-- Marko teaches K1 too, from before Ana's work, so a second teacher of the
-- same work is there to be refused.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

-- The evidence schema and the access log as one value each, to show that
-- nothing below writes them.
CREATE FUNCTION pg_temp.schema_print(p_schema text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  t text;
  part text;
  acc text := '';
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = p_schema::regnamespace AND relkind IN ('r', 'p') ORDER BY relname LOOP
    EXECUTE format('SELECT string_agg(row_to_json(x)::text, ''|'' ORDER BY row_to_json(x)::text) FROM %I.%I x', p_schema, t) INTO part;
    acc := acc || t || ':' || coalesce(part, '') || ';';
  END LOOP;
  RETURN md5(acc);
END
$$;
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT ok((SELECT relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity
             FROM pg_class WHERE oid = 'collaboration.teacher_defence_question'::regclass),
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'teacher_defence_question' $$,
  $$ VALUES ('teacher_defence_question_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_defence_question', p) $$,
  'no runtime role reads or writes a question directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_defence_question(text,text,jsonb)'::regprocedure,
        'collaboration.list_defence_questions(text)'::regprocedure,
        'collaboration.delete_defence_questions(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_defence_question(text,text,jsonb)', 'collaboration.list_defence_questions(text)',
        'collaboration.delete_defence_questions(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_defence_question(text,text,jsonb)'),
            ('ductus_app collaboration.list_defence_questions(text)'),
            ('ductus_retention collaboration.delete_defence_questions(text,uuid)') $$,
  'the web role writes and reads, the retention role alone deletes a document''s questions');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.create_defence_question(text,text,jsonb)'::regprocedure),
  'p_document_id text, p_body text, p_anchor jsonb DEFAULT NULL::jsonb',
  'a question takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_defence_questions(text)'::regprocedure),
  'TABLE(question_id uuid, body text, anchor jsonb, created_at timestamp with time zone)',
  'the listing names no person: every row is the caller''s own');

-- 2. Writing a question: the teacher of the work alone.
INSERT INTO ref SELECT 'q1', pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Koga ovakvim načinom odabira uzorka ne možemo obuhvatiti?', {anchor}::jsonb) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'q1'), '^[0-9a-f-]{36}$', 'the teacher of K1 writes an anchored question on Ana''s document');
INSERT INTO ref SELECT 'q2', pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Što biste danas napravili drukčije?') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'q2'), '^[0-9a-f-]{36}$', 'a question without an anchor is on the work as a whole');
INSERT INTO ref SELECT 'm1', pg_temp.ask('marko', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Moje zasebno pitanje.') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'm1'), '^[0-9a-f-]{36}$', 'a second teacher of the same work writes a question of his own');
INSERT INTO ref SELECT 'p1', pg_temp.ask('petra', $$ SELECT question_id FROM collaboration.create_defence_question('doc-b', 'Pitanje uz rad iz K3.') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'p1'), '^[0-9a-f-]{36}$', 'the teacher of K3 writes a question on Tomo''s document');
SELECT is(pg_temp.ask(a.name, $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Tekst.') $$), 'ZD403: forbidden',
  a.name || ' cannot write a question on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-nema', 'Tekst.') $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT is(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-b', 'Tekst.') $$), 'ZD403: forbidden',
  'a work of another institution reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Tekst.') $$), '^ZD401',
  'a question with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT question_id FROM collaboration.create_defence_question('doc-a', %L) $$, b.body)), 'ZD422: invalid input',
  'a question ' || b.why || ' is refused')
FROM (VALUES (NULL, 'missing'), ('   ', 'of blanks only'), (repeat('a', 2001), 'over 2000 characters'),
             (E'a‮b', 'with a bidirectional override'), (E'a\u0007b', 'with a control character')) AS b (body, why);
SELECT is(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Tekst.', '{"nodeId":"x"}'::jsonb) $$),
  'ZD422: invalid input', 'an anchor that is not a text anchor is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', ' ', '{"nodeId":"x"}'::jsonb) $$),
  'ZD403: forbidden', 'the relation is decided before the input: the student learns nothing from a bad body');

-- The row: scope from the document, author from the session.
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, anchor = (SELECT val FROM ref WHERE name = 'anchor')::jsonb
      FROM collaboration.teacher_defence_question WHERE id = pg_temp.id('q1') $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), true),
  'the question takes its scope from the document and its author from the session');

-- 3. Reading: the author alone, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(body, ' / ' ORDER BY created_at, question_id) FROM collaboration.list_defence_questions('doc-a') $$),
  'Koga ovakvim načinom odabira uzorka ne možemo obuhvatiti? / Što biste danas napravili drukčije?',
  'Vesna reads her two questions and not Marko''s');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body, ' / ') FROM collaboration.list_defence_questions('doc-a') $$),
  'Moje zasebno pitanje.', 'another teacher of the same work reads only his own question');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_defence_questions('doc-a') WHERE anchor IS NULL $$), '1',
  'the question on the whole work lists with a null anchor');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_defence_questions('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no question on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_defence_questions('doc-a') $$), '^ZD401',
  'reading questions needs a session');
SELECT is(pg_temp.ask('petra', $$ SELECT string_agg(body, ' / ') FROM collaboration.list_defence_questions('doc-b') $$),
  'Pitanje uz rad iz K3.', 'the teacher of K3 reads her question on Tomo''s document');
SELECT is(pg_temp.ask('tomo', $$ SELECT count(*) FROM collaboration.list_defence_questions('doc-b') $$), 'ZD403: forbidden',
  'the student of a work never reads the questions on it');
-- The student's own listings carry nothing of a question.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$), '0',
  'a question is not a comment: Ana''s comment listing stays empty');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_teacher_notes('doc-a') $$), '0',
  'a question is not a private note either');

-- 4. Bound: 100 questions of one author on one document.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.teacher_defence_question (institution_id, document_id, assignment_id, owner_id, author_id, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Pitanje ' || g
FROM generate_series(1, 99 - (SELECT count(*) FROM collaboration.teacher_defence_question WHERE author_id = pg_temp.id('vesna'))) g;
RESET ROLE;
SELECT matches(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Stoto.') $$), '^[0-9a-f-]{36}$',
  'the 100th question of an author on a document is written');
SELECT is(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Previše.') $$), 'ZD422: invalid input',
  'the 101st is refused');
SELECT matches(pg_temp.ask('marko', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'I dalje može.') $$), '^[0-9a-f-]{36}$',
  'the bound is per author: another teacher of the work still writes');

-- 5. Nothing written in the evidence schema or the access log (D-266, D-130).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no question wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and writing questions leaves no row in the access log (PRODUCT §5 rule 17)');

-- 6. A teacher who leaves the course loses the questions at once; they stay for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_defence_questions('doc-a') $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her questions');
SELECT is(pg_temp.ask('vesna', $$ SELECT question_id FROM collaboration.create_defence_question('doc-a', 'Tekst.') $$), 'ZD403: forbidden',
  'nor writes one');
SELECT ok((SELECT count(*) FROM collaboration.teacher_defence_question WHERE author_id = pg_temp.id('vesna')) = 100,
  'her questions are still stored, for the retention rule');

-- 7. The questions go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_defence_questions('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_defence_questions('doc-b', pg_temp.id('fak_a'));
SELECT collaboration.delete_defence_questions('doc-a', pg_temp.id('fak_a'));
SELECT collaboration.delete_defence_questions('doc-nema', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question WHERE document_id = 'doc-a'), 0::bigint,
  'after the retention delete no question of the document is left, of any author');
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question WHERE document_id = 'doc-b'), 1::bigint,
  'a delete with another institution leaves the other document''s question alone');

-- 8. The retention sweep finds the questions of a work that is gone, and keeps
-- those of a work that exists.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.teacher_defence_question (institution_id, document_id, assignment_id, owner_id, author_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Siroče.'),
       (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 'Drugo siroče.');
-- The sweep this migration replaces is that of 20261223470000: a private note
-- of the same gone work still goes with it.
INSERT INTO collaboration.teacher_private_note (institution_id, document_id, assignment_id, owner_id, author_id, paragraph_id, body)
VALUES (pg_temp.id('fak_a'), 'doc-gone-defence', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
        '6f1c2a10-0000-4000-8000-000000000357', 'Bilješka rada kojeg više nema.');
RESET ROLE;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '3',
  'the sweep counts the two questions and the private note of the work that is gone');
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question WHERE document_id = 'doc-gone-defence'), 0::bigint,
  'the questions of the work that is gone are removed');
SELECT is((SELECT count(*) FROM collaboration.teacher_private_note WHERE document_id = 'doc-gone-defence'), 0::bigint,
  'the private note of the work that is gone is removed too: the sweep of 20261223470000 is kept');
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question WHERE document_id = 'doc-b'), 1::bigint,
  'the question of an existing work stays');

SELECT * FROM finish();
ROLLBACK;
