-- LEKTA-PRAVILA-PRI-PREDAJI (20261227520000; attack plan Ductus#2082): the click
-- that submits records the Lekta release and the profile the work followed.
-- A later choice of the student, a later setting of the institution and a later
-- release change nothing for a submitted work; a withdrawn or returned one has
-- no recorded rules until the next submission, which records its own. A click
-- without a release is recorded without one and never refused. K1/Z1 (fak-a)
-- and K3/Z3 (fak-b) of institution.inc. Names and profiles are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
\ir fixtures/work-reach.inc
\ir fixtures/citation-style.inc
\ir fixtures/rules-profiles.inc
SELECT no_plan();

SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
SELECT pg_temp.add_work('dora', 'fak_a', 'z1');
SELECT pg_temp.add_work('tomo', 'fak_b', 'z3');
SELECT pg_temp.tick();

-- 'release:profile' of the live submission, '-:-' for one without a record,
-- 'none' without a row.
CREATE FUNCTION pg_temp.mine_r(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT coalesce(lekta_release, ''-'') || '':'' || coalesce(profile_id, ''-'') FROM app.my_submitted_rules(%L::uuid)', pg_temp.id(p_assignment))), 'none')
$$;
CREATE FUNCTION pg_temp.theirs_r(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT coalesce(lekta_release, ''-'') || '':'' || coalesce(profile_id, ''-'') FROM app.work_submitted_rules(%L)', p_doc)), 'none')
$$;
-- The student by the assignment, the student by the work, the teacher.
CREATE FUNCTION pg_temp.all_r(p_owner text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', pg_temp.mine_r(p_owner, CASE p_owner WHEN 'tomo' THEN 'z3' ELSE 'z1' END),
    pg_temp.theirs_r(p_owner, pg_temp.val('doc_' || p_owner)),
    pg_temp.theirs_r(CASE p_owner WHEN 'tomo' THEN 'petra' ELSE 'vesna' END, pg_temp.val('doc_' || p_owner)))
$$;
CREATE FUNCTION pg_temp.same(p_said text) RETURNS text LANGUAGE sql AS $$ SELECT concat_ws(' | ', p_said, p_said, p_said) $$;
CREATE FUNCTION pg_temp.profile(p_faculty text, p_profile jsonb) RETURNS void LANGUAGE sql AS $$
  DELETE FROM settings.value WHERE level = 'institution' AND institution_id = pg_temp.id(p_faculty) AND key = 'lekta.profile';
  INSERT INTO settings.value (level, institution_id, key, value)
  VALUES ('institution', pg_temp.id(p_faculty), 'lekta.profile', p_profile)
$$;

-- 1. In progress: no row, whatever is set.
SELECT pg_temp.profile('fak_a', '"demo-profil-a"');
SELECT is(pg_temp.all_r('ana'), pg_temp.same('none'), 'a work in progress has no recorded rules');

-- 2. Submitted: the release of the server and the institution's profile.
DO $$ BEGIN PERFORM set_config('app.lekta_release', 'aaaaaaaaaaaa', true); END $$;
SELECT pg_temp.submit('ana', 1, '3 hours');
SELECT is(pg_temp.all_r('ana'), pg_temp.same('aaaaaaaaaaaa:demo-profil-a'), 'the student and the teacher read the same recorded rules');
SELECT is(pg_temp.all_r('dora'), pg_temp.same('none'), 'the other student''s work is still in progress');

-- 3. Neither a new release, nor the setting, nor the student's choice reaches back.
DO $$ BEGIN PERFORM set_config('app.lekta_release', 'bbbbbbbbbbbb', true); END $$;
SELECT pg_temp.profile('fak_a', '"demo-profil-c"');
SELECT is(pg_temp.ask('ana', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'other', 'demo-profil-b') $$), 'other', 'Ana chooses other rules after submitting');
SELECT is(pg_temp.all_r('ana'), pg_temp.same('aaaaaaaaaaaa:demo-profil-a'), 'the submitted work keeps its rules');
SELECT is(pg_temp.ask('vesna', format('SELECT profile_id FROM app.work_export_format(%L)', pg_temp.val('doc_ana'))), 'demo-profil-b',
  'the reader of the current rules still names the current choice');

SELECT pg_temp.style('fak_a', 'vesna', NULL, '"ieee"', '1 minute');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_submitted_citation_style({z1}) $$), 'fpzg', 'as it keeps its citation style');

-- 4. Withdrawn: none; the next submission records its own, the first stays as it was.
SELECT pg_temp.withdraw('ana');
SELECT is(pg_temp.all_r('ana'), pg_temp.same('none'), 'a withdrawn submission no longer holds');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_submitted_citation_style({z1}) $$), 'ieee', 'nor does its citation style: both follow what is current');
SELECT pg_temp.submit('ana', 2, '2 hours');
SELECT is(pg_temp.all_r('ana'), pg_temp.same('bbbbbbbbbbbb:demo-profil-b'), 'the second submission records the release and the choice of its own moment');
SELECT results_eq($$ SELECT lekta_release || ':' || rules_profile_id FROM evidence.submission_request
                      WHERE principal_id = pg_temp.id('ana') ORDER BY attempt $$,
  ARRAY['aaaaaaaaaaaa:demo-profil-a', 'bbbbbbbbbbbb:demo-profil-b'], 'both records stand');

-- 5. No rules: chosen by the student, or none set by the institution. Recorded as none.
SELECT is(pg_temp.ask('dora', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'free', NULL) $$), 'free', 'Dora chooses no rules');
SELECT pg_temp.submit('dora', 1, '2 hours');
SELECT is(pg_temp.all_r('dora'), pg_temp.same('bbbbbbbbbbbb:-'), 'free is recorded as no profile');
SELECT is(pg_temp.ask('dora', $$ SELECT mode FROM institution.save_work_rules_choice({z1}, 'unit', NULL) $$), 'unit', 'Dora goes back to her faculty''s rules');
SELECT is(pg_temp.all_r('dora'), pg_temp.same('bbbbbbbbbbbb:-'), 'and her submitted work still has none');

-- 6. A click without a release, or with a malformed one: written with its
-- profile and no release, so its reader takes the first one. Returned: none.
DO $$ BEGIN PERFORM set_config('app.lekta_release', '', true); END $$;
SELECT pg_temp.profile('fak_b', '"demo-profil-b"');
SELECT pg_temp.submit('tomo', 1, '3 hours');
SELECT is(pg_temp.all_r('tomo'), pg_temp.same('-:demo-profil-b'), 'submitted without a named release: the profile is recorded');
SELECT is(pg_temp.ask('tomo', $$ SELECT app.my_submitted_citation_style({z3}) $$), 'fpzg', 'the submitted work keeps the style of its moment');
SELECT pg_temp.style('fak_b', 'petra', NULL, '"apa"', '1 minute');
SELECT pg_temp.return_work('tomo', 'petra');
SELECT is(pg_temp.all_r('tomo'), pg_temp.same('none'), 'a returned submission no longer holds');
SELECT is(pg_temp.ask('tomo', $$ SELECT app.my_submitted_citation_style({z3}) $$), 'apa', 'nor does its citation style: both follow what is current');
DO $$ BEGIN PERFORM set_config('app.lekta_release', E'aaaaaaaaaaaa\n; DROP', true); END $$;
SELECT lives_ok($$ SELECT pg_temp.submit('tomo', 2, '2 hours') $$, 'a malformed release refuses no submission');
SELECT is(pg_temp.all_r('tomo'), pg_temp.same('-:demo-profil-b'), 'a malformed release is recorded as none');
SELECT pg_temp.return_work('tomo', 'petra');
DO $$ BEGIN PERFORM set_config('app.lekta_release', 'cccccccccccc', true); END $$;
SELECT pg_temp.profile('fak_b', '{"not": "a text"}');
SELECT pg_temp.submit('tomo', 3, '1 hour');
SELECT is(pg_temp.all_r('tomo'), pg_temp.same('cccccccccccc:-'), 'a setting that is not a text is no profile, and refuses no submission');

-- 7. Nobody else: no row, the same as for a work in progress or a missing one.
SELECT is(pg_temp.theirs_r(a.name, pg_temp.val('doc_ana')), 'none', a.name || ' reads nothing of Ana''s work')
FROM (VALUES ('dora'), ('tomo'), ('petra'), ('iva')) AS a (name);
SELECT is(pg_temp.mine_r(a.name, 'z1'), 'none', a.name || ' is no student of z1 and reads nothing')
FROM (VALUES ('vesna'), ('tomo'), ('iva')) AS a (name);
SELECT is(pg_temp.theirs_r('vesna', a.id), 'none', format('the id %L reads nothing', a.id))
FROM (VALUES ('doc-nema'), (' '), (NULL)) AS a (id);
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.my_submitted_rules(NULL) $$), '0', 'a null assignment reads nothing');
SELECT matches(pg_temp.ask('anon', $$ SELECT lekta_release FROM app.my_submitted_rules({z1}) $$), '^ZD401', 'my rules need a session');
SELECT matches(pg_temp.ask('anon', format('SELECT lekta_release FROM app.work_submitted_rules(%L)', pg_temp.val('doc_ana'))), '^ZD401', 'the rules of a work need a session');

-- 8. The record never changes, not by its owner either, and the web role writes none.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', $$ UPDATE evidence.submission_request SET lekta_release = 'dddddddddddd' RETURNING 1 $$),
  'append-only', 'the owner changes no recorded release');
SELECT matches(pg_temp.ask('ana', $$ UPDATE evidence.submission_request SET rules_profile_id = 'demo-profil-c' RETURNING 1 $$),
  '^42501', 'the web role changes no recorded profile');
SELECT is((SELECT array_agg(DISTINCT rules_source) FROM evidence.submission_request), ARRAY['click'], 'every click says that it recorded its rules');

-- 9. The functions: definer, fixed search_path, no grant beyond the callers.
SELECT is(
  (SELECT concat_ws(' ', p.prosecdef, 'search_path=""' = ANY (p.proconfig), pg_get_userbyid(p.proowner),
                    has_function_privilege('ductus_app', p.oid, 'EXECUTE'), has_function_privilege('ductus_identity', p.oid, 'EXECUTE'),
                    has_function_privilege('ductus_evidence', p.oid, 'EXECUTE'), has_function_privilege('ductus_test_stranger', p.oid, 'EXECUTE'))
     FROM pg_proc p WHERE p.oid = f.name::regprocedure), f.said, f.name)
  FROM (VALUES ('app.my_submitted_rules(uuid)', 't t ductus_identity t t f f'),
               ('app.work_submitted_rules(text)', 't t ductus_identity t t f f'),
               ('app.work_rules_profile(uuid,uuid,uuid)', 't t ductus_identity f t t f'),
               ('app.live_submission_rules(uuid,uuid,uuid)', 't t ductus_evidence f t t f'),
               ('evidence.pin_format_rules()', 'f t ductus_evidence f f t f')) AS f (name, said);

SELECT * FROM finish();
ROLLBACK;
