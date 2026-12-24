-- RITAM-ROK-SRV, part C1 (20261227499000; D-338, attack plan Ductus#2084): an administrator writes
-- how long a faculty (unit) keeps each type of work, from the faculty's own list. The numbers in brackets
-- are those of the plan. Everything is invented; the values only have the shapes that lists of
-- Croatian faculties use.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Čelik (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Dunav (test)', 'zajednicka.example', true),
  ('delta-test', 'Fakultet Delta (test)', 'jedna.example', false);
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'), 'Iva', 'Primjer');
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_b');

CREATE FUNCTION pg_temp.rules(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(concat_ws(' ', coalesce(unit_id, '-'), work_type, kind, years, starts,
      list_name, list_mark, changed_by_name, changed_at IS NOT NULL), ', '), 'none')
    FROM institution.admin_retention_rules() WHERE kind IS NOT NULL $q$) $$;
CREATE FUNCTION pg_temp.put(p_actor text, p_unit text, p_type text, p_kind text, p_years integer, p_starts text,
                            p_list text DEFAULT 'Popis gradiva (test)', p_mark text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_set_retention_rule(%L, %L, %L, %L, %L, %L, %L)::text',
    p_unit, p_type, p_kind, p_years, p_starts, p_list, p_mark)) $$;
CREATE FUNCTION pg_temp.clear(p_actor text, p_unit text, p_type text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_clear_retention_rule(%L, %L)::text', p_unit, p_type)) $$;
CREATE FUNCTION pg_temp.rows() RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM institution.retention_rule) || ' ' || (SELECT count(*) FROM audit.retention_rule_event) $$;

-- 1. Catalogue (4.3, 8.2).
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
          AND NOT EXISTS (SELECT 1 FROM pg_roles r
                           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence')
                             AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')),
          c.oid::regclass || ' has forced RLS, the identity owner and no privilege for a runtime role')
  FROM pg_class c WHERE c.oid IN ('institution.retention_rule'::regclass, 'audit.retention_rule_event'::regclass);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || p.proname
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'institution'
       CROSS JOIN (SELECT 'public' AS rolname UNION ALL SELECT unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
                                                                            'ductus_auth', 'ductus_evidence'])) r
      WHERE p.proname ~ 'retention_(rule|work_type)' AND has_function_privilege(r.rolname, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app admin_retention_rules', 'ductus_app admin_set_retention_rule', 'ductus_app admin_clear_retention_rule'],
  'only the web role calls the three functions of the administrator, and nobody the helpers');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'no CREATE is left on ' || s)
  FROM unnest(ARRAY['institution', 'audit', 'app']) s;
SELECT bag_eq(
  $$ SELECT source || ' ' || data_class FROM app.institution_exit_sources() WHERE source ~ 'retention_rule' $$,
  ARRAY['audit.retention_rule_event 26', 'institution.retention_rule 10'], 'both tables leave with the institution');
SELECT ok(institution.is_assignment_content('Naslov', 'Upute', t, now(), now() + interval '1 day', 'prohibited', '{}', 'basic', false),
          t || ' is a type of work of an assignment')
  FROM unnest(institution.retention_work_types()) t;

-- 2. Who may (4.1, 4.7).
SELECT is(pg_temp.rules(a), refusal, a || ' does not read the rules')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.put(a, 'alfa-test', 'essay', 'permanent', NULL, NULL), refusal, a || ' writes no rule')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.clear(a, 'alfa-test', 'essay'), refusal, a || ' takes no rule out')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.put('vesna', 'alfa-test', 'essay', 'no such', NULL, NULL), 'ZD403: forbidden',
  'the refusal of the role comes before that of the input');

-- 3. Nothing is proposed (5.3) and only the units of the institution count (4.2).
SELECT is(pg_temp.ask('iva', $$ SELECT count(*) || ' ' || count(kind) || ' ' || count(changed_at) FROM institution.admin_retention_rules() $$),
  '21 0 0', 'two units and the rest, seven types each, none set');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(DISTINCT coalesce(unit_id, '-'), ' ') FROM institution.admin_retention_rules() $$),
  '- alfa-test beta-test', 'no unit of another institution is named');
SELECT is(pg_temp.put('iva', u, 'essay', 'permanent', NULL, NULL), 'ZD422: invalid input', 'not a unit of this institution: ' || u)
  FROM unnest(ARRAY['delta-test', 'nema-test', '', ' alfa-test']) u;
SELECT is(pg_temp.put('lea', NULL, 'essay', 'permanent', NULL, NULL), 'ZD422: invalid input',
  'an institution that is one faculty has no rest');
SELECT is(pg_temp.clear('iva', 'delta-test', 'essay'), 'ZD422: invalid input', 'nor is a rule of another unit taken out');

-- 4. What is a rule (5.1 to 5.2).
SELECT is(pg_temp.put('iva', 'alfa-test', t, k, y, s, l, m), 'ZD422: invalid input', what)
  FROM (VALUES
    ('essay', 'years', 0, 'closed', 'Popis', NULL, 'no years'),
    ('essay', 'years', -1, 'closed', 'Popis', NULL, 'negative years'),
    ('essay', 'years', 101, 'closed', 'Popis', NULL, 'more than 100 years'),
    ('essay', 'years', NULL, 'closed', 'Popis', NULL, 'years without a number'),
    ('essay', 'years', 5, NULL, 'Popis', NULL, 'years without a start'),
    ('essay', 'years', 5, 'Z', 'Popis', NULL, 'an unknown start'),
    ('essay', 'permanent', 5, NULL, 'Popis', NULL, 'permanent with a number'),
    ('essay', 'permanent', NULL, 'closed', 'Popis', NULL, 'permanent with a start'),
    ('essay', 'until_graduation', 1, NULL, 'Popis', NULL, 'until graduation with a number'),
    ('essay', 'until_academic_year_end', NULL, 'closed', 'Popis', NULL, 'until the end of the year with a start'),
    ('essay', 'forever', NULL, NULL, 'Popis', NULL, 'an unknown kind'),
    ('essay', NULL, NULL, NULL, 'Popis', NULL, 'no kind'),
    ('written_exam', 'permanent', NULL, NULL, 'Popis', NULL, 'an unknown type of work'),
    (NULL, 'permanent', NULL, NULL, 'Popis', NULL, 'no type of work'),
    ('essay', 'permanent', NULL, NULL, NULL, NULL, 'no list'),
    ('essay', 'permanent', NULL, NULL, '', NULL, 'an empty list'),
    ('essay', 'permanent', NULL, NULL, '   ', NULL, 'a list of spaces'),
    ('essay', 'permanent', NULL, NULL, ' Popis', NULL, 'a list with a space before it'),
    ('essay', 'permanent', NULL, NULL, U&'Po\200Bpis', NULL, 'an invisible character in the list'),
    ('essay', 'permanent', NULL, NULL, '<b>Popis</b>', NULL, 'markup in the list'),
    ('essay', 'permanent', NULL, NULL, repeat('a', 201), NULL, 'too long a list'),
    ('essay', 'permanent', NULL, NULL, 'Popis', '', 'an empty mark'),
    ('essay', 'permanent', NULL, NULL, 'Popis', '  ', 'a mark of spaces'),
    ('essay', 'permanent', NULL, NULL, 'Popis', '<i>8</i>', 'markup in the mark'),
    ('essay', 'permanent', NULL, NULL, 'Popis', repeat('8', 51), 'too long a mark')
  ) AS x (t, k, y, s, l, m, what);
SELECT is(pg_temp.rows(), '0 0', 'no refusal left a rule or a trace');

-- 5. Each shape is kept as written; one type says nothing about another (5.1, 5.1b, 5.4, 6.1).
SELECT is(pg_temp.put('iva', u, t, k, y, s, l, m), '', concat_ws(' ', u, t, k, y, s))
  FROM (VALUES
    ('alfa-test', 'seminar_paper', 'years', 1, 'closed', 'Popis Čelik (test)', '6.2.10'),
    ('alfa-test', 'master_thesis', 'years', 100, 'created', 'Popis Čelik (test)', NULL),
    ('beta-test', 'seminar_paper', 'years', 5, 'not_stated', 'Popis Dunav (test)', NULL),
    ('beta-test', 'essay', 'until_graduation', NULL, NULL, 'Popis Dunav (test)', NULL),
    ('beta-test', 'short_paper', 'until_academic_year_end', NULL, NULL, 'Popis Dunav (test)', NULL),
    (NULL, 'doctoral_thesis', 'permanent', NULL, NULL, 'Popis sveučilišta (test)', NULL)
  ) AS x (u, t, k, y, s, l, m);
SELECT is(pg_temp.rules('iva'),
  'alfa-test seminar_paper years 1 closed Popis Čelik (test) 6.2.10 Iva Primjer t, '
  || 'alfa-test master_thesis years 100 created Popis Čelik (test) Iva Primjer t, '
  || 'beta-test short_paper until_academic_year_end Popis Dunav (test) Iva Primjer t, '
  || 'beta-test essay until_graduation Popis Dunav (test) Iva Primjer t, '
  || 'beta-test seminar_paper years 5 not_stated Popis Dunav (test) Iva Primjer t, '
  || '- doctoral_thesis permanent Popis sveučilišta (test) Iva Primjer t',
  'the six rules in the order of the units and types, and no other');
SELECT is(pg_temp.rules('lea'), 'none', 'another institution sees none of them');
SELECT is(pg_temp.rows(), '6 6', 'one trace for each');

-- 6. A change and a mistake taken out (5.6, 5.7, 8.1).
SELECT is(pg_temp.put('iva', 'alfa-test', 'seminar_paper', 'years', 1, 'closed', 'Popis Čelik (test)', '6.2.10'), '', 'the same again');
SELECT is(pg_temp.clear('iva', 'alfa-test', 'essay'), '', 'nothing to take out');
SELECT is(pg_temp.rows(), '6 6', 'neither is a change');
SELECT is(pg_temp.put('iva', 'alfa-test', 'seminar_paper', 'years', 5, 'created', 'Popis Čelik 2 (test)'), '', 'changed');
SELECT is(pg_temp.clear('iva', 'alfa-test', 'seminar_paper'), '', 'taken out');
SELECT is(pg_temp.rows(), '5 8', 'the rule is gone and the trail stays');
SELECT results_eq(
  $$ SELECT concat_ws(' ', from_rule ->> 'years', from_rule ->> 'starts', from_rule ->> 'list_name', from_rule ->> 'list_mark'),
            concat_ws(' ', to_rule ->> 'years', to_rule ->> 'starts', to_rule ->> 'list_name', to_rule ->> 'list_mark'),
            actor_id = pg_temp.id('iva')
       FROM audit.retention_rule_event WHERE unit_id = 'alfa-test' AND work_type = 'seminar_paper' ORDER BY occurred_at $$,
  $$ VALUES ('', '1 closed Popis Čelik (test) 6.2.10', true),
            ('1 closed Popis Čelik (test) 6.2.10', '5 created Popis Čelik 2 (test)', true),
            ('5 created Popis Čelik 2 (test)', '', true) $$,
  'the trail has the rule before and after each change, and who made it');
SELECT throws_ok(q, NULL, NULL, 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE audit.retention_rule_event SET work_type = ''essay''', 'DELETE FROM audit.retention_rule_event',
                    'TRUNCATE audit.retention_rule_event']) q;

-- 7. The role is asked again at the write (4.4).
SELECT lives_ok($$ SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko/2026') $$,
  'the operator appoints a second administrator');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.put('iva', 'alfa-test', 'essay', 'permanent', NULL, NULL), 'ZD403: forbidden', 'without the role no write');
SELECT is(pg_temp.put('marko', 'alfa-test', 'essay', 'permanent', NULL, NULL), '', 'the other administrator writes');

-- 8. A rule deletes nothing (7.2).
SELECT is(app.work_retention_days(), NULL, 'the deletion of works has no period');

SELECT * FROM finish();
ROLLBACK;
