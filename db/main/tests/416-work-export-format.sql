-- ED-PAPIR-WORD-SRV (20261225560000): app.work_export_format names the Lekta
-- profile the export of a work follows, the same for its student and its
-- teacher (PRODUCT §5 rule 5), by the student's choice for the work: unit
-- (the institution's lekta.profile), other (the chosen profile) or free
-- (none). A classmate, another institution, an unknown or malformed work get
-- not_found; no session is ZD401; nothing is written. Every person, work and
-- profile is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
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
