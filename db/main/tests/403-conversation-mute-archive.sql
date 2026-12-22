-- POST-SRV-PORUKE-UTISAJ (Daniel 12 Dec 2026, settings and sounds): a member mutes a conversation
-- for eight hours, a week or always, and archives it, each for themselves only (migration
-- 20261225290000). A muted conversation makes no notification, but its messages stay and count as
-- unread; an archive hides nothing from anyone. Only a member sets or reads their own state; anyone
-- else, and an unknown id, reads ZD404. Personas of institution.inc: Iva administrator, Vesna
-- teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora students in K1; Petra teacher of K3 and
-- Tomo student in K3 (fak-b). Synthetic data only.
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
CREATE FUNCTION pg_temp.start(p_actor text, p_others text, p_title text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT conversation_id::text FROM institution.start_conversation(%s, %s, %L)',
    p_others, coalesce(quote_literal(p_title), 'NULL'), p_body))
$$;
CREATE FUNCTION pg_temp.post(p_actor text, p_conversation text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.post_conversation_message(%s, %L)::text', p_conversation, p_body))
$$;
-- The state the call answers, as "muted/until-set/archived", or the error code.
CREATE FUNCTION pg_temp.mute(p_actor text, p_conversation text, p_duration text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[A-Z0-9]{5}: ' THEN pg_temp.code(a) ELSE a END FROM pg_temp.ask(p_actor, format(
    'SELECT concat_ws(''/'', muted, muted_until IS NOT NULL, archived) FROM institution.mute_conversation(%s, %s)',
    p_conversation, coalesce(quote_literal(p_duration), 'NULL'))) a
$$;
CREATE FUNCTION pg_temp.archive(p_actor text, p_conversation text, p_archived text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[A-Z0-9]{5}: ' THEN pg_temp.code(a) ELSE a END FROM pg_temp.ask(p_actor, format(
    'SELECT concat_ws(''/'', muted, muted_until IS NOT NULL, archived) FROM institution.archive_conversation(%s, %s)',
    p_conversation, p_archived)) a
$$;
-- How many notices of a message with this body p_actor got.
CREATE FUNCTION pg_temp.told(p_actor text, p_body text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM institution.notification n
    JOIN institution.conversation_message m ON n.event_key = 'conversation_message:' || m.id
   WHERE n.recipient_id = pg_temp.id(p_actor) AND n.kind = 'conversation_message' AND m.body = p_body
$$;
CREATE FUNCTION pg_temp.unread(p_actor text, p_conversation text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT unread_count::text FROM institution.my_conversations(NULL) WHERE id = %s', p_conversation))
$$;
CREATE FUNCTION pg_temp.settings(p_actor text, p_ids text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[A-Z0-9]{5}: ' THEN pg_temp.code(a) ELSE coalesce(a, '') END FROM pg_temp.ask(p_actor, format(
    'SELECT string_agg(concat_ws(''/'', conversation_id, muted, muted_until IS NOT NULL, archived), '' '')
       FROM institution.my_conversation_settings(%s)', p_ids)) a
$$;

INSERT INTO ref SELECT 'c1', pg_temp.start('ana', 'ARRAY[{marko}]::uuid[]', NULL, 'Izmišljeno: prvo pitanje.');
INSERT INTO ref SELECT 'c2', pg_temp.start('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'Seminar K1', 'Izmišljeno: dobrodošli.');
INSERT INTO ref SELECT 'c3', pg_temp.start('tomo', 'ARRAY[{petra}]::uuid[]', NULL, 'Izmišljeno: pitanje u fak-b.');
SELECT ok(pg_temp.id('c1') IS NOT NULL AND pg_temp.id('c2') IS NOT NULL AND pg_temp.id('c3') IS NOT NULL,
  'three conversations to mute and archive');
SELECT is(pg_temp.told('marko', 'Izmišljeno: prvo pitanje.'), 1, 'before a mute the other member is told');

-- 1. A muted conversation makes no notification; the message stays and is unread.
SELECT is(pg_temp.mute('marko', '{c1}', 'eight_hours'), 't/t/f', 'Marko mutes it for eight hours');
SELECT ok((SELECT muted_until BETWEEN statement_timestamp() + interval '8 hours' - interval '1 minute'
                                  AND statement_timestamp() + interval '8 hours' + interval '1 minute'
             FROM institution.conversation_member_setting
            WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('marko')),
  'for eight hours from now');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: tijekom utišanja.') ~ '^[0-9a-f-]{36}$', 'Ana writes');
SELECT is(pg_temp.told('marko', 'Izmišljeno: tijekom utišanja.'), 0, 'the muted member is not told');
SELECT is(pg_temp.unread('marko', '{c1}'), '2', 'but the message is there and unread');
SELECT is(pg_temp.ask('marko', format(
  'SELECT count(*)::text FROM institution.conversation_messages(%L, NULL)', pg_temp.id('c1'))), '2',
  'and he reads it');
SELECT is(pg_temp.settings('ana', 'ARRAY[{c1}]::uuid[]'), '', 'the mute is Marko''s only: Ana''s state is none');
SELECT ok(pg_temp.post('marko', '{c1}', 'Izmišljeno: odgovor dok je utišano.') ~ '^[0-9a-f-]{36}$', 'Marko answers');
SELECT is(pg_temp.told('ana', 'Izmišljeno: odgovor dok je utišano.'), 1, 'Ana, who did not mute it, is told');

-- 2. Unmuting (null): the next message tells him again.
SELECT is(pg_temp.mute('marko', '{c1}', NULL), 'f/f/f', 'Marko unmutes it');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: nakon utišanja.') ~ '^[0-9a-f-]{36}$', 'Ana writes again');
SELECT is(pg_temp.told('marko', 'Izmišljeno: nakon utišanja.'), 1, 'now he is told');

-- 3. A week and always; muting again replaces the end; a mute that ended tells again.
SELECT is(pg_temp.mute('marko', '{c1}', 'week'), 't/t/f', 'a week');
SELECT ok((SELECT muted_until BETWEEN statement_timestamp() + interval '7 days' - interval '1 minute'
                                  AND statement_timestamp() + interval '7 days' + interval '1 minute'
             FROM institution.conversation_member_setting
            WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('marko')),
  'ends a week from now');
SELECT is(pg_temp.mute('marko', '{c1}', 'always'), 't/f/f', 'always: muted, with no end');
SELECT is((SELECT muted_until FROM institution.conversation_member_setting
            WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('marko')),
  'infinity'::timestamptz, 'stored as infinity');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: zauvijek tiho.') ~ '^[0-9a-f-]{36}$', 'Ana writes');
SELECT is(pg_temp.told('marko', 'Izmišljeno: zauvijek tiho.'), 0, 'always: not told');
UPDATE institution.conversation_member_setting SET muted_until = statement_timestamp() - interval '1 second'
 WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.settings('marko', 'ARRAY[{c1}]::uuid[]'), pg_temp.id('c1') || '/f/f/f',
  'a mute whose end has passed reads as not muted');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: utišanje isteklo.') ~ '^[0-9a-f-]{36}$', 'Ana writes');
SELECT is(pg_temp.told('marko', 'Izmišljeno: utišanje isteklo.'), 1, 'and he is told again');

-- 4. In a group, only the member who muted it is not told.
SELECT is(pg_temp.mute('dora', '{c2}', 'always'), 't/f/f', 'Dora mutes the group');
SELECT ok(pg_temp.post('vesna', '{c2}', 'Izmišljeno: obavijest grupi.') ~ '^[0-9a-f-]{36}$', 'Vesna writes to the group');
SELECT is(pg_temp.told('dora', 'Izmišljeno: obavijest grupi.'), 0, 'Dora is not told');
SELECT is(pg_temp.told('ana', 'Izmišljeno: obavijest grupi.'), 1, 'Ana is');
SELECT is(pg_temp.told('vesna', 'Izmišljeno: obavijest grupi.'), 0, 'the author never is');
SELECT is(pg_temp.ask('dora', format('SELECT institution.read_conversation(%L)::text', pg_temp.id('c2'))), '',
  'Dora still marks it read');
SELECT is(pg_temp.unread('dora', '{c2}'), '0', 'and nothing is unread');

-- 5. Archiving: for the member only; every member still reads every message.
SELECT is(pg_temp.archive('ana', '{c1}', 'true'), 'f/f/t', 'Ana archives the conversation with Marko');
SELECT is(pg_temp.settings('marko', 'ARRAY[{c1}]::uuid[]'), pg_temp.id('c1') || '/f/f/f',
  'Marko''s state is not archived');
SELECT is(pg_temp.ask('marko', format(
  'SELECT count(*)::text FROM institution.conversation_messages(%L, NULL)', pg_temp.id('c1'))), '6',
  'Marko reads every message');
SELECT is(pg_temp.ask('ana', format(
  'SELECT count(*)::text FROM institution.conversation_messages(%L, NULL)', pg_temp.id('c1'))), '6',
  'and so does Ana');
SELECT is(pg_temp.ask('ana', format(
  'SELECT count(*)::text FROM institution.my_conversations(NULL) WHERE id = %L', pg_temp.id('c1'))), '1',
  'it stays in her list, with its state beside it');
CREATE TEMP TABLE first_archive AS
  SELECT archived_at FROM institution.conversation_member_setting
   WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('ana');
SELECT is(pg_temp.archive('ana', '{c1}', 'true'), 'f/f/t', 'archiving again');
SELECT is((SELECT archived_at FROM institution.conversation_member_setting
            WHERE conversation_id = pg_temp.id('c1') AND user_id = pg_temp.id('ana')),
  (SELECT archived_at FROM first_archive), 'keeps the first time');
SELECT ok(pg_temp.post('marko', '{c1}', 'Izmišljeno: poruka u arhivu.') ~ '^[0-9a-f-]{36}$', 'Marko writes');
SELECT is(pg_temp.told('ana', 'Izmišljeno: poruka u arhivu.'), 1, 'an archived conversation that is not muted still tells');
SELECT is(pg_temp.settings('ana', 'ARRAY[{c1}]::uuid[]'), pg_temp.id('c1') || '/f/f/t',
  'and a new message does not take it out of the archive');
SELECT is(pg_temp.mute('ana', '{c1}', 'week'), 't/t/t', 'a mute keeps the archive');
SELECT is(pg_temp.archive('ana', '{c1}', 'false'), 't/t/f', 'taking it back keeps the mute');

-- 6. Only a member: anyone else, the administrator included, and an unknown id read the same ZD404,
-- even with input that would be refused; no session ZD401.
SELECT is(pg_temp.mute(c.actor, '{c1}', 'week'), 'ZD404', format('%s does not mute the conversation', c.actor))
  FROM (VALUES ('dora'), ('vesna'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS c (actor);
SELECT is(pg_temp.archive(c.actor, '{c1}', 'true'), 'ZD404', format('%s does not archive it', c.actor))
  FROM (VALUES ('dora'), ('vesna'), ('iva'), ('petra'), ('lea')) AS c (actor);
SELECT is(pg_temp.mute('ana', '''00000000-0000-4000-8000-0000004030ff''', 'week'), 'ZD404', 'an unknown id is ZD404');
SELECT is(pg_temp.archive('ana', '''00000000-0000-4000-8000-0000004030ff''', 'true'), 'ZD404', 'for archive too');
SELECT is(pg_temp.mute('dora', '{c1}', 'mjesec'), 'ZD404', 'a non-member with a bad duration is ZD404, not ZD422');
SELECT is(pg_temp.archive('dora', '{c1}', 'NULL'), 'ZD404', 'and with no archive value');
SELECT is(pg_temp.mute('anon', '{c1}', 'week'), 'ZD401', 'no session is ZD401');
SELECT is(pg_temp.archive('anon', '{c1}', 'true'), 'ZD401', 'for archive too');
SELECT is(pg_temp.settings('anon', 'ARRAY[{c1}]::uuid[]'), 'ZD401', 'and for reading the state');
SELECT is((SELECT count(*)::int FROM institution.conversation_member_setting
            WHERE user_id NOT IN (pg_temp.id('ana'), pg_temp.id('marko'), pg_temp.id('dora'))), 0,
  'no state was written for anyone else');

-- 7. Refused input of a member: ZD422, nothing changes.
SELECT is(pg_temp.mute('ana', '{c1}', 'month'), 'ZD422', 'an unknown duration is refused');
SELECT is(pg_temp.mute('ana', '{c1}', ''), 'ZD422', 'an empty one too');
SELECT is(pg_temp.archive('ana', '{c1}', 'NULL'), 'ZD422', 'archive needs true or false');
SELECT is(pg_temp.settings('ana', 'ARRAY[{c1}]::uuid[]'), pg_temp.id('c1') || '/t/t/f', 'the state is as before');
SELECT is(pg_temp.settings('ana', 'NULL::uuid[]'), 'ZD422', 'no list is refused');
SELECT is(pg_temp.settings('ana', 'ARRAY[{c1}, NULL]::uuid[]'), 'ZD422', 'a null element is refused');
SELECT is(pg_temp.settings('ana', 'ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 101))'), 'ZD422',
  'more than 100 are refused');

-- 8. Reading the state: only the caller's own rows; another's conversation and an unknown id give
-- no row, the same as a conversation without a state.
SELECT is(pg_temp.mute('petra', '{c3}', 'always'), 't/f/f', 'Petra mutes her conversation in fak-b');
SELECT is(pg_temp.settings('ana', 'ARRAY[{c1}, {c2}, {c3}, ''00000000-0000-4000-8000-0000004030ff'']::uuid[]'),
  pg_temp.id('c1') || '/t/t/f', 'Ana reads only her own state');
SELECT is(pg_temp.settings('dora', 'ARRAY[{c1}, {c2}]::uuid[]'), pg_temp.id('c2') || '/t/f/f',
  'Dora reads her mute of the group, nothing of the conversation she is not in');
SELECT is(pg_temp.settings('tomo', 'ARRAY[{c3}]::uuid[]'), '', 'Tomo does not read Petra''s state of their conversation');

-- 9. The table: forced RLS; the owner role writes only the session's own row; the web process has
-- no grant; a state exists only for a member.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'conversation_member_setting has forced RLS and the owner ductus_identity')
  FROM pg_class c WHERE c.oid = 'institution.conversation_member_setting'::regclass;
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.conversation_member_setting')),
  '42501', 'the web process does not read the table');
SELECT is(pg_temp.code(pg_temp.ask('ana', format(
  'UPDATE institution.conversation_member_setting SET muted_until = NULL WHERE conversation_id = %L RETURNING 1',
  pg_temp.id('c1')))), '42501', 'nor write it');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', format(
  'WITH u AS (UPDATE institution.conversation_member_setting SET muted_until = NULL
               WHERE conversation_id = %L AND user_id = %L RETURNING 1) SELECT count(*)::text FROM u',
  pg_temp.id('c2'), pg_temp.id('dora'))), '0',
  'the owner role with Ana''s session changes no row of Dora');
SELECT is(pg_temp.settings('dora', 'ARRAY[{c2}]::uuid[]'), pg_temp.id('c2') || '/t/f/f', 'Dora''s mute holds');
SELECT is(pg_temp.code(pg_temp.ask_as('ductus_identity', 'ana', format(
  'INSERT INTO institution.conversation_member_setting (conversation_id, user_id, institution_id, muted_until)
   VALUES (%L, %L, %L, ''infinity'') RETURNING 1', pg_temp.id('c2'), pg_temp.id('vesna'), pg_temp.id('fak_a')))),
  '42501', 'nor writes one for Vesna');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', format(
  'WITH d AS (DELETE FROM institution.conversation_member_setting WHERE conversation_id = %L RETURNING 1)
   SELECT count(*)::text FROM d', pg_temp.id('c1'))), '0', 'nor removes any (no delete policy)');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', format(
  'WITH u AS (UPDATE institution.conversation_member_setting SET archived_at = NULL
               WHERE conversation_id = %L AND user_id = %L RETURNING 1) SELECT count(*)::text FROM u',
  pg_temp.id('c1'), pg_temp.id('ana'))), '1', 'but changes her own');
SELECT is(pg_temp.code(pg_temp.ask_as('ductus_identity', 'anon', format(
  'INSERT INTO institution.conversation_member_setting (conversation_id, user_id, institution_id)
   VALUES (%L, %L, %L) RETURNING 1', pg_temp.id('c2'), pg_temp.id('ana'), pg_temp.id('fak_a')))),
  '42501', 'without a session the owner role writes nothing');
SELECT throws_ok(format(
  'INSERT INTO institution.conversation_member_setting (conversation_id, user_id, institution_id) VALUES (%L, %L, %L)',
  pg_temp.id('c1'), pg_temp.id('dora'), pg_temp.id('fak_a')),
  '23503', NULL, 'a state of someone who is not a member cannot exist');

SELECT * FROM finish();
ROLLBACK;
