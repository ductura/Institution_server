-- FAK-3-SRV, part 2a (20261227800000; attack plan Ductus#2098): the guidelines a work follows, where
-- they come from, or why there are none. Z is a home organisation shared by Alfa and Beta, J has Gama
-- alone, and no faculty is known for a third one. Faculties, profiles, people and works are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();

-- 1. Rights: nobody but the owner reads the table or runs the function.
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p.priv
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
             UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
      WHERE has_table_privilege(r.rolname, 'institution.rules_profile', p.priv) $$,
  'no role but the owner holds a right on the profiles');
SELECT is_empty(
  $$ SELECT rolname FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
        AND has_function_privilege(rolname, 'institution.work_rules_of(uuid,uuid)', 'EXECUTE') $$,
  'nor may another role run the function');
SELECT matches(pg_temp.ask('ana', $$ SELECT source FROM institution.work_rules_of({z1}, {ana}) $$), '^42501',
  'a student does not call it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE'), 'the migration leaves no right to create');

-- 2. The rows: one profile at most applies by itself to a faculty and a kind of work.
SELECT is_empty(
  $$ SELECT r.unit_id, t FROM institution.rules_profile r CROSS JOIN unnest(r.applied_to) t GROUP BY 1, 2 HAVING count(*) > 1 $$,
  'no faculty has two profiles that apply by themselves to one kind of work');
SELECT is((SELECT count(*)::int FROM institution.rules_profile WHERE id IN ('ufri-katedra-druzstvenih-seminarski', 'pmf-biologija-zavrsni')
            AND applied_to = '{}'), 2, 'the guidelines of one chair or one study are only offered');
SELECT throws_ok($$ INSERT INTO institution.rules_profile VALUES ('test-esej', 'fpzg', '{essay}', '{}', true) $$, '23514', NULL,
  'no profile is written for an essay');
SELECT throws_ok($$ INSERT INTO institution.rules_profile VALUES ('test-tudi', 'fpzg', '{seminar_paper}', '{master_thesis}', true) $$, '23514', NULL,
  'a profile does not apply to a kind it is not written for');

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Gama (test)', 'jedna.example', false);
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('alfa-test-seminarski', 'alfa-test', '{seminar_paper}', '{seminar_paper}', true),
  ('alfa-test-zavrsni', 'alfa-test', '{bachelor_thesis}', '{bachelor_thesis}', false),
  ('beta-test-seminarski', 'beta-test', '{seminar_paper}', '{seminar_paper}', true),
  ('beta-test-diplomski-a', 'beta-test', '{master_thesis}', '{}', true),
  ('beta-test-diplomski-b', 'beta-test', '{master_thesis}', '{}', true),
  ('gama-test-diplomski', 'gama-test', '{master_thesis}', '{master_thesis}', true),
  ('gama-test-seminarski', 'gama-test', '{seminar_paper}', '{}', true);

CREATE FUNCTION pg_temp.home(p_org text) RETURNS void LANGUAGE sql AS $$
  UPDATE identity.institution SET aai_home_org = p_org WHERE id = pg_temp.id('fak_a') $$;
CREATE FUNCTION pg_temp.unit(p_unit text, p_university boolean DEFAULT false) RETURNS void LANGUAGE sql AS $$
  ALTER TABLE institution.course DISABLE TRIGGER USER;
  UPDATE institution.course SET unit_id = p_unit, run_by_university = p_university WHERE id = pg_temp.id('k1');
  ALTER TABLE institution.course ENABLE TRIGGER USER $$;
CREATE FUNCTION pg_temp.kind(p_type text) RETURNS void LANGUAGE sql AS $$
  ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
  UPDATE institution.assignment_version v SET work_type = p_type FROM institution.assignment a
   WHERE a.id = pg_temp.id('z1') AND v.assignment_id = a.id AND v.version_no = a.current_version;
  ALTER TABLE institution.assignment_version ENABLE TRIGGER USER $$;
CREATE FUNCTION pg_temp.setting(p_value jsonb) RETURNS void LANGUAGE sql AS $$
  DELETE FROM settings.value WHERE level = 'institution' AND institution_id = pg_temp.id('fak_a') AND key = 'lekta.profile';
  INSERT INTO settings.value (level, institution_id, key, value)
  SELECT 'institution', pg_temp.id('fak_a'), 'lekta.profile', p_value WHERE p_value IS NOT NULL $$;
CREATE FUNCTION pg_temp.choice(p_mode text, p_profile text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  DELETE FROM institution.work_rules_choice WHERE assignment_id = pg_temp.id('z1');
  INSERT INTO institution.work_rules_choice (institution_id, assignment_id, student_id, mode, profile_id)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), p_mode, p_profile) $$;
-- "source profile" or "none reason", then what is offered.
CREATE FUNCTION pg_temp.rules(p_work text DEFAULT 'z1', p_who text DEFAULT 'ana') RETURNS text LANGUAGE sql AS $$
  SELECT source || ' ' || coalesce(profile_id, reason) || CASE WHEN NOT confirmed THEN ' partly' ELSE '' END
         || CASE WHEN source = 'none' AND offered <> '{}' THEN ' (' || array_to_string(offered, ', ') || ')' ELSE '' END
    FROM institution.work_rules_of(pg_temp.id(p_work), pg_temp.id(p_who)) $$;

-- 3. The faculty that runs the course decides, and the kind of work (4.1 to 4.4, 9.3).
SELECT pg_temp.home('zajednicka.example'), pg_temp.unit('alfa-test'), pg_temp.kind('seminar_paper'), pg_temp.setting(NULL);
SELECT is(pg_temp.rules(), 'faculty alfa-test-seminarski', 'a seminar paper follows its faculty by itself');
SELECT pg_temp.kind('bachelor_thesis');
SELECT is(pg_temp.rules(), 'faculty alfa-test-zavrsni partly', 'a final thesis follows the other profile, marked as not fully confirmed');
SELECT pg_temp.kind('master_thesis');
SELECT is(pg_temp.rules(), 'none no_profile', 'a kind without guidelines has none, and none of another kind');
SELECT pg_temp.unit('beta-test');
SELECT is(pg_temp.rules(), 'none study (beta-test-diplomski-a, beta-test-diplomski-b)', 'of several none is picked');
SELECT pg_temp.kind('seminar_paper');
SELECT is(pg_temp.rules(), 'faculty beta-test-seminarski', 'the same work at the other faculty follows that one');

-- 4. The faculty is not known, or the university runs the course (4.5, 9.5).
SELECT pg_temp.unit(NULL);
SELECT is(pg_temp.rules(), 'none no_unit', 'a shared home organisation does not name a faculty');
SELECT pg_temp.setting('"alfa-test-seminarski"');
SELECT is(pg_temp.rules(), 'none no_unit', 'nor does a setting of one of its faculties');
SELECT pg_temp.unit(NULL, true);
SELECT is(pg_temp.rules(), 'none university', 'a course of the university has its own reason, whatever is set');

-- 5. The setting of the institution (3.2, 9.6 to 9.10).
SELECT pg_temp.unit('beta-test');
SELECT is(pg_temp.rules(), 'faculty beta-test-seminarski', 'the setting of one faculty does not reach the work of another');
SELECT pg_temp.unit('alfa-test'), pg_temp.kind('bachelor_thesis');
SELECT is(pg_temp.rules(), 'faculty alfa-test-zavrsni partly', 'a setting for seminar papers does not hold for a final thesis');
SELECT pg_temp.home('jedna.example'), pg_temp.unit('gama-test'), pg_temp.kind('seminar_paper');
SELECT is(pg_temp.rules(), 'institution alfa-test-seminarski', 'the only faculty of a home organisation may set the guidelines of another');
SELECT pg_temp.setting('"gama-test-seminarski"');
SELECT is(pg_temp.rules(), 'institution gama-test-seminarski', 'and its own, which do not apply by themselves');
SELECT pg_temp.setting('"nepostojeci-profil"');
SELECT is(pg_temp.rules(), 'none offered (gama-test-seminarski)', 'a setting outside the catalogue is passed over');
SELECT pg_temp.setting('{"id": "gama-test-seminarski"}');
SELECT is(pg_temp.rules(), 'none offered (gama-test-seminarski)', 'so is a setting that is no text');
SELECT pg_temp.home('nepoznata.example'), pg_temp.unit(NULL), pg_temp.setting('"gama-test-seminarski"');
SELECT is(pg_temp.rules(), 'institution gama-test-seminarski', 'outside the directory the setting is the only decision there is');
SELECT pg_temp.setting(NULL);
SELECT is(pg_temp.rules(), 'none no_unit', 'without it nothing is guessed');

INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_b'), 'lekta.profile', '"gama-test-seminarski"');
SELECT is(pg_temp.rules(), 'none no_unit', 'the setting of another institution is not read');
DELETE FROM settings.value WHERE institution_id = pg_temp.id('fak_b') AND key = 'lekta.profile';
SELECT pg_temp.home('jedna.example'), pg_temp.unit(NULL, true), pg_temp.setting('"gama-test-seminarski"');
SELECT is(pg_temp.rules(), 'none university', 'a course of the university passes over the setting also with one faculty');

-- 6. An essay and a short paper are only offered the guidelines for a seminar paper (9.20, 9.21).
SELECT pg_temp.home('zajednicka.example'), pg_temp.unit('alfa-test'), pg_temp.setting('"alfa-test-seminarski"');
SELECT pg_temp.kind('essay');
SELECT is(pg_temp.rules(), 'none offered (alfa-test-seminarski)', 'an essay is offered them, also when they are set');
SELECT pg_temp.kind('short_paper');
SELECT is(pg_temp.rules(), 'none offered (alfa-test-seminarski)', 'so is a short paper');
SELECT pg_temp.choice('other', 'alfa-test-seminarski');
SELECT is(pg_temp.rules(), 'student alfa-test-seminarski', 'they hold once the student takes them');

-- 7. The student's choice goes first, for this work and this student only (3.3, 9.11).
SELECT pg_temp.kind('seminar_paper'), pg_temp.choice('other', 'beta-test-diplomski-a');
SELECT is(pg_temp.rules(), 'student beta-test-diplomski-a', 'the student may take any served profile');
SELECT is(pg_temp.rules('z1', 'dora'), 'institution alfa-test-seminarski', 'the other student''s work is untouched');
SELECT pg_temp.choice('free');
SELECT is(pg_temp.rules(), 'none free (alfa-test-seminarski)', 'or none');
SELECT is(pg_temp.rules('z2'), 'none no_unit', 'for that one work: another work of the same student is not free of them');
SELECT pg_temp.choice('other', 'povucen-profil');
SELECT is(pg_temp.rules(), 'none unavailable (alfa-test-seminarski)', 'a chosen profile no longer served is not replaced in silence');
SELECT is((SELECT profile_id FROM institution.work_rules_choice WHERE assignment_id = pg_temp.id('z1') AND student_id = pg_temp.id('ana')),
  'povucen-profil', 'and the choice stays recorded');
SELECT pg_temp.choice('unit');
SELECT is(pg_temp.rules(), 'institution alfa-test-seminarski', 'back to the faculty: the setting holds again');

-- 8. A mentorship has no course: only a home organisation of one faculty names it (2, 4.5).
SELECT pg_temp.setting(NULL);
SELECT is(pg_temp.rules('zm1'), 'none no_unit', 'a mentored thesis of a shared home organisation has no known faculty');
SELECT pg_temp.home('jedna.example');
SELECT is(pg_temp.rules('zm1'), 'faculty gama-test-diplomski', 'that of the only faculty follows it');

-- 9. No row without a work.
SELECT is((SELECT count(*)::int FROM institution.work_rules_of(id, pg_temp.id('ana'))), 0, 'no row for ' || coalesce(id::text, 'no id'))
  FROM (VALUES (NULL::uuid), ('00000000-0000-4000-8000-00000000dead')) v (id);

SELECT * FROM finish();
ROLLBACK;
