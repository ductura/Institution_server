-- FAK-3-SRV, part 2b (20261227830000; attack plan Ductus#2098): everybody who asks which guidelines
-- a work follows gets one answer: the student (app.my_work_rules), the title page, the export of
-- the student and of the teacher, and the record of a submission (app.work_rules_at). The
-- choice of a team's document is its holder's, for every member. Only the student learns where the
-- guidelines come from. doc-a is Ana's work on Z1 of K1 (Vesna); Dora is in her team, Boris is a
-- student of the course outside it. People, faculties and profiles are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok(has_function_privilege('ductus_app', 'app.my_work_rules(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('ductus_worker', 'app.my_work_rules(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('public', 'app.my_work_rules(uuid)', 'EXECUTE'), 'only the app role asks for its own rules');
SELECT is_empty($$ SELECT rolname FROM pg_roles WHERE NOT rolsuper AND rolname <> 'ductus_identity'
                      AND has_function_privilege(rolname, 'institution.rules_student_of(uuid,uuid)', 'EXECUTE') $$,
  'nobody else runs the function that names the student whose choice counts');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE') AND NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'the migration leaves no right to create');

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Gama (test)', 'zajednicka.example', true);
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('alfa-test-seminarski', 'alfa-test', '{seminar_paper}', '{seminar_paper}', true),
  ('beta-test-seminarski', 'beta-test', '{seminar_paper}', '{seminar_paper}', true),
  ('gama-test-seminarski', 'gama-test', '{seminar_paper}', '{seminar_paper}', true);
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
CREATE FUNCTION pg_temp.course(p_unit text) RETURNS void LANGUAGE sql AS $$
  ALTER TABLE institution.course DISABLE TRIGGER USER;
  UPDATE institution.course SET unit_id = p_unit WHERE id = pg_temp.id('k1');
  ALTER TABLE institution.course ENABLE TRIGGER USER $$;
CREATE FUNCTION pg_temp.kind(p_type text) RETURNS void LANGUAGE sql AS $$
  ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
  UPDATE institution.assignment_version SET work_type = p_type WHERE assignment_id = pg_temp.id('z1');
  ALTER TABLE institution.assignment_version ENABLE TRIGGER USER $$;
CREATE FUNCTION pg_temp.choose(p_actor text, p_mode text, p_profile text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT mode FROM institution.save_work_rules_choice({z1}, %L, %L)', p_mode, p_profile)) $$;
CREATE FUNCTION pg_temp.export(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT concat_ws(':', outcome, mode, profile_id) FROM app.work_export_format('doc-a') $q$) $$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_what text DEFAULT 'coalesce(profile_id, ''-'')') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT %s FROM app.my_work_rules({z1})', p_what)), 'none') $$;
-- What each reader names for the work of Ana, as one word when they agree.
CREATE FUNCTION pg_temp.agreed(p_students text[] DEFAULT '{ana}') RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(DISTINCT said, ' <> ') FROM (
    SELECT coalesce((SELECT profile_id FROM app.work_rules_at(pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'))), '-')
    UNION ALL SELECT coalesce(nullif(split_part(pg_temp.export('vesna'), ':', 3), ''), '-')
    UNION ALL SELECT r.said FROM unnest(p_students) s CROSS JOIN LATERAL (VALUES
      (pg_temp.mine(s)), (coalesce(nullif(split_part(pg_temp.export(s), ':', 3), ''), '-')),
      (pg_temp.ask(s, 'SELECT coalesce(profile_id, ''-'') FROM app.read_assignment_title_page({z1})'))) AS r (said)
  ) x (said) $$;

-- 1. The faculty that runs the course decides by itself, for every reader (5.1).
SELECT pg_temp.course('alfa-test'), pg_temp.kind('seminar_paper');
SELECT is(pg_temp.agreed(), 'alfa-test-seminarski', 'without any setting every reader names the rules of the faculty');
SELECT is(pg_temp.mine('ana', 'source'), 'faculty', 'the student learns where they come from');
SELECT pg_temp.course('beta-test');
SELECT is(pg_temp.agreed(), 'beta-test-seminarski', 'at the other faculty every reader names its rules');
SELECT pg_temp.course(NULL);
SELECT is(pg_temp.agreed(), '-', 'an unknown faculty has none, for every reader');
SELECT is(pg_temp.mine('ana', 'reason'), 'no_unit', 'and the student learns why');

SELECT pg_temp.course('beta-test');
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed)
VALUES ('beta-test-seminarski-b', 'beta-test', '{seminar_paper}', '{seminar_paper}', true);
SELECT is(pg_temp.agreed(), '-', 'two that would both hold by themselves: no reader picks one');
SELECT is(pg_temp.mine('ana', 'reason'), 'study', 'the student chooses between them');
DELETE FROM institution.rules_profile WHERE id = 'beta-test-seminarski-b';

-- 2. An offer is not in force: no reader names it until the student takes it (condition 5, 9.20).
SELECT pg_temp.course('alfa-test'), pg_temp.kind('essay');
INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"alfa-test-seminarski"');
SELECT is(pg_temp.agreed(), '-', 'no reader names the rules offered for an essay, also when they are set');
SELECT is(pg_temp.mine('ana', $$ concat_ws(':', source, reason, array_to_string(offered, ',')) $$), 'none:offered:alfa-test-seminarski',
  'the student sees the offer');
SELECT is(pg_temp.choose('ana', 'other', 'alfa-test-seminarski'), 'other', 'Ana takes it');
SELECT is(pg_temp.agreed(), 'alfa-test-seminarski', 'from then on every reader names it');

-- 3. The teacher does not learn that the student chose (condition 1, O7).
SELECT pg_temp.kind('seminar_paper');
SELECT is(pg_temp.mine(a, 'source'), 'none', a || ' gets no row of where the rules come from')
  FROM (VALUES ('vesna'), ('iva'), ('marko'), ('petra'), ('tomo')) AS t (a);
SELECT matches(pg_temp.mine('anon'), '^ZD401', 'without a session there is no answer');
SELECT is((SELECT pg_get_function_result('app.work_export_format(text)'::regprocedure)), 'TABLE(outcome text, mode text, profile_id text)',
  'the reader a teacher may call has no source and no reason');
SELECT is(pg_temp.choose('ana', 'other', 'povucen-profil'), 'other', 'Ana names a profile that is not served');
SELECT is(pg_temp.export('vesna'), 'found:free', 'the export then follows no rules');
SELECT is(pg_temp.agreed(), '-', 'nor does any other reader');
SELECT is(pg_temp.mine('ana', 'reason'), 'unavailable', 'only the student learns that the chosen one is gone');
SELECT is(pg_temp.choose('ana', 'free'), 'free', 'Ana chooses none');
SELECT is(pg_temp.export('vesna'), 'found:free', 'which the teacher''s export reads the same');

-- 4. A team's document: the choice of its holder, the same for every member (condition 2).
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT a.id, a.current_version, pg_temp.id(s.who), a.institution_id
  FROM institution.assignment a CROSS JOIN (VALUES ('ana'), ('dora')) AS s (who)
 WHERE a.id = pg_temp.id('z1') ON CONFLICT DO NOTHING;
SELECT is(pg_temp.choose('ana', 'unit'), 'unit', 'Ana goes back to the rules of her faculty');
-- Dora's choice differs from everything the holder has or takes below, so a reader that
-- took the member's own row would be seen.
SELECT is(pg_temp.choose('dora', 'other', 'gama-test-seminarski'), 'other', 'Dora chose for her own work, before the team''s document');
SELECT is(pg_temp.mine('dora', 'may_choose::text'), 'true', 'which was hers to choose');
SELECT is(pg_temp.mine('dora'), 'gama-test-seminarski', 'and her own work follows it');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000000506', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000506', pg_temp.id(who), 'join', pg_temp.id('vesna'), 'teacher'
  FROM (VALUES ('ana'), ('dora')) AS t (who);
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000506', pg_temp.id('ana'));
RESET ROLE;
SELECT is(pg_temp.agreed('{ana,dora}'), 'alfa-test-seminarski', 'both members, the title page of each and the export read the rules of the holder');
SELECT is(pg_temp.choose('ana', 'other', 'beta-test-seminarski'), 'other', 'the holder chooses');
SELECT is(pg_temp.agreed('{ana,dora}'), 'beta-test-seminarski', 'and every member reads that choice');
SELECT is(pg_temp.ask('dora', $$ SELECT mode || ':' || profile_id FROM institution.work_rules_choice_of({z1}) $$), 'other:beta-test-seminarski',
  'so does the setting of the choice');
SELECT is(ARRAY[pg_temp.mine('ana', 'may_choose::text'), pg_temp.mine('dora', 'may_choose::text')], '{true,false}', 'the answer says who holds the choice');
SELECT matches(pg_temp.choose('dora', 'free'), '^ZD403', 'another member does not change it');
SELECT matches(pg_temp.ask('dora', $$ SELECT rules_mode FROM institution.save_work_profile({z1}, '{"rules": {"mode": "free"}}') $$), '^ZD403',
  'nor through the profile of the work');
SELECT is(pg_temp.ask('dora', $$ SELECT rules_mode || ':' || rules_profile_id FROM institution.save_work_profile({z1}, '{"author": "Dora"}') $$), 'other:beta-test-seminarski',
  'whose other fields stay the member''s own, beside the choice of the holder');
SELECT is(pg_temp.agreed('{ana,dora}'), 'beta-test-seminarski', 'the work follows the same rules as before the refused changes');

SELECT * FROM finish();
ROLLBACK;
