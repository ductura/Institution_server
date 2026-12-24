-- RITAM-ROK-SRV, part B1 (20261227496000; D-338): an administrator switches the recording of the
-- rhythm of typing off for one faculty (unit). Off holds above the switches of the course and of the
-- assignment, for the student and the teacher alike; it deletes nothing; on leaves the decision to
-- the teacher. Everything is invented; no text of a real work.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
  ('alfa-test', 'Fakultet Čelik (test)', 'zajednicka.example', true),
  ('beta-test', 'Fakultet Dunav (test)', 'zajednicka.example', true),
  ('gama-test', 'Fakultet Cvijet (test)', 'zajednicka.example', true),
  ('delta-test', 'Fakultet Delta (test)', 'jedna.example', false);
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('iva'), pg_temp.id('fak_a'), 'Iva', 'Primjer');

CREATE FUNCTION pg_temp.units(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(string_agg(concat_ws('' '', coalesce(unit_id, ''-''), enabled, changed_by_name,
    changed_at IS NOT NULL), '', ''), ''none'') FROM institution.admin_rhythm_units()') $$;
CREATE FUNCTION pg_temp.switch(p_actor text, p_unit text, p_on boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_switch_rhythm_unit(%L, %L)::text', p_unit, p_on)) $$;
CREATE FUNCTION pg_temp.state(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT concat_ws(' ', enabled, source, changed_by_role, changed_by_name, changed_at IS NOT NULL)
                                    FROM app.input_rhythm_state('doc-a') $q$) $$;
CREATE FUNCTION pg_temp.course(p_course text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT concat_ws('' '', enabled, source, changed_by_role, changed_at IS NOT NULL)
                                        FROM app.input_rhythm_course_switch_read(%L)', pg_temp.id(p_course))) $$;
CREATE FUNCTION pg_temp.burst() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT app.input_rhythm_record('doc-a', ARRAY[40, 60]) $q$) $$;
CREATE FUNCTION pg_temp.seen(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT count(*) FROM app.input_rhythm_read('doc-a') $q$) $$;

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
          AND NOT EXISTS (SELECT 1 FROM pg_roles r
                           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence')
                             AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')),
          c.oid::regclass || ' has forced RLS, the identity owner and no privilege for a runtime role')
  FROM pg_class c WHERE c.oid IN ('institution.input_rhythm_unit_setting'::regclass, 'audit.input_rhythm_unit_event'::regclass);
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) r
      WHERE has_function_privilege(r, 'institution.rhythm_off_by_unit(uuid)', 'EXECUTE') $$, 'the helper is the owner''s');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth']) r
      CROSS JOIN unnest(ARRAY['admin_rhythm_units()', 'admin_switch_rhythm_unit(text,boolean)']) f
      WHERE has_function_privilege(r, 'institution.' || f, 'EXECUTE') $$,
  ARRAY['ductus_app admin_rhythm_units()', 'ductus_app admin_switch_rhythm_unit(text,boolean)'],
  'only the web role calls the two functions of the administrator');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'no CREATE is left on ' || s)
  FROM unnest(ARRAY['institution', 'audit', 'app']) s;
SELECT bag_eq(
  $$ SELECT source || ' ' || data_class FROM app.institution_exit_sources() WHERE source ~ 'rhythm_unit' $$,
  ARRAY['audit.input_rhythm_unit_event 26', 'institution.input_rhythm_unit_setting 10'],
  'both tables leave with the institution');

-- 2. Who may.
SELECT is(pg_temp.units(a), refusal, a || ' does not read the switches')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);
SELECT is(pg_temp.switch(a, NULL, false), refusal, a || ' switches nothing')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'),
               ('expired', 'ZD401: not authenticated')) AS x (a, refusal);

-- 3. An institution that is one faculty: its switch holds for a mentorship too, which has no course.
CREATE FUNCTION pg_temp.thesis() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('marko', 'SELECT enabled || '' '' || source FROM app.input_rhythm_switch_read({zm1})') $$;
SAVEPOINT one_faculty;
INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org)
VALUES ('jedini-test', 'Fakultet Jedini (test)', 'druga.example', false);
UPDATE identity.institution SET aai_home_org = 'druga.example' WHERE id = pg_temp.id('fak_a');
SELECT is(pg_temp.thesis(), 'true default', 'on by default');
SELECT is(pg_temp.switch('iva', 'jedini-test', false), '', 'the one faculty switches it off');
SELECT is(pg_temp.thesis(), 'false faculty', 'the mentorship follows it');
ROLLBACK TO SAVEPOINT one_faculty;

-- 4. An institution without a known home organisation has the one switch without a unit.
SELECT is(pg_temp.units('iva'), '- t f', 'only the rest of the courses, on');
UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = pg_temp.id('fak_a');
UPDATE identity.institution SET aai_home_org = 'jedna.example' WHERE id = pg_temp.id('fak_b');
SELECT is(pg_temp.units('iva'), 'gama-test t f, alfa-test t f, beta-test t f, - t f', 'the units in Croatian order, then the rest');
SELECT is(pg_temp.units('lea'), 'delta-test t f', 'an institution that is one faculty has no rest');
SELECT is(pg_temp.switch('lea', NULL, false), 'ZD422: invalid input', 'and nothing to switch there');
SELECT is(pg_temp.switch('iva', u, false), 'ZD422: invalid input', 'not a unit of this institution: ' || u)
  FROM unnest(ARRAY['delta-test', 'nema-test', '', ' alfa-test']) u;
SELECT is(pg_temp.switch('iva', 'alfa-test', NULL), 'ZD422: invalid input', 'a switch without a state is refused');
SELECT is((SELECT count(*) FROM audit.input_rhythm_unit_event), 0::bigint, 'no refusal left a trace');

-- 5. K1 is run by alfa. Another faculty's switch and the rest's do not reach it.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_course_unit({k1}, 'alfa-test', false)::text $$), '', 'alfa runs K1');
SELECT is(pg_temp.burst(), 'true', 'a burst before any switch');
SELECT is(pg_temp.switch('iva', 'beta-test', false), '', 'beta switches it off');
SELECT is(pg_temp.switch('iva', NULL, false), '', 'and so does the university for the rest');
SELECT is(pg_temp.state('ana'), 't default f', 'K1 is untouched');
SELECT is(pg_temp.burst(), 'true', 'and still recorded');

-- 6. Off holds above the course and the assignment, for everyone alike.
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_course_switch({k1}, true) $$), 'true course', 'the teacher sets the course on');
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_switch({z1}, true) $$), 'true assignment', 'and the assignment');
SELECT is(pg_temp.switch('iva', 'alfa-test', false), '', 'alfa switches it off');
SELECT is(pg_temp.state(a), 'f faculty t', a || ' reads the faculty and when, not which administrator') FROM unnest(ARRAY['ana', 'vesna']) a;
SELECT is(pg_temp.course('k1'), 'f faculty t', 'the course says the same');
SELECT is(pg_temp.burst(), 'false', 'nothing is recorded');
SELECT is(pg_temp.seen(a), '0', a || ' reads nothing') FROM unnest(ARRAY['ana', 'vesna']) a;
SELECT is((SELECT count(*) FROM evidence.input_rhythm WHERE student_id = pg_temp.id('ana')), 2::bigint, 'what was recorded is kept');
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_switch({z1}, true) $$), 'false faculty', 'a teacher does not switch it on again');
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_course_switch({k1}, true) $$), 'false faculty', 'nor for the course');
SELECT is(pg_temp.burst(), 'false', 'still nothing is recorded');
SELECT is(pg_temp.units('iva'), 'gama-test t f, alfa-test f Iva Primjer t, beta-test f Iva Primjer t, - f Iva Primjer t', 'the administrator reads who and when');

-- 7. The same state again is no change; on gives the decision back to the teacher.
SELECT is(pg_temp.switch('iva', 'gama-test', true), '', 'gama, on from the start, is switched on');
SELECT is(pg_temp.switch('iva', 'alfa-test', false), '', 'off again');
SELECT is(pg_temp.switch('iva', 'alfa-test', true), '', 'alfa switches it on');
SELECT is(pg_temp.state('ana'), 't assignment teacher t', 'the assignment decides again');
SELECT is(pg_temp.seen('vesna'), '2', 'the earlier bursts are read again');
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_switch({z1}, false) $$), 'false assignment', 'a faculty''s on does not hold a teacher back');
SELECT is(pg_temp.ask('vesna', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_switch_clear({z1}) $$), 'true course', 'and clearing falls back to the course');
SELECT results_eq(
  $$ SELECT coalesce(unit_id, '-') || ' ' || enabled || ' ' || (actor_id = pg_temp.id('iva')) FROM audit.input_rhythm_unit_event ORDER BY occurred_at $$,
  ARRAY['beta-test false true', '- false true', 'alfa-test false true', 'alfa-test true true'], 'one trace per change, none for the same state');
SELECT throws_ok(q, 'ZD403', NULL, 'the trace is not changed: ' || q)
  FROM unnest(ARRAY['UPDATE audit.input_rhythm_unit_event SET enabled = true', 'DELETE FROM audit.input_rhythm_unit_event', 'TRUNCATE audit.input_rhythm_unit_event']) q;

-- 8. The rest: a course that the university runs, one without a known faculty, and another institution.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_course_unit({k1}, NULL, true)::text $$), '', 'the university takes K1 over');
SELECT is(pg_temp.state('ana'), 'f faculty t', 'the switch of the rest holds for it');
SELECT is(pg_temp.ask('tomo', $$ SELECT enabled || ' ' || source FROM app.input_rhythm_state('doc-b') $$), 'true default', 'and for no other institution');
SELECT is(pg_temp.switch('iva', NULL, true), '', 'the rest is on again');
SELECT is(pg_temp.state('ana'), 't course teacher t', 'and the course decides');

-- 9. At a university of several faculties a mentorship belongs to the rest.
SELECT is(pg_temp.thesis(), 'true default', 'the switch of beta, still off, does not reach a mentorship');
SELECT is(pg_temp.switch('iva', NULL, false), '', 'the rest is off');
SELECT is(pg_temp.thesis(), 'false faculty', 'and the mentorship with it');

SELECT * FROM finish();
ROLLBACK;
