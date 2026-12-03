-- SRV-ED-ROK-FAKULTETA: the exam terms a faculty publishes on its own pages,
-- entered by a confirmed administrator of the institution, and the nearest one
-- that has not passed for a student of it (20261221570000_rok_fakulteta.sql).
-- Every term, name and link below is invented. Personas of institution.inc:
-- Iva administrator of fak-a, Vesna teacher of K1, Ana and Dora students in
-- K1, Boris in no course, Nina with an unconfirmed teacher role; Lea
-- administrator and Tomo student in K3 of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.add(p_actor text, p_name text, p_day text, p_url text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.add_faculty_exam_term(%L, %L::date, %L)::text',
                                     p_name, p_day, p_url))
$$;
CREATE FUNCTION pg_temp.nearest(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT coalesce(string_agg(name || '|' || starts_on || '|' || source_url, ','), 'none')
                                 FROM institution.student_nearest_faculty_exam_term()$q$)
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT coalesce(string_agg(name || '|' || starts_on, ',' ORDER BY starts_on, name), 'none')
                                 FROM institution.faculty_exam_terms()$q$)
$$;
CREATE TEMP TABLE day_of AS
SELECT (now() AT TIME ZONE 'Europe/Zagreb')::date AS today;
INSERT INTO ref SELECT 'yesterday', (today - 1)::text FROM day_of;
INSERT INTO ref SELECT 'today', today::text FROM day_of;
INSERT INTO ref SELECT 'in10', (today + 10)::text FROM day_of;
INSERT INTO ref SELECT 'in40', (today + 40)::text FROM day_of;

-- 1. The table: RLS forced, no privilege of the web process, only the owner policy.
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'institution.faculty_exam_term'::regclass), 'RLS is on and forced');
SELECT ok(NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term', 'SELECT')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term', 'INSERT')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term', 'UPDATE')
          AND NOT has_table_privilege('ductus_app', 'institution.faculty_exam_term', 'DELETE'),
          'ductus_app has no privilege on the table');
SELECT is(pg_temp.ask('iva', 'SELECT count(*) FROM institution.faculty_exam_term'),
          '42501: permission denied for table faculty_exam_term', 'even the administrator reads the table only through the functions');
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('add_faculty_exam_term', 'faculty_exam_terms', 'withdraw_faculty_exam_term',
                       'student_nearest_faculty_exam_term', 'require_exam_term_admin')),
  'add_faculty_exam_term definer app | faculty_exam_terms definer app | require_exam_term_admin definer | student_nearest_faculty_exam_term definer app | withdraw_faculty_exam_term definer app',
  'four definers for the web process, the admin check for none, nothing for PUBLIC'
);

-- 2. Without a live session every function is ZD401 or nothing.
SELECT is(pg_temp.add(v.actor, 'Zimski ispitni rok', '2027-02-01', 'https://fak-a.example/rokovi'),
          'ZD401: not authenticated', v.actor || ': no term without a live session')
  FROM (VALUES ('anon'), ('expired'), ('unknown')) AS v (actor);
SELECT is(pg_temp.listed('anon'), 'ZD401: not authenticated', 'no list without a session');
SELECT is(pg_temp.nearest('anon'), 'none', 'no nearest term without a session');

-- 3. Only a confirmed administrator adds, lists and withdraws.
SELECT is(pg_temp.add(v.actor, 'Zimski ispitni rok', '2027-02-01', 'https://fak-a.example/rokovi'),
          'ZD403: forbidden', v.actor || ' adds no term')
  FROM (VALUES ('vesna'), ('ana'), ('boris'), ('nina')) AS v (actor);
SELECT is(pg_temp.listed(v.actor), 'ZD403: forbidden', v.actor || ' lists no term')
  FROM (VALUES ('vesna'), ('ana'), ('nina')) AS v (actor);

INSERT INTO ref SELECT 'summer', pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Ljetni ispitni rok', {in40}::date, 'https://fak-a.example/studij/ispitni-rokovi')::text$$);
SELECT is(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Ljetni ispitni rok', {in40}::date, 'https://fak-a.example/studij/ispitni-rokovi')::text$$),
          (SELECT val FROM ref WHERE name = 'summer'), 'the same term again answers the same id (a retry writes nothing)');
SELECT is(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Ljetni ispitni rok', {in40}::date, 'https://fak-a.example/drugo')::text$$),
          'ZD409: conflict', 'the same day and name with another source is a conflict');
SELECT ok(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Jesenski ispitni rok', {in10}::date, 'https://fak-a.example/studij/ispitni-rokovi')::text$$) ~ '^[0-9a-f-]{36}$',
          'Iva adds a term ten days ahead');
SELECT ok(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Prošli rok', {yesterday}::date, 'https://fak-a.example/arhiva')::text$$) ~ '^[0-9a-f-]{36}$',
          'Iva adds a term that has passed');
SELECT ok(pg_temp.ask('lea', $$SELECT institution.add_faculty_exam_term('Rok fakulteta B', {today}::date, 'https://fak-b.example/rokovi#danas')::text$$) ~ '^[0-9a-f-]{36}$',
          'Lea adds a term of fak-b today');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM institution.faculty_exam_terms()'), '3',
          'Iva lists the three standing terms of fak-a only, once each');
SELECT is(pg_temp.ask('iva', $$SELECT string_agg(name, ',' ORDER BY starts_on) FROM institution.faculty_exam_terms()$$),
          'Prošli rok,Jesenski ispitni rok,Ljetni ispitni rok', 'by day');
SELECT is(pg_temp.listed('lea'), 'Rok fakulteta B|' || (SELECT today FROM day_of), 'Lea lists only fak-b');

-- 4. Invalid input is ZD422 and writes nothing.
SELECT is(pg_temp.add('iva', v.name, v.day, v.url), 'ZD422: invalid input', v.what)
  FROM (VALUES
    ('', '2027-02-01', 'https://fak-a.example/x', 'an empty name'),
    (' Rok', '2027-02-01', 'https://fak-a.example/x', 'a name starting with a space'),
    ('Rok' || chr(160), '2027-02-01', 'https://fak-a.example/x', 'a name ending with a no-break space'),
    ('Rok' || chr(8238) || 'x', '2027-02-01', 'https://fak-a.example/x', 'a bidi control in the name'),
    ('Rok' || chr(10) || 'x', '2027-02-01', 'https://fak-a.example/x', 'a line break in the name'),
    (repeat('r', 121), '2027-02-01', 'https://fak-a.example/x', 'a name of 121 characters'),
    ('Rok', '1999-12-31', 'https://fak-a.example/x', 'a day before 2000'),
    ('Rok', '2100-01-01', 'https://fak-a.example/x', 'a day after 2099'),
    ('Rok', '2027-02-01', 'http://fak-a.example/x', 'a link that is not https'),
    ('Rok', '2027-02-01', 'https://user:secret@fak-a.example/x', 'a link with a user and password'),
    ('Rok', '2027-02-01', 'https://fak-a.example/a b', 'a link with a space'),
    ('Rok', '2027-02-01', 'https://fakultet.example/čšž', 'a link that is not ASCII'),
    ('Rok', '2027-02-01', 'javascript:alert(1)', 'a script link'),
    ('Rok', '2027-02-01', 'https://fak-a.example/' || repeat('a', 2030), 'a link over 2048 characters')
  ) AS v (name, day, url, what);
SELECT is(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term(NULL, '2027-02-01', 'https://fak-a.example/x')::text$$),
          'ZD422: invalid input', 'a null name');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM institution.faculty_exam_terms()'), '3', 'nothing invalid was written');
SELECT ok(pg_temp.add('iva', repeat('r', 120), '2027-02-01', 'https://fak-a.example:8443/' || repeat('a', 2021)) ~ '^[0-9a-f-]{36}$',
          'a name of 120 characters and a link of 2048 with a port are accepted');

-- 5. The student reads the nearest term that has not passed, with its source.
SELECT is(pg_temp.nearest('ana'),
          'Jesenski ispitni rok|' || (SELECT today + 10 FROM day_of) || '|https://fak-a.example/studij/ispitni-rokovi',
          'Ana reads the nearest term of fak-a that has not passed, with its source');
SELECT is(pg_temp.nearest('tomo'), 'Rok fakulteta B|' || (SELECT today FROM day_of) || '|https://fak-b.example/rokovi#danas',
          'Tomo of fak-b reads a term of today, and nothing of fak-a');
SELECT is(pg_temp.nearest(v.actor), 'none', v.actor || ' reads no nearest term')
  FROM (VALUES ('boris'), ('vesna'), ('iva'), ('nina'), ('lea')) AS v (actor);
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.faculty_exam_term'),
          '42501: permission denied for table faculty_exam_term', 'Ana reads nothing from the table directly');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.nearest('dora'), 'none', 'Dora, whose membership is closed, reads nothing');

-- 6. Withdrawal: only the own institution's standing term, once.
INSERT INTO ref SELECT 'autumn', pg_temp.ask('iva', $$SELECT id::text FROM institution.faculty_exam_terms() WHERE name = 'Jesenski ispitni rok'$$);
SELECT is(pg_temp.ask(v.actor, 'SELECT institution.withdraw_faculty_exam_term({autumn})::text'), v.expected, v.what)
  FROM (VALUES
    ('anon', 'ZD401: not authenticated', 'no withdrawal without a session'),
    ('ana', 'ZD403: forbidden', 'a student withdraws nothing'),
    ('vesna', 'ZD403: forbidden', 'a teacher withdraws nothing'),
    ('lea', 'ZD404: not found', 'another institution''s administrator finds no such term')
  ) AS v (actor, expected, what);
SELECT is(pg_temp.ask('iva', $$SELECT institution.withdraw_faculty_exam_term('00000000-0000-4000-8000-000000315999')::text$$),
          'ZD404: not found', 'an unknown term is not found');
SELECT is(pg_temp.ask('iva', 'SELECT institution.withdraw_faculty_exam_term({autumn})::text'), '', 'Iva withdraws the autumn term');
SELECT is(pg_temp.ask('iva', 'SELECT institution.withdraw_faculty_exam_term({autumn})::text'), 'ZD404: not found',
          'a term already withdrawn is not found');
SELECT is(pg_temp.nearest('ana'),
          'Ljetni ispitni rok|' || (SELECT today + 40 FROM day_of) || '|https://fak-a.example/studij/ispitni-rokovi',
          'after the withdrawal Ana reads the next term');
SELECT is((SELECT (withdrawn_by = pg_temp.id('iva') AND withdrawn_at IS NOT NULL)::text FROM institution.faculty_exam_term
            WHERE id = (SELECT val FROM ref WHERE name = 'autumn')::uuid), 'true',
          'the row keeps who withdrew it and when');
SELECT ok(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term('Jesenski ispitni rok', {in10}::date, 'https://fak-a.example/novo')::text$$) ~ '^[0-9a-f-]{36}$',
          'a withdrawn term may be entered again, with another source');

-- 7. A term never changes and is never deleted, not even by the owner.
SELECT throws_ok($$UPDATE institution.faculty_exam_term SET name = 'Drugo' WHERE name = 'Ljetni ispitni rok'$$,
                 'ZD403', 'exam term is immutable', 'a name never changes');
SELECT throws_ok($$UPDATE institution.faculty_exam_term SET withdrawn_at = NULL, withdrawn_by = NULL WHERE withdrawn_at IS NOT NULL$$,
                 'ZD403', 'exam term is immutable', 'a withdrawal is never undone');
SELECT throws_ok($$DELETE FROM institution.faculty_exam_term$$, 'ZD403', 'exam term is immutable', 'a term is never deleted');
SELECT throws_ok($$TRUNCATE institution.faculty_exam_term$$, 'ZD403', 'exam term is immutable', 'the table is never truncated');

-- 8. An administrator whose role is revoked adds nothing.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.add('iva', 'Rok', '2027-03-01', 'https://fak-a.example/x'), 'ZD403: forbidden', 'a revoked administrator adds nothing');
SELECT is(pg_temp.listed('iva'), 'ZD403: forbidden', 'and lists nothing');

SELECT * FROM finish();
ROLLBACK;
