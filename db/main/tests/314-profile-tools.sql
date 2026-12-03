-- SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): the extra
-- tools of an assignment's profile (formula, code, chem). The teacher of the assignment reads and sets
-- them, the student of the assignment reads them; access comes from the relation (C-23). Personas of
-- institution.inc: Vesna teacher of K1 (Z1), Marko teacher of K2 (Z2), Ana and Dora students in K1,
-- Boris in no course, Iva administrator of fak-a, Nina with an unconfirmed teacher role; Petra teacher
-- of K3 (Z3) and Tomo student in K3, both of fak-b. Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.set_tools(p_actor text, p_tools text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT tools::text || '' '' || (changed_at IS NOT NULL)::text
    FROM institution.set_profile_tools({z1}, %s)', p_tools))
$$;
CREATE FUNCTION pg_temp.setting(p_actor text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT tools::text || '' '' || (changed_at IS NOT NULL)::text
    FROM institution.profile_tools_setting({%s})', p_assignment))
$$;
CREATE FUNCTION pg_temp.student(p_actor text, p_assignment text DEFAULT 'z1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT tools::text FROM institution.student_profile_tools({%s})', p_assignment))
$$;
CREATE FUNCTION pg_temp.events() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(e.tools::text || ' ' || (e.actor_id = pg_temp.id('vesna'))::text, ', '
                    ORDER BY e.occurred_at, e.id), '')
    FROM audit.profile_tools_event e WHERE e.assignment_id = pg_temp.id('z1')
$$;

-- 1. The catalogue: three definers for the web process, the helpers for nobody.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('is_profile_tools', 'profile_tools_of', 'profile_tools_relation',
                       'profile_tools_setting', 'set_profile_tools', 'student_profile_tools')),
  'is_profile_tools | profile_tools_of | profile_tools_relation | profile_tools_setting definer app'
    || ' | set_profile_tools definer app | student_profile_tools definer app',
  'the teacher and student functions are definers for ductus_app; the helpers are executable by nobody');
SELECT ok(NOT has_column_privilege('ductus_app', 'institution.assignment', 'profile_tools', 'UPDATE'),
  'the web process cannot write the tools of an assignment directly');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'audit.profile_tools_event has forced RLS, the identity owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'audit.profile_tools_event'::regclass;

-- 2. The rule of the column.
SELECT is(institution.is_profile_tools(t.v), t.ok, format('is_profile_tools(%s) is %s', t.v, t.ok))
FROM (VALUES ('{}'::text[], true), ('{formula}', true), ('{formula,code,chem}', true), ('{code,chem}', true),
             ('{chem,formula}', false), ('{code,code}', false), ('{latex}', false), ('{Formula}', false),
             ('{formula,NULL}', false), (NULL, false), ('{{formula}}', false)) AS t (v, ok);
SELECT throws_ok($$ UPDATE institution.assignment SET profile_tools = '{chem,formula}' WHERE id = pg_temp.id('z1') $$,
  '23514', NULL, 'the column refuses tools out of order');

-- 3. By default none, never changed; both readers see it.
SELECT is(pg_temp.setting('vesna'), '{} false', 'Vesna reads no tools on Z1 by default');
SELECT is(pg_temp.student('ana'), '{}', 'Ana reads no tools on Z1 by default');

-- 4. Who may read and set; one answer for every refusal.
SELECT is(substr(pg_temp.setting(c.actor), 1, 5), c.result, format('%s reads the teacher setting of Z1: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'), ('boris', 'ZD403'),
             ('nina', 'ZD403'), ('petra', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('anon', 'ZD401'),
             ('expired', 'ZD401'), ('unknown', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.set_tools(c.actor, $$'{chem}'$$), 1, 5), c.result, format('%s sets the tools of Z1: %s', c.actor, c.result))
FROM (VALUES ('marko', 'ZD403'), ('iva', 'ZD403'), ('ana', 'ZD403'), ('dora', 'ZD403'), ('boris', 'ZD403'),
             ('nina', 'ZD403'), ('petra', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('anon', 'ZD401')) AS c (actor, result);
SELECT is(substr(pg_temp.student(c.actor), 1, 5), c.result, format('%s reads the student tools of Z1: %s', c.actor, c.result))
FROM (VALUES ('vesna', 'ZD403'), ('marko', 'ZD403'), ('iva', 'ZD403'), ('boris', 'ZD403'), ('nina', 'ZD403'),
             ('petra', 'ZD403'), ('tomo', 'ZD403'), ('lea', 'ZD403'), ('anon', 'ZD401'), ('dora', '{}')) AS c (actor, result);
SELECT is(pg_temp.events(), '', 'no refused call wrote an audit row');
SELECT is(pg_temp.setting('vesna'), '{} false', 'no refused call changed the tools');
-- Another institution's assignment, an unknown and a null one read like a foreign one.
SELECT is(substr(pg_temp.setting('vesna', 'z3'), 1, 5), 'ZD403', 'Vesna gets ZD403 for Z3 of fak-b');
SELECT is(substr(pg_temp.setting('vesna', 'nobody'), 1, 5), 'ZD403', 'Vesna gets ZD403 for an unknown assignment');
SELECT is(substr(pg_temp.student('ana', 'z3'), 1, 5), 'ZD403', 'Ana gets ZD403 for Z3 of fak-b');
SELECT is(substr(pg_temp.student('ana', 'z2'), 1, 5), 'ZD403', 'Ana gets ZD403 for Z2 of another course');
SELECT is(substr(pg_temp.student('ana', 'nobody'), 1, 5), 'ZD403', 'Ana gets ZD403 for an unknown assignment');
SELECT is(substr(pg_temp.ask('vesna', 'SELECT tools::text FROM institution.profile_tools_setting(NULL)'), 1, 5), 'ZD403',
  'a null assignment is refused like a foreign one');
SELECT is(substr(pg_temp.setting('tomo', 'z3'), 1, 5), 'ZD403', 'Tomo, a student, does not read the teacher setting of Z3');
SELECT is(pg_temp.setting('petra', 'z3'), '{} false', 'Petra reads the setting of her own Z3');

-- 5. Invalid input is refused before anything is written.
SELECT is(substr(pg_temp.set_tools('vesna', c.tools), 1, 5), 'ZD422', format('Vesna sets %s: ZD422', c.tools))
FROM (VALUES ($$NULL$$), ($$'{latex}'$$), ($$'{code,code}'$$), ($$'{formula,NULL}'$$), ($$'{Code}'$$),
             ($$'{{formula}}'$$), ($$'{formula,code,chem,formula}'$$)) AS c (tools);
SELECT is(pg_temp.events(), '', 'invalid input wrote no audit row');

-- 6. A change: kept in canonical order, audited with its author; the same tools again write nothing.
SELECT is(pg_temp.set_tools('vesna', $$'{chem,formula}'$$), '{formula,chem} true', 'Vesna sets chem and formula; kept in order');
SELECT is(pg_temp.events(), '{formula,chem} true', 'one audit row with Vesna as the author');
SELECT is(pg_temp.set_tools('vesna', $$'{formula,chem}'$$), '{formula,chem} true', 'the same tools again change nothing');
SELECT is(pg_temp.events(), '{formula,chem} true', 'the same tools again write no audit row');
SELECT is(pg_temp.student('ana'), '{formula,chem}', 'Ana reads the tools Vesna set');
SELECT is(pg_temp.student('dora'), '{formula,chem}', 'Dora reads the same tools');
SELECT is(pg_temp.setting('marko', 'z2'), '{} false', 'Z2 of Marko is unchanged');
SELECT is(pg_temp.set_tools('vesna', $$'{}'$$), '{} true', 'Vesna removes every tool');
SELECT is(pg_temp.events(), '{formula,chem} true, {} true', 'the removal is audited too');
SELECT is(pg_temp.student('ana'), '{}', 'Ana reads no tools again');

-- 7. The trail is append-only, even for its owner.
SELECT throws_ok($$ UPDATE audit.profile_tools_event SET tools = '{code}' $$, NULL, NULL, 'the trail refuses an update');
SELECT throws_ok($$ DELETE FROM audit.profile_tools_event $$, NULL, NULL, 'the trail refuses a delete');

-- 8. A student who left the course reads nothing.
UPDATE institution.course_member SET member_to = statement_timestamp()
 WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1');
SELECT is(substr(pg_temp.student('dora'), 1, 5), 'ZD403', 'Dora, no longer in K1, gets ZD403');

SELECT * FROM finish();
ROLLBACK;
