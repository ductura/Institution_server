-- SRV-RAD-PROFIL-MIGRACIJA (20261224030000_work_profile.sql): the data and
-- profile of a student's work. The student of the work reads and changes it;
-- a teacher of the course or the mentor of the work only reads it (C-23); a
-- student of another work, the administrator, another institution and an
-- anonymous caller get the one refusal. The rules profile stays in
-- institution.work_rules_choice: a changed choice clears the export settings.
-- Every person, course, work and profile is invented (fixtures/institution.inc,
-- fixtures/mentorship.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(56);

CREATE FUNCTION pg_temp.profile(p_actor text, p_work text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws('|', coalesce(title, '-'), coalesce(author, '-'), coalesce(kind, '-'), pattern,
                         coalesce(export_settings::text, '-'), coalesce(rules_mode, '-'), coalesce(rules_profile_id, '-'))
          FROM institution.work_profile_of({%s}, {%s}) $q$, p_work, p_student))
$$;
CREATE FUNCTION pg_temp.patch(p_actor text, p_work text, p_patch text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws('|', coalesce(title, '-'), coalesce(author, '-'), coalesce(kind, '-'), pattern,
                         coalesce(export_settings::text, '-'), coalesce(rules_mode, '-'), coalesce(rules_profile_id, '-'))
          FROM institution.save_work_profile({%s}, %L::jsonb) $q$, p_work, p_patch))
$$;

-- 1. The default, without a stored row.
SELECT is(pg_temp.profile('ana', 'z1', 'ana'), '-|-|-|auto|-|unit|-',
  'a work has no title, author or kind, the auto pattern, default export and the unit rules until the student stores one');
SELECT is((SELECT count(*)::text FROM institution.work_profile), '0', 'the default stores nothing');

-- 2. The student changes fields; a patch keeps the fields it does not name.
SELECT is(pg_temp.patch('ana', 'z1', '{"title": "Demo naslov", "kind": "seminar"}'),
  'Demo naslov|-|seminar|auto|-|unit|-', 'the student sets the title and the kind');
SELECT is(pg_temp.patch('ana', 'z1', '{"author": "Demo Autor", "pattern": "demo-struktura"}'),
  'Demo naslov|Demo Autor|seminar|demo-struktura|-|unit|-', 'a second patch keeps the title and the kind');
SELECT is(pg_temp.patch('ana', 'z1', '{"exportSettings": {"margins": "demo"}}'),
  'Demo naslov|Demo Autor|seminar|demo-struktura|{"margins": "demo"}|unit|-', 'the student stores export settings');
SELECT is(pg_temp.patch('ana', 'z1', '{"title": null, "pattern": "auto"}'),
  '-|Demo Autor|seminar|auto|{"margins": "demo"}|unit|-', 'JSON null clears a field and auto returns the pattern');
SELECT is((SELECT count(*)::text FROM institution.work_profile), '1', 'changes keep one row per work');
SELECT is((SELECT student_id::text || ':' || institution_id::text FROM institution.work_profile),
  pg_temp.id('ana')::text || ':' || pg_temp.id('fak_a')::text, 'the student and the institution come from the session');
SELECT is(pg_temp.profile('dora', 'z1', 'dora'), '-|-|-|auto|-|unit|-',
  'another student of the same assignment keeps the own default');

-- 3. The rules profile has one source: work_rules_choice.
SELECT is(pg_temp.patch('ana', 'z1', '{"rules": {"mode": "unit", "profileId": null}}'),
  '-|Demo Autor|seminar|auto|{"margins": "demo"}|unit|-', 'an unchanged rules choice keeps the export settings');
SELECT is(pg_temp.patch('ana', 'z1', '{"rules": {"mode": "other", "profileId": "demo-profil-b"}}'),
  '-|Demo Autor|seminar|auto|-|other|demo-profil-b', 'a changed rules choice clears the export settings');
SELECT is((SELECT mode || ':' || profile_id FROM institution.work_rules_choice WHERE student_id = pg_temp.id('ana')), 'other:demo-profil-b',
  'the rules choice is stored in work_rules_choice');
SELECT is(pg_temp.ask('ana', $$ SELECT mode || ':' || profile_id FROM institution.work_rules_choice_of({z1}) $$),
  'other:demo-profil-b', 'the rules route reads the same choice');
SELECT is(pg_temp.patch('ana', 'z1', '{"rules": {"mode": "free"}, "exportSettings": {"font": "demo"}}'),
  '-|Demo Autor|seminar|auto|{"font": "demo"}|free|-', 'new export settings in the same patch replace the cleared ones');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'unit', NULL) $$), 'unit',
  'the rules route still changes the choice');
SELECT is(pg_temp.profile('ana', 'z1', 'ana'), '-|Demo Autor|seminar|auto|-|unit|-',
  'a choice changed by the rules route clears the export settings too');
SELECT is(pg_temp.patch('ana', 'z1', '{"exportSettings": {"font": "demo"}}'),
  '-|Demo Autor|seminar|auto|{"font": "demo"}|unit|-', 'the student stores export settings for the new profile');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'unit', NULL) $$), 'unit',
  'the rules route stores the same choice again');
SELECT is(pg_temp.profile('ana', 'z1', 'ana'), '-|Demo Autor|seminar|auto|{"font": "demo"}|unit|-',
  'an unchanged choice through the rules route keeps the export settings');

-- 4. A reader of the work only reads.
SELECT is(pg_temp.profile('vesna', 'z1', 'ana'), '-|Demo Autor|seminar|auto|{"font": "demo"}|-|-',
  'the teacher of the course reads the profile of the student''s work, without the rules choice');
SELECT is(substr(pg_temp.patch(actor, 'z1', '{"title": "Tuđi naslov"}'), 1, 5), expected, description)
FROM (VALUES ('vesna', 'ZD403', 'the teacher of the work cannot change the profile'),
             ('iva', 'ZD403', 'the administrator cannot change it'),
             ('boris', 'ZD403', 'a student of no course cannot change it'),
             ('tomo', 'ZD403', 'a student of another institution cannot change it'),
             ('anon', 'ZD401', 'anonymous cannot change it')) AS cases(actor, expected, description);
SELECT is(substr(pg_temp.profile(actor, 'z1', 'ana'), 1, 5), expected, description)
FROM (VALUES ('dora', 'ZD403', 'another student does not read the student''s profile'),
             ('iva', 'ZD403', 'the administrator does not read it'),
             ('boris', 'ZD403', 'a student of no course does not read it'),
             ('tomo', 'ZD403', 'a student of another institution does not read it'),
             ('anon', 'ZD401', 'anonymous does not read it')) AS cases(actor, expected, description);
SELECT is((SELECT count(*)::text || ':' || string_agg(coalesce(title, '-') || ':' || author, ',') FROM institution.work_profile), '1:-:Demo Autor',
  'the refused writes changed nothing');
SELECT is(substr(pg_temp.profile('ana', 'z3', 'tomo'), 1, 5), 'ZD403',
  'a work of another institution is refused as unknown');
SELECT is(substr(pg_temp.profile('ana', 'nobody', 'ana'), 1, 5), 'ZD403', 'an unknown assignment is the same refusal');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.work_profile $$), 1, 5),
  '42501', 'the application actor has no direct table read');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.work_profile_row({z1}, {ana}) $$), 1, 5),
  '42501', 'the application actor cannot call the private row function');

-- 5. A mentored work: the student writes, the mentor reads.
SELECT is(pg_temp.patch('ana', 'zm1', '{"kind": "final"}'), '-|-|final|auto|-|unit|-',
  'the student of a mentored work sets its kind');
SELECT is(pg_temp.profile('marko', 'zm1', 'ana'), '-|-|final|auto|-|-|-', 'the mentor reads the profile, without the rules choice');
SELECT is(substr(pg_temp.patch('marko', 'zm1', '{"kind": "graduate"}'), 1, 5), 'ZD403',
  'the mentor cannot change the profile of the mentored work');

-- 6. Invalid input.
SELECT is(substr(pg_temp.patch('ana', 'z1', p), 1, 5), 'ZD422', description)
FROM (VALUES ('{}', 'an empty patch is refused'),
             ('[]', 'a patch that is no object is refused'),
             ('{"profileId": "demo-profil-b"}', 'a second profile id beside the rules choice is refused'),
             ('{"title": ""}', 'an empty title is refused'),
             ('{"kind": "essay"}', 'a kind outside the list is refused'),
             ('{"pattern": null}', 'the pattern cannot be cleared'),
             ('{"pattern": "Demo Struktura"}', 'a pattern outside the slug shape is refused'),
             ('{"exportSettings": "demo"}', 'export settings that are no object are refused'),
             ('{"rules": {"mode": "other"}}', 'other rules without a profile are refused'),
             ('{"title": 5}', 'a title that is no string is refused'),
             ('{"rules": "unit"}', 'rules that are no object are refused'),
             ('{"rules": {"profileId": "demo-profil-b"}}', 'rules without a mode are refused'),
             ('{"rules": {"mode": "unit", "extra": 1}}', 'an unknown key in the rules is refused'),
             ('{"colour": "demo"}', 'an unknown key is refused')) AS cases(p, description);
SELECT is(substr(pg_temp.patch('ana', 'z1', format('{"exportSettings": {"x": "%s"}}', repeat('a', 8200))), 1, 5),
  'ZD422', 'export settings above 8 KiB are refused');
SELECT is((SELECT coalesce(title, '-') || ':' || pattern || ':' || export_settings::text
             FROM institution.work_profile WHERE assignment_id = pg_temp.id('z1') AND student_id = pg_temp.id('ana')),
  '-:auto:{"font": "demo"}', 'the refused inputs changed nothing');

-- 7. A patch changes only the fields it names.
SELECT is(pg_temp.patch('ana', 'z1', '{"title": "Demo Naslov"}'),
  'Demo Naslov|Demo Autor|seminar|auto|{"font": "demo"}|unit|-', 'a patch keeps the fields it does not name');
SELECT is(pg_temp.patch('ana', 'z1', '{"kind": null, "exportSettings": null}'),
  'Demo Naslov|Demo Autor|-|auto|-|unit|-', 'the kind and the export settings are cleared with null');

SELECT * FROM finish();
ROLLBACK;
