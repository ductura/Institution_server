-- ARH-S9b: the shared request key (436-request-key.sql) on announcements and messages (migration
-- 20261227390000). A repeated request answers the first outcome and writes and tells nothing more,
-- another content under the key is ZD409, the sending limits do not refuse a repeat, and access is
-- checked on a repeat too (C-23). Two open connections are in
-- tests/db/request-key-messages-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004370' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;
INSERT INTO ref VALUES ('g1', '00000000-0000-4000-8000-000000437a01'), ('g2', '00000000-0000-4000-8000-000000437a02');
-- Marko teaches K2 and one seminar group of K1.
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Izmišljena grupa', pg_temp.id('vesna')),
       (pg_temp.id('g2'), pg_temp.id('k2'), pg_temp.id('fak_a'), 'Grupa drugog kolegija', pg_temp.id('marko'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'));

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.told(p_kind text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM institution.notification WHERE kind = p_kind
$$;
-- Keys and the other arguments are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.course(p_actor text, p_key text, p_group text, p_title text, p_corrects text DEFAULT 'NULL', p_course text DEFAULT 'k1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.post_course_announcement_with_key({%s}, %s, %s, %L, ''Izmišljeni tekst.'', %s)::text',
    p_course, p_key, p_group, p_title, p_corrects))
$$;
CREATE FUNCTION pg_temp.start(p_actor text, p_key text, p_people text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT conversation_id || '' '' || message_id FROM institution.start_conversation_with_key(%s, ARRAY[%s]::uuid[], ''Izmišljeni naslov'', %L, NULL, NULL)',
    p_key, p_people, p_body))
$$;
CREATE FUNCTION pg_temp.reply(p_actor text, p_key text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.post_conversation_message_with_key({c1}, %s, %L)::text', p_key, p_body))
$$;
CREATE FUNCTION pg_temp.work(p_actor text, p_key text, p_body text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT message_id || '' '' || sender_role || '' '' || created_at FROM collaboration.create_work_message_with_key(%L, %s, %L)',
    p_document, p_key, p_body))
$$;
CREATE FUNCTION pg_temp.everyone(p_actor text, p_key text, p_title text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id || '' '' || recipient_count || '' '' || cardinality(recipient_ids) FROM institution.post_institution_announcement_with_key(%s, ''students'', NULL, NULL, %L, ''Izmišljeni tekst.'')',
    p_key, p_title))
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
      'institution.require_course_announcement_author(uuid, uuid)',
      'institution.post_course_announcement_with_key(uuid, uuid, uuid, text, text, uuid)',
      'institution.start_conversation_with_key(uuid, uuid[], text, text, uuid, text)',
      'institution.post_conversation_message_with_key(uuid, uuid, text)',
      'collaboration.create_work_message_with_key(text, uuid, text)',
      'institution.post_institution_announcement_with_key(uuid, text, integer, uuid, text, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('institution.require_course_announcement_author(uuid, uuid)', 'ductus_identity', false, true, NULL, false),
            ('institution.post_course_announcement_with_key(uuid, uuid, uuid, text, text, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.start_conversation_with_key(uuid, uuid[], text, text, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.post_conversation_message_with_key(uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.create_work_message_with_key(text, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.post_institution_announcement_with_key(uuid, text, integer, uuid, text, text)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the five actions are open to the web role alone and the helper to nobody');

-- 2. An announcement in a course.
INSERT INTO ref SELECT 'a1', pg_temp.course('vesna', '{key1}', 'NULL', 'Prva objava');
CREATE TEMP TABLE after_first AS SELECT pg_temp.told('course_announcement') AS told;
SELECT is(pg_temp.course('vesna', '{key1}', 'NULL', 'Prva objava'), (SELECT val FROM ref WHERE name = 'a1'),
  'a repeated announcement answers the first one');
SELECT is((SELECT count(*) FROM institution.course_announcement WHERE course_id = pg_temp.id('k1')), 1::bigint, 'and is written once');
SELECT ok(told > 0 AND told = pg_temp.told('course_announcement'), 'and nobody is told twice') FROM after_first;
SELECT is(pg_temp.course('vesna', '{key1}', 'NULL', 'Druga objava'), 'ZD409: conflict', 'another title under the key is refused');
SELECT is(pg_temp.course('vesna', '{key1}', '{g1}', 'Prva objava'), 'ZD409: conflict', 'so is another audience');
SELECT is(pg_temp.course('vesna', '{key1}', 'NULL', 'Prva objava', '{a1}'), 'ZD409: conflict', 'and a correction');
SELECT is(pg_temp.course('vesna', 'NULL', 'NULL', 'Prva objava'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.course(who, '{key1}', 'NULL', 'Prva objava'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('boris', 'ZD404: not found'), ('petra', 'ZD404: not found'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.course('vesna', '{key2}', '{g2}', 'Prva objava'), 'ZD404: not found', 'a group of another course is unknown');
SELECT is(pg_temp.course('vesna', '{key2}', 'NULL', ''), 'ZD422: invalid input', 'a refused announcement');
SELECT isnt(pg_temp.course('vesna', '{key2}', 'NULL', 'Ispravljeni naslov'), 'ZD409: conflict', 'leaves its key free');
INSERT INTO ref SELECT 'a2', pg_temp.course('marko', '{key1}', '{g1}', 'Objava grupi');
SELECT is(pg_temp.course('marko', '{key1}', '{g1}', 'Objava grupi'), (SELECT val FROM ref WHERE name = 'a2'),
  'the same key of another person is another key, and the teacher of a group may repeat');
UPDATE institution.seminar_group_teacher SET valid_to = clock_timestamp() WHERE group_id = pg_temp.id('g1');
SELECT matches(pg_temp.course('marko', '{key1}', '{g1}', 'Objava grupi'), '^ZD40[34]: ',
  'after the relation to the group ends a repeat is refused');

-- 3. A new conversation. The recipients are a set.
INSERT INTO ref SELECT 'started', pg_temp.start('ana', '{key3}', '{vesna},{dora}', 'Dobar dan.');
INSERT INTO ref SELECT 'c1', split_part(val, ' ', 1) FROM ref WHERE name = 'started';
SELECT is(pg_temp.start('ana', '{key3}', '{vesna},{dora}', 'Dobar dan.'), (SELECT val FROM ref WHERE name = 'started'),
  'a repeated start answers the first conversation and message');
SELECT is(pg_temp.start('ana', '{key3}', '{dora},{vesna},{dora}', 'Dobar dan.'), (SELECT val FROM ref WHERE name = 'started'),
  'the order of the recipients does not matter');
SELECT is((SELECT count(*) FROM institution.conversation), 1::bigint, 'one conversation is written');
SELECT is(pg_temp.told('conversation_message'), 2::bigint, 'and each recipient is told once');
SELECT is(pg_temp.start('ana', '{key3}', '{vesna},{dora}', 'Drugi tekst.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.start('ana', '{key3}', '{vesna}', 'Dobar dan.'), 'ZD409: conflict', 'so are other recipients');
SELECT is(pg_temp.start('ana', 'NULL', '{vesna}', 'Dobar dan.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.start('anon', '{key3}', '{vesna}', 'Dobar dan.'), 'ZD401: not authenticated', 'nobody signed in');
SELECT isnt(pg_temp.start('vesna', '{key3}', '{ana}', 'Dobar dan.'), (SELECT val FROM ref WHERE name = 'started'),
  'the same key of another person starts another conversation');

-- 4. A message in a conversation.
INSERT INTO ref SELECT 'm1', pg_temp.reply('vesna', '{key4}', 'Izmišljeni odgovor.');
SELECT is(pg_temp.reply('vesna', '{key4}', 'Izmišljeni odgovor.'), (SELECT val FROM ref WHERE name = 'm1'),
  'a repeated message answers the first one');
SELECT is((SELECT count(*) FROM institution.conversation_message WHERE conversation_id = pg_temp.id('c1')), 2::bigint, 'and is written once');
SELECT is(pg_temp.reply('vesna', '{key4}', 'Drugi odgovor.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.reply('vesna', 'NULL', 'Izmišljeni odgovor.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.reply(who, '{key4}', 'Izmišljeni odgovor.'), 'ZD404: not found', who || ' is not in the conversation')
  FROM unnest(ARRAY['boris', 'marko', 'petra', 'iva']) who;
-- Rows are append-only; only an erased person's go, as here.
SET LOCAL session_replication_role = replica;
DELETE FROM institution.conversation_member WHERE conversation_id = pg_temp.id('c1') AND user_id IN (pg_temp.id('vesna'), pg_temp.id('ana'));
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.reply('vesna', '{key4}', 'Izmišljeni odgovor.'), 'ZD404: not found', 'out of the conversation a repeat is refused');
SELECT is(pg_temp.start('ana', '{key3}', '{vesna},{dora}', 'Dobar dan.'), 'ZD404: not found', 'and so is a repeated start');

-- 5. A message at a work.
INSERT INTO ref SELECT 'w1', pg_temp.work('ana', '{key5}', 'Izmišljeno pitanje.');
SELECT matches((SELECT val FROM ref WHERE name = 'w1'), '^[0-9a-f-]{36} student ', 'the student writes at the own work');
SELECT is(pg_temp.work('ana', '{key5}', 'Izmišljeno pitanje.'), (SELECT val FROM ref WHERE name = 'w1'),
  'a repeated message answers the first one, with its role and time');
SELECT is((SELECT count(*) FROM collaboration.work_message WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.work('ana', '{key5}', 'Drugo pitanje.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.work('ana', 'NULL', 'Izmišljeno pitanje.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.work(who, '{key5}', 'Izmišljeno pitanje.'), 'ZD403: forbidden', who || ' has no relation to the work')
  FROM unnest(ARRAY['dora', 'boris', 'petra', 'iva']) who;
SELECT is(pg_temp.work('ana', '{key5}', 'Izmišljeno pitanje.', 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');
SET LOCAL session_replication_role = replica;
DELETE FROM collaboration.work_message WHERE document_id = 'doc-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.work('ana', '{key5}', 'Izmišljeno pitanje.'), 'ZD403: forbidden', 'a repeat does not bring back a deleted message');

-- 6. An announcement of the institution: at most five a day, and a repeat is not one of them.
INSERT INTO ref SELECT 'e1', pg_temp.everyone('iva', '{key6}', 'Objava 6');
SELECT ok(split_part(val, ' ', 2)::int > 0 AND split_part(val, ' ', 2) = split_part(val, ' ', 3), 'the first answer names the recipients')
  FROM ref WHERE name = 'e1';
SELECT unalike(pg_temp.everyone('iva', '{key' || n || '}', 'Objava ' || n), 'ZD%', 'announcement ' || n || ' is sent')
  FROM generate_series(7, 10) n;
SELECT alike(pg_temp.everyone('iva', '{key11}', 'Objava 11'), 'ZD%', 'the sixth of the day is refused');
CREATE TEMP TABLE after_five AS SELECT pg_temp.told('institution_announcement') AS told;
SELECT is(pg_temp.everyone('iva', '{key6}', 'Objava 6'), split_part(val, ' ', 1) || ' ' || split_part(val, ' ', 2) || ' 0',
  'a repeat past the limit answers the first one, with nobody left to e-mail') FROM ref WHERE name = 'e1';
SELECT ok(told = pg_temp.told('institution_announcement'), 'and nobody is told again') FROM after_five;
SELECT is(pg_temp.everyone('iva', '{key6}', 'Drugi naslov'), 'ZD409: conflict', 'another title under the key is refused');
SELECT is(pg_temp.everyone('iva', 'NULL', 'Objava 6'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.everyone(who, '{key6}', 'Objava 6'), 'ZD403: forbidden', who || ' is not an administrator')
  FROM unnest(ARRAY['vesna', 'ana', 'nina']) who;
INSERT INTO ref SELECT 'e2', pg_temp.everyone('lea', '{key6}', 'Objava 6');
SELECT isnt(split_part((SELECT val FROM ref WHERE name = 'e2'), ' ', 1), split_part((SELECT val FROM ref WHERE name = 'e1'), ' ', 1),
  'the same key in another institution is another key');

-- 7. One key serves each action by itself, and only what was written keeps its key.
SELECT unalike(pg_temp.work('ana', '{key3}', 'Izmišljeno pitanje.'), 'ZD%', 'a key used for a conversation is free for a work');
SELECT is(pg_temp.keys(), 14::bigint, 'one key is kept for each thing written');

SELECT * FROM finish();
ROLLBACK;
