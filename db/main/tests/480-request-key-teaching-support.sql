-- ARH-S9b: the shared request key (436-request-key.sql) on the actions of a teacher and on reports to
-- support (migrations 20261227392500 to 20261227392800). A repeated request answers the first outcome
-- and writes nothing more, other content under the key is ZD409, a limit does not refuse a repeat, and
-- access is checked on a repeat too (C-23). A request to Lekta is anonymous: its key keeps neither the
-- names nor the row. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004380' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;

-- A second assignment in the course.
-- The assignment and its version name each other.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('z1b', '00000000-0000-4000-8000-0000000004b1');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
  SELECT pg_temp.id('z1b'), course_id, institution_id, current_version, created_by
    FROM institution.assignment WHERE id = pg_temp.id('z1');
INSERT INTO institution.assignment_version
  SELECT (jsonb_populate_record(v, jsonb_build_object('assignment_id', pg_temp.id('z1b')))).*
    FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('z1') ORDER BY v.version_no;
SET CONSTRAINTS ALL IMMEDIATE;

-- The work of another student of the same teacher.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('d'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Each case changes one field of the first request, and its key then belongs to other content. The case
-- with no change shows that the request compared is the first one.
CREATE FUNCTION pg_temp.varied(p_actor text, p_call text, p_old text, p_new text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, replace(p_call, p_old, p_new))
$$;

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.reports() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM identity.problem_report;
  RESET ROLE;
  RETURN v_count;
END $$;
-- Keys and the other arguments are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.agree(p_actor text, p_key text, p_body text, p_before text DEFAULT $q$'{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}'::jsonb$q$, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id || '' '' || revision FROM collaboration.create_work_agreement_with_key(%L, %s, %L, %s, NULL)',
    p_document, p_key, p_body, p_before))
$$;
CREATE FUNCTION pg_temp.guide(p_actor text, p_key text, p_title text, p_steps text DEFAULT '["Prvi"]', p_assignment text DEFAULT 'z1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.publish_group_guide_with_key({%s}, %s, %L, ''Grupa A'', ''Izmišljeni uvod.'', %L::jsonb)::text',
    p_assignment, p_key, p_title, p_steps))
$$;
CREATE FUNCTION pg_temp.file(p_actor text, p_key text, p_storage text, p_letter text DEFAULT 'a', p_week integer DEFAULT 5) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id || '' '' || replayed FROM institution.add_course_week_material_with_key({k1}, %s, %s, ''presentation'', ''Predavanje 5'', ''predavanje-5.pdf'', ''application/pdf'', 1000, %L, %L, NULL)',
    p_key, p_week, repeat(p_letter, 64), p_storage))
$$;
CREATE FUNCTION pg_temp.link(p_actor text, p_key text, p_url text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id || '' '' || replayed FROM institution.add_course_week_material_with_key({k1}, %s, 5, ''literature'', ''Izmišljeni članak'', NULL, NULL, NULL, NULL, NULL, %L)',
    p_key, p_url))
$$;
CREATE FUNCTION pg_temp.questions(p_actor text, p_key text, p_title text, p_text text DEFAULT 'Koliko sati tjedno?') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT app.create_questionnaire_with_key({k1}, %s, %L, %L::jsonb)::text',
    p_key, p_title, jsonb_build_array(jsonb_build_object('kind', 'number', 'text', p_text))))
$$;
CREATE FUNCTION pg_temp.team(p_actor text, p_key text, p_assignment text DEFAULT 'z1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.teacher_create_team_with_key({%s}, %s)::text', p_assignment, p_key))
$$;
CREATE FUNCTION pg_temp.teams(p_enabled boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    'SELECT ''ok'' FROM app.set_assignment_team_setting({z1}, %L, 2, 3, ''teacher_assigned'')', p_enabled))
$$;
CREATE FUNCTION pg_temp.report(p_actor text, p_key text, p_text text, p_sync text DEFAULT 'SYNCING') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT identity.submit_support_problem_report_with_key(%s, ''technical'', %L, ''/rad/[assignmentId]/predaja'', ''1.4.0+0a1b2c3'', ''firefox'', 132, %L)',
    p_key, p_text, p_sync))
$$;
CREATE FUNCTION pg_temp.course_report(p_actor text, p_key text, p_course text, p_text text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT identity.submit_problem_report_with_key(%s, %s, ''course_material'', %L, ''/rad/[assignmentId]/predaja'', ''1.4.0+0a1b2c3'', ''firefox'', 132, ''SYNCING'')',
    p_key, p_course, p_text))
$$;
CREATE FUNCTION pg_temp.lekta(p_actor text, p_key text, p_faculty text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.submit_lekta_faculty_request_with_key(%s, %L, ''Izmišljeni studij'')::text', p_key, p_faculty))
$$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.require_work_agreement_author(text)',
      'collaboration.require_group_guide_author(uuid)',
      'identity.require_problem_report_course(uuid)',
      'identity.take_problem_report(text, uuid, uuid, text, text, text, text, text, integer, text)',
      'collaboration.create_work_agreement_with_key(text, uuid, text, jsonb, jsonb)',
      'collaboration.publish_group_guide_with_key(uuid, uuid, text, text, text, jsonb)',
      'institution.add_course_week_material_with_key(uuid, uuid, integer, text, text, text, text, integer, text, text, text)',
      'app.create_questionnaire_with_key(uuid, uuid, text, jsonb)',
      'app.teacher_create_team_with_key(uuid, uuid)',
      'identity.submit_support_problem_report_with_key(uuid, text, text, text, text, text, integer, text)',
      'identity.submit_problem_report_with_key(uuid, uuid, text, text, text, text, text, integer, text)',
      'institution.submit_lekta_faculty_request_with_key(uuid, text, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.require_work_agreement_author(text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.require_group_guide_author(uuid)', 'ductus_identity', false, true, NULL, false),
            ('identity.require_problem_report_course(uuid)', 'ductus_identity', false, true, NULL, false),
            ('identity.take_problem_report(text, uuid, uuid, text, text, text, text, text, integer, text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.create_work_agreement_with_key(text, uuid, text, jsonb, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.publish_group_guide_with_key(uuid, uuid, text, text, text, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.add_course_week_material_with_key(uuid, uuid, integer, text, text, text, text, integer, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.create_questionnaire_with_key(uuid, uuid, text, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.teacher_create_team_with_key(uuid, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('identity.submit_support_problem_report_with_key(uuid, text, text, text, text, text, integer, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('identity.submit_problem_report_with_key(uuid, uuid, text, text, text, text, text, integer, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.submit_lekta_faculty_request_with_key(uuid, text, text)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the eight actions are open to the web role alone and the helpers to nobody');

-- 2. An agreement at a work.
SELECT is(pg_temp.agree('vesna', '{key1}', ''), 'ZD422: invalid input', 'a refused agreement');
INSERT INTO ref SELECT 'a1', pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.');
SELECT matches((SELECT val FROM ref WHERE name = 'a1'), '^[0-9a-f-]{36} 1$', 'leaves its key free');
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.'), (SELECT val FROM ref WHERE name = 'a1'),
  'a repeated agreement answers the first one');
SELECT is((SELECT count(*) FROM collaboration.work_agreement WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.agree('vesna', '{key1}', 'Drugi dogovor.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.',
  $q$'{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"60 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":22}'::jsonb$q$),
  'ZD409: conflict', 'so is another place in the text');
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.', p_document => 'doc-d'), 'ZD409: conflict', 'and another work of the teacher');
SELECT is(pg_temp.ask('vesna', $q$SELECT id::text FROM collaboration.create_work_agreement_with_key('doc-a', {key1}, 'Izmišljeni dogovor.',
  NULL, '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"120 studenata","prefix":"uzorak od ","suffix":" iz","startHint":10,"endHint":23}'::jsonb)$q$),
  'ZD409: conflict', 'the same place in the text after and not before is other content');
SELECT is(pg_temp.agree('vesna', 'NULL', 'Izmišljeni dogovor.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.agree(who, '{key1}', 'Izmišljeni dogovor.'), 'ZD403: forbidden', who || ' learns nothing about a used key')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'marko', 'petra', 'iva', 'nina']) who;
SELECT is(pg_temp.agree(who, '{key1}', 'Izmišljeni dogovor.'), 'ZD401: not authenticated', who || ' is not signed in')
  FROM unnest(ARRAY['anon', 'expired']) who;
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.', p_document => 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');
SELECT unalike(pg_temp.ask('vesna', format('SELECT collaboration.update_work_agreement(''doc-a'', %L::uuid, 1, ''done'', NULL)::text',
  split_part(val, ' ', 1))), 'ZD%', 'the agreement is changed') FROM ref WHERE name = 'a1';
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.'), split_part(val, ' ', 1) || ' 2',
  'a repeat after that answers the revision in force') FROM ref WHERE name = 'a1';
SET LOCAL session_replication_role = replica;
DELETE FROM collaboration.work_agreement WHERE document_id = 'doc-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.agree('vesna', '{key1}', 'Izmišljeni dogovor.'), 'ZD404: not found', 'a repeat does not bring back a deleted agreement');

-- 3. A guide for a group.
INSERT INTO ref SELECT 'gg1', pg_temp.guide('vesna', '{key2}', 'Uputa');
SELECT is(pg_temp.guide('vesna', '{key2}', 'Uputa'), (SELECT val FROM ref WHERE name = 'gg1'), 'a repeated guide answers the first one');
SELECT is((SELECT count(*) FROM collaboration.group_guide), 1::bigint, 'and is written once');
SELECT is(pg_temp.guide('vesna', '{key2}', 'Druga uputa'), 'ZD409: conflict', 'another title under the key is refused');
SELECT is(pg_temp.guide('vesna', '{key2}', 'Uputa', '["Prvi","Drugi"]'), 'ZD409: conflict', 'so are other steps');
SELECT is(pg_temp.varied('vesna',
    $q$SELECT collaboration.publish_group_guide_with_key({z1}, {key2}, 'Uputa', 'Grupa A', 'Izmišljeni uvod.', '["Prvi"]'::jsonb)::text$q$, old, new),
  coalesce(answer, (SELECT val FROM ref WHERE name = 'gg1')), 'a guide with ' || title)
  FROM (VALUES ('', '', NULL, 'nothing changed'),
               ('{z1}', '{z1b}', 'ZD409: conflict', 'another assignment of the teacher'),
               ('Grupa A', 'Grupa B', 'ZD409: conflict', 'another group'),
               ('Izmišljeni uvod.', 'Drugi uvod.', 'ZD409: conflict', 'another introduction')) v (old, new, answer, title);
SELECT is(pg_temp.guide('vesna', 'NULL', 'Uputa'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.guide(who, '{key2}', 'Uputa'), 'ZD403: forbidden', who || ' does not teach the assignment')
  FROM unnest(ARRAY['ana', 'boris', 'marko', 'petra', 'iva']) who;
SELECT is(pg_temp.guide('vesna', '{key2}', 'Uputa', '["Prvi"]', 'z3'), 'ZD403: forbidden', 'nor does the teacher another faculty''s');
SELECT is(pg_temp.guide('anon', '{key2}', 'Uputa'), 'ZD401: not authenticated', 'nobody signed in');

-- 4. Material of a week: the answer says whether the row is an earlier one, for its file is not stored again.
INSERT INTO ref SELECT 'm1', pg_temp.file('vesna', '{key3}', '00000000-0000-4000-8000-00000043f101');
SELECT matches((SELECT val FROM ref WHERE name = 'm1'), '^[0-9a-f-]{36} false$', 'the first material is new');
SELECT is(pg_temp.file('vesna', '{key3}', '00000000-0000-4000-8000-00000043f102'), split_part(val, ' ', 1) || ' true',
  'a repeat under another storage name answers the first one') FROM ref WHERE name = 'm1';
SELECT is((SELECT string_agg(storage_ref::text, ',') FROM institution.course_week_material), '00000000-0000-4000-8000-00000043f101',
  'and the material is written once, with the first file');
SELECT is(pg_temp.file('vesna', '{key3}', '00000000-0000-4000-8000-00000043f102', 'b'), 'ZD409: conflict', 'another file under the key is refused');
SELECT is(pg_temp.file('vesna', '{key3}', '00000000-0000-4000-8000-00000043f102', 'a', 6), 'ZD409: conflict', 'so is another week');
SELECT is(pg_temp.file('vesna', 'NULL', '00000000-0000-4000-8000-00000043f102'), 'ZD422: invalid input', 'the variant with a key requires one');
-- The teacher teaches a second course from here on.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher');
SELECT is(pg_temp.varied('vesna', format(
    $q$SELECT id || ' ' || replayed FROM institution.add_course_week_material_with_key({k1}, {key3}, 5, 'presentation', 'Predavanje 5', 'predavanje-5.pdf', 'application/pdf', 1000, %L, '00000000-0000-4000-8000-00000043f102', NULL)$q$,
    repeat('a', 64)), old, new),
  coalesce(answer, (SELECT split_part(val, ' ', 1) || ' true' FROM ref WHERE name = 'm1')), 'a material with ' || title)
  FROM (VALUES ('', '', NULL, 'nothing changed'),
               ('{k1}', '{k2}', 'ZD409: conflict', 'another course of the teacher'),
               ('presentation', 'literature', 'ZD409: conflict', 'another kind'),
               ('Predavanje 5', 'Predavanje 6', 'ZD409: conflict', 'another title'),
               ('predavanje-5.pdf', 'predavanje-6.pdf', 'ZD409: conflict', 'another file name'),
               ('application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'ZD409: conflict', 'another type'),
               (' 1000,', ' 1001,', 'ZD409: conflict', 'another size')) v (old, new, answer, title);
INSERT INTO ref SELECT 'm2', pg_temp.link('vesna', '{key4}', 'https://izmisljeno.example.invalid/clanak');
SELECT is(pg_temp.link('vesna', '{key4}', 'https://izmisljeno.example.invalid/clanak'), split_part(val, ' ', 1) || ' true',
  'a repeated link answers the first one') FROM ref WHERE name = 'm2';
SELECT is(pg_temp.link('vesna', '{key4}', 'https://izmisljeno.example.invalid/drugi'), 'ZD409: conflict', 'another address is refused');
SELECT matches(pg_temp.link(who, '{key4}', 'https://izmisljeno.example.invalid/clanak'), '^ZD40[34]: ', who || ' does not teach the course')
  FROM unnest(ARRAY['ana', 'boris', 'marko', 'petra', 'iva']) who;
SELECT is(pg_temp.link('anon', '{key4}', 'https://izmisljeno.example.invalid/clanak'), 'ZD401: not authenticated', 'nobody signed in');

-- 5. A questionnaire.
INSERT INTO ref SELECT 'q1', pg_temp.questions('vesna', '{key5}', 'Izmišljeni upitnik');
SELECT is(pg_temp.questions('vesna', '{key5}', 'Izmišljeni upitnik'), (SELECT val FROM ref WHERE name = 'q1'), 'a repeated questionnaire answers the first one');
SELECT is((SELECT count(*) FROM institution.questionnaire), 1::bigint, 'and is written once');
SELECT is(pg_temp.questions('vesna', '{key5}', 'Drugi upitnik'), 'ZD409: conflict', 'another title under the key is refused');
SELECT is(pg_temp.questions('vesna', '{key5}', 'Izmišljeni upitnik', 'Koliko stranica?'), 'ZD409: conflict', 'so is another question');
SELECT is(pg_temp.varied('vesna',
    $q$SELECT app.create_questionnaire_with_key({k1}, {key5}, 'Izmišljeni upitnik', '[{"kind":"number","text":"Koliko sati tjedno?"}]'::jsonb)::text$q$, old, new),
  coalesce(answer, (SELECT val FROM ref WHERE name = 'q1')), 'a questionnaire with ' || title)
  FROM (VALUES ('', '', NULL, 'nothing changed'),
               ('{k1}', '{k2}', 'ZD409: conflict', 'another course of the teacher')) v (old, new, answer, title);
SELECT is(pg_temp.questions('vesna', 'NULL', 'Izmišljeni upitnik'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT matches(pg_temp.questions(who, '{key5}', 'Izmišljeni upitnik'), '^ZD40[34]: ', who || ' does not teach the course')
  FROM unnest(ARRAY['ana', 'boris', 'marko', 'petra', 'iva']) who;
SELECT is(pg_temp.questions('anon', '{key5}', 'Izmišljeni upitnik'), 'ZD401: not authenticated', 'nobody signed in');

-- 6. A team.
SELECT is(pg_temp.team('vesna', '{key6}'), 'ZD409: conflict', 'no team before the teams are on');
SELECT is(pg_temp.teams(true), 'ok', 'the teacher turns them on');
INSERT INTO ref SELECT 't1', pg_temp.team('vesna', '{key6}');
SELECT matches((SELECT val FROM ref WHERE name = 't1'), '^[0-9a-f-]{36}$', 'and the refused key is free');
SELECT is(pg_temp.team('vesna', '{key6}'), (SELECT val FROM ref WHERE name = 't1'), 'a repeated team answers the first one');
SELECT is((SELECT count(*) FROM institution.work_team), 1::bigint, 'and is written once');
SELECT isnt(pg_temp.team('vesna', '{key7}'), (SELECT val FROM ref WHERE name = 't1'), 'another key makes another team');
SELECT is(pg_temp.team('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.team(who, '{key6}'), 'ZD404: not found', who || ' does not teach the assignment')
  FROM unnest(ARRAY['ana', 'boris', 'marko', 'petra', 'iva']) who;
SELECT is(pg_temp.team('vesna', '{key6}', 'z3'), 'ZD404: not found', 'nor does the teacher another faculty''s');
SELECT is(pg_temp.team('anon', '{key6}'), 'ZD401: not authenticated', 'nobody signed in');
SELECT is(pg_temp.team('vesna', '{key6}', 'z1b'), 'ZD409: conflict', 'the key belongs to its assignment');

-- 7. A report to support, by both routes. The two do not share keys.
INSERT INTO ref SELECT 'r1', pg_temp.report('ana', '{key8}', 'Izmišljeni opis.');
SELECT matches((SELECT val FROM ref WHERE name = 'r1'), '^PR-[0-9A-F]{10}$', 'the report has its reference');
SELECT is(pg_temp.report('ana', '{key8}', 'Izmišljeni opis.'), (SELECT val FROM ref WHERE name = 'r1'), 'a repeated report answers the same reference');
SELECT is(pg_temp.reports(), 1::bigint, 'and is written once');
SELECT is(pg_temp.report('ana', '{key8}', 'Drugi opis.'), 'ZD409: conflict', 'another description under the key is refused');
SELECT is(pg_temp.report('ana', '{key8}', 'Izmišljeni opis.', 'SAVED_LOCAL'), 'ZD409: conflict', 'so is another state of the device');
SELECT is(pg_temp.varied('ana',
    $q$SELECT identity.submit_support_problem_report_with_key({key8}, 'technical', 'Izmišljeni opis.', '/rad/[assignmentId]/predaja', '1.4.0+0a1b2c3', 'firefox', 132, 'SYNCING')$q$, old, new),
  coalesce(answer, (SELECT val FROM ref WHERE name = 'r1')), 'a report with ' || title)
  FROM (VALUES ('', '', NULL, 'nothing changed'),
               ('technical', 'account', 'ZD409: conflict', 'another category'),
               ('/rad/[assignmentId]/predaja', '/stanje', 'ZD409: conflict', 'another route'),
               ('1.4.0', '1.4.1', 'ZD409: conflict', 'another version'),
               ('firefox', 'safari', 'ZD409: conflict', 'another browser'),
               ('132', '133', 'ZD409: conflict', 'another version of the browser'),
               ('SYNCING', 'SYNCED', 'ZD409: conflict', 'another state of the device')) v (old, new, answer, title);
SELECT is(pg_temp.report('ana', 'NULL', 'Izmišljeni opis.'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.report('anon', '{key8}', 'Izmišljeni opis.'), 'ZD401: not authenticated', 'nobody signed in');
SELECT isnt(pg_temp.report('dora', '{key8}', 'Izmišljeni opis.'), (SELECT val FROM ref WHERE name = 'r1'), 'the same key of another person is another key');
INSERT INTO ref SELECT 'r2', pg_temp.course_report('ana', '{key8}', '{k1}', 'Izmišljeni opis.');
SELECT matches((SELECT val FROM ref WHERE name = 'r2'), '^PR-[0-9A-F]{10}$', 'the other route has its own keys');
SELECT is(pg_temp.course_report('ana', '{key8}', '{k1}', 'Izmišljeni opis.'), (SELECT val FROM ref WHERE name = 'r2'), 'a repeated report on a course');
SELECT is(pg_temp.course_report('ana', '{key8}', '{k2}', 'Izmišljeni opis.'), 'ZD422: invalid input', 'a course the reporter is not in stays invalid');
SELECT is(pg_temp.course_report('boris', '{key8}', '{k1}', 'Izmišljeni opis.'), 'ZD422: invalid input', 'for a person in no course too');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
SELECT is(pg_temp.varied('ana',
    $q$SELECT identity.submit_problem_report_with_key({key8}, {k1}, 'course_material', 'Izmišljeni opis.', '/rad/[assignmentId]/predaja', '1.4.0+0a1b2c3', 'firefox', 132, 'SYNCING')$q$, old, new),
  coalesce(answer, (SELECT val FROM ref WHERE name = 'r2')), 'a report on a course with ' || title)
  FROM (VALUES ('', '', NULL, 'nothing changed'),
               ('{k1}', '{k2}', 'ZD409: conflict', 'another course of the reporter'),
               ('course_material', 'technical', 'ZD409: conflict', 'another category'),
               ('Izmišljeni opis.', 'Drugi opis.', 'ZD409: conflict', 'another description'),
               ('/rad/[assignmentId]/predaja', '/stanje', 'ZD409: conflict', 'another route'),
               ('1.4.0', '1.4.1', 'ZD409: conflict', 'another version'),
               ('firefox', 'safari', 'ZD409: conflict', 'another browser'),
               ('132', '133', 'ZD409: conflict', 'another version of the browser'),
               ('SYNCING', 'SAVED_LOCAL', 'ZD409: conflict', 'another state of the device')) v (old, new, answer, title);
SELECT is(pg_temp.reports(), 3::bigint, 'three reports are written in all');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.course_report('ana', '{key8}', '{k1}', 'Izmišljeni opis.'), 'ZD422: invalid input', 'out of the course a repeat is refused');
SELECT is(pg_temp.report('ana', '{key8}', 'Izmišljeni opis.'), (SELECT val FROM ref WHERE name = 'r1'), 'and the report without a course is not');

-- 8. A request to Lekta: three a day, and a repeat is not one of them. The key is not tied to the names.
DELETE FROM institution.lekta_faculty_request;
DELETE FROM institution.lekta_faculty_request_quota;
SELECT is(pg_temp.lekta('dora', '{key9}', ''), 'ZD422: invalid input', 'a refused request');
SELECT is(pg_temp.lekta('dora', '{key' || n || '}', 'Izmišljeni fakultet ' || n), '', 'request ' || n || ' is taken')
  FROM generate_series(9, 11) n;
SELECT alike(pg_temp.lekta('dora', '{key12}', 'Izmišljeni fakultet 12'), 'ZD%', 'the fourth of the day is refused');
SELECT is(pg_temp.lekta('dora', '{key9}', 'Izmišljeni fakultet 9'), '', 'a repeat past the limit answers as the first time');
SELECT is(pg_temp.lekta('dora', '{key9}', 'Drugi fakultet'), '', 'and so it does with other names, for the key keeps no trace of them');
SELECT is((SELECT count(*) FROM institution.lekta_faculty_request), 3::bigint, 'and three requests are kept');
SELECT is((SELECT count(*) FROM institution.lekta_faculty_request WHERE faculty_name = 'Drugi fakultet'), 0::bigint, 'none with the other names');
SELECT is((SELECT count(*) FROM institution.request_key WHERE action = 'lekta.faculty-requests.post' AND outcome_id IS NOT NULL), 0::bigint,
  'the key does not lead to the anonymous request');
SELECT is(pg_temp.lekta('dora', 'NULL', 'Izmišljeni fakultet'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.lekta('anon', '{key9}', 'Izmišljeni fakultet'), 'ZD401: not authenticated', 'nobody signed in');

-- 9. A teacher who no longer teaches gets nothing from a used key.
SELECT is(pg_temp.teams(false), 'ok', 'the teacher turns the teams off');
SELECT is(pg_temp.team('vesna', '{key6}'), (SELECT val FROM ref WHERE name = 't1'), 'a repeat still answers the team made before');
SELECT is(pg_temp.keys(), 13::bigint, 'one key is kept for each thing written');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('vesna') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.guide('vesna', '{key2}', 'Uputa'), 'ZD403: forbidden', 'no guide');
SELECT matches(pg_temp.link('vesna', '{key4}', 'https://izmisljeno.example.invalid/clanak'), '^ZD40[34]: ', 'no material');
SELECT matches(pg_temp.questions('vesna', '{key5}', 'Izmišljeni upitnik'), '^ZD40[34]: ', 'no questionnaire');
SELECT is(pg_temp.team('vesna', '{key6}'), 'ZD404: not found', 'no team');

SELECT * FROM finish();
ROLLBACK;
