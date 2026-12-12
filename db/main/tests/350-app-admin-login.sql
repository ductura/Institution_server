-- APP-ADMIN-PRIJAVA (Ductus#2071, migration 20261223250000): the application
-- administrator is an existing account (AAI@EduHr, D-09, D-16) that a row of
-- identity.app_admin names, written only by a superuser outside the
-- application (V-7). This file is the probe of the kind app_admin for
-- 135-account-kinds-matrix.sql, whose app_admin rows point here: Nina (an
-- account of fak-a with no other kind) becomes the application
-- administrator. Every person is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(41);

-- Dora's work in Z1, the work of another student (as in 135).
INSERT INTO evidence.domain (id, institution_id, region)
VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
SELECT ok(pg_temp.ask('dora', 'SELECT institution.acknowledge_notice({z1}, 2, 1)::text') ~ '^[0-9]{4}-',
  'Dora acknowledges the current notice of Z1');
SELECT is(pg_temp.ask('dora', 'SELECT outcome FROM app.open_student_work({z1}, true)'), 'opened', 'Dora opens her work in Z1');
INSERT INTO ref SELECT 'dora_work', d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
WHERE p.principal_id = pg_temp.id('dora') AND p.assignment_id = pg_temp.id('z1');

-- 1. Before any row: nobody is an application administrator.
SELECT is(pg_temp.ask(a.actor, 'SELECT since::text FROM app.my_app_admin()'), a.result,
  format('before the row, %s: %s', a.actor, a.result))
FROM (VALUES ('nina', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
             ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated')) AS a (actor, result);
SELECT is(pg_temp.ask('nina', $$ SELECT settings.set_value('system', NULL, 'ui.size', '16')::text $$),
  'ZD403: not allowed', 'before the row, Nina may not write the system level');

-- 2. What the superuser may write: a row in force names an existing account.
SELECT throws_ok(format('INSERT INTO identity.app_admin (user_id, institution_id) VALUES (%L, %L)',
                        pg_temp.id('nina'), pg_temp.id('fak_b')),
  '23503', NULL, 'an account and an institution that do not belong together are refused');
SELECT throws_ok(format('INSERT INTO identity.app_admin (user_id, institution_id) VALUES (%L, %L)',
                        pg_temp.id('nobody'), pg_temp.id('fak_a')),
  '23503', NULL, 'an account that does not exist is refused');
SELECT throws_ok(format('INSERT INTO identity.app_admin (user_id) VALUES (%L)', pg_temp.id('nina')),
  '23503', NULL, 'an account without its institution is refused');
SELECT lives_ok('INSERT INTO identity.app_admin (revoked_at) VALUES (now())',
  'a revoked row may name no account (rows from before the link)');
SELECT lives_ok(format('INSERT INTO identity.app_admin (user_id, institution_id) VALUES (%L, %L)',
                       pg_temp.id('nina'), pg_temp.id('fak_a')),
  'the superuser makes Nina the application administrator');
SELECT throws_ok(format('INSERT INTO identity.app_admin (user_id, institution_id) VALUES (%L, %L)',
                        pg_temp.id('nina'), pg_temp.id('fak_a')),
  '23505', NULL, 'a second row in force for the same account is refused');
SELECT is(pg_temp.ask_as('ductus_app', 'nina',
  format('INSERT INTO identity.app_admin (user_id, institution_id) VALUES (%L, %L) RETURNING 1',
         pg_temp.id('vesna'), pg_temp.id('fak_a'))),
  '42501: permission denied for table app_admin', 'the application cannot name an administrator, Nina''s session included');

-- 3. The check: only Nina, only with a live session.
SELECT ok(pg_temp.ask('nina', 'SELECT since::text FROM app.my_app_admin()') ~ '^[0-9]{4}-',
  'Nina is the application administrator');
SELECT is(pg_temp.ask(a.actor, 'SELECT since::text FROM app.my_app_admin()'), a.result,
  format('with the row, %s: %s', a.actor, a.result))
FROM (VALUES ('iva', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'),
             ('anon', 'ZD401: not authenticated')) AS a (actor, result);

-- 4. Rights of table v2: the system and the network and security levels.
SELECT ok(pg_temp.ask('nina', $$ SELECT settings.set_value('system', NULL, 'ui.size', '16')::text $$) ~ '^[1-9][0-9]*$',
  'Nina writes the system level (change_system_settings: all)');
SELECT is(pg_temp.ask('nina', $$ SELECT string_agg(key || '=' || value::text, ',') FROM settings.read_values('system', NULL) $$),
  'ui.size=16', 'Nina reads the system level');
SELECT ok(pg_temp.ask('nina', $$ SELECT settings.set_value('network_security', NULL, 'network.size', '16')::text $$) ~ '^[1-9][0-9]*$',
  'Nina writes the network and security level (change_network_security_settings: all)');
SELECT is(pg_temp.ask('nina', $$ SELECT string_agg(key, ',') FROM settings.read_values('network_security', NULL) $$),
  'network.size', 'Nina reads the network and security level');
SELECT ok(pg_temp.ask('nina', $$ SELECT settings.set_value('personal', NULL, 'ui.size', '16')::text $$) ~ '^[1-9][0-9]*$',
  'Nina writes her personal settings (change_personal_settings: own)');
SELECT is((SELECT changed_by FROM settings.change WHERE level = 'system' ORDER BY id DESC LIMIT 1), pg_temp.id('nina'),
  'the change of the system level is recorded with Nina as its author');
-- Nobody else gained the system level.
SELECT is(pg_temp.ask(a.actor, $$ SELECT settings.set_value('system', NULL, 'ui.size', '17')::text $$),
  'ZD403: not allowed', format('%s still may not write the system level', a.actor))
FROM (VALUES ('iva'), ('boris'), ('vesna')) AS a (actor);
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM settings.read_values('system', NULL) $$),
  'ZD403: not allowed', 'Iva still may not read the system level');

-- 5. What the role does not give: the levels of an institution and a course,
-- roles, courses, and the content of a work (C-23).
SELECT ok(pg_temp.ask(p.actor, p.sql) ~ p.result, p.what)
FROM (VALUES
  ('nina', $$ SELECT settings.set_value('institution', NULL, 'ui.size', '16')::text $$, '^ZD403: not allowed$',
   'Nina may not write the institution level (change_institution_settings: none)'),
  ('nina', $$ SELECT settings.set_value('course', {k1}, 'ui.size', '16')::text $$, '^ZD403: not allowed$',
   'Nina may not write a course level (change_course_settings: none)'),
  ('nina', 'SELECT institution.confirm_teacher_role({vesna})::text', '^ZD403: ',
   'Nina may not confirm a teacher (assign_student_teacher_roles: none, D-297 (1))'),
  ('nina', 'SELECT identity.appoint_network_engineer({marko})::text', '^ZD403: ',
   'Nina may not appoint a network engineer (assign_admin_network_engineer_roles: none)')
) AS p (actor, sql, result, what);
SELECT ok(pg_temp.ask('nina', $$ SELECT institution.create_course('K9', '2026/2027', 'prohibited')::text $$) ~ '^ZD403: ',
  'Nina may not create a course: manage_courses_and_members (all) is not built for her yet');
SELECT ok(pg_temp.ask('nina', 'SELECT outcome FROM app.read_replay_source({dora_work})') ~ '^(ZD403: .*|not_found)$',
  'Nina cannot read Dora''s work (read_students_work: none, C-23)');
SELECT ok(pg_temp.ask('nina', 'SELECT outcome FROM app.open_student_work({z1}, true)') ~ '^(ZD403: .*|not_found)$',
  'Nina opens no work in a course she is not in (read_own_work: none)');
SELECT ok(NOT EXISTS (SELECT 1 FROM audit.access_log WHERE reader_id = pg_temp.id('nina')),
  'no read of a work by Nina is recorded');

-- 6. A revoked row gives nothing.
SELECT lives_ok(format('UPDATE identity.app_admin SET revoked_at = now() WHERE user_id = %L', pg_temp.id('nina')),
  'the superuser revokes Nina');
SELECT is(pg_temp.ask('nina', 'SELECT since::text FROM app.my_app_admin()'), 'ZD403: forbidden',
  'after the revocation, Nina is no application administrator');
SELECT is(pg_temp.ask('nina', $$ SELECT settings.set_value('system', NULL, 'ui.size', '18')::text $$),
  'ZD403: not allowed', 'after the revocation, Nina may not write the system level');

-- 7. Only the web role executes the check; the helper is its owner's alone.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolsuper
             AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.my_app_admin()', 'identity.app_admin_actor()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND NOT (r.rolname = 'ductus_app' AND f = 'app.my_app_admin()') $$,
  'only ductus_app executes app.my_app_admin, and nobody but the owner the helper');

SELECT * FROM finish();
ROLLBACK;
