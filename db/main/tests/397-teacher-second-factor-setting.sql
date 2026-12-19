-- IDE-2FA-SRV-NASTAVNIK: the institution setting "teachers must use two-step
-- sign-in". Only an administrator of the institution reads and writes it, every
-- change leaves one row in the append-only trail, and app.my_second_factor()
-- reports teacher_required for a confirmed teacher while it is ON.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.state(p_actor text, p_key text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask(p_actor, format('SELECT app.my_second_factor()->>%L', p_key)) $$;
CREATE FUNCTION pg_temp.events(p_institution text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s %s', e.required::text, p.name), ', ' ORDER BY e.occurred_at, e.id), '')
    FROM identity.teacher_second_factor_event e JOIN person p ON p.id = e.actor_id
   WHERE e.institution_id = pg_temp.id(p_institution)
$$;

-- Access matrix of the two tables and the functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.relname || ' has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid IN ('identity.teacher_second_factor_setting'::regclass,
                                  'identity.teacher_second_factor_event'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                     ORDER BY tablename) FROM pg_policies
             WHERE schemaname = 'identity'
               AND tablename IN ('teacher_second_factor_setting', 'teacher_second_factor_event')),
  'teacher_second_factor_event teacher_second_factor_event_owner ALL ductus_identity | '
  || 'teacher_second_factor_setting teacher_second_factor_setting_owner ALL ductus_identity',
  'only the owner has a policy');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv || ' ' || t.tab
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    CROSS JOIN unnest(ARRAY['identity.teacher_second_factor_setting',
                                            'identity.teacher_second_factor_event']) t (tab)
                    WHERE has_table_privilege(r.rolname, t.tab, p.priv) AND r.rolname <> 'ductus_identity' $$,
  'no application or authentication role reads or writes the setting or its trail');
SELECT is_empty($$ SELECT r.rolname || ' ' || f.sig FROM pg_roles r
                    CROSS JOIN unnest(ARRAY['identity.teacher_second_factor_admin()']) f (sig)
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, f.sig, 'EXECUTE') $$,
  'the helper is private to the identity owner');
SELECT ok(has_function_privilege('ductus_app', f.sig, 'EXECUTE')
          AND NOT has_function_privilege('ductus_auth', f.sig, 'EXECUTE')
          AND NOT has_function_privilege('public', f.sig, 'EXECUTE'),
  f.sig || ' belongs to the application')
  FROM unnest(ARRAY['app.teacher_second_factor_read()', 'app.teacher_second_factor_put(boolean)']) f (sig);
SELECT is((SELECT string_agg(t.tgname, ' ' ORDER BY t.tgname) FROM pg_trigger t
            WHERE t.tgrelid = 'identity.teacher_second_factor_event'::regclass AND NOT t.tgisinternal),
  'teacher_second_factor_event_append_only teacher_second_factor_event_no_truncate',
  'the trail is append-only');

-- Who may read and write.
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_read()::text'), 'false',
  'the setting is OFF until an administrator turns it on');
SELECT is(left(pg_temp.ask(a.name, a.sql), 5), a.code, a.label)
FROM (VALUES
  ('vesna', 'SELECT app.teacher_second_factor_read()::text', 'ZD403', 'a teacher cannot read the setting'),
  ('ana', 'SELECT app.teacher_second_factor_read()::text', 'ZD403', 'a student cannot read the setting'),
  ('anon', 'SELECT app.teacher_second_factor_read()::text', 'ZD401', 'no session cannot read the setting'),
  ('expired', 'SELECT app.teacher_second_factor_read()::text', 'ZD401', 'an expired session cannot read the setting'),
  ('vesna', 'SELECT app.teacher_second_factor_put(true)::text', 'ZD403', 'a teacher cannot turn it on'),
  ('ana', 'SELECT app.teacher_second_factor_put(true)::text', 'ZD403', 'a student cannot turn it on'),
  ('nina', 'SELECT app.teacher_second_factor_put(true)::text', 'ZD403', 'an unconfirmed teacher cannot turn it on'),
  ('anon', 'SELECT app.teacher_second_factor_put(true)::text', 'ZD401', 'no session cannot turn it on'),
  ('closed', 'SELECT app.teacher_second_factor_put(true)::text', 'ZD401', 'a closed session cannot turn it on'),
  ('iva', 'SELECT app.teacher_second_factor_put(NULL)::text', 'ZD422', 'no value is refused')
) a (name, sql, code, label);
SELECT is(left(pg_temp.ask('vesna', 'SELECT count(*)::text FROM identity.teacher_second_factor_event'), 5),
  '42501', 'the application cannot read the trail directly');
SELECT is(left(pg_temp.ask('iva', $$ INSERT INTO identity.teacher_second_factor_setting (institution_id, required, updated_by)
                                     VALUES ({fak_a}::uuid, true, '00000000-0000-4000-8000-000000000103') RETURNING 'x' $$), 5),
  '42501', 'the application cannot write the setting directly');
SELECT is(pg_temp.events('fak_a') || '|' || pg_temp.events('fak_b'), '|', 'the refusals recorded nothing');

-- OFF: nobody but administrators and operators is asked for a factor.
SELECT is(format('%s %s %s', pg_temp.state('vesna', 'required'), pg_temp.state('vesna', 'admin_required'),
                 pg_temp.state('vesna', 'teacher_required')),
  'false false false', 'OFF: a teacher is not asked for a factor');
SELECT is(format('%s %s %s', pg_temp.state('iva', 'required'), pg_temp.state('iva', 'admin_required'),
                 pg_temp.state('iva', 'teacher_required')),
  'true true false', 'an administrator is asked for a factor as an administrator');

-- The same value again changes and records nothing.
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(false)::text'), 'false',
  'turning OFF what is OFF changes nothing');
SELECT is(pg_temp.events('fak_a'), '', 'and records nothing');

-- ON.
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(true)::text'), 'true',
  'an administrator turns the setting on');
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_read()::text'), 'true', 'and reads it back');
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(true)::text'), 'false',
  'turning it on again changes nothing');
SELECT is(pg_temp.events('fak_a'), 'true iva', 'one change, one row in the trail with the administrator');
SELECT is((SELECT format('%s %s', s.required::text, p.name) FROM identity.teacher_second_factor_setting s
             JOIN person p ON p.id = s.updated_by WHERE s.institution_id = pg_temp.id('fak_a')),
  'true iva', 'the setting names who set it');
SELECT is(format('%s %s %s', pg_temp.state(t.name, 'required'), pg_temp.state(t.name, 'admin_required'),
                 pg_temp.state(t.name, 'teacher_required')), t.expected, t.label)
FROM (VALUES
  ('vesna', 'true false true', 'ON: a confirmed teacher is asked for a factor'),
  ('marko', 'true false true', 'ON: every confirmed teacher of the institution is'),
  ('nina', 'false false false', 'ON: an unconfirmed teacher is not'),
  ('ana', 'false false false', 'ON: a student is not'),
  ('iva', 'true true false', 'ON: an administrator who is no teacher is asked as an administrator only'),
  ('petra', 'false false false', 'ON: a teacher of another institution is not'),
  ('tomo', 'false false false', 'ON: a student of another institution is not')
) t (name, expected, label);
SELECT is(pg_temp.ask('lea', 'SELECT app.teacher_second_factor_read()::text'), 'false',
  'the other institution keeps its own setting');

-- A revoked teacher is no longer asked.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.state('marko', 'teacher_required'), 'false', 'ON: a revoked teacher is not asked');

-- A role past its end date is not in force (institution.role_in_force, 395):
-- the teacher is not asked, the administrator can no longer change the setting.
UPDATE institution.institution_role
   SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.state('vesna', 'teacher_required'), 'false', 'ON: a teacher whose role ended is not asked');
UPDATE institution.institution_role
   SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
 WHERE user_id = pg_temp.id('lea') AND role = 'admin';
SELECT is(left(pg_temp.ask('lea', 'SELECT app.teacher_second_factor_put(true)::text'), 5), 'ZD403',
  'an administrator whose role ended cannot change the setting');
SELECT is(pg_temp.events('fak_b'), '', 'and nothing is recorded for that institution');

-- An administrator who also teaches: the two requirements stay apart.
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('iva'), 'teacher', pg_temp.id('iva'), now());
SELECT is(format('%s %s', pg_temp.state('iva', 'admin_required'), pg_temp.state('iva', 'teacher_required')),
  'true true', 'ON: an administrator who teaches is asked as both');

-- OFF again.
SELECT is(pg_temp.ask('iva', 'SELECT app.teacher_second_factor_put(false)::text'), 'true',
  'an administrator turns the setting off');
SELECT is(pg_temp.events('fak_a'), 'true iva, false iva', 'the trail keeps both changes in order');
SELECT is(format('%s %s %s', pg_temp.state('iva', 'required'), pg_temp.state('iva', 'admin_required'),
                 pg_temp.state('iva', 'teacher_required')),
  'true true false', 'OFF: an administrator who teaches is asked only as an administrator');
SELECT is(format('%s %s', pg_temp.state('vesna', 'required'), pg_temp.state('vesna', 'teacher_required')),
  'false false', 'OFF: a teacher is not asked any more');

-- The trail cannot be changed by anyone: the triggers refuse even the
-- superuser that runs this test, so its owner cannot either.
SELECT throws_ok($$ UPDATE identity.teacher_second_factor_event SET required = NOT required $$,
  'ZD403', NULL, 'nobody can change a row of the trail');
SELECT throws_ok($$ DELETE FROM identity.teacher_second_factor_event $$,
  'ZD403', NULL, 'nobody can delete a row of the trail');
SELECT throws_ok($$ TRUNCATE identity.teacher_second_factor_event $$,
  'ZD403', NULL, 'nobody can empty the trail');
SELECT * FROM finish();
ROLLBACK;
