-- SRV-ED-ROK-FAKULTETA: the exam terms a faculty publishes on its own pages,
-- entered by a confirmed administrator of the institution, and the nearest one
-- that has not passed for a student of it (20261221570000_rok_fakulteta.sql),
-- and v2 (SRV-ROK-V2, 20261221590000_rok_fakulteta_v2.sql): periods with an
-- end and a kind, written windows under a period, and the student's view on a
-- day in Zagreb. Every link below is invented; the v2 days and names follow
-- the public 2026/2027 calendars of two faculties (Ductus#2063 c.7396684518),
-- fak-a as the one with preterms, fak-b as the one with written windows.
-- No person, work or identity is real. Personas of institution.inc:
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
-- After every other term of fak-a, whatever the day of the run, so section 6 still reads the summer term next.
SELECT ok(pg_temp.add('iva', repeat('r', 120), (SELECT (today + 200)::text FROM day_of), 'https://fak-a.example:8443/' || repeat('a', 2021)) ~ '^[0-9a-f-]{36}$',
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

-- v2.1 The new functions: definers for the web process, the rest for nobody.
SELECT is(
  (SELECT string_agg(p.proname || CASE WHEN p.prosecdef THEN ' definer' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_app', p.oid, 'EXECUTE') THEN ' app' ELSE '' END
          || CASE WHEN has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE') THEN ' stranger' ELSE '' END,
          ' | ' ORDER BY p.proname)
   FROM pg_proc p
   WHERE p.pronamespace = 'institution'::regnamespace
     AND p.proname IN ('add_faculty_exam_term_v2', 'faculty_exam_terms_v2', 'student_faculty_exam_terms_v2',
                       'exam_terms_on', 'zagreb_day', 'guard_exam_term_parent', 'is_exam_term_note')),
  'add_faculty_exam_term_v2 definer app | exam_terms_on | faculty_exam_terms_v2 definer app | guard_exam_term_parent | is_exam_term_note | student_faculty_exam_terms_v2 definer app | zagreb_day',
  'v2: three definers for the web process; the view, the day, the guard and the note check for nobody'
);
SELECT ok((SELECT p.proconfig = ARRAY['search_path=""'] FROM pg_proc p
            WHERE p.oid = 'institution.add_faculty_exam_term_v2(text,date,date,text,text,uuid,text,text)'::regprocedure)
          AND (SELECT p.proconfig = ARRAY['search_path=""'] FROM pg_proc p
                WHERE p.oid = 'institution.student_faculty_exam_terms_v2()'::regprocedure)
          AND (SELECT p.proconfig = ARRAY['search_path=""'] FROM pg_proc p
                WHERE p.oid = 'institution.faculty_exam_terms_v2()'::regprocedure),
          'v2: every definer runs with an empty search_path');

-- A clean slate: the terms above sit on days relative to today; every v2 case
-- below is on a fixed day. Only the withdrawal columns change (the guard allows it).
UPDATE institution.faculty_exam_term SET withdrawn_by = added_by, withdrawn_at = now() WHERE withdrawn_at IS NULL;

CREATE FUNCTION pg_temp.add2(p_actor text, p_name text, p_from text, p_to text, p_kind text,
                             p_granularity text, p_parent text, p_note text, p_url text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.add_faculty_exam_term_v2(%L, %L::date, %L::date, %L, %L, %s, %L, %L)::text',
    p_name, p_from, p_to, p_kind, p_granularity,
    CASE WHEN p_parent IS NULL THEN 'NULL' ELSE quote_literal(p_parent) || '::uuid' END, p_note, p_url))
$$;
-- The whole view of an institution on a day, in its order: "state name from..to",
-- a subterm after its period with "> ".
-- The view is the session's institution (033: never an institution as input),
-- so it is read as the owner role with the session of that institution's
-- administrator: Iva for fak-a, Lea for fak-b.
CREATE FUNCTION pg_temp.of(p_faculty text) RETURNS text
LANGUAGE sql AS $$ SELECT CASE p_faculty WHEN 'fak_a' THEN 'iva' WHEN 'fak_b' THEN 'lea' END $$;
CREATE FUNCTION pg_temp.view(p_faculty text, p_day text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', pg_temp.of(p_faculty), format($q$
    SELECT coalesce(string_agg(CASE WHEN v.parent_id IS NULL THEN '' ELSE '> ' END || v.state || ' ' || v.name
                               || ' ' || to_char(v.starts_on, 'MM-DD') || '..' || coalesce(to_char(v.ends_on, 'MM-DD'), '?'),
                               ' | ' ORDER BY v.o), 'none')
      FROM institution.exam_terms_on(%L::date) WITH ORDINALITY AS v (term_id, parent_id, name, starts_on, ends_on, kind, granularity, source_url, scope_note, state, rank_no, o)$q$, p_day))
$$;
-- The first period only: "state name from".
CREATE FUNCTION pg_temp.first(p_faculty text, p_day text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', pg_temp.of(p_faculty), format($q$
    SELECT coalesce((SELECT v.state || ' ' || v.name || ' ' || to_char(v.starts_on, 'MM-DD')
                       FROM institution.exam_terms_on(%L::date) v
                      WHERE v.parent_id IS NULL AND v.rank_no = 1), 'none')$q$, p_day))
$$;
-- Any aggregate over the view of a faculty on a day ({day} in p_sql).
CREATE FUNCTION pg_temp.over(p_faculty text, p_day text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', pg_temp.of(p_faculty),
                        replace(p_sql, '{day}', format('institution.exam_terms_on(%L::date)', p_day)))
$$;

-- v2.2 fak-a enters its periods (the preterm calendar).
INSERT INTO ref SELECT 'a_winter_pre', pg_temp.add2('iva', 'Zimski ispitni predrok', '2027-01-18', '2027-01-22', 'preterm', 'period', NULL, 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/ispiti');
SELECT ok((SELECT val FROM ref WHERE name = 'a_winter_pre') ~ '^[0-9a-f-]{36}$', 'v2: Iva enters a preterm with an end and a note');
SELECT ok(pg_temp.add2('iva', v.name, v.f, v.t, v.k, 'period', NULL, v.note, 'https://fak-a.example/ispiti') ~ '^[0-9a-f-]{36}$',
          'v2: Iva enters ' || v.name)
  FROM (VALUES
    ('Zimski ispitni rok', '2027-01-25', '2027-02-19', 'regular', 'Svi studiji.'),
    ('Ljetni ispitni predrok', '2027-05-31', '2027-06-04', 'preterm', 'Kolegiji ljetnog semestra; svi studiji.'),
    ('Ljetni ispitni rok', '2027-06-07', '2027-07-09', 'regular', NULL),
    ('Jesenski ispitni rok', '2027-08-23', '2027-09-10', 'regular', 'Svi studiji.')
  ) AS v (name, f, t, k, note);

-- v2.3 fak-b enters its periods and the written windows under them.
SELECT ok(pg_temp.add2('lea', v.name, v.f, v.t, 'extraordinary', 'period', NULL, NULL, 'https://fak-b.example/kalendar') ~ '^[0-9a-f-]{36}$',
          'v2: Lea enters a one-day extraordinary term on ' || v.f)
  FROM (VALUES ('Izvanredni ispitni rok', '2026-11-07', '2026-11-07'),
               ('Izvanredni ispitni rok', '2027-04-17', '2027-04-17')) AS v (name, f, t);
INSERT INTO ref SELECT 'b_winter', pg_temp.add2('lea', 'Zimski ispitni rok', '2027-02-01', '2027-02-26', 'regular', 'period', NULL, 'Dva termina; cijelo razdoblje iz akademskog kalendara.', 'https://fak-b.example/kalendar');
INSERT INTO ref SELECT 'b_summer', pg_temp.add2('lea', 'Ljetni ispitni rok', '2027-06-23', '2027-07-16', 'regular', 'period', NULL, NULL, 'https://fak-b.example/kalendar');
INSERT INTO ref SELECT 'b_autumn', pg_temp.add2('lea', 'Jesenski ispitni rok', '2027-08-23', '2027-09-10', 'regular', 'period', NULL, NULL, 'https://fak-b.example/kalendar');
INSERT INTO ref SELECT 'b_w1', pg_temp.add2('lea', 'Pisani dio, 1. termin', '2027-02-01', '2027-02-05', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'b_winter'), 'Razdoblje pisanog dijela, ne datum pojedinog kolegija.', 'https://fak-b.example/rokovi');
INSERT INTO ref SELECT 'b_w2', pg_temp.add2('lea', 'Pisani dio, 2. termin', '2027-02-15', '2027-02-19', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'b_winter'), 'Razdoblje pisanog dijela, ne datum pojedinog kolegija.', 'https://fak-b.example/rokovi');
SELECT ok(pg_temp.add2('lea', v.name, v.f, v.t, 'regular', 'written_window', (SELECT val FROM ref WHERE name = v.parent), NULL, 'https://fak-b.example/rokovi') ~ '^[0-9a-f-]{36}$',
          'v2: Lea enters the written window ' || v.name || ' ' || v.f)
  FROM (VALUES ('Pisani dio, 1. termin', '2027-06-23', '2027-06-29', 'b_summer'),
               ('Pisani dio, 2. termin', '2027-07-06', '2027-07-10', 'b_summer'),
               ('Pisani dio, 1. termin', '2027-08-23', '2027-08-27', 'b_autumn'),
               ('Pisani dio, 2. termin', '2027-09-02', '2027-09-08', 'b_autumn')) AS v (name, f, t, parent);
SELECT ok((SELECT val FROM ref WHERE name = 'b_w1') ~ '^[0-9a-f-]{36}$' AND (SELECT val FROM ref WHERE name = 'b_w2') ~ '^[0-9a-f-]{36}$',
          'v2: a written window may start on the day its period starts');

-- v2.4 The acceptance table: the first period on day D (fak-a).
SELECT is(pg_temp.first('fak_a', v.d), v.expected, 'v2 fak-a ' || v.d || ': ' || v.expected)
  FROM (VALUES
    ('2027-01-17', 'upcoming Zimski ispitni predrok 01-18'),
    ('2027-01-18', 'current Zimski ispitni predrok 01-18'),
    ('2027-01-19', 'current Zimski ispitni predrok 01-18'),
    ('2027-01-22', 'current Zimski ispitni predrok 01-18'),
    ('2027-01-23', 'upcoming Zimski ispitni rok 01-25'),
    ('2027-02-19', 'current Zimski ispitni rok 01-25'),
    ('2027-02-20', 'upcoming Ljetni ispitni predrok 05-31'),
    ('2027-05-31', 'current Ljetni ispitni predrok 05-31'),
    ('2027-06-01', 'current Ljetni ispitni predrok 05-31'),
    ('2027-06-04', 'current Ljetni ispitni predrok 05-31'),
    ('2027-06-05', 'upcoming Ljetni ispitni rok 06-07'),
    ('2027-09-10', 'current Jesenski ispitni rok 08-23'),
    ('2027-09-11', 'none')
  ) AS v (d, expected);

-- v2.5 fak-b: the whole winter period is current, the written windows never compete.
SELECT is(pg_temp.first('fak_b', v.d), v.expected, 'v2 fak-b ' || v.d || ': ' || v.expected)
  FROM (VALUES
    ('2027-02-01', 'current Zimski ispitni rok 02-01'), ('2027-02-05', 'current Zimski ispitni rok 02-01'),
    ('2027-02-06', 'current Zimski ispitni rok 02-01'), ('2027-02-10', 'current Zimski ispitni rok 02-01'),
    ('2027-02-15', 'current Zimski ispitni rok 02-01'), ('2027-02-19', 'current Zimski ispitni rok 02-01'),
    ('2027-02-20', 'current Zimski ispitni rok 02-01'), ('2027-02-26', 'current Zimski ispitni rok 02-01'),
    ('2027-02-27', 'upcoming Izvanredni ispitni rok 04-17'),
    ('2027-04-17', 'current Izvanredni ispitni rok 04-17'),
    ('2027-04-18', 'upcoming Ljetni ispitni rok 06-23'),
    ('2027-09-10', 'current Jesenski ispitni rok 08-23'),
    ('2027-09-11', 'none')
  ) AS v (d, expected);
SELECT is(pg_temp.view('fak_b', v.d), v.expected, 'v2 fak-b view on ' || v.d)
  FROM (VALUES
    ('2027-02-01', 'current Zimski ispitni rok 02-01..02-26 | > current Pisani dio, 1. termin 02-01..02-05 | > upcoming Pisani dio, 2. termin 02-15..02-19'),
    ('2027-02-06', 'current Zimski ispitni rok 02-01..02-26 | > upcoming Pisani dio, 2. termin 02-15..02-19'),
    ('2027-02-10', 'current Zimski ispitni rok 02-01..02-26 | > upcoming Pisani dio, 2. termin 02-15..02-19'),
    ('2027-02-15', 'current Zimski ispitni rok 02-01..02-26 | > current Pisani dio, 2. termin 02-15..02-19'),
    ('2027-02-20', 'current Zimski ispitni rok 02-01..02-26'),
    ('2027-01-10', 'upcoming Zimski ispitni rok 02-01..02-26 | > upcoming Pisani dio, 1. termin 02-01..02-05 | > upcoming Pisani dio, 2. termin 02-15..02-19'),
    ('2027-09-11', 'none')
  ) AS v (d, expected);
SELECT is(pg_temp.over('fak_a', '2027-01-19', 'SELECT count(*)::text FROM {day}'), '1',
          'v2: an upcoming period after the current one is not listed');
SELECT is(pg_temp.over('fak_a', '2027-01-19', $$SELECT string_agg(v.kind || '/' || v.granularity || '/' || coalesce(v.scope_note, '-'), ' | ') FROM {day} v$$),
          'preterm/period/Kolegiji zimskog semestra; svi studiji.', 'v2: the view carries the kind, the granularity and the note');

-- v2.6 The day in Zagreb: midnight in winter (CET) and summer (CEST), and both clock changes.
SELECT is(institution.zagreb_day(v.at::timestamptz)::text, v.day, 'v2: ' || v.at || ' is ' || v.day || ' in Zagreb')
  FROM (VALUES
    ('2027-01-17 22:59:59+00', '2027-01-17'), ('2027-01-17 23:00:00+00', '2027-01-18'),
    ('2027-05-30 21:59:59+00', '2027-05-30'), ('2027-05-30 22:00:00+00', '2027-05-31'),
    ('2027-03-27 23:00:00+00', '2027-03-28'), ('2027-03-28 21:59:59+00', '2027-03-28'),
    ('2027-03-28 22:00:00+00', '2027-03-29'), ('2027-10-30 22:00:00+00', '2027-10-31'),
    ('2027-10-31 22:59:59+00', '2027-10-31'), ('2027-10-31 23:00:00+00', '2027-11-01')
  ) AS v (at, day);
SELECT is(pg_temp.first('fak_a', institution.zagreb_day('2027-01-17 23:30:00+00')::text), 'current Zimski ispitni predrok 01-18',
          'v2: 00:30 in Zagreb on 18. 1. is already the preterm, though it is still 17. 1. in UTC');

-- v2.7 Overlapping periods: a stable first one, every current one listed.
INSERT INTO ref SELECT 'a_overlap', pg_temp.add2('iva', 'Dodatni ispitni rok', '2027-01-20', '2027-01-21', 'extraordinary', 'period', NULL, NULL, 'https://fak-a.example/ispiti');
SELECT is(pg_temp.view('fak_a', '2027-01-20'),
          'current Zimski ispitni predrok 01-18..01-22 | current Dodatni ispitni rok 01-20..01-21',
          'v2: two current periods, the earlier one first, both listed');
SELECT is(pg_temp.view('fak_a', '2027-01-20'), pg_temp.view('fak_a', '2027-01-20'), 'v2: the same answer twice');
SELECT is(pg_temp.ask('iva', 'SELECT institution.withdraw_faculty_exam_term({a_overlap})::text'), '', 'v2: Iva withdraws the overlapping period');

-- v2.8 Invalid v2 input is ZD422 and writes nothing.
CREATE TEMP TABLE before_invalid AS SELECT count(*) AS n FROM institution.faculty_exam_term;
SELECT is(pg_temp.add2('iva', v.name, v.f, v.t, v.k, v.g, CASE WHEN v.parent THEN (SELECT val FROM ref WHERE name = 'a_winter_pre') END, v.note, v.url),
          'ZD422: invalid input', 'v2: ' || v.what)
  FROM (VALUES
    ('Rok', '2027-01-22', '2027-01-18', 'regular', 'period', false, NULL, 'https://fak-a.example/x', 'an end before the start'),
    ('Rok', '2027-01-18', NULL, 'regular', 'period', false, NULL, 'https://fak-a.example/x', 'no end'),
    ('Rok', '2027-01-18', '2100-01-01', 'regular', 'period', false, NULL, 'https://fak-a.example/x', 'an end after 2099'),
    ('Rok', '2027-01-18', '2027-01-19', 'resit', 'period', false, NULL, 'https://fak-a.example/x', 'an unknown kind'),
    ('Rok', '2027-01-18', '2027-01-19', NULL, 'period', false, NULL, 'https://fak-a.example/x', 'no kind'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'day', false, NULL, 'https://fak-a.example/x', 'an unknown granularity'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'written_window', false, NULL, 'https://fak-a.example/x', 'a written window without a period'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'period', true, NULL, 'https://fak-a.example/x', 'a period under a period'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'period', false, ' napomena', 'https://fak-a.example/x', 'a note starting with a space'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'period', false, 'a' || chr(8238), 'https://fak-a.example/x', 'a bidi control in the note'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'period', false, '', 'https://fak-a.example/x', 'an empty note'),
    ('Rok', '2027-01-18', '2027-01-19', 'regular', 'period', false, NULL, 'http://fak-a.example/x', 'a link that is not https'),
    ('', '2027-01-18', '2027-01-19', 'regular', 'period', false, NULL, 'https://fak-a.example/x', 'an empty name'),
    ('Rok', '2027-01-17', '2027-01-19', 'regular', 'written_window', true, NULL, 'https://fak-a.example/x', 'a written window starting before its period'),
    ('Rok', '2027-01-20', '2027-01-23', 'regular', 'written_window', true, NULL, 'https://fak-a.example/x', 'a written window ending after its period')
  ) AS v (name, f, t, k, g, parent, note, url, what);
SELECT is(pg_temp.add2('iva', 'Rok', '2027-01-18', '2027-01-19', 'regular', 'written_window',
                       (SELECT val FROM ref WHERE name = 'a_winter_pre'), repeat('n', 501), 'https://fak-a.example/x'),
          'ZD422: invalid input', 'v2: a note of 501 characters');
SELECT is(pg_temp.add2('lea', 'Pod-pod', '2027-02-02', '2027-02-03', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'b_w1'), NULL, 'https://fak-b.example/x'),
          'ZD422: invalid input', 'v2: a written window never has written windows');
SELECT is(pg_temp.ask('iva', 'SELECT institution.add_faculty_exam_term_v2(''Rok'', ''2027-01-18'', ''2027-01-19'', ''regular'', ''period'', NULL, NULL, NULL)::text'),
          'ZD422: invalid input', 'v2: no source');
SELECT is((SELECT count(*) FROM institution.faculty_exam_term), (SELECT n FROM before_invalid), 'v2: nothing invalid was written');
SELECT ok(pg_temp.add2('iva', 'Rok na prijestupni dan', '2000-02-29', '2000-02-29', 'regular', 'period', NULL, repeat('n', 500), 'https://fak-a.example/x') ~ '^[0-9a-f-]{36}$',
          'v2: 2000-02-29 exists, a one-day term has equal days, a note of 500 characters is accepted');
SELECT is(pg_temp.ask('iva', $$SELECT institution.add_faculty_exam_term_v2('Rok', '2027-02-29', '2027-03-01', 'regular', 'period', NULL, NULL, 'https://fak-a.example/x')::text$$),
          '22008: date/time field value out of range: "2027-02-29"', 'v2: 2027-02-29 is no day (the server refuses it as 422 before)');

-- v2.9 Parents: unknown, another institution's and withdrawn are the same ZD404.
SELECT is(pg_temp.add2('iva', 'Pisani dio', '2027-02-01', '2027-02-05', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'b_winter'), NULL, 'https://fak-a.example/x'),
          'ZD404: not found', 'v2: Iva hangs nothing under a period of fak-b');
SELECT is(pg_temp.add2('iva', 'Pisani dio', '2027-02-01', '2027-02-05', 'regular', 'written_window', '00000000-0000-4000-8000-000000315998', NULL, 'https://fak-a.example/x'),
          'ZD404: not found', 'v2: an unknown parent is not found');
SELECT is(pg_temp.add2('iva', 'Pisani dio', '2027-01-20', '2027-01-21', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'a_overlap'), NULL, 'https://fak-a.example/x'),
          'ZD404: not found', 'v2: a withdrawn parent is not found');
INSERT INTO ref SELECT 'a_legacy', pg_temp.add('iva', 'Stari rok', '2027-03-10', 'https://fak-a.example/stari');
SELECT is(pg_temp.add2('iva', 'Pisani dio', '2027-03-10', '2027-03-10', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'a_legacy'), NULL, 'https://fak-a.example/x'),
          'ZD422: invalid input', 'v2: a v1 term without an end has no written windows');

-- v2.10 Retry and conflict on the day and name.
SELECT is(pg_temp.add2('iva', 'Zimski ispitni predrok', '2027-01-18', '2027-01-22', 'preterm', 'period', NULL, 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/ispiti'),
          (SELECT val FROM ref WHERE name = 'a_winter_pre'), 'v2: the same payload again answers the same id');
SELECT is(pg_temp.add2('lea', 'Pisani dio, 1. termin', '2027-02-01', '2027-02-05', 'regular', 'written_window', (SELECT val FROM ref WHERE name = 'b_winter'), 'Razdoblje pisanog dijela, ne datum pojedinog kolegija.', 'https://fak-b.example/rokovi'),
          (SELECT val FROM ref WHERE name = 'b_w1'), 'v2: the same written window again answers the same id');
SELECT is(pg_temp.add2('iva', 'Zimski ispitni predrok', '2027-01-18', v.t, v.k, 'period', NULL, v.note, v.url), 'ZD409: conflict', 'v2: the same day and name with ' || v.what)
  FROM (VALUES
    ('2027-01-23', 'preterm', 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/ispiti', 'another end'),
    ('2027-01-22', 'regular', 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/ispiti', 'another kind'),
    ('2027-01-22', 'preterm', NULL, 'https://fak-a.example/ispiti', 'no note'),
    ('2027-01-22', 'preterm', 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/drugo', 'another source')
  ) AS v (t, k, note, url, what);
SELECT is(pg_temp.add2('lea', 'Pisani dio, 1. termin', '2027-02-01', '2027-02-05', 'regular', 'period', NULL, 'Razdoblje pisanog dijela, ne datum pojedinog kolegija.', 'https://fak-b.example/rokovi'),
          'ZD409: conflict', 'v2: the same written window as a period is a conflict');
SELECT is(pg_temp.add('iva', 'Zimski ispitni predrok', '2027-01-18', 'https://fak-a.example/ispiti'), 'ZD409: conflict',
          'v1 against a v2 term of the same day, name and source is a conflict: the v1 shape would lose its end');
SELECT is(pg_temp.add2('iva', 'Stari rok', '2027-03-10', '2027-03-12', 'regular', 'period', NULL, NULL, 'https://fak-a.example/stari'), 'ZD409: conflict',
          'v2 against a v1 term of the same day and name is a conflict: correct it by withdrawing and entering again');
SELECT is(pg_temp.add('iva', 'Stari rok', '2027-03-10', 'https://fak-a.example/stari'), (SELECT val FROM ref WHERE name = 'a_legacy'),
          'v1 retry of a v1 term still answers its id');

-- v2.11 A legacy term: start-only, never an invented end.
SELECT is(pg_temp.view('fak_a', '2027-03-09'), 'upcoming Stari rok 03-10..?', 'v2: a legacy term before its day is upcoming, its end unknown');
SELECT is(pg_temp.view('fak_a', '2027-03-10'), 'current Stari rok 03-10..?', 'v2: on its day it is current');
SELECT is(pg_temp.first('fak_a', '2027-03-11'), 'upcoming Ljetni ispitni predrok 05-31', 'v2: after its day it is never claimed');
SELECT is(pg_temp.ask('iva', $$SELECT string_agg(coalesce(ends_on::text, '?') || '/' || coalesce(kind, '?') || '/' || granularity, ',') FROM institution.faculty_exam_terms_v2() WHERE name = 'Stari rok'$$),
          '?/?/period', 'v2: the administrator sees no end and no kind for it');
SELECT is(pg_temp.listed('iva'),
          'Rok na prijestupni dan|2000-02-29,Zimski ispitni predrok|2027-01-18,Zimski ispitni rok|2027-01-25,Stari rok|2027-03-10,Ljetni ispitni predrok|2027-05-31,Ljetni ispitni rok|2027-06-07,Jesenski ispitni rok|2027-08-23',
          'v1: the administrator''s v1 list keeps its start-only shape for v1 and v2 terms');
SELECT is(pg_temp.ask('iva', 'SELECT institution.withdraw_faculty_exam_term({a_legacy})::text'), '', 'v1 withdrawal of the legacy term');

-- v2.12 The administrator's v2 list and its access.
SELECT is(pg_temp.ask('lea', $$SELECT string_agg(name || '|' || starts_on || '|' || ends_on || '|' || kind || '|' || granularity || '|' || coalesce(parent_id::text, '-'), ',' ORDER BY starts_on, name, id) FROM institution.faculty_exam_terms_v2() WHERE starts_on < '2027-03-01'$$),
          'Izvanredni ispitni rok|2026-11-07|2026-11-07|extraordinary|period|-,'
          || 'Pisani dio, 1. termin|2027-02-01|2027-02-05|regular|written_window|' || (SELECT val FROM ref WHERE name = 'b_winter') || ','
          || 'Zimski ispitni rok|2027-02-01|2027-02-26|regular|period|-,'
          || 'Pisani dio, 2. termin|2027-02-15|2027-02-19|regular|written_window|' || (SELECT val FROM ref WHERE name = 'b_winter'),
          'v2: Lea lists fak-b with ends, kinds and parents');
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM institution.faculty_exam_terms_v2()'), '11', 'v2: Lea lists the eleven standing terms of fak-b only');
SELECT is(pg_temp.ask(v.actor, 'SELECT count(*)::text FROM institution.faculty_exam_terms_v2()'), v.expected, 'v2 list: ' || v.actor)
  FROM (VALUES ('anon', 'ZD401: not authenticated'), ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'),
               ('nina', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden')) AS v (actor, expected);
SELECT is(pg_temp.add2(v.actor, 'Rok', '2027-01-18', '2027-01-19', 'regular', 'period', NULL, NULL, 'https://fak-a.example/x'), v.expected, 'v2 add: ' || v.actor)
  FROM (VALUES ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated'), ('vesna', 'ZD403: forbidden'),
               ('ana', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden')) AS v (actor, expected);

-- v2.13 The student's read: the relation only (C-23), the own institution only.
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.student_faculty_exam_terms_v2()'),
          pg_temp.over('fak_a', (institution.zagreb_day(now()))::text, 'SELECT count(*)::text FROM {day}'),
          'v2: Ana reads the view of fak-a for today in Zagreb');
SELECT is(pg_temp.ask('tomo', $$SELECT coalesce(string_agg(term_id::text, ',' ORDER BY term_id), '-') FROM institution.student_faculty_exam_terms_v2()$$),
          pg_temp.over('fak_b', (institution.zagreb_day(now()))::text, $$SELECT coalesce(string_agg(term_id::text, ',' ORDER BY term_id), '-') FROM {day}$$),
          'v2: Tomo reads the view of fak-b, nothing of fak-a');
SELECT is(pg_temp.ask(v.actor, 'SELECT count(*)::text FROM institution.student_faculty_exam_terms_v2()'), v.expected, 'v2 student read: ' || v.actor)
  FROM (VALUES ('anon', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated'),
               ('boris', 'ZD404: not found'), ('vesna', 'ZD404: not found'), ('iva', 'ZD404: not found'),
               ('nina', 'ZD404: not found'), ('lea', 'ZD404: not found'), ('dora', 'ZD404: not found')) AS v (actor, expected);
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM institution.exam_terms_on(''2027-02-10'')'),
          '42501: permission denied for function exam_terms_on', 'v2: the web process never calls the view with a day of its choice');

-- v2.14 Withdrawal: a written window alone, then a period with its windows, atomically.
SELECT is(pg_temp.ask('lea', 'SELECT institution.withdraw_faculty_exam_term({b_w2})::text'), '', 'v2: Lea withdraws the second written window alone');
SELECT is(pg_temp.view('fak_b', '2027-02-10'), 'current Zimski ispitni rok 02-01..02-26', 'v2: the period stays, without that window');
SELECT is(pg_temp.ask('iva', 'SELECT institution.withdraw_faculty_exam_term({b_winter})::text'), 'ZD404: not found', 'v2: Iva withdraws nothing of fak-b');
SELECT is(pg_temp.ask('lea', 'SELECT institution.withdraw_faculty_exam_term({b_winter})::text'), '', 'v2: Lea withdraws the winter period');
SELECT is(pg_temp.first('fak_b', '2027-02-10'), 'upcoming Izvanredni ispitni rok 04-17', 'v2: on 10. 2. the next term follows');
SELECT is(pg_temp.view('fak_b', '2027-02-01'), 'upcoming Izvanredni ispitni rok 04-17..04-17', 'v2: no window of the withdrawn period is left');
SELECT is((SELECT string_agg(t.name || ':' || (t.withdrawn_by = pg_temp.id('lea'))::text || ':'
                             || (t.withdrawn_at = (SELECT w.withdrawn_at FROM institution.faculty_exam_term w WHERE w.id = (SELECT val FROM ref WHERE name = 'b_winter')::uuid))::text,
                             ',' ORDER BY t.starts_on)
             FROM institution.faculty_exam_term t
            WHERE t.parent_id = (SELECT val FROM ref WHERE name = 'b_winter')::uuid AND t.name LIKE 'Pisani dio, 1.%'),
          'Pisani dio, 1. termin:true:true', 'v2: the window is withdrawn with its period, by the same author at the same time');
SELECT is((SELECT count(*)::text FROM institution.faculty_exam_term WHERE parent_id = (SELECT val FROM ref WHERE name = 'b_winter')::uuid),
          '2', 'v2: both windows are kept as history');
SELECT is(pg_temp.ask('lea', 'SELECT institution.withdraw_faculty_exam_term({b_w2})::text'), 'ZD404: not found', 'v2: a withdrawn window is not found');
SELECT is(pg_temp.first('fak_b', '2027-09-10'), 'current Jesenski ispitni rok 08-23', 'v2: the other periods stay');

-- v2.15 A v2 term never changes.
SELECT throws_ok($$UPDATE institution.faculty_exam_term SET ends_on = '2027-01-30' WHERE name = 'Zimski ispitni predrok'$$,
                 'ZD403', 'exam term is immutable', 'v2: an end never changes');
SELECT throws_ok($$UPDATE institution.faculty_exam_term SET parent_id = NULL, granularity = 'period' WHERE parent_id IS NOT NULL$$,
                 'ZD403', 'exam term is immutable', 'v2: a window never leaves its period');
SELECT throws_ok($$UPDATE institution.faculty_exam_term SET scope_note = 'Drugo' WHERE scope_note IS NOT NULL$$,
                 'ZD403', 'exam term is immutable', 'v2: a note never changes');

-- v2.16 The limit of 500 standing terms holds for v2 and v1 alike.
INSERT INTO institution.faculty_exam_term (institution_id, name, starts_on, ends_on, kind, source_url, added_by)
SELECT pg_temp.id('fak_a'), 'Rok ' || g, DATE '2030-01-01' + g::integer, DATE '2030-01-01' + g::integer, 'regular', 'https://fak-a.example/x', pg_temp.id('iva')
  FROM generate_series(1, 500 - (SELECT count(*) FROM institution.faculty_exam_term
                                   WHERE institution_id = pg_temp.id('fak_a') AND withdrawn_at IS NULL)) g;
SELECT is(pg_temp.add2('iva', 'Pretjerani rok', '2031-01-01', '2031-01-02', 'regular', 'period', NULL, NULL, 'https://fak-a.example/x'),
          'ZD409: conflict', 'v2: a 501st standing term is a conflict');
SELECT is(pg_temp.add('iva', 'Pretjerani rok', '2031-01-01', 'https://fak-a.example/x'), 'ZD409: conflict', 'v1: and so in v1');
SELECT is(pg_temp.add2('iva', 'Zimski ispitni predrok', '2027-01-18', '2027-01-22', 'preterm', 'period', NULL, 'Kolegiji zimskog semestra; svi studiji.', 'https://fak-a.example/ispiti'),
          (SELECT val FROM ref WHERE name = 'a_winter_pre'), 'v2: a retry at the limit still answers its id');

-- 8. An administrator whose role is revoked adds nothing.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.add('iva', 'Rok', '2027-03-01', 'https://fak-a.example/x'), 'ZD403: forbidden', 'a revoked administrator adds nothing');
SELECT is(pg_temp.listed('iva'), 'ZD403: forbidden', 'and lists nothing');

SELECT * FROM finish();
ROLLBACK;
