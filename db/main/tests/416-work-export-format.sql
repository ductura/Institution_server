-- ED-PAPIR-WORD-SRV (20261226130000): app.work_export_format names the Lekta
-- profile the export of a work follows, the same for its student and its
-- teacher (PRODUCT §5 rule 5), by the student's choice for the work: unit
-- (the institution's lekta.profile), other (the chosen profile) or free
-- (none). A classmate, another institution, an unknown or malformed work get
-- not_found; no session is ZD401; nothing is written. Every person, work and
-- profile is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
-- As in 038: mentorship.inc writes an assignment before its first version.
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
\ir fixtures/rules-profiles.inc
SELECT no_plan();

CREATE TEMP TABLE log_before AS SELECT count(*) AS n FROM audit.access_log;
GRANT SELECT ON log_before TO PUBLIC;

SELECT ok(has_function_privilege('ductus_app', 'app.work_export_format(text)', 'EXECUTE'),
  'the web role calls the format read');
SELECT ok(NOT has_function_privilege('ductus_test_stranger', 'app.work_export_format(text)', 'EXECUTE'),
  'a stranger role does not');

-- 1. Unit without a profile set: found, no profile.
SELECT is(pg_temp.ask(a.name, $$ SELECT outcome || ':' || mode || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-a') $$),
  'found:unit:-', a.name || ' reads unit with no profile while the institution sets none')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2. Unit with the institution's profile: the student and the teacher read the same.
INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"demo-profil-a"');
SELECT is(pg_temp.ask(a.name, $$ SELECT outcome || ':' || mode || ':' || profile_id FROM app.work_export_format('doc-a') $$),
  'found:unit:demo-profil-a', a.name || ' reads the institution''s profile')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2a. EXPORT-FORMAT-ISTI-SRV: every caller who may export the work gets the
-- page of the same profile, whatever their way to the work. Marko teaches
-- Ana's seminar group in K1. Without a teacher role he loses the work itself
-- (institution.actor_group_student), so he never gets another page.
INSERT INTO ref VALUES ('ga', '00000000-0000-4000-8000-0000000000e1');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa A', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('ga'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
SELECT is(pg_temp.ask('marko', $$ SELECT outcome || ':' || mode || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-a') $$),
  'found:unit:demo-profil-a', 'the group teacher reads the institution''s profile');
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.ask('marko', $$ SELECT outcome || ':' || coalesce(mode, '-') || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-a') $$),
  'not_found:-:-', 'the group teacher without a teacher role gets not_found, never another page');
UPDATE institution.institution_role SET revoked_at = NULL
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';

-- The profile is read by the work's institution, never through a reader that
-- asks who the caller is (review of #1800, t. 1): no caller-dependent page.
SELECT ok(pg_get_functiondef('app.work_export_format(text)'::regprocedure) !~ 'read_institution_values',
  'the export format does not read the profile through the caller''s settings reader');
SELECT is(pg_temp.ask('ana', $$ SELECT profile_id FROM app.work_export_format('doc-a') $$),
  pg_temp.ask('marko', $$ SELECT profile_id FROM app.work_export_format('doc-a') $$),
  'the student and the group teacher get the same profile id');

-- 2b. The mentor of a mentorship's work and its student read the same page;
-- the mentor without a teacher role loses the work (actor_mentorship_role).
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-m', pg_temp.id('fak_a'), pg_temp.id('zm1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-m', pg_temp.id('fak_a'), 'project-m', pg_temp.id('ana'), pg_temp.h('m'));
SELECT is(pg_temp.ask(a.name, $$ SELECT outcome || ':' || mode || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-m') $$),
  'found:unit:demo-profil-a', a.name || ' reads the institution''s profile for the mentored work')
FROM (VALUES ('ana'), ('marko')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.work_export_format('doc-m') $$), 'not_found',
  'a teacher of Ana''s course who is not her mentor gets not_found for the mentored work');
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.ask('marko', $$ SELECT outcome FROM app.work_export_format('doc-m') $$), 'not_found',
  'the mentor without a teacher role gets not_found, never another page');
UPDATE institution.institution_role SET revoked_at = NULL
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';

-- 3. The student's choice decides: other, then free.
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'other', 'demo-profil-b') $$),
  'other', 'Ana chooses another faculty''s rules');
SELECT is(pg_temp.ask(a.name, $$ SELECT mode || ':' || profile_id FROM app.work_export_format('doc-a') $$),
  'other:demo-profil-b', a.name || ' reads the chosen profile')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'free', NULL) $$),
  'free', 'Ana chooses no rules');
SELECT is(pg_temp.ask(a.name, $$ SELECT mode || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-a') $$),
  'free:-', a.name || ' reads no profile')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 4. No one else; nothing beyond the outcome.
SELECT is(pg_temp.ask(a.name, $$ SELECT outcome || ':' || coalesce(mode, '-') || ':' || coalesce(profile_id, '-') FROM app.work_export_format('doc-a') $$),
  'not_found:-:-', a.name || ' gets not_found and nothing else')
FROM (VALUES ('dora'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT outcome FROM app.work_export_format(%L) $$, a.id)), 'not_found',
  format('the id %L is not_found', a.id))
FROM (VALUES ('doc-nema'), (' doc-a'), (E'doc\na'), (repeat('x', 257))) AS a (id);
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.work_export_format(NULL) $$), 'not_found', 'a null id is not_found');
SELECT matches(pg_temp.ask('anon', $$ SELECT outcome FROM app.work_export_format('doc-a') $$), '^ZD401', 'reading needs a session');

-- 5. Nothing written: no access-log row.
SELECT is((SELECT count(*) FROM audit.access_log), (SELECT n FROM log_before), 'the read leaves no access-log row');

SELECT * FROM finish();
ROLLBACK;
