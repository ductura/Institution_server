-- ARH-S9b: the shared request key (436-request-key.sql) on a teacher's question for the defence, a
-- mentor's note and a student's explanation (migration 20261227397000). Nobody can delete these, so
-- a repeated request must answer the first one and write nothing. Another content under the key is
-- ZD409, a limit does not refuse a repeat, and access is checked on a repeat too (C-23). Two requests
-- at once: tests/db/request-key-messages-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS ALL DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS ALL IMMEDIATE;
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004380' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}');
-- Marko teaches K1 too, a second teacher of Ana's work.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
-- Keys and the other arguments are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.question(p_actor text, p_key text, p_body text, p_anchor text DEFAULT 'NULL', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT question_id || '' '' || created_at FROM collaboration.create_defence_question_with_key(%L, %s, %L, %s)',
    p_document, p_key, p_body, p_anchor))
$$;
CREATE FUNCTION pg_temp.note(p_actor text, p_key text, p_body text, p_mentorship text DEFAULT 'ms1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id || '' '' || body || '' '' || created_at FROM institution.create_mentor_note_with_key({%s}, %s, %L)',
    p_mentorship, p_key, p_body))
$$;
CREATE FUNCTION pg_temp.explain(p_actor text, p_key text, p_text text, p_question text DEFAULT 'NULL', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.add_work_interview_explanation_with_key(%L, %s, %s, %L)::text', p_document, p_key, p_question, p_text))
$$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.require_defence_question_author(text)',
      'collaboration.create_defence_question_with_key(text, uuid, text, jsonb)',
      'institution.create_mentor_note_with_key(uuid, uuid, text)',
      'institution.add_work_interview_explanation_with_key(text, uuid, uuid, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.require_defence_question_author(text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.create_defence_question_with_key(text, uuid, text, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.create_mentor_note_with_key(uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.add_work_interview_explanation_with_key(text, uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the three actions are open to the web role alone and the helper to nobody');

-- 2. A question for the defence: at most 100 of one teacher on a work, and a repeat is not one of them.
INSERT INTO ref SELECT 'q1', pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}');
SELECT matches((SELECT val FROM ref WHERE name = 'q1'), '^[0-9a-f-]{36} ', 'a teacher of the work writes a question');
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}'), (SELECT val FROM ref WHERE name = 'q1'),
  'a repeated question answers the first one, with its time');
SELECT is((SELECT count(*) FROM collaboration.teacher_defence_question), 1::bigint, 'and is written once');
SELECT is(pg_temp.question('vesna', '{key1}', 'Drugo pitanje?', '{anchor}'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?'), 'ZD409: conflict', 'so is another place in the work');
SELECT is(pg_temp.question('vesna', 'NULL', 'Zašto taj uzorak?'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.question(who, '{key1}', 'Zašto taj uzorak?', '{anchor}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('petra', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}', 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');
SELECT is(pg_temp.question('vesna', '{key2}', ''), 'ZD422: invalid input', 'a refused question');
SELECT unalike(pg_temp.question('vesna', '{key2}', 'Ispravljeno pitanje?'), 'ZD%', 'leaves its key free');
SELECT isnt(pg_temp.question('marko', '{key1}', 'Zašto taj uzorak?', '{anchor}'), (SELECT val FROM ref WHERE name = 'q1'),
  'the same key of another teacher writes another question');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.teacher_defence_question (institution_id, document_id, assignment_id, owner_id, author_id, body)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'Pitanje ' || g FROM generate_series(1, 98) g;
RESET ROLE;
SELECT is(pg_temp.question('vesna', '{key3}', 'Previše.'), 'ZD422: invalid input', 'the 101st question is refused');
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}'), (SELECT val FROM ref WHERE name = 'q1'),
  'a repeat at the limit still answers the first one');

-- 3. A note of the mentor.
INSERT INTO ref SELECT 'n1', pg_temp.note('marko', '{key1}', 'Izmišljeni privatni zapis.');
SELECT matches((SELECT val FROM ref WHERE name = 'n1'), '^[0-9a-f-]{36} Izmišljeni privatni zapis\. ', 'the mentor writes a note');
SELECT is(pg_temp.note('marko', '{key1}', 'Izmišljeni privatni zapis.'), (SELECT val FROM ref WHERE name = 'n1'),
  'a repeated note answers the first one');
SELECT is((SELECT count(*) FROM institution.mentor_note WHERE mentorship_id = pg_temp.id('ms1')), 1::bigint, 'and is written once');
SELECT is(pg_temp.note('marko', '{key1}', 'Drugi zapis.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.note('marko', 'NULL', 'Izmišljeni privatni zapis.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.note(who, '{key1}', 'Izmišljeni privatni zapis.'), 'ZD403: forbidden', who || ' is not the mentor')
  FROM unnest(ARRAY['ana', 'vesna', 'boris', 'petra', 'iva']) who;
SELECT is(pg_temp.note('anon', '{key1}', 'Izmišljeni privatni zapis.'), 'ZD401: not authenticated', 'nobody signed in');
SELECT is(pg_temp.note('marko', '{key4}', E' \n'), 'ZD422: invalid input', 'a refused note');
SELECT unalike(pg_temp.note('marko', '{key4}', 'Ispravljeni zapis.'), 'ZD%', 'leaves its key free');

-- 4. An explanation of the student: at most 100 on a work.
INSERT INTO ref SELECT 'iq', (pg_temp.ask('vesna', $$ SELECT institution.add_work_interview_question('doc-a', 'Kako ste birali izvore?', 'sources')::text $$))::jsonb ->> 'id';
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}'), 'ZD403: forbidden', 'a student who was not invited yet');
SELECT unalike(pg_temp.ask('vesna', $$ SELECT institution.invite_work_interview('doc-a')::text $$), 'ZD%', 'the teacher invites the student');
INSERT INTO ref SELECT 'x1', pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}');
SELECT is((SELECT val FROM ref WHERE name = 'x1')::jsonb ->> 'questionId', (SELECT val FROM ref WHERE name = 'iq'), 'the student answers a question');
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}')::jsonb, (SELECT val FROM ref WHERE name = 'x1')::jsonb,
  'a repeated explanation answers the first one');
SELECT is((SELECT count(*) FROM institution.work_interview_explanation), 1::bigint, 'and is written once');
SELECT is(pg_temp.explain('ana', '{key1}', 'Drugo objašnjenje.', '{iq}'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.'), 'ZD409: conflict', 'so is another question');
SELECT is(pg_temp.explain('ana', 'NULL', 'Izmišljeno objašnjenje.', '{iq}'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.explain(who, '{key1}', 'Izmišljeno objašnjenje.', '{iq}'), 'ZD403: forbidden', who || ' is not the student of the work')
  FROM unnest(ARRAY['vesna', 'dora', 'boris', 'petra', 'iva']) who;
SELECT is(pg_temp.explain('anon', '{key1}', 'Izmišljeno objašnjenje.', '{iq}'), 'ZD401: not authenticated', 'nobody signed in');
SELECT is(pg_temp.explain('ana', '{key5}', ''), 'ZD422: invalid input', 'a refused explanation');
SELECT unalike(pg_temp.explain('ana', '{key5}', 'Ispravljeno objašnjenje.'), 'ZD%', 'leaves its key free');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_interview_explanation (institution_id, interview_id, explanation_text)
SELECT institution_id, interview_id, 'Objašnjenje ' || g
  FROM (SELECT institution_id, interview_id FROM institution.work_interview_explanation LIMIT 1) e, generate_series(1, 98) g;
RESET ROLE;
SELECT is(pg_temp.explain('ana', '{key6}', 'Previše.'), 'ZD422: invalid input', 'the 101st explanation is refused');
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}')::jsonb, (SELECT val FROM ref WHERE name = 'x1')::jsonb,
  'a repeat at the limit still answers the first one');
SELECT unalike(pg_temp.ask('vesna', $$ SELECT institution.remove_work_interview_question('doc-a', {iq})::text $$), 'ZD%', 'the teacher removes the question');
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}')::jsonb,
  (SELECT val FROM ref WHERE name = 'x1')::jsonb || '{"questionId": null}', 'and a repeat answers the explanation as it stands now');

-- 5. Only what was written keeps its key: three questions, two notes, two explanations.
SELECT is(pg_temp.keys(), 7::bigint, 'one key is kept for each thing written');

-- 6. Every field of the content counts: the same key with only that field changed is a conflict. The
-- caller has the same relation to the other work or mentorship, which a new key shows, so the refusal
-- is the key's.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
       ('project-e', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-e', pg_temp.id('fak_a'), 'project-e', pg_temp.id('ana'), pg_temp.h('e'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-e', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('e'));
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
UPDATE institution.mentorship SET mentor_id = pg_temp.id('marko') WHERE id = pg_temp.id('ms3');
SELECT unalike(pg_temp.ask('marko', $$ SELECT institution.add_work_interview_question('doc-e', 'Kako ste birali izvore?', 'sources')::text $$), 'ZD%', 'a conversation about the other work');
SELECT unalike(pg_temp.ask('marko', $$ SELECT institution.invite_work_interview('doc-e')::text $$), 'ZD%', 'with its student invited');
SELECT is(pg_temp.question('vesna', '{key1}', body, anchor, document), 'ZD409: conflict', 'a question: another ' || field || ' under the key')
  FROM (VALUES ('document', 'Zašto taj uzorak?', '{anchor}', 'doc-d'), ('body', 'Drugo pitanje?', '{anchor}', 'doc-a'),
               ('anchor', 'Zašto taj uzorak?', 'NULL', 'doc-a')) AS t(field, body, anchor, document);
SELECT is(pg_temp.note('marko', '{key1}', body, mentorship), 'ZD409: conflict', 'a note: another ' || field || ' under the key')
  FROM (VALUES ('mentorship', 'Izmišljeni privatni zapis.', 'ms3'), ('body', 'Drugi zapis.', 'ms1')) AS t(field, body, mentorship);
SELECT is(pg_temp.explain('ana', '{key1}', content, question, document), 'ZD409: conflict', 'an explanation: another ' || field || ' under the key')
  FROM (VALUES ('document', 'Izmišljeno objašnjenje.', '{iq}', 'doc-e'), ('question', 'Izmišljeno objašnjenje.', 'NULL', 'doc-a'),
               ('text', 'Drugo objašnjenje.', '{iq}', 'doc-a')) AS t(field, content, question, document);
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}'), (SELECT val FROM ref WHERE name = 'q1'), 'the first question is still its repeat');
SELECT is(pg_temp.note('marko', '{key1}', 'Izmišljeni privatni zapis.'), (SELECT val FROM ref WHERE name = 'n1'), 'so is the first note');
SELECT is(pg_temp.explain('ana', '{key1}', 'Izmišljeno objašnjenje.', '{iq}')::jsonb ->> 'id', (SELECT val FROM ref WHERE name = 'x1')::jsonb ->> 'id', 'and the first explanation');
SELECT unalike(pg_temp.question('vesna', '{key8}', 'Zašto taj uzorak?', 'NULL', 'doc-d'), 'ZD%', 'a new key asks about the other work');
SELECT unalike(pg_temp.note('marko', '{key8}', 'Izmišljeni privatni zapis.', 'ms3'), 'ZD%', 'writes in the other mentorship');
SELECT unalike(pg_temp.explain('ana', '{key8}', 'Izmišljeno objašnjenje.', 'NULL', 'doc-e'), 'ZD%', 'and explains the other work');

-- 7. When the relation ends, a repeat is refused like any other request.
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.question('vesna', '{key1}', 'Zašto taj uzorak?', '{anchor}'), 'ZD403: forbidden', 'a teacher who left the course');
UPDATE institution.mentorship SET mentor_id = pg_temp.id('nina') WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.note('marko', '{key1}', 'Izmišljeni privatni zapis.'), 'ZD403: forbidden', 'a mentor who no longer mentors the work');

SELECT * FROM finish();
ROLLBACK;
