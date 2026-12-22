-- AI-RAZINE-FAKULTET-SRV: the faculty's own AI levels (docs/contracts/ai-levels-v1.md).
-- A teacher or an administrator in force reads them, only an administrator of
-- the institution writes them, the default template stands until the first
-- write, the mapping never changes, a level is only retired and every write
-- leaves a row in the append-only trail.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.levels(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT string_agg(format('%s:%s:%s:%s', l->>'key', l->>'aiPolicy',
           coalesce(l->>'aiPurposes', '-'), CASE WHEN l->>'retiredAt' IS NULL THEN 'in' ELSE 'out' END),
           ' ' ORDER BY ord) FROM jsonb_array_elements(app.ai_levels()) WITH ORDINALITY e (l, ord) $q$)
$$;
CREATE FUNCTION pg_temp.events(p_institution text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s %s %s', e.action, e.level_key, p.name), ', ' ORDER BY e.occurred_at, e.id), '')
    FROM audit.ai_level_event e JOIN person p ON p.id = e.actor_id
   WHERE e.institution_id = pg_temp.id(p_institution)
$$;
CREATE FUNCTION pg_temp.create_sql(p_key text, p_policy text, p_purposes text, p_text boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT format($q$ SELECT app.ai_level_create(%L, 'Samo jezik', 'Language only', 'Samo jezična pomoć.',
           'Language help only.', %L, %s, true, %L, true)::text $q$, p_key, p_policy, p_purposes, p_text)
$$;

-- Access matrix of the two tables and the functions.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  c.relname || ' has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid IN ('institution.ai_level'::regclass, 'audit.ai_level_event'::regclass);
SELECT is((SELECT string_agg(tablename || ' ' || policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | '
                     ORDER BY tablename) FROM pg_policies
             WHERE (schemaname, tablename) IN (('institution', 'ai_level'), ('audit', 'ai_level_event'))),
  'ai_level ai_level_owner ALL ductus_identity | ai_level_event ai_level_event_owner ALL ductus_identity',
  'only the owner has a policy');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv || ' ' || t.tab
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p (priv)
                    CROSS JOIN unnest(ARRAY['institution.ai_level', 'audit.ai_level_event']) t (tab)
                    WHERE has_table_privilege(r.rolname, t.tab, p.priv) AND r.rolname <> 'ductus_identity' $$,
  'no application or authentication role reads or writes the levels or their trail');
SELECT is_empty($$ SELECT r.rolname || ' ' || f.sig FROM pg_roles r
                    CROSS JOIN unnest(ARRAY['institution.ai_level_actor(text[])', 'institution.ai_level_admin_write()',
                                            'institution.ai_level_template()', 'institution.is_level_description(text)',
                                            'institution.is_distinct_set(text[])']) f (sig)
                    WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolsuper AND r.rolname <> 'ductus_identity'
                      AND has_function_privilege(r.rolname, f.sig, 'EXECUTE') $$,
  'the helpers are private to the identity owner');
SELECT ok(has_function_privilege('ductus_app', f.sig, 'EXECUTE')
          AND NOT has_function_privilege('ductus_auth', f.sig, 'EXECUTE')
          AND NOT has_function_privilege('public', f.sig, 'EXECUTE'),
  f.sig || ' belongs to the application')
  FROM unnest(ARRAY['app.ai_levels()',
                    'app.ai_level_create(text,text,text,text,text,text,text[],boolean,boolean,boolean)',
                    'app.ai_level_rename(text,text,text,text,text)', 'app.ai_level_retire(text)']) f (sig);
SELECT is((SELECT string_agg(t.tgname, ' ' ORDER BY t.tgname) FROM pg_trigger t
            WHERE t.tgrelid IN ('institution.ai_level'::regclass, 'audit.ai_level_event'::regclass) AND NOT t.tgisinternal),
  'ai_level_event_append_only ai_level_event_no_truncate ai_level_fixed ai_level_no_truncate',
  'the levels are never deleted and the trail is append-only');

-- The template until the first write, for a teacher and an administrator.
SELECT is(pg_temp.levels('vesna'), 'prohibited:prohibited:-:in partially_allowed:partially_allowed:-:in encouraged:encouraged:-:in',
  'a teacher reads the template of the three current policies');
SELECT is(pg_temp.levels('iva'), pg_temp.levels('vesna'), 'an administrator reads the same template');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(format('%s %s %s %s %s', l->>'template', l->>'lektaAllowed',
            l->>'aiTextWithDeclaration', l->>'declarationRequired', l->>'purposeCatalogVersion'), ' | ')
            FROM jsonb_array_elements(app.ai_levels()) l $$),
  'true true false false 2 | true true false false 2 | true true true false 2',
  'the template flags: Lekta in all three, AI text only when encouraged, no declaration by default');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.ai_levels()->0->>'nameHr' $$), 'AI pomoć nije dopuštena',
  'the template has Croatian names');

-- Who may.
SELECT is(left(pg_temp.ask(a.name, a.sql), 5), a.code, a.label)
FROM (VALUES
  ('ana', 'SELECT app.ai_levels()::text', 'ZD403', 'a student cannot read the levels'),
  ('nina', 'SELECT app.ai_levels()::text', 'ZD403', 'an unconfirmed teacher cannot read the levels'),
  ('anon', 'SELECT app.ai_levels()::text', 'ZD401', 'no session cannot read the levels'),
  ('expired', 'SELECT app.ai_levels()::text', 'ZD401', 'an expired session cannot read the levels'),
  ('vesna', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading']$$, false), 'ZD403',
   'a teacher cannot add a level'),
  ('ana', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading']$$, false), 'ZD403',
   'a student cannot add a level'),
  ('closed', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading']$$, false), 'ZD401',
   'a closed session cannot add a level'),
  ('vesna', $$ SELECT app.ai_level_rename('prohibited', 'A', 'A', 'A.', 'A.')::text $$, 'ZD403',
   'a teacher cannot rename a level'),
  ('vesna', $$ SELECT app.ai_level_rename('prohibited', '', 'A', 'A.', 'A.')::text $$, 'ZD403',
   'a teacher learns nothing from an invalid rename'),
  ('marko', $$ SELECT app.ai_level_retire('prohibited')::text $$, 'ZD403', 'a teacher cannot retire a level'),
  ('anon', $$ SELECT app.ai_level_retire('prohibited')::text $$, 'ZD401', 'no session cannot retire a level')
) a (name, sql, code, label);
SELECT is(left(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.ai_level'), 5), '42501',
  'the application cannot read the levels directly');
SELECT is(left(pg_temp.ask('iva', $$ INSERT INTO audit.ai_level_event (institution_id, level_key, action, actor_id)
                                     VALUES ({fak_a}::uuid, 'x', 'create', '00000000-0000-4000-8000-000000000103')
                                     RETURNING 'x' $$), 5),
  '42501', 'the application cannot write the trail directly');
SELECT is(pg_temp.events('fak_a') || '|' || pg_temp.events('fak_b'), '|', 'the refusals recorded nothing');

-- Invalid input stores nothing, not even the template.
SELECT is(left(pg_temp.ask('iva', a.sql), 5), 'ZD422', a.label)
FROM (VALUES
  (pg_temp.create_sql('Jezik', 'partially_allowed', 'NULL', false), 'a key with a capital letter'),
  (pg_temp.create_sql('jezik', 'allowed', 'NULL', false), 'an unknown policy'),
  (pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['poetry']$$, false), 'a purpose outside the catalogue'),
  (pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading','proofreading']$$, false), 'a purpose twice'),
  (pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY[]::text[]$$, false), 'a permitting level with no purpose'),
  (pg_temp.create_sql('jezik', 'prohibited', $$ARRAY['proofreading']$$, false), 'a prohibiting level with a purpose'),
  (pg_temp.create_sql('jezik', 'prohibited', 'NULL', true), 'a prohibiting level that allows AI text'),
  (pg_temp.create_sql('jezik', 'encouraged', $$ARRAY[['proofreading']]$$, false), 'a nested array of purposes'),
  ($$ SELECT app.ai_level_create('jezik', repeat('a', 81), 'L', 'D.', 'D.', 'encouraged', NULL, true, true, true)::text $$,
   'a name over 80 characters'),
  ($$ SELECT app.ai_level_create('jezik', 'N', 'L', repeat('d', 1001), 'D.', 'encouraged', NULL, true, true, true)::text $$,
   'a description over 1000 characters'),
  ($$ SELECT app.ai_level_create('jezik', 'N', 'L', E'D\u200b.', 'D.', 'encouraged', NULL, true, true, true)::text $$,
   'an invisible character in a description'),
  ($$ SELECT app.ai_level_create('jezik', 'N', 'L', 'D.', 'D.', 'encouraged', NULL, NULL, true, true)::text $$,
   'a flag with no value'),
  ($$ SELECT app.ai_level_rename('prohibited', 'N', 'L', ' ', 'D.')::text $$, 'a blank description')
) a (sql, label);
SELECT is(pg_temp.events('fak_a'), '', 'invalid input stored nothing');

-- The first write stores the template, then the level.
SELECT is(pg_temp.ask('iva', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['translation','proofreading']$$, false)),
  'true', 'an administrator adds a level');
SELECT is(pg_temp.levels('vesna'),
  'prohibited:prohibited:-:in partially_allowed:partially_allowed:-:in encouraged:encouraged:-:in '
  || 'jezik:partially_allowed:["proofreading", "translation"]:in',
  'the template is stored and the new level follows it, its purposes in order');
SELECT is(pg_temp.events('fak_a'),
  'template prohibited iva, template partially_allowed iva, template encouraged iva, create jezik iva',
  'the trail has the template and the new level');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.ai_levels()->3->>'template' $$), 'false', 'the new level is not a template');
SELECT is(pg_temp.levels('petra'), 'prohibited:prohibited:-:in partially_allowed:partially_allowed:-:in encouraged:encouraged:-:in',
  'the other institution still reads its own template');

-- The same level again is no change; a different one under the key is a conflict.
SELECT is(pg_temp.ask('iva', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading','translation']$$, false)),
  'false', 'the same level again changes nothing');
SELECT is(left(pg_temp.ask('iva', pg_temp.create_sql('jezik', 'partially_allowed', $$ARRAY['proofreading']$$, false)), 5),
  'ZD409', 'other purposes under a used key are a conflict');
SELECT is(left(pg_temp.ask('iva', pg_temp.create_sql('prohibited', 'prohibited', 'NULL', false)), 5),
  'ZD409', 'a template key is used too');
SELECT is(pg_temp.ask('lea', pg_temp.create_sql('jezik', 'encouraged', 'NULL', true)), 'true',
  'the other institution may use the same key');

-- Names and descriptions change; the mapping never does.
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_rename('jezik', 'Jezična pomoć', 'Language help',
            'Samo lektoriranje i prevođenje.', 'Proofreading and translation only.')::text $$),
  'true', 'an administrator renames a level');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.ai_levels()->3->>'nameHr' $$), 'Jezična pomoć', 'the new name is read');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_rename('jezik', 'Jezična pomoć', 'Language help',
            'Samo lektoriranje i prevođenje.', 'Proofreading and translation only.')::text $$),
  'false', 'the same names again change nothing');
SELECT is(left(pg_temp.ask('iva', $$ SELECT app.ai_level_rename('nema', 'N', 'L', 'D.', 'D.')::text $$), 5),
  'ZD404', 'an unknown level cannot be renamed');
SELECT is(left(pg_temp.ask('lea', $$ SELECT app.ai_level_rename('partially_allowed', 'N', 'L', 'D.', 'D.')::text $$), 5),
  'true', 'the other administrator renames only their own template');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.ai_levels()->1->>'nameHr' $$), 'AI pomoć je djelomično dopuštena',
  'and this institution keeps its name');
SELECT throws_ok($$ UPDATE institution.ai_level SET ai_policy = 'encouraged' WHERE key = 'jezik' $$,
  'ZD409', NULL, 'not even the owner changes the policy');
SELECT throws_ok($$ UPDATE institution.ai_level SET ai_purposes = ARRAY['translation'] WHERE key = 'jezik' $$,
  'ZD409', NULL, 'nor the purposes');
SELECT throws_ok($$ UPDATE institution.ai_level SET declaration_required = false WHERE key = 'jezik' $$,
  'ZD409', NULL, 'nor a flag');
SELECT throws_ok($$ DELETE FROM institution.ai_level WHERE key = 'jezik' $$,
  'ZD409', NULL, 'nor deletes a level');

-- Retiring.
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('encouraged')::text $$), 'true', 'an administrator retires a level');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('encouraged')::text $$), 'false', 'retiring it again changes nothing');
SELECT is(pg_temp.levels('vesna'),
  'prohibited:prohibited:-:in partially_allowed:partially_allowed:-:in encouraged:encouraged:-:out '
  || 'jezik:partially_allowed:["proofreading", "translation"]:in',
  'a retired level is still read, marked retired');
SELECT throws_ok($$ UPDATE institution.ai_level SET retired_at = NULL, retired_by = NULL WHERE key = 'encouraged'
                      AND institution_id = (SELECT val::uuid FROM ref WHERE name = 'fak_a') $$,
  'ZD409', NULL, 'a retired level never returns');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('prohibited')::text $$), 'true', 'a second level is retired');
SELECT is(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('partially_allowed')::text $$), 'true', 'a third level is retired');
SELECT is(left(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('jezik')::text $$), 5), 'ZD409',
  'the last level in use is never retired');
SELECT is(left(pg_temp.ask('iva', $$ SELECT app.ai_level_retire('nema')::text $$), 5), 'ZD404',
  'an unknown level cannot be retired');
SELECT is(left(pg_temp.ask('iva', pg_temp.create_sql('encouraged', 'encouraged', 'NULL', true)), 5), 'ZD409',
  'a retired key is not used again');
SELECT is(pg_temp.events('fak_a'),
  'template prohibited iva, template partially_allowed iva, template encouraged iva, create jezik iva, '
  || 'rename jezik iva, retire encouraged iva, retire prohibited iva, retire partially_allowed iva',
  'the trail has every change and no repeat');

-- At most 32 levels a faculty, retired ones counted (contract §4).
SELECT is((SELECT count(*)::int FROM generate_series(5, 32) g
            WHERE pg_temp.ask('iva', pg_temp.create_sql('r' || g, 'encouraged', 'NULL', true)) = 'true'),
  28, 'levels are added up to the thirty-second');
SELECT is(left(pg_temp.ask('iva', pg_temp.create_sql('r33', 'encouraged', 'NULL', true)), 5), 'ZD409',
  'a thirty-third level is refused');
SELECT is(pg_temp.ask('iva', pg_temp.create_sql('r32', 'encouraged', 'NULL', true)), 'false',
  'repeating the thirty-second changes nothing');

-- A retired administrator writes no more.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(left(pg_temp.ask('iva', pg_temp.create_sql('novo', 'encouraged', 'NULL', true)), 5), 'ZD403',
  'an administrator whose role is revoked cannot add a level');

SELECT * FROM finish();
ROLLBACK;
