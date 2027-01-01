-- EF-217: the teacher switches an analytic of a course off and the student
-- reads which ones are shown (20270101150000). The access matrix: only a
-- teacher of the course reads and sets the switches, only its own student reads
-- the list of an assignment; everybody else gets ZD403 or ZD401 on the same
-- rows. While a kind is off nobody reads it, neither the teacher nor the
-- student, and nothing stored is touched. Switching on is refused once a student
-- read or confirmed a notice of the course while the kind was off. All people
-- are the invented ones of the shared fixtures.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Izmišljena', 'Nastavnica');

CREATE FUNCTION pg_temp.course(p_actor text, p_course text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(concat_ws('/', kind, enabled, shown, changed_by_name), ',') FROM app.course_analytics_read(%L) $q$,
    pg_temp.id(p_course)))
$$;
CREATE FUNCTION pg_temp.switch(p_actor text, p_course text, p_kind text, p_on text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(concat_ws('/', kind, enabled, shown), ',') FROM app.course_analytics_switch(%L, %L, %s) $q$,
    pg_temp.id(p_course), p_kind, p_on))
$$;
CREATE FUNCTION pg_temp.list(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(kind || '/' || shown, ',') FROM app.student_assignment_analytics(%L) $q$,
    pg_temp.id(p_assignment)))
$$;
CREATE TEMP TABLE reader (name text PRIMARY KEY, statement text NOT NULL);
INSERT INTO reader VALUES
  ('work_origin_composition', $$ SELECT count(*) FROM app.work_origin_composition('doc-a') $$),
  ('work_origin_composition_v2', $$ SELECT count(*) FROM app.work_origin_composition_v2('doc-a') $$),
  ('work_origin_shares', $$ SELECT count(*) FROM app.work_origin_shares('doc-a', NULL) $$),
  ('work_origin_shares_counted', $$ SELECT count(*) FROM app.work_origin_shares_counted('doc-a', NULL) $$),
  ('work_origin_comparison', $$ SELECT count(*) FROM app.work_origin_comparison('doc-a') $$),
  ('work_origin_threshold_status', $$ SELECT count(*) FROM app.work_origin_threshold_status('doc-a') $$),
  ('work_origin_threshold_status_v2', $$ SELECT count(*) FROM app.work_origin_threshold_status_v2('doc-a') $$);

-- 1. Catalogue: the web role executes the four RPCs, the workers stay the owner's.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.course_analytics_read(uuid)', 'app.course_analytics_switch(uuid,text,boolean)',
       'app.student_assignment_analytics(uuid)', 'app.work_analytics_shown(text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['institution.course_analytics_view(uuid)',
       'institution.assignment_analytics_shown(uuid,text)', 'institution.require_analytics_shown(uuid,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the workers are the owner''s alone');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_identity', 'audit', 'CREATE')
    AND NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE'),
  'after the migration the identity owner keeps no CREATE it was lent');

-- 2. Everything is on by default, for the course, the student and a mentorship.
SELECT is(pg_temp.course('vesna', 'k1'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/t/t', 'every kind is on by default, nobody changed it');
SELECT is(pg_temp.list('ana', 'z1'),
  'origin_composition/true,review_flags/true,autotyper_flag/true,input_rhythm/true', 'Ana reads every kind of z1 as shown');
SELECT is(pg_temp.list('ana', 'zm1'),
  'origin_composition/true,review_flags/true,autotyper_flag/true,input_rhythm/true', 'a mentorship has no course: every kind is shown')
WHERE pg_temp.list('ana', 'zm1') !~ '^ZD';
SELECT ok(pg_temp.ask(a.name, r.statement) !~ '^ZD', a.name || ' reads ' || r.name || ' while it is on')
FROM reader r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);

-- 3. Negative controls, each on the rows Vesna and Ana may read.
SELECT matches(pg_temp.course(a.name, 'k1'), '^ZD403', a.name || ' does not read the switches of K1')
FROM (VALUES ('ana'), ('dora'), ('boris'), ('marko'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.switch(a.name, 'k1', 'review_flags', 'false'), '^ZD403', a.name || ' does not switch K1')
FROM (VALUES ('ana'), ('dora'), ('boris'), ('marko'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.list(a.name, 'z1'), '^ZD403', a.name || ' does not read the list of z1')
FROM (VALUES ('vesna'), ('boris'), ('marko'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.ask(a.name, $$ SELECT app.work_analytics_shown('doc-a', 'review_flags') $$), '^ZD40[34]',
  a.name || ' does not read what is shown for Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('marko'), ('iva'), ('nina'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.course(t.name, 'k1'), '^ZD401', 'session ' || t.name || ' reads no switch')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.switch(t.name, 'k1', 'review_flags', 'false'), '^ZD401', 'session ' || t.name || ' switches nothing')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.list(t.name, 'z1'), '^ZD401', 'session ' || t.name || ' reads no list')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT app.work_analytics_shown('doc-a', 'review_flags') $$), '^ZD401',
  'session ' || t.name || ' reads nothing of a work')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.course('vesna', c.name), '^ZD403', 'Vesna does not read ' || c.name)
FROM (VALUES ('k2'), ('k3'), ('nobody')) AS c (name);
SELECT matches(pg_temp.switch('vesna', c.name, 'review_flags', 'false'), '^ZD403', 'Vesna does not switch ' || c.name)
FROM (VALUES ('k2'), ('k3'), ('nobody')) AS c (name);
SELECT matches(pg_temp.list('ana', c.name), '^ZD403', 'Ana does not read the list of ' || c.name)
FROM (VALUES ('z2'), ('z3'), ('nobody')) AS c (name);
SELECT matches(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.course_analytics_read(NULL) $$), '^ZD403', 'no course: ZD403');
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*) FROM app.student_assignment_analytics(NULL) $$), '^ZD403', 'no assignment: ZD403');
SELECT matches(pg_temp.switch('vesna', 'k1', v.kind, v.state), '^ZD422', 'Vesna may not send ' || v.what)
FROM (VALUES ('input_rhythm', 'false', 'the rhythm, which has its own switch'), ('', 'false', 'an empty kind'),
  (NULL, 'false', 'no kind'), ('review_flags', 'NULL', 'no state')) AS v (kind, state, what);
SELECT is((SELECT count(*) FROM institution.course_analytics_setting), 0::bigint, 'no refused call left a setting');
SELECT is((SELECT count(*) FROM audit.course_analytics_switch_event), 0::bigint, 'and no audit row');

-- 4. Dora read the notice and the fixture's students confirmed it yesterday,
-- before anything was switched: that does not stop a switch back on, because
-- nothing was off then.
SET LOCAL session_replication_role = replica;
UPDATE institution.notice_acknowledgment SET acknowledged_at = now() - interval '1 day';
RESET session_replication_role;
INSERT INTO institution.notice_read (assignment_id, student_id, institution_id, read_at)
VALUES (pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.id('fak_a'), now() - interval '1 day');
SELECT is(pg_temp.switch('vesna', 'k1', 'origin_composition', 'false'),
  'origin_composition/f/f,review_flags/t/f,autotyper_flag/t/t',
  'Vesna switches the composition off; the review flags computed from it are no longer shown');
SELECT is(pg_temp.course('vesna', 'k1'),
  'origin_composition/f/f/Izmišljena Nastavnica,review_flags/t/f,autotyper_flag/t/t', 'and reads who switched it');
SELECT is(pg_temp.list('ana', 'z1'),
  'origin_composition/false,review_flags/false,autotyper_flag/true,input_rhythm/true', 'Ana reads the same');
SELECT matches(pg_temp.ask(a.name, r.statement), '^ZD40[34]', a.name || ' reads no ' || r.name || ' while it is off')
FROM reader r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask(a.name, format($$ SELECT app.work_analytics_shown('doc-a', %L) $$, k.kind)), k.shown,
  a.name || ' reads ' || k.kind || ' as ' || k.shown)
FROM (VALUES ('ana'), ('vesna')) AS a (name)
CROSS JOIN (VALUES ('origin_composition', 'false'), ('review_flags', 'false'), ('autotyper_flag', 'true'),
  ('unknown_kind', 'false')) AS k (kind, shown);
SELECT is(pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 40) IS NOT NULL $$), 'true',
  'the record goes on while the composition is not shown');
SELECT is(pg_temp.course('petra', 'k3'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/t/t', 'another course is not touched');
SELECT is(pg_temp.switch('vesna', 'k1', 'origin_composition', 'true'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/t/t', 'nobody read the notice since: it may be switched back on');
SELECT is(pg_temp.ask('ana', $$ SELECT characters FROM app.work_origin_composition('doc-a') WHERE kind = 'typed' $$), '40',
  'and what was recorded meanwhile was kept');

-- 5. The same state again writes nothing, so the time of switching off stays.
SELECT is(pg_temp.switch('vesna', 'k1', 'review_flags', 'true'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/t/t', 'on while it is on');
SELECT is((SELECT count(*) FROM institution.course_analytics_setting WHERE kind = 'review_flags'), 0::bigint, 'leaves no setting');
SELECT is((SELECT string_agg(kind || '/' || enabled, ',' ORDER BY occurred_at, enabled)
             FROM audit.course_analytics_switch_event WHERE actor_id = pg_temp.id('vesna') AND course_id = pg_temp.id('k1')),
  'origin_composition/false,origin_composition/true', 'every change left one audit row and the repeat none');

-- 6. Once a student read a notice while a kind was off, it may not be widened.
SELECT is(pg_temp.switch('vesna', 'k1', 'autotyper_flag', 'false'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/f/f', 'the autotyper flag is switched off');
SAVEPOINT before_read;
SELECT ok(pg_temp.ask('ana', $$ SELECT institution.mark_notice_read({z1}) $$) !~ '^ZD', 'Ana opens the notice of z1');
SELECT matches(pg_temp.switch('vesna', 'k1', 'autotyper_flag', 'true'), '^ZD409', 'after Ana read it, it stays off');
SELECT is(pg_temp.switch('vesna', 'k1', 'autotyper_flag', 'false'),
  'origin_composition/t/t,review_flags/t/t,autotyper_flag/f/f', 'the same state is still no change');
SELECT is(pg_temp.switch('vesna', 'k1', 'review_flags', 'false'),
  'origin_composition/t/t,review_flags/f/f,autotyper_flag/f/f', 'and narrowing further is always allowed');
ROLLBACK TO SAVEPOINT before_read;
SET LOCAL session_replication_role = replica;
DELETE FROM institution.notice_acknowledgment WHERE assignment_id = pg_temp.id('z1') AND student_id = pg_temp.id('ana');
RESET session_replication_role;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 1, pg_temp.id('ana'), pg_temp.id('fak_a'));
SELECT matches(pg_temp.switch('vesna', 'k1', 'autotyper_flag', 'true'), '^ZD409', 'a confirmation alone holds it off too');
SELECT is((SELECT enabled FROM institution.course_analytics_setting WHERE kind = 'autotyper_flag'), false, 'the refusal changed nothing');

-- 7. The trail is append-only and no table is reachable but through the RPCs.
SELECT matches(pg_temp.ask_as('ductus_identity', 'anon', v.statement), '^ZD403: append-only row', v.what)
FROM (VALUES
  ('no audit row is rewritten, not even by its owner', $$ UPDATE audit.course_analytics_switch_event SET enabled = true $$),
  ('no audit row is deleted, not even by its owner', $$ DELETE FROM audit.course_analytics_switch_event $$)
) AS v (what, statement);
SELECT matches(pg_temp.ask('vesna', format($$ SELECT count(*) FROM %s $$, t.name)), '^42501', 'the web role reads no row of ' || t.name)
FROM (VALUES ('institution.course_analytics_setting'), ('audit.course_analytics_switch_event')) AS t (name);

SELECT ok(NOT has_table_privilege('ductus_app', t.name, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'),
  'the web role holds no privilege on ' || t.name)
FROM (VALUES ('institution.course_analytics_setting'), ('audit.course_analytics_switch_event')) AS t (name);

SELECT * FROM finish();
ROLLBACK;
