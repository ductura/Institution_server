-- PORUKE-SRV poruke-medu-ulogama (Ductus#2071; Daniel 12 Dec 2026): conversations between the users
-- of one institution, whatever their roles (migration 20261223330000). Only a member reads or writes
-- a conversation; anyone else, the administrator included, reads ZD404; no conversation crosses an
-- institution; every other member is told of a message, never the author. Personas of
-- institution.inc: Iva administrator, Vesna teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora
-- students in K1, Boris in no course, Nina with an unconfirmed teacher role; Lea administrator, Petra
-- teacher of K3 and Tomo student in K3 (fak-b). Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- Both institutions choose messages.allow_from = institution, so that anyone may start a conversation
-- here; the default (courses_and_mentors) is tested in 405-conversation-allow-from.sql.
INSERT INTO settings.value (level, institution_id, key, value)
SELECT 'institution', pg_temp.id(i), 'messages.allow_from', '"institution"'
  FROM (VALUES ('fak_a'), ('fak_b')) AS v (i);

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
CREATE FUNCTION pg_temp.is_id(p_answer text) RETURNS boolean LANGUAGE sql AS $$ SELECT p_answer ~ '^[0-9a-f-]{36}$' $$;
-- Starts a conversation as p_actor with the others in p_others (an SQL array of placeholders); the
-- answer is the conversation id or the error code.
CREATE FUNCTION pg_temp.start(p_actor text, p_others text, p_title text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN pg_temp.is_id(a) THEN a ELSE pg_temp.code(a) END FROM pg_temp.ask(p_actor, format(
    'SELECT conversation_id::text FROM institution.start_conversation(%s, %s, %L)',
    p_others, coalesce(quote_literal(p_title), 'NULL'), p_body)) a
$$;
CREATE FUNCTION pg_temp.post(p_actor text, p_conversation text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN pg_temp.is_id(a) THEN a ELSE pg_temp.code(a) END FROM pg_temp.ask(p_actor, format(
    'SELECT institution.post_conversation_message(%s, %L)::text', p_conversation, p_body)) a
$$;
-- The bodies p_actor reads in a conversation, newest first, or the error code.
CREATE FUNCTION pg_temp.bodies(p_actor text, p_conversation text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[A-Z0-9]{5}: ' THEN pg_temp.code(a) ELSE coalesce(a, '') END FROM pg_temp.ask(p_actor, format(
    'SELECT string_agg(body, ''|'' ORDER BY created_at DESC, id DESC) FROM institution.conversation_messages(%s, NULL)',
    p_conversation)) a
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT count(*)::text FROM institution.my_conversations(NULL)')
$$;
CREATE FUNCTION pg_temp.told(p_actor text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM institution.notification
   WHERE recipient_id = pg_temp.id(p_actor) AND kind = 'conversation_message'
$$;
CREATE FUNCTION pg_temp.unread(p_actor text, p_conversation text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT unread_count::text FROM institution.my_conversations(NULL) WHERE id = %s', p_conversation))
$$;

-- 1. A student writes to a teacher of another course (a direct conversation): both are members, the
-- teacher is told, the author is not.
INSERT INTO ref SELECT 'c1', pg_temp.start('ana', 'ARRAY[{marko}]::uuid[]', NULL, 'Izmišljeno: pitanje o konzultacijama.');
SELECT ok(pg_temp.is_id(pg_temp.id('c1')::text), 'a student starts a direct conversation with a teacher');
SELECT is(pg_temp.bodies('ana', '{c1}'), 'Izmišljeno: pitanje o konzultacijama.', 'the author reads it');
SELECT is(pg_temp.bodies('marko', '{c1}'), 'Izmišljeno: pitanje o konzultacijama.', 'the other member reads it');
SELECT is((SELECT kind FROM institution.conversation WHERE id = pg_temp.id('c1')), 'direct', 'it is direct');
SELECT is(pg_temp.told('marko'), 1, 'the teacher is told');
SELECT is(pg_temp.told('ana'), 0, 'the author is not told');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE kind = 'conversation_message' AND target_id = pg_temp.id('c1')
              AND event_key = 'conversation_message:' || (SELECT id FROM institution.conversation_message
                                                           WHERE conversation_id = pg_temp.id('c1'))), 1,
  'the notice holds identifiers only: the conversation and the message');
SELECT is(pg_temp.ask('marko', 'SELECT target_id::text FROM institution.list_conversation_notifications(NULL)'),
  pg_temp.id('c1')::text, 'the teacher lists the notice with the conversation');
SELECT is(pg_temp.ask('marko', 'SELECT (message_id = (SELECT max(id::text)::uuid FROM institution.conversation_messages(' ||
  quote_literal(pg_temp.id('c1')) || ', NULL)))::text FROM institution.list_conversation_notifications(NULL)'),
  'true', 'and with the message');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.list_conversation_notifications(NULL)'), '0',
  'the author lists none');
SELECT is(pg_temp.unread('marko', '{c1}'), '1', 'the teacher has one unread message');
SELECT is(pg_temp.unread('ana', '{c1}'), '0', 'the author has none');

-- 2. A non-member never reads, writes or marks it: another user of the institution, the
-- administrator and anyone of another institution read the same ZD404 as an unknown id.
SELECT is(pg_temp.bodies(c.actor, '{c1}'), 'ZD404', format('%s does not read the conversation', c.actor))
  FROM (VALUES ('dora'), ('vesna'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS c (actor);
SELECT is(pg_temp.bodies('anon', '{c1}'), 'ZD401', 'a request without a session is ZD401');
SELECT is(pg_temp.bodies('ana', '''00000000-0000-4000-8000-0000003510ff'''), 'ZD404', 'an unknown conversation is ZD404');
SELECT is(pg_temp.post(c.actor, '{c1}', 'Upad.'), 'ZD404', format('%s does not write to it', c.actor))
  FROM (VALUES ('dora'), ('iva'), ('petra'), ('lea')) AS c (actor);
SELECT is(pg_temp.code(pg_temp.ask(c.actor, format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c1')))),
  'ZD404', format('%s does not mark it read', c.actor))
  FROM (VALUES ('dora'), ('iva'), ('petra')) AS c (actor);
SELECT is(pg_temp.listed(c.actor), '0', format('%s lists no conversation', c.actor))
  FROM (VALUES ('dora'), ('iva'), ('petra'), ('tomo')) AS c (actor);
SELECT is(pg_temp.listed('ana'), '1', 'the student lists hers');
SELECT is(pg_temp.listed('marko'), '1', 'the teacher lists his');
SELECT is((SELECT count(*)::int FROM institution.conversation_message WHERE body = 'Upad.'), 0, 'nothing was written');

-- 3. No conversation crosses an institution: an account of fak-b is the same as an unknown one.
SELECT is(pg_temp.start('ana', 'ARRAY[{petra}]::uuid[]', NULL, 'Preko granice.'), 'ZD404',
  'a student of fak-a cannot start one with a teacher of fak-b');
SELECT is(pg_temp.start('lea', 'ARRAY[{iva}]::uuid[]', NULL, 'Preko granice.'), 'ZD404',
  'an administrator of fak-b cannot start one with the administrator of fak-a');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}, {tomo}]::uuid[]', NULL, 'Preko granice.'), 'ZD404',
  'a group with one account of fak-b is refused whole');
SELECT is(pg_temp.start('ana', 'ARRAY[''00000000-0000-4000-8000-0000003510fe''::uuid]', NULL, 'Nitko.'), 'ZD404',
  'an unknown account is ZD404');
SELECT is((SELECT count(*)::int FROM institution.conversation), 1, 'no conversation was made');

-- 4. Every role writes to every role of its institution: the administrator to a student, a teacher
-- with an unconfirmed role to a teacher, and inside fak-b.
SELECT ok(pg_temp.is_id(pg_temp.start('iva', 'ARRAY[{boris}]::uuid[]', NULL, 'Izmišljeno: obavijest službe.')),
  'the administrator writes to a student');
SELECT ok(pg_temp.is_id(pg_temp.start('nina', 'ARRAY[{vesna}]::uuid[]', NULL, 'Izmišljeno: pozdrav.')),
  'a teacher with an unconfirmed role writes to a teacher');
INSERT INTO ref SELECT 'c3', pg_temp.start('tomo', 'ARRAY[{lea}]::uuid[]', NULL, 'Izmišljeno: pitanje službi.');
SELECT ok(pg_temp.is_id(pg_temp.id('c3')::text), 'a student of fak-b writes to the administrator of fak-b');
SELECT is(pg_temp.bodies('lea', '{c3}'), 'Izmišljeno: pitanje službi.', 'who reads it');
SELECT is(pg_temp.bodies('iva', '{c3}'), 'ZD404', 'the administrator of fak-a does not');

-- 5. A direct conversation of the same two is one: starting it again takes the message instead, from
-- either side.
SELECT is(pg_temp.start('marko', 'ARRAY[{ana}, {marko}, {ana}]::uuid[]', NULL, 'Izmišljeno: odgovor.'),
  pg_temp.id('c1')::text, 'the other side starting it again (self and repeats dropped) gets the same conversation');
SELECT is(pg_temp.bodies('ana', '{c1}'), 'Izmišljeno: odgovor.|Izmišljeno: pitanje o konzultacijama.',
  'with the message added, newest first');
SELECT is(pg_temp.told('ana'), 1, 'the student is told of the answer');
SELECT is(pg_temp.unread('marko', '{c1}'), '0', 'writing reads the conversation for the author');

-- 6. A group: a teacher with the students of the course; a member writes, every other member is told.
INSERT INTO ref SELECT 'c2', pg_temp.start('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'Seminar K1', 'Izmišljeno: dobrodošli.');
SELECT ok(pg_temp.is_id(pg_temp.id('c2')::text), 'a teacher starts a group with two students');
SELECT is((SELECT kind || ':' || title FROM institution.conversation WHERE id = pg_temp.id('c2')), 'group:Seminar K1',
  'a group with its title');
SELECT is(pg_temp.ask('dora', format(
  'SELECT array_length(member_ids, 1)::text FROM institution.my_conversations(NULL) WHERE id = %L', pg_temp.id('c2'))),
  '3', 'its three members are listed');
SELECT ok(pg_temp.is_id(pg_temp.post('dora', '{c2}', 'Izmišljeno: hvala.')), 'a student member writes to the group');
SELECT is((SELECT count(*)::int FROM institution.notification n
            JOIN institution.conversation_message m ON n.event_key = 'conversation_message:' || m.id
           WHERE m.body = 'Izmišljeno: hvala.'), 2, 'the two other members are told');
SELECT is((SELECT count(*)::int FROM institution.notification n
            JOIN institution.conversation_message m ON n.event_key = 'conversation_message:' || m.id
           WHERE m.body = 'Izmišljeno: hvala.' AND n.recipient_id = pg_temp.id('dora')), 0, 'the author is not');
SELECT is(pg_temp.bodies('marko', '{c2}'), 'ZD404', 'a teacher outside the group does not read it');
SELECT ok(pg_temp.is_id(pg_temp.start('ana', 'ARRAY[{marko}]::uuid[]', 'Tema', 'Izmišljeno: zasebno.')),
  'a title makes a group even of two');
SELECT is((SELECT kind FROM institution.conversation WHERE title = 'Tema'), 'group', 'so it is a group');

-- 7. Reading: the member marks the conversation read; the unread count and the notices follow; the
-- list orders by the latest activity.
SELECT is(pg_temp.unread('ana', '{c2}'), '2', 'the student has two unread messages in the group');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c2'))), '',
  'the student marks the group read');
SELECT is(pg_temp.unread('ana', '{c2}'), '0', 'nothing is unread');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE recipient_id = pg_temp.id('ana') AND target_id = pg_temp.id('c2') AND read_at IS NULL), 0,
  'her notices of the group are read');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE recipient_id = pg_temp.id('ana') AND target_id = pg_temp.id('c1') AND read_at IS NULL), 1,
  'her notice of the other conversation is not');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c2'))), '',
  'a retry changes nothing');
SELECT is(pg_temp.ask('ana', 'SELECT title FROM institution.my_conversations(NULL) LIMIT 1'), 'Tema',
  'the newest activity is first');
SELECT is(pg_temp.ask('ana', format(
  'SELECT string_agg(coalesce(title, kind), ''|'') FROM institution.my_conversations(%L)', pg_temp.id('c2'))),
  'direct', 'a cursor gives the older conversations');
SELECT is(pg_temp.code(pg_temp.ask('ana', format('SELECT count(*)::text FROM institution.my_conversations(%L)',
  pg_temp.id('c3')))), 'ZD404', 'another''s conversation as a cursor is ZD404');
SELECT is(pg_temp.code(pg_temp.ask('marko', format('SELECT count(*)::text FROM institution.conversation_messages(%L, %L)',
  pg_temp.id('c1'), (SELECT id FROM institution.conversation_message WHERE body = 'Izmišljeno: hvala.')))),
  'ZD404', 'a message of another conversation as a cursor is ZD404');
SELECT is(pg_temp.code(pg_temp.ask('tomo', format('SELECT count(*)::text FROM institution.list_conversation_notifications(%L)',
  (SELECT id FROM institution.notification WHERE recipient_id = pg_temp.id('ana') LIMIT 1)))),
  'ZD403', 'another''s notice as a cursor is refused');

-- 8. Refused input: ZD422; nothing is written.
SELECT is(pg_temp.post('ana', '{c1}', ''), 'ZD422', 'an empty message is refused');
SELECT is(pg_temp.post('ana', '{c1}', '   '), 'ZD422', 'a message of white space is refused');
SELECT is(pg_temp.post('ana', '{c1}', repeat('b', 4001)), 'ZD422', 'a message over 4000 is refused');
SELECT is(pg_temp.post('ana', '{c1}', 'Skriveno' || chr(8203)), 'ZD422', 'an invisible character is refused');
SELECT ok(pg_temp.is_id(pg_temp.post('ana', '{c1}', repeat('b', 3999) || E'\n')),
  'a message of 4000 with a line break is accepted');
SELECT is(pg_temp.start('ana', 'ARRAY[]::uuid[]', NULL, 'Sam.'), 'ZD422', 'no other member is refused');
SELECT is(pg_temp.start('ana', 'ARRAY[{ana}]::uuid[]', NULL, 'Sam.'), 'ZD422', 'only oneself is refused');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}, NULL]::uuid[]', NULL, 'Null.'), 'ZD422', 'a null member is refused');
SELECT is(pg_temp.start('ana', 'NULL::uuid[]', NULL, 'Null.'), 'ZD422', 'no list is refused');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', repeat('t', 121), 'Naslov.'), 'ZD422', 'a title over 120 is refused');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', 'Naslov' || chr(8203), 'Naslov.'), 'ZD422',
  'an invisible character in the title is refused');
SELECT is(pg_temp.start('ana', 'ARRAY[{dora}]::uuid[]', NULL, ''), 'ZD422', 'a conversation without a first message is refused');
SELECT is(pg_temp.start('ana', format('ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 100))::uuid[]'), NULL, 'Puno.'),
  'ZD422', 'more than 99 others are refused');

-- 9. The tables: only through the definers, append-only, the web process has no grant.
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.conversation_message')), '42501',
  'the web process does not read the messages');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.conversation')), '42501',
  'nor the conversations');
SELECT throws_ok(format('UPDATE institution.conversation_message SET body = ''x'' WHERE conversation_id = %L', pg_temp.id('c1')),
  NULL, NULL, 'a message is never changed');
SELECT throws_ok(format('DELETE FROM institution.conversation_member WHERE conversation_id = %L', pg_temp.id('c1')),
  NULL, NULL, 'a member is never removed');
SELECT throws_ok(format('DELETE FROM institution.conversation WHERE id = %L', pg_temp.id('c1')),
  NULL, NULL, 'a conversation is never removed');

-- 10. The bounds per user: 20 messages a minute (ZD429), counted for the sender only.
SELECT is((SELECT count(*)::int FROM institution.conversation_message WHERE sender_id = pg_temp.id('dora')), 1,
  'Dora wrote one message so far');
SELECT ok(pg_temp.is_id(pg_temp.post('dora', '{c2}', 'Izmišljeno ' || n)), format('message %s passes', n))
  FROM generate_series(2, 20) n;
SELECT is(pg_temp.post('dora', '{c2}', 'Izmišljeno 21'), 'ZD429', 'the 21st in a minute is refused');
SELECT ok(pg_temp.is_id(pg_temp.post('vesna', '{c2}', 'Izmišljeno: drugi pošiljatelj.')),
  'another sender still writes');
-- 30 new conversations in 24 hours.
SELECT is((SELECT count(*)::int FROM institution.conversation WHERE created_by = pg_temp.id('iva')), 1,
  'the administrator started one so far');
-- Each start writes a message too, so the 29 others are written here directly (no message), and one
-- older than 24 hours does not count.
INSERT INTO institution.conversation (institution_id, kind, created_by, created_at)
SELECT pg_temp.id('fak_a'), 'group', pg_temp.id('iva'), statement_timestamp() - make_interval(mins => n)
  FROM generate_series(1, 29) n;
INSERT INTO institution.conversation (institution_id, kind, created_by, created_at)
VALUES (pg_temp.id('fak_a'), 'group', pg_temp.id('iva'), statement_timestamp() - interval '25 hours');
SELECT is(pg_temp.start('iva', 'ARRAY[{dora}]::uuid[]', NULL, 'Izmišljeno.'),
  'ZD429', 'the 31st new conversation in 24 hours is refused');
SELECT is(pg_temp.start('iva', 'ARRAY[{ana}, {dora}]::uuid[]', 'Grupa', 'Izmišljeno.'),
  'ZD429', 'so is a new group');
SELECT ok(pg_temp.is_id(pg_temp.start('iva', 'ARRAY[{boris}]::uuid[]', NULL, 'Izmišljeno: opet.')),
  'an existing direct conversation still takes a message past the bound');

-- 11. 500 messages in 24 hours (ZD429): Tomo wrote one; 498 more inside the day are written here
-- directly (older than a minute, so the minute bound stays out of it), one of 25 hours ago does not
-- count. The 500th passes, the 501st is refused.
SELECT is((SELECT count(*)::int FROM institution.conversation_message WHERE sender_id = pg_temp.id('tomo')), 1,
  'Tomo wrote one message so far');
INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body, created_at)
SELECT pg_temp.id('fak_b'), pg_temp.id('c3'), pg_temp.id('tomo'), 'Izmišljeno staro ' || n,
       clock_timestamp() - interval '2 minutes' - make_interval(secs => n * 160)
  FROM generate_series(1, 498) n;
INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body, created_at)
VALUES (pg_temp.id('fak_b'), pg_temp.id('c3'), pg_temp.id('tomo'), 'Izmišljeno: jučer.',
        clock_timestamp() - interval '25 hours');
SELECT ok(pg_temp.is_id(pg_temp.post('tomo', '{c3}', 'Izmišljeno: petstota.')),
  'the 500th message in 24 hours passes (one of 25 hours ago does not count)');
SELECT is(pg_temp.post('tomo', '{c3}', 'Izmišljeno: petsto prva.'), 'ZD429', 'the 501st in 24 hours is refused');
SELECT is((SELECT count(*)::int FROM institution.conversation_message WHERE body = 'Izmišljeno: petsto prva.'), 0,
  'and not written');
SELECT ok(pg_temp.is_id(pg_temp.post('lea', '{c3}', 'Izmišljeno: odgovor službe.')),
  'the other member of the conversation still writes');

-- 12. A message committed while a member marks the conversation read (Codex, vlak #1588): it comes
-- after the newest the reading took, so its notice stays unread, as the unread count says. The other
-- member's commit is staged by a trigger that writes Marko's message once Ana's mark is stored,
-- before her notices are marked.
SELECT ok(pg_temp.is_id(pg_temp.post('marko', '{c1}', 'Izmišljeno: prije čitanja.')), 'Marko writes to Ana');
SELECT is(pg_temp.unread('ana', '{c1}'), '1', 'Ana has one unread message from Marko');
SELECT set_config('test.race', 'on', true);
SELECT format($f$
  CREATE FUNCTION pg_temp.race() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $b$
  BEGIN
    IF NEW.user_id = %L AND current_setting('test.race', true) = 'on' THEN
      PERFORM set_config('test.race', 'off', true);
      PERFORM institution.write_conversation_message(%L, %L, 'Izmišljeno: stiglo usred čitanja.');
    END IF;
    RETURN NULL;
  END
  $b$
$f$, pg_temp.id('ana'), pg_temp.id('marko'), pg_temp.id('c1')) \gexec
CREATE TRIGGER conversation_read_race AFTER INSERT OR UPDATE ON institution.conversation_read
  FOR EACH ROW EXECUTE FUNCTION pg_temp.race();
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c1'))), '',
  'Ana marks the conversation read');
DROP TRIGGER conversation_read_race ON institution.conversation_read;
SELECT is(current_setting('test.race'), 'off', 'the other member''s message came in the middle');
SELECT is(pg_temp.unread('ana', '{c1}'), '1', 'the message that came in the middle is unread');
SELECT is((SELECT count(*)::int FROM institution.notification n
            JOIN institution.conversation_message m ON n.event_key = 'conversation_message:' || m.id
           WHERE n.recipient_id = pg_temp.id('ana') AND m.body = 'Izmišljeno: stiglo usred čitanja.'
             AND n.read_at IS NULL), 1, 'and so is its notice');
SELECT is((SELECT count(*)::int FROM institution.notification n
            JOIN institution.conversation_message m ON n.event_key = 'conversation_message:' || m.id
           WHERE n.recipient_id = pg_temp.id('ana') AND m.body IN ('Izmišljeno: odgovor.', 'Izmišljeno: prije čitanja.')
             AND n.read_at IS NULL), 0,
  'the notices of the messages she read are read');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c1'))), '',
  'reading again');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE recipient_id = pg_temp.id('ana') AND target_id = pg_temp.id('c1') AND read_at IS NULL), 0,
  'reads the rest');
SELECT is(pg_temp.unread('ana', '{c1}'), '0', 'and nothing is unread');

-- 13. Concurrent writes and a read mark (Codex, vlak #1591): A writes and leaves the transaction
-- open, B writes and commits, C marks read before A commits; were C's mark taken then, A's earlier
-- time would fall below it for good. Every write takes the conversation's lock exclusive before its
-- time is taken, and the mark takes it shared before the newest is read, so B waits for A, C waits
-- for both, and a mark is always a committed prefix. The locks are held to the end of the
-- transaction (this test is one, so they are seen in pg_locks); a fresh group has no lock yet.
CREATE FUNCTION pg_temp.conversation_locked(p_conversation uuid, p_mode text) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM pg_locks l
                  WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted AND l.objsubid = 1
                    AND l.mode = p_mode
                    AND ((l.classid::bigint << 32) | l.objid::bigint)
                        = hashtextextended('institution.conversation:' || p_conversation, 0))
$$;
-- Where in a function's source a text first is (0 when it is not there).
CREATE FUNCTION pg_temp.at(p_function text, p_text text) RETURNS integer LANGUAGE sql AS $$
  SELECT strpos(p.prosrc, p_text) FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace AND p.proname = p_function
$$;
INSERT INTO ref SELECT 'c13', pg_temp.start('vesna', 'ARRAY[{ana},{dora}]::uuid[]', 'Izmišljeno: grupa 13',
  'Izmišljeno: prva poruka grupi.');
SELECT ok(pg_temp.is_id(pg_temp.id('c13')::text), 'a teacher starts a group with two students');
SELECT is(pg_temp.conversation_locked(pg_temp.id('c13'), 'ExclusiveLock'), true,
  'starting it wrote the first message under the conversation''s exclusive lock');
SELECT is(pg_temp.conversation_locked(pg_temp.id('c13'), 'ShareLock'), false, 'nobody has marked it read yet');
SELECT ok(pg_temp.is_id(pg_temp.post('ana', '{c13}', 'Izmišljeno: odgovor grupi.')), 'a student writes to the group');
SELECT is(pg_temp.ask('dora', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c13'))), '',
  'the other student marks it read');
SELECT is(pg_temp.conversation_locked(pg_temp.id('c13'), 'ShareLock'), true,
  'the mark took the conversation''s lock shared');
SELECT is(pg_temp.unread('dora', '{c13}'), '0', 'and covers both committed messages');
SELECT ok(pg_temp.at('write_conversation_message', 'pg_advisory_xact_lock(hashtextextended(''institution.conversation:''') > 0
      AND pg_temp.at('write_conversation_message', 'pg_advisory_xact_lock(hashtextextended(''institution.conversation:''')
          < pg_temp.at('write_conversation_message', 'INSERT INTO institution.conversation_message'),
  'a write takes the conversation''s lock before its time is taken (the insert)');
SELECT ok(pg_temp.at('write_conversation_message', 'institution.conversation_sender:')
          < pg_temp.at('write_conversation_message', 'institution.conversation:'''),
  'after the sender''s lock, the one order of the two');
SELECT ok(pg_temp.at('read_conversation', 'pg_advisory_xact_lock_shared(hashtextextended(''institution.conversation:''') > 0
      AND pg_temp.at('read_conversation', 'pg_advisory_xact_lock_shared(hashtextextended(''institution.conversation:''')
          < pg_temp.at('read_conversation', 'max(m.created_at)'),
  'a mark takes the lock before it reads the newest message');
SELECT is((SELECT count(*)::int FROM pg_proc p
            WHERE p.pronamespace = 'institution'::regnamespace AND p.proname <> 'write_conversation_message'
              AND strpos(p.prosrc, 'INSERT INTO institution.conversation_message') > 0), 0,
  'no other function writes a message, so none writes around the lock');

SELECT * FROM finish();
ROLLBACK;
