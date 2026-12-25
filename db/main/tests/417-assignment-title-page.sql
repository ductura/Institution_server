-- ED-POCETNI-PAPIR-SRV (20261225530000): app.read_assignment_title_page gives the student of an
-- assignment the values of the title page: university, faculty, work type, mentor, author,
-- year and the Lekta profile the work follows. Personas of institution.inc and mentorship.inc,
-- all invented: Vesna teaches K1 (Z1, a seminar paper here) and Marko K2 (Z2); Ana and Dora are students
-- in K1; Marko mentors Ana's master thesis (ZM1); Vesna's mentorship of Dora (ZM2) has ended;
-- Lea, Petra and Tomo are of fak-b. Nothing is written.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
\ir fixtures/rules-profiles.inc
SELECT no_plan();
CREATE TEMP TABLE log_before AS SELECT count(*) AS n FROM audit.access_log;

SELECT ok(has_function_privilege('ductus_app', 'app.read_assignment_title_page(uuid)', 'EXECUTE'),
  'the app role calls the reader');
SELECT ok(NOT has_function_privilege(r, 'app.read_assignment_title_page(uuid)', 'EXECUTE'), r || ' cannot call the reader')
  FROM (VALUES ('ductus_worker'), ('public')) AS t(r);
SELECT is((SELECT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid = 'app.read_assignment_title_page(uuid)'::regprocedure),
  true, 'the reader is a stable SECURITY DEFINER function');

CREATE FUNCTION pg_temp.page(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws(%L, coalesce(university, %L), faculty, work_type, coalesce(mentor, %L), coalesce(author, %L), year, coalesce(profile_id, %L)) FROM app.read_assignment_title_page(%s)',
    '|', '-', '-', '-', '-', p_assignment))
$$;
CREATE FUNCTION pg_temp.z(p_name text) RETURNS text
LANGUAGE sql AS $$ SELECT quote_literal(pg_temp.id(p_name)::text) || '::uuid' $$;
CREATE FUNCTION pg_temp.due_year(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT extract(year FROM v.due_at AT TIME ZONE 'Europe/Zagreb')::int::text
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE a.id = pg_temp.id(p_name)
$$;

-- 1. Bare data: no university, no names, no holder, no profile.
SELECT is(pg_temp.page('ana', pg_temp.z('z1')), '-|Fakultet A (test)|seminar_paper|-|-|' || pg_temp.due_year('z1') || '|-',
  'Ana reads the faculty, the work type and the due year with nothing else set');

-- 2. The data that exists comes in: university, names, the course holder, the profile.
UPDATE institution.branding SET university_name_hr = 'Sveučilište A (test)' WHERE institution_id = pg_temp.id('fak_a');
INSERT INTO institution.branding (institution_id, short_label, university_name_hr, updated_by)
SELECT pg_temp.id('fak_a'), 'FA', 'Sveučilište A (test)', pg_temp.id('iva')
 WHERE NOT EXISTS (SELECT 1 FROM institution.branding WHERE institution_id = pg_temp.id('fak_a'));
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Anić'), ('vesna', 'Vesna', 'Vesnić'), ('marko', 'Marko', 'Markić'),
               ('dora', 'Dora', 'Dorić')) AS n (name, given, family)
  JOIN person p ON p.name = n.name
ON CONFLICT (user_id) DO UPDATE SET given_name = excluded.given_name, family_name = excluded.family_name;
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('iva'));
INSERT INTO settings.value (level, institution_id, key, value)
VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"demo-profil-a"');
SELECT is(pg_temp.page('ana', pg_temp.z('z1')),
  'Sveučilište A (test)|Fakultet A (test)|seminar_paper|Vesna Vesnić|Ana Anić|' || pg_temp.due_year('z1') || '|demo-profil-a',
  'Ana reads the university, the course holder as mentor, her own name and the institution''s profile');
SELECT is(pg_temp.page('dora', pg_temp.z('z1')),
  'Sveučilište A (test)|Fakultet A (test)|seminar_paper|Vesna Vesnić|Dora Dorić|' || pg_temp.due_year('z1') || '|demo-profil-a',
  'Dora reads the same page with her own name');

-- 3. A closed holding is no mentor.
UPDATE institution.course_holder SET valid_to = now() WHERE course_id = pg_temp.id('k1');
SELECT is(split_part(pg_temp.page('ana', pg_temp.z('z1')), '|', 4), '-', 'a holder whose term ended is not the mentor');

-- 4. The student's choice of rules decides the profile, as for the export.
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'other', 'demo-profil-b') $$),
  'other', 'Ana chooses another faculty''s rules');
SELECT is(split_part(pg_temp.page('ana', pg_temp.z('z1')), '|', 7), 'demo-profil-b', 'the chosen profile is read');
SELECT is(split_part(pg_temp.page('dora', pg_temp.z('z1')), '|', 7), 'demo-profil-a', 'Dora''s own choice is still the institution''s');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'free', NULL) $$),
  'free', 'Ana chooses no rules');
SELECT is(split_part(pg_temp.page('ana', pg_temp.z('z1')), '|', 7), '-', 'free reads no profile');

-- 5. A mentorship assignment: the mentor in force, the thesis type.
SELECT is(pg_temp.page('ana', pg_temp.z('zm1')),
  'Sveučilište A (test)|Fakultet A (test)|master_thesis|Marko Markić|Ana Anić|' || pg_temp.due_year('zm1') || '|demo-profil-a',
  'Ana reads her mentor and her thesis type');
SELECT is(pg_temp.page('dora', pg_temp.z('zm2')), 'ZD403: forbidden', 'an ended mentorship gives no page');

-- 6. Who may: a student of the assignment only (C-23).
SELECT is(pg_temp.page('anon', pg_temp.z('z1')), 'ZD401: not authenticated', 'reading needs a session');
SELECT is(pg_temp.page(a, pg_temp.z('z1')), 'ZD403: forbidden', a || ' cannot read the page of Z1')
  FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.page(a, pg_temp.z('zm1')), 'ZD403: forbidden', a || ' cannot read the page of ZM1')
  FROM (VALUES ('marko'), ('dora'), ('vesna'), ('iva'), ('lea')) AS t(a);
SELECT is(pg_temp.page('ana', pg_temp.z('z2')), 'ZD403: forbidden', 'Ana is not a student of K2');
SELECT is(pg_temp.page('tomo', pg_temp.z('z1')), 'ZD403: forbidden', 'nor is a student of another institution');
SELECT is(pg_temp.page('ana', pg_temp.z('z3')), 'ZD403: forbidden', 'an assignment of another institution is refused');
SELECT is(pg_temp.page('ana', quote_literal('00000000-0000-4000-8000-00000000dead') || '::uuid'), 'ZD403: forbidden',
  'a missing assignment is refused the same way');
SELECT is(pg_temp.page('ana', 'NULL'), 'ZD422: invalid input', 'the assignment is not null');

-- 7. A read leaves no trace in the access log.
SELECT is((SELECT count(*) FROM audit.access_log), (SELECT n FROM log_before), 'nothing is logged as a work read');

SELECT * FROM finish();
ROLLBACK;
