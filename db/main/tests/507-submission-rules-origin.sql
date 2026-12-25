-- FAK-3-SRV, part 2c (20261227840000; attack plan Ductus#2098, 9.15 to 9.19): a submission records
-- where its guidelines came from or why there were none; a failure of the function that names them
-- never refuses it; the export settings of a work hold only for the guidelines they were saved
-- under. K1/Z1 (fak-a: ana, dora; teacher vesna). People, faculties and profiles are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
\ir fixtures/rules-profiles.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.tick();
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true);
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('alfa-test-seminarski', 'alfa-test', '{seminar_paper}', '{seminar_paper}', true),
  ('beta-test-seminarski', 'beta-test', '{seminar_paper}', '{seminar_paper}', true);
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
CREATE FUNCTION pg_temp.course(p_unit text) RETURNS void LANGUAGE sql AS $$
  ALTER TABLE institution.course DISABLE TRIGGER USER;
  UPDATE institution.course SET unit_id = p_unit WHERE id = pg_temp.id('k1');
  ALTER TABLE institution.course ENABLE TRIGGER USER $$;
CREATE FUNCTION pg_temp.origin(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, $q$ SELECT coalesce(origin, '-') || ':' || coalesce(reason, '-')
                                             FROM app.my_submitted_rules_origin({z1}) $q$), 'none') $$;
CREATE FUNCTION pg_temp.recorded(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, $q$ SELECT lekta_release || ':' || coalesce(profile_id, '-')
                                             FROM app.my_submitted_rules({z1}) $q$), 'none') $$;
CREATE FUNCTION pg_temp.settings() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask('ana', format('SELECT coalesce(export_settings::text, ''-'') FROM institution.work_profile_of({z1}, %L)', pg_temp.id('ana'))), 'none') $$;
CREATE FUNCTION pg_temp.save(p_patch text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT coalesce(export_settings::text, ''-'') FROM institution.save_work_profile({z1}, %L)', p_patch)) $$;
DO $$ BEGIN PERFORM set_config('app.lekta_release', 'aaaaaaaaaaaa', true); END $$;

-- 1. The export settings follow the guidelines (9.15, 9.16).
SELECT pg_temp.course('alfa-test');
SELECT is(pg_temp.save('{"title": "Demo rad", "exportSettings": {"font": 12}}'), '{"font": 12}', 'Ana saves export settings');
SELECT is(pg_temp.settings(), '{"font": 12}', 'they hold under the guidelines they were saved under');
SELECT pg_temp.course('beta-test');
SELECT is(pg_temp.settings(), '-', 'when the course changes its faculty they hold no more');
SELECT is(pg_temp.save('{"title": "Demo rad, druga inačica"}'), '-', 'a change of another field does not bring them over');
SELECT is(pg_temp.settings(), '-', 'nor later');
SELECT is(pg_temp.save('{"exportSettings": {"font": 11}}'), '{"font": 11}', 'new ones hold for the guidelines of now');
SELECT pg_temp.course('alfa-test');
SELECT is(pg_temp.settings(), '-', 'and only for them');
SELECT is(pg_temp.save('{"exportSettings": {"font": 10}}'), '{"font": 10}', 'saved again');
INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"beta-test-seminarski"');
SELECT is(pg_temp.settings(), '{"font": 10}', 'a setting that does not reach the work changes nothing');
SELECT is((SELECT title FROM institution.work_profile WHERE student_id = pg_temp.id('ana')), 'Demo rad, druga inačica',
  'the other fields of the profile stay');

-- 2. Every submission records where its guidelines came from (9.18).
SELECT is(pg_temp.origin('ana'), 'none', 'a work in progress has no record');
SELECT pg_temp.submit('ana', 1, '6 hours');
SELECT is(pg_temp.recorded('ana') || ' ' || pg_temp.origin('ana'), 'aaaaaaaaaaaa:alfa-test-seminarski faculty:-', 'from the faculty');
SELECT pg_temp.course('beta-test');
SELECT is(pg_temp.origin('ana'), 'faculty:-', 'a later change of the course changes no record');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.origin('ana'), 'none', 'a withdrawn submission no longer holds');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'other', 'alfa-test-seminarski') $$), 'other', 'Ana chooses');
SELECT pg_temp.submit('ana', 2, '5 hours');
SELECT is(pg_temp.origin('ana'), 'student:-', 'from the student');
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'free', NULL) $$), 'free', 'Ana chooses none');
SELECT pg_temp.submit('ana', 3, '4 hours');
SELECT is(pg_temp.recorded('ana') || ' ' || pg_temp.origin('ana'), 'aaaaaaaaaaaa:- none:free', 'none, because she wants none');
SELECT pg_temp.withdraw('ana');

-- 3. A real error in the function at the click: submitted, and recorded as not computed (9.17).
SELECT set_config('app.kept', pg_get_functiondef('institution.work_rules_of(uuid,uuid)'::regprocedure), true) IS NOT NULL AS kept \gset
CREATE OR REPLACE FUNCTION institution.work_rules_of(p_assignment_id uuid, p_principal_id uuid)
RETURNS TABLE (mode text, profile_id text, source text, reason text, confirmed boolean, offered text[])
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  PERFORM 1 / 0;
END $$;
SELECT throws_ok($$ SELECT app.work_rules_at(pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')) $$, '22012', NULL,
  'the function fails for whoever asks');
SELECT lives_ok($$ SELECT pg_temp.submit('dora', 1, '3 hours') $$, 'and the submission stands');
SELECT is((SELECT count(*)::int FROM evidence.submission WHERE principal_id = pg_temp.id('dora')), 1, 'one submission is written');
SELECT is(pg_temp.recorded('dora') || ' ' || pg_temp.origin('dora'), 'aaaaaaaaaaaa:- -:not_computed',
  'recorded as not computed, not as a work without guidelines');
SELECT is((SELECT rules_source FROM evidence.submission_request WHERE principal_id = pg_temp.id('dora')), 'click', 'by the click, as every other');
DO $$ BEGIN EXECUTE current_setting('app.kept'); END $$;
SELECT is(pg_temp.origin('dora'), '-:not_computed', 'the record stays when the function works again');
SELECT is(pg_temp.ask('dora', $$ SELECT coalesce(profile_id, '-') FROM app.my_work_rules({z1}) $$), 'beta-test-seminarski',
  'which then answers the work as before');

-- 4. Records from before say neither, and nobody but the student reads them (O7).
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$ SELECT count(*)::text FROM evidence.submission_request
  WHERE rules_origin IS NULL AND rules_reason IS NULL $$), '0', 'every new record says one or the other');
SELECT is(pg_temp.origin(a), 'none', a || ' reads nothing') FROM (VALUES ('vesna'), ('marko'), ('petra'), ('tomo'), ('iva')) AS t (a);
SELECT matches(pg_temp.origin('anon'), '^ZD401', 'it needs a session');
SELECT is(coalesce(pg_temp.ask('vesna', 'SELECT coalesce(rules_origin, ''-'') FROM evidence.submission_request LIMIT 1'), 'no row'),
  'no row', 'a teacher sees no row of the click itself');
SELECT is(pg_get_function_result(f::regprocedure), said, f || ' keeps its shape') FROM (VALUES
  ('app.work_submitted_rules(text)', 'TABLE(lekta_release text, profile_id text)'),
  ('app.my_submitted_rules(uuid)', 'TABLE(lekta_release text, profile_id text)')) AS t (f, said);
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_submitted_rules_origin(uuid)', 't t ductus_identity t t f f'),
               ('app.live_submission_rules_origin(uuid,uuid,uuid)', 't t ductus_evidence f t t f')) AS f (name, said);
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE') AND NOT has_schema_privilege('ductus_evidence', s, 'CREATE'),
  'the migration leaves no right to create in ' || s) FROM (VALUES ('app'), ('institution'), ('evidence')) AS t (s);

SELECT * FROM finish();
ROLLBACK;
