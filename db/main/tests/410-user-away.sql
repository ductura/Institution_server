-- POST-SRV-ODSUTNOST (Daniel 12 Dec 2026, settings and sounds): a person sets an away period with a
-- note of their own (migration 20261225330000). Whoever writes to them in that period sees the note
-- in the conversation at most once a day; never the away person themselves, and in a group once a
-- day, not once per writer. Only the owner sets and reads their period; the other members of a
-- conversation read that the person is away. Personas of institution.inc: Iva administrator, Vesna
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

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN p_answer ~ '^[A-Z0-9]{5}: ' THEN split_part(p_answer, ':', 1) ELSE p_answer END
$$;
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
-- Sets p_actor's period from expressions (relative to now) and answers "active/note", or the code.
CREATE FUNCTION pg_temp.away(p_actor text, p_starts text, p_ends text, p_note text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.code(coalesce(pg_temp.ask(p_actor, format(
    'SELECT concat_ws(''/'', active, note) FROM identity.set_my_away(%s, %s, %s)',
    p_starts, p_ends, coalesce(quote_literal(p_note), 'NULL'))), 'none'))
$$;
CREATE FUNCTION pg_temp.mine(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(coalesce(pg_temp.ask(p_actor,
    'SELECT concat_ws(''/'', active, note) FROM identity.my_away()'), 'none'))
$$;
-- The notes p_actor reads after every message of the conversation: "away member:note" newest first.
CREATE FUNCTION pg_temp.notes(p_actor text, p_conversation text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(coalesce(pg_temp.ask(p_actor, format(
    'SELECT string_agg(p.name || '':'' || n.note, '' | '' ORDER BY n.created_at DESC, p.name)
       FROM institution.conversation_away_notices(%1$s,
              ARRAY(SELECT id FROM institution.conversation_messages(%1$s, NULL))) n
       JOIN person p ON p.id = n.away_user_id', p_conversation)), ''))
$$;
-- How many notes of p_away are stored in the conversation, whoever reads them.
CREATE FUNCTION pg_temp.stored(p_conversation text, p_away text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM institution.conversation_away_notice
   WHERE conversation_id = pg_temp.id(p_conversation) AND away_user_id = pg_temp.id(p_away)
$$;
CREATE FUNCTION pg_temp.away_members(p_actor text, p_ids text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(coalesce(pg_temp.ask(p_actor, format(
    'SELECT string_agg(p.name, '' '' ORDER BY p.name)
       FROM institution.my_conversation_away(%s) a JOIN person p ON p.id = a.user_id', p_ids)), ''))
$$;

INSERT INTO ref SELECT 'c1', pg_temp.start('marko', 'ARRAY[{ana}]::uuid[]', NULL, 'Izmišljeno: prvo pitanje.');
INSERT INTO ref SELECT 'c2', pg_temp.start('vesna', 'ARRAY[{ana}, {dora}]::uuid[]', 'Seminar K1', 'Izmišljeno: dobrodošli.');
INSERT INTO ref SELECT 'c3', pg_temp.start('tomo', 'ARRAY[{petra}]::uuid[]', NULL, 'Izmišljeno: pitanje u fak-b.');
SELECT ok(pg_temp.id('c1') IS NOT NULL AND pg_temp.id('c2') IS NOT NULL AND pg_temp.id('c3') IS NOT NULL,
  'three conversations');
SELECT is(pg_temp.notes('marko', '{c1}'), '', 'nobody is away: no note');

-- 1. The owner sets a period that holds now and reads it.
SELECT is(pg_temp.mine('ana'), 'none', 'Ana has no period at first');
SELECT is(pg_temp.away('ana', 'now() - interval ''1 hour''', 'now() + interval ''7 days''',
  'Izmišljeno: na terenu do kraja tjedna.'), 't/Izmišljeno: na terenu do kraja tjedna.',
  'Ana sets a period that holds now');
SELECT is(pg_temp.mine('ana'), 't/Izmišljeno: na terenu do kraja tjedna.', 'and reads it, active');
SELECT is(pg_temp.mine('dora'), 'none', 'Dora reads none: the period is Ana''s only');

-- 2. A direct conversation: the writer sees the note once a day, the away person never.
SELECT ok(pg_temp.post('marko', '{c1}', 'Izmišljeno: jesi li stigla?') ~ '^[0-9a-f-]{36}$', 'Marko writes to Ana');
SELECT is(pg_temp.notes('marko', '{c1}'), 'ana:Izmišljeno: na terenu do kraja tjedna.', 'Marko sees Ana''s note');
SELECT ok(pg_temp.post('marko', '{c1}', 'Izmišljeno: još jedno pitanje.') ~ '^[0-9a-f-]{36}$', 'Marko writes again');
SELECT ok(pg_temp.post('marko', '{c1}', 'Izmišljeno: i treće.') ~ '^[0-9a-f-]{36}$', 'and a third time');
SELECT is(pg_temp.stored('c1', 'ana'), 1, 'the note is shown once that day, not once per message');
SELECT is(pg_temp.notes('marko', '{c1}'), 'ana:Izmišljeno: na terenu do kraja tjedna.', 'Marko still sees one');
SELECT is(pg_temp.notes('ana', '{c1}'), '', 'Ana never reads her own note');
SELECT is((SELECT m.body FROM institution.conversation_away_notice n
             JOIN institution.conversation_message m ON m.id = n.message_id
            WHERE n.conversation_id = pg_temp.id('c1')), 'Izmišljeno: jesi li stigla?',
  'it follows the first message of the day');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: javljam se s terena.') ~ '^[0-9a-f-]{36}$', 'Ana writes herself');
SELECT is(pg_temp.stored('c1', 'ana'), 1, 'her own message shows no note about her');
SELECT is(pg_temp.stored('c1', 'marko'), 0, 'nor about Marko, who is not away');

-- 3. A group: once a day for the away member, whoever writes.
SELECT ok(pg_temp.post('vesna', '{c2}', 'Izmišljeno: rok je u petak.') ~ '^[0-9a-f-]{36}$', 'Vesna writes to the group');
SELECT ok(pg_temp.post('dora', '{c2}', 'Izmišljeno: hvala.') ~ '^[0-9a-f-]{36}$', 'Dora writes too');
SELECT ok(pg_temp.post('vesna', '{c2}', 'Izmišljeno: podsjetnik.') ~ '^[0-9a-f-]{36}$', 'and Vesna again');
SELECT is(pg_temp.stored('c2', 'ana'), 1, 'one note of Ana in the group that day, not one per writer');
SELECT is(pg_temp.notes('vesna', '{c2}'), 'ana:Izmišljeno: na terenu do kraja tjedna.', 'Vesna sees it');
SELECT is(pg_temp.notes('dora', '{c2}'), 'ana:Izmišljeno: na terenu do kraja tjedna.', 'Dora sees the same one');
SELECT is(pg_temp.notes('ana', '{c2}'), '', 'Ana does not');
SELECT is(pg_temp.stored('c1', 'ana'), 1, 'the group does not count for the direct conversation');

-- 4. The next day shows it again, once: the day of the stored notes moves back by one (as the
-- owner of the test, past the append-only trigger).
ALTER TABLE institution.conversation_away_notice DISABLE TRIGGER conversation_away_notice_append_only;
UPDATE institution.conversation_away_notice SET notice_day = notice_day - 1;
ALTER TABLE institution.conversation_away_notice ENABLE TRIGGER conversation_away_notice_append_only;
SELECT ok(pg_temp.post('dora', '{c2}', 'Izmišljeno: novi dan.') ~ '^[0-9a-f-]{36}$', 'Dora writes the next day');
SELECT ok(pg_temp.post('vesna', '{c2}', 'Izmišljeno: i ja.') ~ '^[0-9a-f-]{36}$', 'and Vesna');
SELECT is(pg_temp.stored('c2', 'ana'), 2, 'one more note for the new day, still one');
SELECT is(pg_temp.stored('c1', 'ana'), 1, 'the direct conversation got none, as nobody wrote there');

-- 5. The note shown is the one of that moment; a changed note shows from the next day.
SELECT is(pg_temp.away('ana', 'now() - interval ''1 hour''', 'now() + interval ''7 days''',
  'Izmišljeno: novi tekst.'), 't/Izmišljeno: novi tekst.', 'Ana changes her note');
SELECT is(pg_temp.notes('vesna', '{c2}'),
  'ana:Izmišljeno: na terenu do kraja tjedna. | ana:Izmišljeno: na terenu do kraja tjedna.',
  'the notes already shown keep their text');

-- 6. Two away members of a group: each has their own note, and neither reads their own.
SELECT is(pg_temp.away('dora', 'now() - interval ''1 minute''', 'now() + interval ''1 day''',
  'Izmišljeno: bolovanje.'), 't/Izmišljeno: bolovanje.', 'Dora is away too');
SELECT ok(pg_temp.post('ana', '{c2}', 'Izmišljeno: pišem i ja.') ~ '^[0-9a-f-]{36}$', 'Ana writes to the group');
SELECT is(pg_temp.stored('c2', 'dora'), 1, 'Dora''s note is shown');
SELECT is(pg_temp.stored('c2', 'ana'), 2, 'Ana''s own message shows none of hers');
SELECT is(pg_temp.notes('ana', '{c2}'), 'dora:Izmišljeno: bolovanje.', 'Ana reads Dora''s note only');
SELECT is(pg_temp.notes('dora', '{c2}'),
  'ana:Izmišljeno: na terenu do kraja tjedna. | ana:Izmišljeno: na terenu do kraja tjedna.',
  'Dora reads Ana''s notes, never her own');
SELECT ok(pg_temp.notes('vesna', '{c2}') LIKE 'dora:Izmišljeno: bolovanje. | %', 'Vesna reads both');

-- 7. The away state: the other members of a conversation read who is away now; nobody else.
SELECT is(pg_temp.away_members('marko', 'ARRAY[{c1}]::uuid[]'), 'ana', 'Marko reads that Ana is away');
SELECT is(pg_temp.away_members('vesna', 'ARRAY[{c1}, {c2}]::uuid[]'), 'ana dora',
  'Vesna reads Ana and Dora in the group, nothing of a conversation she is not in');
SELECT is(pg_temp.away_members('ana', 'ARRAY[{c1}, {c2}]::uuid[]'), 'dora', 'Ana never reads herself');
SELECT is(pg_temp.away_members(c.actor, 'ARRAY[{c1}, {c2}]::uuid[]'), '',
  format('%s reads no away state of conversations they are not in', c.actor))
  FROM (VALUES ('iva'), ('boris'), ('petra'), ('tomo'), ('lea')) AS c (actor);
SELECT is(pg_temp.away_members('marko', 'NULL::uuid[]'), 'ZD422', 'no list is refused');
SELECT is(pg_temp.away_members('marko', 'ARRAY[{c1}, NULL]::uuid[]'), 'ZD422', 'a null element is refused');
SELECT is(pg_temp.away_members('marko', 'ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 101))'), 'ZD422',
  'more than 100 are refused');
SELECT is(pg_temp.away_members('anon', 'ARRAY[{c1}]::uuid[]'), 'ZD401', 'no session is ZD401');

-- 8. A period that has not started shows nothing yet; one that ended shows nothing and reads none.
SELECT is(pg_temp.away('marko', 'now() + interval ''2 days''', 'now() + interval ''9 days''',
  'Izmišljeno: godišnji odmor.'), 'f/Izmišljeno: godišnji odmor.', 'Marko sets a period from the day after tomorrow');
SELECT is(pg_temp.mine('marko'), 'f/Izmišljeno: godišnji odmor.', 'he reads it, not yet active');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: prije njegova odmora.') ~ '^[0-9a-f-]{36}$', 'Ana writes to Marko');
SELECT is(pg_temp.stored('c1', 'marko'), 0, 'no note before the period starts');
SELECT is(pg_temp.away_members('ana', 'ARRAY[{c1}]::uuid[]'), '', 'and he does not read as away');
UPDATE identity.user_away SET starts_at = now() - interval '9 days', ends_at = now() - interval '1 second'
 WHERE user_id = pg_temp.id('marko');
SELECT is(pg_temp.mine('marko'), 'none', 'a period that ended reads as none');
SELECT ok(pg_temp.post('ana', '{c1}', 'Izmišljeno: nakon odmora.') ~ '^[0-9a-f-]{36}$', 'Ana writes after it');
SELECT is(pg_temp.stored('c1', 'marko'), 0, 'no note after the period');

-- 9. Clearing: three nulls remove the period; nothing more is shown.
SELECT is(pg_temp.away('dora', 'NULL', 'NULL', NULL), 'none', 'Dora clears her period');
SELECT is((SELECT count(*)::int FROM identity.user_away WHERE user_id = pg_temp.id('dora')), 0, 'the row is gone');
SELECT is(pg_temp.away_members('ana', 'ARRAY[{c2}]::uuid[]'), '', 'she no longer reads as away');
SELECT is(pg_temp.notes('ana', '{c2}'), 'dora:Izmišljeno: bolovanje.', 'the note already shown stays');
SELECT is(pg_temp.away('dora', 'NULL', 'NULL', NULL), 'none', 'clearing again changes nothing');

-- 10. Refused input: ZD422, nothing changes.
SELECT is(pg_temp.away('ana', c.starts, c.ends, c.note), 'ZD422', 'refused: ' || c.why)
  FROM (VALUES
    ('NULL', 'now() + interval ''1 day''', 'Izmišljeno.', 'no start'),
    ('now()', 'NULL', 'Izmišljeno.', 'no end'),
    ('now()', 'now() + interval ''1 day''', NULL, 'no note'),
    ('now()', 'now()', 'Izmišljeno.', 'an end equal to the start'),
    ('now()', 'now() - interval ''1 day''', 'Izmišljeno.', 'an end before the start'),
    ('now() - interval ''2 days''', 'now() - interval ''1 day''', 'Izmišljeno.', 'an end in the past'),
    ('now()', 'now() + interval ''367 days''', 'Izmišljeno.', 'more than 366 days'),
    ('now() + interval ''300 days''', 'now() + interval ''400 days''', 'Izmišljeno.', 'an end more than 366 days away'),
    ('''-infinity''::timestamptz', 'now() + interval ''1 day''', 'Izmišljeno.', 'an infinite start'),
    ('now()', 'now() + interval ''1 day''', '', 'an empty note'),
    ('now()', 'now() + interval ''1 day''', '   ', 'a note of white space'),
    ('now()', 'now() + interval ''1 day''', repeat('a', 501), 'a note of 501 characters'),
    ('now()', 'now() + interval ''1 day''', 'Izmišljeno' || chr(7), 'a control character'),
    ('now()', 'now() + interval ''1 day''', 'Izmi' || chr(8203) || 'šljeno', 'an invisible character')
  ) AS c (starts, ends, note, why);
SELECT is(pg_temp.mine('ana'), 't/Izmišljeno: novi tekst.', 'Ana''s period is as before');
SELECT is(pg_temp.away('boris', 'now()', 'now() + interval ''1 day''', repeat('b', 500)), 't/' || repeat('b', 500),
  'a note of exactly 500 characters is kept');
SELECT is(pg_temp.away('boris', 'now()', 'now() + interval ''1 day''', E'Izmišljeno:\nprvi red <b>i</b> drugi.'),
  E't/Izmišljeno:\nprvi red <b>i</b> drugi.', 'line breaks are kept and markup is plain text, kept as written');
SELECT is(pg_temp.away('anon', 'now()', 'now() + interval ''1 day''', 'Izmišljeno.'), 'ZD401', 'no session is ZD401');
SELECT is(pg_temp.mine('anon'), 'ZD401', 'for reading too');

-- 11. Reading the notes: only a member; anyone else and an unknown id ZD404, before the list.
SELECT is(pg_temp.notes(c.actor, '{c1}'), 'ZD404', format('%s does not read the notes of Ana and Marko', c.actor))
  FROM (VALUES ('dora'), ('vesna'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS c (actor);
SELECT is(pg_temp.code(pg_temp.ask('marko', $$ SELECT count(*)::text
  FROM institution.conversation_away_notices('00000000-0000-4000-8000-0000004100ff', '{}') $$)), 'ZD404',
  'an unknown id is ZD404');
SELECT is(pg_temp.code(pg_temp.ask('dora', 'SELECT count(*)::text FROM institution.conversation_away_notices({c1}, NULL)')),
  'ZD404', 'a non-member with no list is ZD404, not ZD422');
SELECT is(pg_temp.code(pg_temp.ask('marko', 'SELECT count(*)::text FROM institution.conversation_away_notices({c1}, NULL)')),
  'ZD422', 'a member with no list is ZD422');
SELECT is(pg_temp.code(pg_temp.ask('marko',
  'SELECT count(*)::text FROM institution.conversation_away_notices({c1}, ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 52)))')),
  'ZD422', 'more than 51 ids are refused');
SELECT is(pg_temp.code(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.conversation_away_notices({c1}, ''{}'')')),
  'ZD401', 'no session is ZD401');
SELECT is(pg_temp.code(pg_temp.ask('marko', format(
  'SELECT count(*)::text FROM institution.conversation_away_notices({c1}, ARRAY[%L]::uuid[])',
  (SELECT message_id FROM institution.conversation_away_notice WHERE conversation_id = pg_temp.id('c2') LIMIT 1)))),
  '0', 'a message of another conversation reads no note');

-- 12. The tables: forced RLS, the owner ductus_identity, no grant to the web process; the owner
-- role writes only the session's own period; a note shown is never changed.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.relname || ' has forced RLS and the owner ductus_identity')
  FROM pg_class c WHERE c.oid IN ('identity.user_away'::regclass, 'institution.conversation_away_notice'::regclass);
SELECT is(
  (SELECT string_agg(pol.polname || ' ' || pol.polcmd::text || ' ' || array_to_string(pol.polroles::regrole[], ','),
                     ' | ' ORDER BY pol.polname)
     FROM pg_policy pol WHERE pol.polrelid = 'identity.user_away'::regclass),
  'user_away_delete d ductus_identity | user_away_insert a ductus_identity | user_away_read r ductus_identity | user_away_update w ductus_identity',
  'user_away: the owner role reads every period and writes only its session''s own');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.user_away')), '42501',
  'the web process does not read the periods');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.conversation_away_notice')), '42501',
  'nor the notes shown');
SELECT is(pg_temp.ask_as('ductus_identity', 'boris',
  'WITH u AS (UPDATE identity.user_away SET note = ''Izmišljeno: tuđe.'' WHERE user_id = {ana} RETURNING 1)
   SELECT count(*)::text FROM u'), '0', 'the owner role with Boris''s session changes no period of Ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'boris',
  'WITH d AS (DELETE FROM identity.user_away WHERE user_id = {ana} RETURNING 1) SELECT count(*)::text FROM d'), '0',
  'nor removes it');
SELECT is(pg_temp.code(pg_temp.ask_as('ductus_identity', 'boris',
  'INSERT INTO identity.user_away (user_id, institution_id, starts_at, ends_at, note)
   VALUES ({vesna}, {fak_a}, now(), now() + interval ''1 day'', ''Izmišljeno.'') RETURNING 1')),
  '42501', 'nor writes one for Vesna');
SELECT is(pg_temp.code(pg_temp.ask_as('ductus_identity', 'anon',
  'INSERT INTO identity.user_away (user_id, institution_id, starts_at, ends_at, note)
   VALUES ({vesna}, {fak_a}, now(), now() + interval ''1 day'', ''Izmišljeno.'') RETURNING 1')),
  '42501', 'without a session the owner role writes nothing');
SELECT is(pg_temp.mine('ana'), 't/Izmišljeno: novi tekst.', 'Ana''s period is untouched');
SELECT throws_ok(format('UPDATE institution.conversation_away_notice SET note = %L WHERE conversation_id = %L',
  'Izmišljeno: promijenjeno.', pg_temp.id('c1')), NULL, NULL, 'a note shown is never changed');
SELECT throws_ok(format('DELETE FROM institution.conversation_away_notice WHERE conversation_id = %L',
  pg_temp.id('c1')), NULL, NULL, 'nor removed');
SELECT throws_ok(format(
  'INSERT INTO institution.conversation_away_notice (conversation_id, institution_id, away_user_id, message_id,
     notice_day, note, ends_at, created_at)
   SELECT %L, %L, %L, m.id, current_date + 5, ''Izmišljeno.'', now(), now()
     FROM institution.conversation_message m WHERE m.conversation_id = %L LIMIT 1',
  pg_temp.id('c1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('c1')),
  '23503', NULL, 'a note of someone who is not a member cannot exist');
SELECT throws_ok(format(
  'INSERT INTO institution.conversation_away_notice (conversation_id, institution_id, away_user_id, message_id,
     notice_day, note, ends_at, created_at)
   SELECT %L, %L, %L, m.id, current_date + 5, ''Izmišljeno.'', now(), now()
     FROM institution.conversation_message m WHERE m.conversation_id = %L LIMIT 1',
  pg_temp.id('c1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('c2')),
  '23503', NULL, 'nor one after a message of another conversation');

-- 13. The access matrix of the new tables: role by operation, without a session.
CREATE FUNCTION pg_temp.probe(p_role text, p_table text, p_op text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  v_result := pg_temp.ask_as(p_role, 'anon', CASE p_op
    WHEN 'SELECT' THEN format('SELECT ''rows='' || count(*) FROM %s', p_table)
    WHEN 'INSERT' THEN CASE p_table
      WHEN 'identity.user_away' THEN 'WITH x AS (INSERT INTO identity.user_away (user_id, institution_id, starts_at, ends_at, note) VALUES ({ana}, {fak_a}, now(), now() + interval ''1 day'', ''Izmišljeno.'') RETURNING 1) SELECT ''rows='' || count(*) FROM x'
      ELSE 'WITH x AS (INSERT INTO institution.conversation_away_notice (conversation_id, institution_id, away_user_id, message_id, notice_day, note, ends_at, created_at) SELECT conversation_id, institution_id, away_user_id, message_id, notice_day + 10, note, ends_at, created_at FROM institution.conversation_away_notice LIMIT 1 RETURNING 1) SELECT ''rows='' || count(*) FROM x'
    END
    WHEN 'UPDATE' THEN format('WITH x AS (UPDATE %s SET note = ''Izmišljeno.'' RETURNING 1) SELECT ''rows='' || count(*) FROM x', p_table)
    WHEN 'DELETE' THEN format('WITH x AS (DELETE FROM %s RETURNING 1) SELECT ''rows='' || count(*) FROM x', p_table)
  END);
  RETURN CASE
    WHEN v_result LIKE '42501: permission denied for schema %' THEN 'no schema privilege'
    WHEN v_result LIKE '42501: permission denied for table %' THEN 'no table privilege'
    WHEN v_result LIKE '42501: new row violates row-level security policy %' THEN 'policy refuses'
    ELSE v_result
  END;
END
$$;
SELECT is(pg_temp.probe(r.role, 'identity.user_away', o.op), r.expect[o.n], format('%s: %s on user_away', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  -- The owner role without a session reads every period (for the writer of a message) and writes none.
  ('ductus_identity', ARRAY['rows=3', 'policy refuses', 'rows=0', 'rows=0'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT is(pg_temp.probe(r.role, 'institution.conversation_away_notice', o.op), r.expect[o.n],
  format('%s: %s on conversation_away_notice', r.role, o.op))
FROM (VALUES
  ('ductus_app', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_auth', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_evidence', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_migrator', ARRAY['no table privilege', 'no table privilege', 'no table privilege', 'no table privilege']),
  ('ductus_retention', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_worker', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege']),
  ('ductus_test_stranger', ARRAY['no schema privilege', 'no schema privilege', 'no schema privilege', 'no schema privilege'])
) AS r (role, expect)
CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS o (op, n);
SELECT ok(NOT has_function_privilege(r.role, f.fn, 'EXECUTE'), format('%s does not call %s', r.role, f.fn))
FROM unnest(ARRAY['ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger']) AS r (role)
CROSS JOIN unnest(ARRAY['identity.my_away()', 'identity.set_my_away(timestamptz, timestamptz, text)',
                        'institution.my_conversation_away(uuid[])', 'institution.conversation_away_notices(uuid, uuid[])'])
  AS f (fn);
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || ' ' || array_to_string(p.proconfig, ','), ' | ' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.oid IN ('identity.my_away()'::regprocedure,
       'identity.set_my_away(timestamptz, timestamptz, text)'::regprocedure,
       'institution.my_conversation_away(uuid[])'::regprocedure,
       'institution.conversation_away_notices(uuid, uuid[])'::regprocedure)),
  'identity.my_away() definer search_path="" | identity.set_my_away(timestamp with time zone,timestamp with time zone,text) definer search_path="" | institution.conversation_away_notices(uuid,uuid[]) definer search_path="" | institution.my_conversation_away(uuid[]) definer search_path=""',
  'four definers with an empty search path and no argument for a user or an institution');

SELECT * FROM finish();
ROLLBACK;
