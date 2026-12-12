-- SRV-PRAVILA-FAKULTETA (20261223200000_work_rules_choice.sql): the rules a
-- student's work follows (unit, other with a Lekta profile, free) and the
-- Lekta profile of the session's institution for the unit of GET /api/v1/me.
-- Only the student of the work reads and changes the choice (C-23); a teacher
-- of the work, its mentor, another student, a student of another institution
-- and an anonymous caller get the one refusal, and no teacher can lock it.
-- Every person, course, work and profile is invented (fixtures/institution.inc,
-- fixtures/mentorship.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(39);

-- 1. The default: unit, without a stored row.
SELECT is(pg_temp.ask('ana', $$ SELECT mode || ':' || coalesce(profile_id, '-') FROM institution.work_rules_choice_of({z1}) $$),
  'unit:-', 'the choice of a work is unit until the student stores one');
SELECT is((SELECT count(*)::text FROM institution.work_rules_choice), '0', 'the default stores nothing');

-- 2. The student stores and changes the choice.
SELECT is(pg_temp.ask('ana', $$ SELECT mode || ':' || profile_id FROM institution.save_work_rules_choice({z1}, 'other', 'demo-profil-b') $$),
  'other:demo-profil-b', 'the student chooses the rules of another faculty');
SELECT is(pg_temp.ask('ana', $$ SELECT mode || ':' || profile_id FROM institution.work_rules_choice_of({z1}) $$),
  'other:demo-profil-b', 'the student reads the stored choice');
SELECT is(pg_temp.ask('ana', $$ SELECT mode || ':' || coalesce(profile_id, '-') FROM institution.save_work_rules_choice({z1}, 'free', NULL) $$),
  'free:-', 'the student changes the choice to free writing');
SELECT is((SELECT count(*)::text FROM institution.work_rules_choice), '1', 'a change keeps one row per work');
SELECT is((SELECT student_id::text || ':' || institution_id::text FROM institution.work_rules_choice),
  pg_temp.id('ana')::text || ':' || pg_temp.id('fak_a')::text, 'the student and the institution come from the session');
SELECT is(pg_temp.ask('dora', $$ SELECT mode FROM institution.work_rules_choice_of({z1}) $$),
  'unit', 'another student of the same assignment keeps the own default');

-- 3. Nobody but the student of the work reads or writes it.
SELECT is(substr(pg_temp.ask(actor, $$ SELECT mode FROM institution.work_rules_choice_of({z1}) $$), 1, 5), expected, description)
FROM (VALUES ('vesna', 'ZD403', 'the teacher of the work does not read the choice'),
             ('iva', 'ZD403', 'the administrator does not read the choice'),
             ('boris', 'ZD403', 'a student of no course does not read it'),
             ('tomo', 'ZD403', 'a student of another institution does not read it'),
             ('anon', 'ZD401', 'anonymous does not read it')) AS cases(actor, expected, description);
SELECT is(substr(pg_temp.ask(actor, $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'unit', NULL) $$), 1, 5),
  expected, description)
FROM (VALUES ('vesna', 'ZD403', 'the teacher of the work cannot set or lock the choice'),
             ('iva', 'ZD403', 'the administrator cannot set the choice'),
             ('boris', 'ZD403', 'a student of no course cannot set it'),
             ('tomo', 'ZD403', 'a student of another institution cannot set it'),
             ('anon', 'ZD401', 'anonymous cannot set it')) AS cases(actor, expected, description);
SELECT is((SELECT mode FROM institution.work_rules_choice), 'free', 'the refused writes changed nothing');
SELECT is(substr(pg_temp.ask('tomo', $$ SELECT mode FROM institution.work_rules_choice_of({z3}) $$), 1, 5),
  'unit', 'the student of the other institution reads the own work');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT mode FROM institution.work_rules_choice_of({z3}) $$), 1, 5),
  'ZD403', 'a work of another institution is refused as unknown');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT mode FROM institution.work_rules_choice_of({nobody}) $$), 1, 5),
  'ZD403', 'an unknown assignment is the same refusal');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.work_rules_choice $$), 1, 5),
  '42501', 'the application actor has no direct table read');
SELECT is(substr(pg_temp.ask('ana', $$ INSERT INTO institution.work_rules_choice VALUES ({fak_a}, {z1}, {ana}, 'unit', NULL) RETURNING 'x' $$), 1, 5),
  '42501', 'the application actor has no direct table write');

-- 4. A mentored work: the student chooses, the mentor does not.
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({zm1}, 'unit', NULL) $$),
  'unit', 'the student of a mentored work stores a choice');
SELECT is(substr(pg_temp.ask('marko', $$ SELECT mode FROM institution.save_work_rules_choice({zm1}, 'free', NULL) $$), 1, 5),
  'ZD403', 'the mentor cannot change the choice of the mentored work');

-- 5. Invalid input.
SELECT is(substr(pg_temp.ask('ana', format($$ SELECT mode FROM institution.save_work_rules_choice({z1}, %L, %L) $$, m, p)), 1, 5),
  'ZD422', description)
FROM (VALUES (NULL, NULL, 'a missing mode is refused'),
             ('custom', NULL, 'a mode outside the three is refused'),
             ('other', NULL, 'other needs a profile'),
             ('unit', 'demo-profil-b', 'unit takes no profile'),
             ('free', 'demo-profil-b', 'free takes no profile'),
             ('other', 'Demo Profil', 'a profile id outside the slug shape is refused'),
             ('other', repeat('a', 121), 'a profile id above the bound is refused')) AS cases(m, p, description);
SELECT is((SELECT mode FROM institution.work_rules_choice WHERE assignment_id = pg_temp.id('z1')), 'free',
  'the refused inputs changed nothing');

-- 6. app.my_lekta_profile: the profile of the session's institution, for
-- the accounts settings.read_institution_values serves, never another
-- institution's; any other account reads none and is not refused.
INSERT INTO settings.value (level, institution_id, key, value) VALUES
  ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"demo-profil-a"');
SELECT is(pg_temp.ask(actor, $$ SELECT coalesce(app.my_lekta_profile()::text, '-') $$), expected, description)
FROM (VALUES ('ana', '"demo-profil-a"', 'a student reads the profile of the own institution'),
             ('vesna', '"demo-profil-a"', 'a teacher reads it'),
             ('nina', '-', 'an account without a course, mentorship or confirmed role reads none, without a refusal'),
             ('tomo', '-', 'another institution without a profile reads none')) AS cases(actor, expected, description);
SELECT is(pg_temp.ask('anon', $$ SELECT coalesce(app.my_lekta_profile()::text, '-') $$), '-',
  'anonymous reads no profile');

SELECT * FROM finish();
ROLLBACK;
