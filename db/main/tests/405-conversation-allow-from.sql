-- POST-SRV-PORUKE-POSTAVKE (Daniel 12 Dec 2026, settings and sounds; migration 20261225310000) and
-- ARH-SRV-10 (decision O7; migration 20261227520000): who may start a conversation with a person, by
-- the person's messages.allow_from, else the institution's, else courses_and_mentors, and the paths
-- no setting closes. A refused sender reads the same answer, at the same place of the path, as for an
-- account that does not exist. Personas of institution.inc: Iva administrator, Vesna teacher of K1,
-- Marko teacher of K2 (fak-a), Ana and Dora students in K1, Boris in no course, Nina with an
-- unconfirmed teacher role; Lea administrator, Petra teacher of K3, Tomo student in K3 (fak-b).
-- Added here: Rada, a clerk of the registry office of fak-a, and Marko mentors Boris. Synthetic data
-- only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

INSERT INTO person VALUES ('rada', '00000000-0000-4000-8000-000000000405', pg_temp.id('fak_a'), 'fak-a');
INSERT INTO tok VALUES ('rada', repeat('R', 43));
INSERT INTO ref SELECT name, id::text FROM person WHERE name = 'rada';
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
SELECT id, institution_id, 'https://issuer.test', 'sub-' || name, name || '@' || faculty || '.example'
  FROM person WHERE name = 'rada';
INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
  FROM person p JOIN tok t USING (name) WHERE p.name = 'rada';
SELECT matches(app.appoint_registry_clerk(pg_temp.id('rada'), 'Zahtjev referada-a/2026')::text, '^[0-9a-f-]{36}$',
  'Rada is a clerk of the registry office of fak-a');
INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('boris'), 'bachelor_thesis');

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
-- p_actor sets the own messages.allow_from (null removes the row) through settings.set_value, as the
-- personal settings route does.
CREATE FUNCTION pg_temp.allow(p_actor text, p_value jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(settings.set_value(''personal'', NULL, ''messages.allow_from'', %s, NULL)::text, ''same'')',
    coalesce(quote_literal(p_value::text) || '::jsonb', 'NULL')))
$$;
-- p_actor starts a conversation with p_others (an SQL array of placeholders): 'ok' or the error as
-- "SQLSTATE: message".
CREATE FUNCTION pg_temp.try(p_actor text, p_others text, p_title text, p_body text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE a END FROM pg_temp.ask(p_actor, format(
    'SELECT conversation_id::text FROM institution.start_conversation(%s, %s, %L)',
    p_others, coalesce(quote_literal(p_title), 'NULL'), p_body)) a
$$;
-- As pg_temp.try, but nothing stays: the call is rolled back, so the cells do not see each other's
-- conversations or bounds.
CREATE FUNCTION pg_temp.start(p_actor text, p_others text, p_title text, p_body text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = pg_temp.try(p_actor, p_others, p_title, p_body);
  EXCEPTION WHEN SQLSTATE 'P0099' THEN
    RETURN SQLERRM;
  END;
END
$$;
-- One cell of the matrix, rolled back: 'ok' or the error code.
CREATE FUNCTION pg_temp.cell(p_actor text, p_other text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(pg_temp.start(p_actor, format('ARRAY[{%s}]::uuid[]', p_other), NULL, 'Izmišljeno: pozdrav.'))
$$;
CREATE FUNCTION pg_temp.counts() RETURNS text LANGUAGE sql AS $$
  SELECT format('%s/%s/%s/%s', (SELECT count(*) FROM institution.conversation),
                (SELECT count(*) FROM institution.conversation_member),
                (SELECT count(*) FROM institution.conversation_message),
                (SELECT count(*) FROM institution.notification WHERE kind = 'conversation_message'))
$$;

-- 0. The helper is the owner's alone and pins its search_path; start_conversation keeps its grant.
SELECT ok(NOT has_function_privilege('ductus_app', 'institution.conversation_opening_allowed(uuid,uuid)', 'EXECUTE')
          AND NOT has_function_privilege('public', 'institution.conversation_opening_allowed(uuid,uuid)', 'EXECUTE'),
  'the web role cannot ask the helper itself');
SELECT ok(has_function_privilege('ductus_app', 'institution.start_conversation(uuid[],text,text)', 'EXECUTE'),
  'the web role still starts a conversation');
SELECT is(pg_temp.code(pg_temp.ask('ana', $$ SELECT institution.conversation_opening_allowed({ana}, {dora})::text $$)),
  '42501', 'calling the helper as the web role is refused');

-- 1. With no row at either level the default holds: courses and mentors (O7), beside the paths no
-- setting closes. The whole institution is a value one sets.
SELECT is(pg_temp.cell(c.sender, c.recipient), c.result,
          format('no setting: %s starts one with %s: %s', c.sender, c.recipient, c.result))
  FROM (VALUES ('dora', 'ana', 'ok'),                                 -- the same course
               ('marko', 'ana', 'ZD404'), ('boris', 'ana', 'ZD404'),  -- the same institution alone
               ('nina', 'ana', 'ZD404'), ('ana', 'boris', 'ZD404'), ('marko', 'vesna', 'ZD404'),
               ('vesna', 'ana', 'ok'), ('ana', 'vesna', 'ok'),        -- teacher and student of K1
               ('marko', 'boris', 'ok'), ('boris', 'marko', 'ok'),    -- mentor and student
               ('iva', 'ana', 'ok'), ('rada', 'ana', 'ok'),           -- official
               ('iva', 'boris', 'ok'), ('rada', 'boris', 'ok'), ('ana', 'iva', 'ZD404'))
       AS c (sender, recipient, result);
SELECT is(pg_temp.start('boris', 'ARRAY[{ana}]::uuid[]', NULL, 'Izmišljeno.'),
          pg_temp.start('boris', 'ARRAY[{nobody}]::uuid[]', NULL, 'Izmišljeno.'),
  'refused by the default and unknown: the same code and message');
SELECT ok(pg_temp.allow('ana', '"institution"') ~ '^[0-9]+$', 'Ana allows the whole institution');
SELECT is(pg_temp.cell(c.actor, 'ana'), 'ok', format('allow_from institution: %s starts one with Ana', c.actor))
  FROM (VALUES ('dora'), ('vesna'), ('marko'), ('boris'), ('nina'), ('iva'), ('rada')) AS c (actor);
SELECT ok(pg_temp.allow('ana', NULL) ~ '^[0-9]+$', 'Ana removes her row');
SELECT is(pg_temp.cell('ana', 'petra'), 'ZD404', 'another institution stays unknown');

-- 1b. The default and two relations the fixture has none of: a substitute of the mentor
-- (20261223600000) stands in the mentor's place while the substitution lasts, and a teacher of a
-- seminar group alone belongs to the course as its other teachers do. Vesna substitutes Marko for
-- Boris; Marko teaches a group of K1, where he is no member. Facts and cells are rolled back.
INSERT INTO ref SELECT 'm405', id::text FROM institution.mentorship WHERE mentor_id = pg_temp.id('marko');
INSERT INTO ref VALUES ('g405', '00000000-0000-4000-8000-00000040500a');
-- The cells of p_pairs ('a>b c>d') after p_facts, in order.
CREATE FUNCTION pg_temp.under(p_facts text, p_pairs text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_facts;
    RAISE EXCEPTION USING ERRCODE = 'P0098', MESSAGE = (
      SELECT string_agg(pg_temp.cell(split_part(x, '>', 1), split_part(x, '>', 2)), ' ' ORDER BY n)
        FROM unnest(string_to_array(p_pairs, ' ')) WITH ORDINALITY AS u (x, n));
  EXCEPTION WHEN SQLSTATE 'P0098' THEN
    RETURN SQLERRM;
  END;
END
$$;
-- Vesna as the substitute from p_from to p_to; p_decision null is a proposal nobody decided on.
CREATE FUNCTION pg_temp.substitution(p_from interval, p_to interval, p_decision text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id,
                                               starts_at, ends_at, proposed_at, decision, decided_at, decided_by)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('m405'), pg_temp.id('marko'), pg_temp.id('vesna'),
          now() + p_from, now() + p_to, now() - interval '3 days', p_decision,
          CASE WHEN p_decision IS NOT NULL THEN now() END, CASE WHEN p_decision IS NOT NULL THEN pg_temp.id('iva') END)
$$;
CREATE FUNCTION pg_temp.group_teacher(p_teacher text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
  VALUES (pg_temp.id('g405'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Izmišljena grupa', pg_temp.id('vesna'))
  ON CONFLICT DO NOTHING;
  INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
  VALUES (pg_temp.id('g405'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(p_teacher), pg_temp.id('vesna'))
$$;
CREATE TEMP TABLE relations (note text, facts text, pairs text, result text);
INSERT INTO relations VALUES
  ('a live substitute and the student', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed') $f$,
   'vesna>boris boris>vesna marko>boris boris>marko', 'ok ok ok ok'),
  ('whoever allows staff only: the path is mandatory', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed'),
     pg_temp.allow('vesna', '"staff"') $f$, 'boris>vesna', 'ok'),
  ('a live substitute is nobody to the mentor and to other people of the student',
   $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed') $f$,
   'vesna>marko marko>vesna ana>boris', 'ZD404 ZD404 ZD404'),
  ('a substitution that is over', $f$ SELECT pg_temp.substitution('-2 days', '-1 second', 'confirmed') $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a substitution that has not begun', $f$ SELECT pg_temp.substitution('1 day', '2 days', 'confirmed') $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a substitution ended early', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed');
     UPDATE institution.mentor_substitution SET ended_at = now(), ended_by = pg_temp.id('marko') $f$,
   'vesna>boris boris>vesna marko>boris', 'ZD404 ZD404 ok'),
  ('a substitution nobody confirmed', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', NULL) $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a substitution declined', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'declined') $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a substitute of a mentorship that ended', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed');
     UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('m405') $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a substitute whose teacher role was revoked', $f$ SELECT pg_temp.substitution('-1 hour', '2 days', 'confirmed');
     UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('vesna') $f$,
   'vesna>boris boris>vesna', 'ZD404 ZD404'),
  ('a teacher of a group alone, the students and the teacher of the course', $f$ SELECT pg_temp.group_teacher('marko') $f$,
   'marko>ana ana>marko marko>vesna vesna>marko', 'ok ok ok ok'),
  ('two teachers of a group alone', $f$ SELECT pg_temp.group_teacher('marko'), pg_temp.group_teacher('nina');
     UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now()
      WHERE user_id = pg_temp.id('nina') $f$, 'marko>nina nina>marko', 'ok ok'),
  ('a teacher of a group no more', $f$ SELECT pg_temp.group_teacher('marko');
     UPDATE institution.seminar_group_teacher SET valid_to = now() $f$,
   'marko>ana ana>marko marko>vesna vesna>marko', 'ZD404 ZD404 ZD404 ZD404'),
  ('a teacher of a group whose teacher role was revoked', $f$ SELECT pg_temp.group_teacher('marko');
     UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('marko') $f$,
   'marko>ana ana>marko marko>vesna vesna>marko', 'ZD404 ZD404 ZD404 ZD404');
SELECT is(pg_temp.under(facts, pairs), result, format('no setting, %s: %s', note, pairs)) FROM relations;
SELECT is((SELECT count(*)::int FROM institution.mentor_substitution) + (SELECT count(*)::int FROM institution.seminar_group_teacher),
          0, 'the relations left nothing behind');

-- 2. The matrix: the recipient's setting × the sender's relation to the recipient. Ana is a student
-- of K1 (Vesna teaches it, Dora studies it); Boris is in no course and Marko's mentee; Vesna is the
-- teacher of Ana and Dora; Marko is Boris's mentor.
CREATE TEMP TABLE expected (recipient text, setting text, sender text, result text);
INSERT INTO expected VALUES
  -- Ana, a student of K1.
  ('ana', 'institution', 'dora', 'ok'), ('ana', 'institution', 'vesna', 'ok'),
  ('ana', 'institution', 'marko', 'ok'), ('ana', 'institution', 'boris', 'ok'),
  ('ana', 'institution', 'nina', 'ok'), ('ana', 'institution', 'iva', 'ok'),
  ('ana', 'institution', 'rada', 'ok'), ('ana', 'institution', 'petra', 'ZD404'),
  ('ana', 'courses_and_mentors', 'dora', 'ok'),     -- the same course
  ('ana', 'courses_and_mentors', 'vesna', 'ok'),    -- mandatory: her teacher
  ('ana', 'courses_and_mentors', 'marko', 'ZD404'), -- staff, but no course of hers
  ('ana', 'courses_and_mentors', 'boris', 'ZD404'),
  ('ana', 'courses_and_mentors', 'nina', 'ZD404'),
  ('ana', 'courses_and_mentors', 'iva', 'ok'),      -- mandatory: official
  ('ana', 'courses_and_mentors', 'rada', 'ok'),     -- mandatory: official
  ('ana', 'courses_and_mentors', 'petra', 'ZD404'),
  ('ana', 'staff', 'dora', 'ZD404'),                -- a fellow student is no staff
  ('ana', 'staff', 'vesna', 'ok'),
  ('ana', 'staff', 'marko', 'ok'),                  -- a teacher in force
  ('ana', 'staff', 'boris', 'ZD404'),
  ('ana', 'staff', 'nina', 'ZD404'),                -- a teacher role nobody confirmed
  ('ana', 'staff', 'iva', 'ok'), ('ana', 'staff', 'rada', 'ok'), ('ana', 'staff', 'petra', 'ZD404'),
  -- Boris, in no course, mentored by Marko.
  ('boris', 'courses_and_mentors', 'marko', 'ok'),  -- mandatory: his mentor
  ('boris', 'courses_and_mentors', 'vesna', 'ZD404'),
  ('boris', 'courses_and_mentors', 'ana', 'ZD404'),
  ('boris', 'courses_and_mentors', 'iva', 'ok'),
  ('boris', 'staff', 'marko', 'ok'), ('boris', 'staff', 'vesna', 'ok'), ('boris', 'staff', 'ana', 'ZD404'),
  ('boris', 'staff', 'nina', 'ZD404'), ('boris', 'staff', 'rada', 'ok'),
  -- Vesna, the teacher of Ana and Dora: the mandatory path the other way.
  ('vesna', 'staff', 'ana', 'ok'), ('vesna', 'staff', 'dora', 'ok'), ('vesna', 'staff', 'boris', 'ZD404'),
  ('vesna', 'staff', 'marko', 'ok'),
  ('vesna', 'courses_and_mentors', 'ana', 'ok'), ('vesna', 'courses_and_mentors', 'boris', 'ZD404'),
  ('vesna', 'courses_and_mentors', 'marko', 'ZD404'),
  -- Marko, Boris's mentor: the mentee writes; a student of another course does not.
  ('marko', 'staff', 'boris', 'ok'), ('marko', 'staff', 'ana', 'ZD404'),
  ('marko', 'courses_and_mentors', 'boris', 'ok'), ('marko', 'courses_and_mentors', 'dora', 'ZD404'),
  -- Iva and Rada: the official path runs one way; their own setting holds for who writes to them.
  ('iva', 'staff', 'ana', 'ZD404'), ('iva', 'staff', 'vesna', 'ok'), ('iva', 'staff', 'rada', 'ok'),
  ('iva', 'courses_and_mentors', 'boris', 'ZD404'), ('iva', 'courses_and_mentors', 'rada', 'ok'),
  ('rada', 'staff', 'ana', 'ZD404'), ('rada', 'staff', 'iva', 'ok'),
  ('rada', 'courses_and_mentors', 'dora', 'ZD404');
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT recipient, setting FROM expected ORDER BY 1, 2 LOOP
    PERFORM pg_temp.allow(r.recipient, to_jsonb(r.setting));
    UPDATE expected e SET result = e.result || '=' || pg_temp.cell(e.sender, e.recipient)
     WHERE e.recipient = r.recipient AND e.setting = r.setting;
    PERFORM pg_temp.allow(r.recipient, NULL);
  END LOOP;
END
$$;
SELECT is(split_part(e.result, '=', 2), split_part(e.result, '=', 1),
  format('%s with allow_from %s: %s starts a conversation: %s', e.recipient, e.setting, e.sender,
         split_part(e.result, '=', 1)))
  FROM expected e ORDER BY e.recipient, e.setting, e.sender;
SELECT is(pg_temp.counts(), '0/0/0/0', 'the matrix left nothing behind');

-- 2b. The order of the levels: the person's own value, the institution's, the default. A null is no
-- row; a value outside the list counts as none. Boris shares nothing with Ana, Dora shares K1,
-- Marko is staff.
CREATE TEMP TABLE levels (preset jsonb, personal jsonb, boris text, dora text, marko text, note text);
INSERT INTO levels VALUES
  ('"institution"', NULL, 'ok', 'ok', 'ok', 'the institution''s value holds'),
  ('"staff"', NULL, 'ZD404', 'ZD404', 'ok', 'the institution''s value holds, stricter than the default'),
  ('"institution"', '"courses_and_mentors"', 'ZD404', 'ok', 'ZD404', 'the own value goes first, stricter'),
  ('"institution"', '"staff"', 'ZD404', 'ZD404', 'ok', 'the own value goes first'),
  ('"staff"', '"institution"', 'ok', 'ok', 'ok', 'the own value goes first, wider'),
  ('"staff"', '"everyone"', 'ZD404', 'ZD404', 'ok', 'an unknown own value leaves the institution''s'),
  ('"everyone"', NULL, 'ZD404', 'ok', 'ZD404', 'an unknown value of the institution leaves the default'),
  ('5', '"everyone"', 'ZD404', 'ok', 'ZD404', 'no valid value at either level leaves the default'),
  (NULL, '5', 'ZD404', 'ok', 'ZD404', 'a number alone leaves the default');
CREATE FUNCTION pg_temp.preset(p_faculty text, p_value jsonb) RETURNS void LANGUAGE sql AS $$
  DELETE FROM settings.value WHERE level = 'institution' AND key = 'messages.allow_from'
     AND institution_id = pg_temp.id(p_faculty);
  INSERT INTO settings.value (level, institution_id, key, value)
  SELECT 'institution', pg_temp.id(p_faculty), 'messages.allow_from', p_value WHERE p_value IS NOT NULL
$$;
CREATE TEMP TABLE level_result (note text, got text, want text, mandatory text);
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM levels LOOP
    PERFORM pg_temp.preset('fak_a', r.preset);
    PERFORM pg_temp.allow('ana', r.personal);
    INSERT INTO level_result VALUES (r.note,
      concat_ws(' ', pg_temp.cell('boris', 'ana'), pg_temp.cell('dora', 'ana'), pg_temp.cell('marko', 'ana')),
      concat_ws(' ', r.boris, r.dora, r.marko),
      concat_ws(' ', pg_temp.cell('vesna', 'ana'), pg_temp.cell('ana', 'vesna'), pg_temp.cell('marko', 'boris'),
                pg_temp.cell('boris', 'marko'), pg_temp.cell('iva', 'ana'), pg_temp.cell('rada', 'ana')));
    PERFORM pg_temp.allow('ana', NULL);
  END LOOP;
  PERFORM pg_temp.preset('fak_a', NULL);
END
$$;
SELECT is(got, want, 'Boris, Dora and Marko to Ana: ' || note) FROM level_result;
SELECT is(mandatory, 'ok ok ok ok ok ok', 'the mandatory paths stay open: ' || note) FROM level_result;
SELECT lives_ok($$ SELECT pg_temp.preset('fak_b', '"institution"') $$, 'fak-b allows its whole institution');
SELECT is(pg_temp.cell('boris', 'ana'), 'ZD404', 'which says nothing of a person of fak-a');
SELECT lives_ok($$ SELECT pg_temp.preset('fak_b', NULL) $$, 'and is removed');
-- The lock of the institution, as 419: it takes the personal rows away, so its value holds.
SELECT ok(pg_temp.allow('ana', '"institution"') ~ '^[0-9]+$', 'Ana allows the whole institution');
SELECT ok(pg_temp.ask('iva', $q$ SELECT settings.set_value('institution', NULL, 'messages.allow_from',
  '"courses_and_mentors"', '{"locked": true}')::text $q$) ~ '^[0-9]+$', 'Iva locks courses and mentors');
SELECT is(pg_temp.cell('boris', 'ana'), 'ZD404', 'under the lock Ana''s earlier value is gone');
SELECT is(pg_temp.cell('dora', 'ana'), 'ok', 'and the locked value holds');
SELECT is(pg_temp.code(pg_temp.allow('ana', '"institution"')), 'ZD409', 'Ana cannot widen it');
SELECT lives_ok($$ SELECT pg_temp.preset('fak_a', NULL) $$, 'the lock is removed');
SELECT is(pg_temp.counts(), '0/0/0/0', 'the levels left nothing behind');

-- 3. Only the recipient's setting counts, never the sender's own.
SELECT ok(pg_temp.allow('ana', '"staff"') ~ '^[0-9]+$', 'Ana sets staff only');
SELECT is(pg_temp.cell('ana', 'dora'), 'ok', 'Ana still starts one with Dora, whose setting is the default');
SELECT is(pg_temp.cell('dora', 'ana'), 'ZD404', 'Dora cannot start one with Ana');

-- 4. A refused sender reads what an unknown account reads: the same code and message, at the same
-- place of the path. Invalid input is still ZD422 first, and the sender's bound of new
-- conversations (ZD429, counted under the sender's lock) is never reached by either.
SELECT is(pg_temp.start('dora', 'ARRAY[{ana}]::uuid[]', NULL, 'Izmišljeno.'),
          pg_temp.start('dora', 'ARRAY[{nobody}]::uuid[]', NULL, 'Izmišljeno.'),
  'refused and unknown: the same code and message');
SELECT is(pg_temp.start('dora', 'ARRAY[{ana}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD404: not found',
  'which is ZD404 not found');
SELECT is(pg_temp.start('dora', 'ARRAY[{petra}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD404: not found',
  'as for an account of another institution');
SELECT is(pg_temp.code(pg_temp.start('dora', 'ARRAY[{ana}]::uuid[]', NULL, E'\u200b')), 'ZD422',
  'a refused recipient with invalid text is ZD422, as an unknown one');
SELECT is(pg_temp.code(pg_temp.start('dora', 'ARRAY[{nobody}]::uuid[]', NULL, E'\u200b')), 'ZD422',
  'an unknown recipient with invalid text is ZD422');
INSERT INTO institution.conversation (institution_id, kind, title, created_by)
SELECT pg_temp.id('fak_a'), 'group', 'Izmišljena grupa ' || g, pg_temp.id('dora') FROM generate_series(1, 30) g;
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD429: too many requests',
  'Dora is at her bound of new conversations');
SELECT is(pg_temp.start('dora', 'ARRAY[{ana}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD404: not found',
  'at the bound a refused recipient is still ZD404: refused before the bound and the lock');
SELECT is(pg_temp.start('dora', 'ARRAY[{nobody}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD404: not found',
  'as an unknown one');
SELECT is(pg_temp.counts(), '30/0/0/0', 'no refusal wrote anything');

-- 5. A group is refused whole when one of the others refuses the sender; one that allows does not help.
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}, {ana}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'),
  'ZD404: not found', 'a group with Ana, who allows staff only, is refused for Dora');
SELECT is(pg_temp.start('dora', 'ARRAY[{vesna}, {ana}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'),
  pg_temp.start('dora', 'ARRAY[{vesna}, {nobody}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'),
  'the same as a group with an unknown account');
SELECT is(pg_temp.start('marko', 'ARRAY[{ana}, {boris}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'),
  'ok', 'a teacher in force starts a group with Ana and Boris');
SELECT ok(pg_temp.allow('vesna', '"staff"') ~ '^[0-9]+$', 'Vesna allows staff only');
SELECT is(pg_temp.start('ana', 'ARRAY[{vesna}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'), 'ok',
  'a titled conversation of two is a group, and the mandatory path holds for it');
SELECT is(pg_temp.start('boris', 'ARRAY[{vesna}]::uuid[]', 'Izmišljena grupa', 'Izmišljeno.'), 'ZD404: not found',
  'where there is none, a group of two is refused');

-- 6. A direct conversation the two already have takes the message whatever the setting: the sender
-- is a member and may write to it anyway.
SELECT ok(pg_temp.allow('ana', '"institution"') ~ '^[0-9]+$', 'Ana allows the whole institution');
INSERT INTO ref SELECT 'c1', pg_temp.ask('boris', format(
  $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljeno: prvo.') $q$,
  pg_temp.id('ana')));
SELECT matches(pg_temp.id('c1')::text, '^[0-9a-f-]{36}$', 'Boris starts one with Ana while she allows everyone');
SELECT ok(pg_temp.allow('ana', '"staff"') ~ '^[0-9]+$', 'Ana then allows staff only');
SELECT is(pg_temp.ask('boris', format(
  $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljeno: drugo.') $q$,
  pg_temp.id('ana'))), pg_temp.id('c1')::text, 'starting it again takes the message into the one they have');
SELECT is(pg_temp.ask('boris', $$ SELECT institution.post_conversation_message({c1}, 'Izmišljeno: treće.')::text $$) ~ '^[0-9a-f-]{36}$',
  true, 'and writing to it stays open to its member');
SELECT ok(pg_temp.allow('ana', NULL) ~ '^[0-9]+$', 'Ana removes her row: the default holds');
SELECT is(pg_temp.ask('boris', format(
  $q$ SELECT conversation_id::text FROM institution.start_conversation(ARRAY[%L]::uuid[], NULL, 'Izmišljeno: četvrto.') $q$,
  pg_temp.id('ana'))), pg_temp.id('c1')::text, 'under the default too the one they have takes the message');
SELECT is(pg_temp.start('boris', 'ARRAY[{ana}]::uuid[]', 'Nova grupa', 'Izmišljeno.'), 'ZD404: not found',
  'and the default refuses him a new one with her');
SELECT ok(pg_temp.allow('ana', '"staff"') ~ '^[0-9]+$', 'Ana allows staff only again');
SELECT is(pg_temp.start('boris', 'ARRAY[{ana}]::uuid[]', 'Nova grupa', 'Izmišljeno.'), 'ZD404: not found',
  'but a new conversation with her, a group of two, is refused');
SELECT is(pg_temp.start('boris', 'ARRAY[{ana}, {marko}]::uuid[]', NULL, 'Izmišljeno.'), 'ZD404: not found',
  'and so is a group with her');

-- 7. A value that is not one of the three holds nothing and the institution's value holds, here the
-- whole institution (2b has the default). Nina has no conversation with Ana.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), NULL, 'messages.allow_from', '"institution"');
SELECT ok(pg_temp.allow('ana', '"everyone"') ~ '^[0-9]+$', 'Ana''s row holds a value outside the list');
SELECT is(pg_temp.cell('nina', 'ana'), 'ok', 'an unknown value is no value');
SELECT ok(pg_temp.allow('ana', '5') ~ '^[0-9]+$', 'Ana''s row holds a number');
SELECT is(pg_temp.cell('nina', 'ana'), 'ok', 'a value of another kind is no value');
SELECT ok(pg_temp.allow('ana', '"staff"') ~ '^[0-9]+$', 'Ana allows staff only again');
-- Another person's row of the same key does not count for Ana, nor the institution's beside her own.
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), 'messages.allow_from', '"institution"');
SELECT is(pg_temp.cell('nina', 'ana'), 'ZD404', 'only Ana''s own personal row counts');

-- 8. A relation that ended closes its path: a mentorship that ended, a membership that ended, a
-- teacher role that was revoked and a clerk who was revoked.
SELECT ok(pg_temp.allow('boris', '"staff"') ~ '^[0-9]+$', 'Boris allows staff only');
SELECT is(pg_temp.cell('nina', 'boris'), 'ZD404', 'Nina is no staff');
SELECT ok(pg_temp.allow('ana', '"courses_and_mentors"') ~ '^[0-9]+$', 'Ana allows courses and mentors');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.cell('dora', 'ana'), 'ZD404', 'Dora, who left K1, no longer shares a course with Ana');
SELECT ok(pg_temp.allow('ana', '"staff"') ~ '^[0-9]+$', 'Ana allows staff only');
SELECT is(pg_temp.cell('vesna', 'ana'), 'ok', 'Vesna, her teacher, still reaches her');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.cell('vesna', 'ana'), 'ZD404',
  'Vesna, whose teacher role was revoked, is neither staff nor a teacher of Ana''s course');
SELECT ok(pg_temp.allow('marko', '"staff"') ~ '^[0-9]+$', 'Marko allows staff only');
UPDATE institution.mentorship SET ended_at = now() WHERE mentor_id = pg_temp.id('marko');
SELECT is(pg_temp.cell('boris', 'marko'), 'ZD404', 'Boris, whose mentorship ended, no longer reaches Marko');
SELECT ok(app.revoke_registry_clerk(pg_temp.id('rada'), 'Zahtjev referada-a/2026/kraj') IS NOT NULL, 'Rada is revoked');
SELECT is(pg_temp.cell('rada', 'ana'), 'ZD404', 'a revoked clerk writes no official message');
SELECT is(pg_temp.cell('iva', 'ana'), 'ok', 'the administrator in force still does');

SELECT * FROM finish();
ROLLBACK;
