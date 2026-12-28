-- ANON-OCJENJIVANJE-SRV (20261226150000): anonymous grading of an assignment. Only the course
-- teacher turns it on or off, only before any work is submitted; a seminar group teacher of the
-- course reads the state; the course teacher reveals the names once every submitted work has a
-- published grade, and the trail keeps who and when. collaboration.anonymous_grading_hides is
-- true only for a teacher of the assignment while it is hidden. Personas of institution.inc and
-- mentorship.inc, all invented: Vesna teaches K1 (Z1) and Marko K2 (Z2); Ana and Dora are
-- students in K1; Marko mentors Ana (ZM1); Lea, Petra and Tomo are of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: the application calls the five functions and nothing else; nobody reads the table.
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'the app role calls ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_state(uuid)'),
               ('collaboration.set_anonymous_grading(uuid,boolean)'),
               ('collaboration.reveal_anonymous_grading(uuid)'),
               ('collaboration.anonymous_grading_works_started(uuid)'),
               ('collaboration.anonymous_grading_hides(uuid)')) AS t(f);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_state(uuid)'),
               ('collaboration.set_anonymous_grading(uuid,boolean)'),
               ('collaboration.reveal_anonymous_grading(uuid)'),
               ('collaboration.anonymous_grading_works_started(uuid)'),
               ('collaboration.anonymous_grading_hides(uuid)')) AS t(f)
  CROSS JOIN (VALUES ('ductus_worker'), ('public')) AS u(r);
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the app role cannot call ' || f)
  FROM (VALUES ('collaboration.anonymous_grading_latest(uuid,uuid)'),
               ('collaboration.anonymous_grading_relation(uuid)'),
               ('collaboration.anonymous_grading_ungraded(uuid,uuid)')) AS t(f);
SELECT ok(NOT has_table_privilege(r, 'collaboration.anonymous_grading_event', p), r || ' has no ' || p)
  FROM (VALUES ('ductus_app'), ('ductus_auth'), ('ductus_worker')) AS u(r)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS v(p);
SELECT is((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'collaboration.anonymous_grading_event'::regclass), true, 'the trail has forced RLS');

CREATE FUNCTION pg_temp.z(p_name text) RETURNS text
LANGUAGE sql AS $$ SELECT quote_literal(pg_temp.id(p_name)::text) || '::uuid' $$;
CREATE FUNCTION pg_temp.state(p_actor text, p_assignment text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v text;
  r record;
BEGIN
  v := pg_temp.ask(p_actor, format(
    'SELECT concat_ws(%L, state, coalesce(changed_by::text, %L), coalesce(changed_by_name, %L), ungraded) FROM collaboration.anonymous_grading_state(%s)',
    '|', '-', '-', p_assignment));
  FOR r IN SELECT name, id FROM person LOOP
    v := replace(v, r.id::text, r.name);
  END LOOP;
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.set(p_actor text, p_assignment text, p_on text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.set_anonymous_grading(%s, %s)::text', p_assignment, p_on))
$$;
CREATE FUNCTION pg_temp.reveal(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.reveal_anonymous_grading(%s)::text', p_assignment))
$$;
CREATE FUNCTION pg_temp.hides(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.anonymous_grading_hides(%s)::text', p_assignment))
$$;
CREATE FUNCTION pg_temp.started(p_actor text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.anonymous_grading_works_started(%s)::text', p_assignment))
$$;

-- 2. Off by default: no row reads as off.
SELECT is(pg_temp.state('vesna', pg_temp.z('z1')), 'off|-|-|0', 'Z1 starts off, nothing submitted');
SELECT is(pg_temp.hides('vesna', pg_temp.z('z1')), 'false', 'nothing is hidden while off');

-- 3. Who may: the course teacher of a graded course assignment only (C-23).
SELECT is(pg_temp.state('anon', pg_temp.z('z1')), 'ZD401: not authenticated', 'the state needs a session');
SELECT is(pg_temp.set('anon', pg_temp.z('z1'), 'true'), 'ZD401: not authenticated', 'a change needs a session');
SELECT is(pg_temp.reveal('anon', pg_temp.z('z1')), 'ZD401: not authenticated', 'a reveal needs a session');
SELECT is(pg_temp.hides('anon', pg_temp.z('z1')), 'ZD401: not authenticated', 'the mask needs a session');
SELECT is(pg_temp.state(a, pg_temp.z('z1')), 'ZD403: forbidden', a || ' cannot read the state of Z1')
  FROM (VALUES ('marko'), ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.started('anon', pg_temp.z('z1')), 'ZD401: not authenticated', 'whether works have started needs a session');
SELECT is(pg_temp.started(a, pg_temp.z('z1')), 'ZD403: forbidden', a || ' is not told whether works of Z1 have started')
  FROM (VALUES ('marko'), ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.started('vesna', pg_temp.z(z)), 'ZD403: forbidden', 'nor is Vesna about ' || z)
  FROM (VALUES ('z2'), ('z3')) AS t(z);
SELECT is(pg_temp.started(a, 'NULL'), want, 'the question needs an assignment: ' || a)
  FROM (VALUES ('vesna', 'ZD422: invalid input'), ('anon', 'ZD401: not authenticated')) AS t(a, want);
SELECT is(pg_temp.set(a, pg_temp.z('z1'), 'true'), 'ZD403: forbidden', a || ' cannot turn on Z1')
  FROM (VALUES ('marko'), ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.reveal(a, pg_temp.z('z1')), 'ZD403: forbidden', a || ' cannot reveal Z1')
  FROM (VALUES ('marko'), ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.set('vesna', pg_temp.z('z2'), 'true'), 'ZD403: forbidden', 'Vesna does not teach K2');
SELECT is(pg_temp.set('vesna', pg_temp.z('z3'), 'true'), 'ZD403: forbidden', 'nor an assignment of another institution');
SELECT is(pg_temp.set('marko', pg_temp.z('zm1'), 'true'), 'ZD403: forbidden', 'a mentorship assignment has no anonymous grading');
SELECT is(pg_temp.state('marko', pg_temp.z('zm1')), 'ZD403: forbidden', 'nor a state');
SELECT is(pg_temp.set('vesna', quote_literal('00000000-0000-4000-8000-00000000dead') || '::uuid', 'true'),
  'ZD403: forbidden', 'a missing assignment is refused the same way');
SELECT is(pg_temp.set('vesna', 'NULL', 'true'), 'ZD422: invalid input', 'the assignment is not null');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'NULL'), 'ZD422: invalid input', 'the value is not null');
SELECT is(pg_temp.state('vesna', 'NULL'), 'ZD422: invalid input', 'the state needs an assignment');
SELECT is(pg_temp.reveal('vesna', 'NULL'), 'ZD422: invalid input', 'the reveal needs an assignment');
SELECT is(pg_temp.hides('vesna', 'NULL'), 'false', 'a null assignment hides nothing');
SELECT is((SELECT count(*) FROM collaboration.anonymous_grading_event), 0::bigint, 'no refusal leaves a row');

-- 4. Before any submission the course teacher turns it on and off; the same value is a retry.
SELECT is(pg_temp.reveal('vesna', pg_temp.z('z1')), 'ZD409: not hidden', 'nothing to reveal while off');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'false'), 'false', 'off again records nothing');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'true'), 'true', 'Vesna turns it on');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'true'), 'false', 'on again records nothing');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'false'), 'true', 'Vesna turns it off before any submission');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'true'), 'true', 'and on again');
SELECT is(pg_temp.state('vesna', pg_temp.z('z1')), 'hidden|vesna|-|0', 'the state names the teacher of the change');
SELECT is(pg_temp.hides('vesna', pg_temp.z('z1')), 'true', 'Vesna''s reads of Z1 leave the names out');
SELECT is(pg_temp.hides(a, pg_temp.z('z1')), 'false', a || ' is no teacher of Z1: no mask, no rows')
  FROM (VALUES ('marko'), ('ana'), ('iva'), ('tomo')) AS t(a);
SELECT is(pg_temp.hides('vesna', pg_temp.z('z2')), 'false', 'Z2 is not hidden for anyone');

-- 5. A seminar group teacher of K1 reads the state and is masked, but neither changes nor reveals.
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(
  (SELECT string_agg(pg_temp.ask('vesna', c), ' ' ORDER BY n) FROM unnest(ARRAY[
     $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$]) WITH ORDINALITY AS t (c, n)),
  'ok ok ok', 'Marko teaches Ana''s seminar group of K1');
SELECT is(pg_temp.state('marko', pg_temp.z('z1')), 'hidden|vesna|-|0', 'the group teacher reads the state');
SELECT is(pg_temp.hides('marko', pg_temp.z('z1')), 'true', 'and is masked');
SELECT is(pg_temp.set('marko', pg_temp.z('z1'), 'false'), 'ZD403: forbidden', 'but does not turn it off');
SELECT is(pg_temp.reveal('marko', pg_temp.z('z1')), 'ZD403: forbidden', 'nor reveal');
SELECT is(pg_temp.started('vesna', pg_temp.z('z1')), 'true', 'the teacher learns that works on Z1 have started');
SELECT is(pg_temp.started('marko', pg_temp.z('z1')), 'true', 'the group teacher learns the same');
SELECT is(pg_temp.started('marko', pg_temp.z('z2')), 'false', 'no work has started on Z2');

-- 5b. A team assignment is never graded anonymously (the teams list names every member): Marko,
-- course teacher of K2, cannot turn it on for Z2 while teams are on, nor teams on while hidden.
CREATE FUNCTION pg_temp.teams(p_actor text, p_on text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT enabled::text FROM app.set_assignment_team_setting(%s, %s, 2, 6, %L)',
    pg_temp.z('z2'), p_on, 'student_choice'))
$$;
SELECT is(pg_temp.teams('marko', 'true'), 'true', 'Marko turns teams on for Z2');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'ZD409: teams', 'no anonymous grading of a team assignment');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'false', 'off stays a retry with teams on');
SELECT is(pg_temp.teams('marko', 'false'), 'false', 'Marko turns teams off');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'true', 'then anonymous grading of Z2 is on');
SELECT is(pg_temp.teams('marko', 'true'), 'ZD409: anonymous grading', 'and teams cannot be turned on while hidden');
SELECT is(pg_temp.teams('marko', 'false'), 'false', 'teams off is still allowed while hidden');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'true', 'Marko turns anonymous grading of Z2 off');
SELECT is(pg_temp.teams('marko', 'true'), 'true', 'and teams can be on again');
SELECT is((SELECT string_agg(e.kind, ' ' ORDER BY e.id) FROM collaboration.anonymous_grading_event e
            WHERE e.assignment_id = pg_temp.id('z2')),
  'enabled disabled', 'the refused change left no row');

-- 5b2. Nor is an assignment whose teams exist while the team setting is off: a team with a member,
-- or a shared work of a team, holds until it is gone. An empty team names nobody.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
INSERT INTO ref VALUES ('team_z2', pg_temp.ask('marko', 'SELECT app.teacher_create_team({z2})::text'));
CREATE FUNCTION pg_temp.member(p_action text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('marko', format('SELECT app.teacher_team_member({z2}, {team_z2}, {ana}, %L)::text', p_action))
$$;
-- The answer with one more row in place; the row itself is undone, both tables only grow.
CREATE FUNCTION pg_temp.set_with(p_owner text, p_insert text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v text;
BEGIN
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_owner);
    EXECUTE p_insert;
    RESET ROLE;
    v := pg_temp.set('marko', pg_temp.z('z2'), 'true');
    RAISE EXCEPTION 'undo' USING ERRCODE = 'ZT001';
  EXCEPTION WHEN SQLSTATE 'ZT001' THEN
    NULL;
  END;
  RETURN v;
END
$$;
SELECT is(pg_temp.member('add'), '', 'Marko puts Ana on a team of Z2');
SELECT is(pg_temp.teams('marko', 'false'), 'false', 'Marko turns teams off with the team in place');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'ZD409: teams', 'no anonymous grading while a team has a member');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'false', 'off stays a retry with the team in place');
SELECT is(pg_temp.state('marko', pg_temp.z('z2')) LIKE 'off|%', true, 'Z2 is not hidden');
SELECT is((SELECT string_agg(e.kind, ' ' ORDER BY e.id) FROM collaboration.anonymous_grading_event e
            WHERE e.assignment_id = pg_temp.id('z2')),
  'enabled disabled', 'the refused change left no row');
SELECT is(pg_temp.teams('marko', 'true'), 'true', 'Marko turns teams on');
SELECT is(pg_temp.member('remove'), '', 'and takes Ana off the team');
SELECT is(pg_temp.teams('marko', 'false'), 'false', 'Marko turns teams off again');
SELECT is(pg_temp.set_with('ductus_identity', format(
  'INSERT INTO institution.work_team_document (institution_id, assignment_id, team_id, created_by) VALUES (%s, %s, %L, %s)',
  pg_temp.z('fak_a'), pg_temp.z('z2'), (SELECT val FROM ref WHERE name = 'team_z2'), pg_temp.z('ana'))),
  'ZD409: teams', 'no anonymous grading with a shared text of a team, even without members');
SELECT is(pg_temp.set_with('ductus_evidence', format(
  'INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id) VALUES (%L, %s, %s, %L, %s)',
  'doc-a', pg_temp.z('fak_a'), pg_temp.z('z2'), (SELECT val FROM ref WHERE name = 'team_z2'), pg_temp.z('ana'))),
  'ZD409: teams', 'no anonymous grading with a shared work of a team, even without members');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'true', 'an empty team does not stop it');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'true', 'Marko turns anonymous grading of Z2 off');
SELECT is(pg_temp.teams('marko', 'true'), 'true', 'and teams are on again');

-- 5c. Nor is an assignment with a round of peer review (its overview names every author): with
-- teams off again, a round cannot be set on Z2 while hidden, and Z2 with a round cannot be hidden.
CREATE FUNCTION pg_temp.round(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT reviews_per_student::text FROM app.set_peer_review_round_v2(%s, now() + interval %L, now() + interval %L, 1, %L::jsonb, false)',
    pg_temp.z('z2'), '1 day', '2 days', '[{"key":"jasnoca","label":"Jasnoća"}]'))
$$;
SELECT is(pg_temp.teams('marko', 'false'), 'false', 'Marko turns teams of Z2 off again');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'true', 'Z2 is graded anonymously');
SELECT is(pg_temp.round('marko'), 'ZD409: anonymous grading', 'no round of peer review while hidden');
SELECT is((SELECT count(*) FROM institution.peer_review_round WHERE assignment_id = pg_temp.id('z2')), 0::bigint,
  'the refused round left no row');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'true', 'Marko turns anonymous grading of Z2 off');
SELECT is(pg_temp.round('marko'), '1', 'then the round is set');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'true'), 'ZD409: peer review',
  'and an assignment with a round is not graded anonymously');
SELECT is(pg_temp.set('marko', pg_temp.z('z2'), 'false'), 'false', 'off stays a retry with a round');

-- 6. Ana submits doc-a on Z1 (as 337-work-grade.sql).
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
VALUES ('00000000-0000-4000-8000-000000420e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
        'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000420e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'false'), 'ZD409: submitted',
  'after a submission turning it off would reveal: refused');
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), 'true'), 'false', 'on again is still a retry');
SELECT is(pg_temp.state('vesna', pg_temp.z('z1')), 'hidden|vesna|-|1', 'one submitted work has no published grade');
SELECT is(pg_temp.reveal('vesna', pg_temp.z('z1')), 'ZD409: ungraded', 'no reveal before every grade is published');

-- A draft grade is not enough; a published one is.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a', '4', NULL, false)::text $$),
  'true', 'Vesna grades doc-a without publishing');
SELECT is(pg_temp.reveal('vesna', pg_temp.z('z1')), 'ZD409: ungraded', 'an unpublished grade does not count');
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'Vesna publishes the justification');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a', '4', NULL, true)::text $$),
  'true', 'and the grade');
SELECT is(pg_temp.state('vesna', pg_temp.z('z1')), 'hidden|vesna|-|0', 'every submitted work has a published grade');
SELECT is(pg_temp.reveal('marko', pg_temp.z('z1')), 'ZD403: forbidden', 'the group teacher still cannot reveal');

-- 7. The reveal: recorded once, with who and when; afterwards final and nothing is masked.
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, 'Vesna', 'Vesnić' FROM person p WHERE p.name = 'vesna'
ON CONFLICT (user_id) DO UPDATE SET given_name = excluded.given_name, family_name = excluded.family_name;
SELECT is(pg_temp.reveal('vesna', pg_temp.z('z1')), 'true', 'Vesna reveals the names');
SELECT is(pg_temp.reveal('vesna', pg_temp.z('z1')), 'false', 'a second reveal is a retry');
SELECT is(pg_temp.state('vesna', pg_temp.z('z1')), 'revealed|vesna|Vesna Vesnić|0', 'the state names who revealed');
SELECT is(pg_temp.state('marko', pg_temp.z('z1')), 'revealed|vesna|Vesna Vesnić|0', 'the group teacher reads it too');
SELECT is(pg_temp.hides(a, pg_temp.z('z1')), 'false', 'nothing is masked for ' || a || ' after the reveal')
  FROM (VALUES ('vesna'), ('marko')) AS t(a);
SELECT is(pg_temp.set('vesna', pg_temp.z('z1'), v), 'ZD409: revealed', 'after a reveal the setting is final (' || v || ')')
  FROM (VALUES ('true'), ('false')) AS t(v);

-- 8. The trail: every change, in order, with the teacher; never changed or removed.
SELECT is((SELECT string_agg(e.kind || ':' || p.name, ' ' ORDER BY e.id)
             FROM collaboration.anonymous_grading_event e JOIN person p ON p.id = e.actor_id
            WHERE e.assignment_id = pg_temp.id('z1')),
  'enabled:vesna disabled:vesna enabled:vesna revealed:vesna', 'the trail keeps every change and who made it');
SELECT is((SELECT count(*) FROM collaboration.anonymous_grading_event WHERE occurred_at IS NULL), 0::bigint,
  'every event has its time');
SELECT throws_ok($$ UPDATE collaboration.anonymous_grading_event SET kind = 'disabled' $$, 'ZD403', NULL,
  'the trail is not changed');
SELECT throws_ok($$ DELETE FROM collaboration.anonymous_grading_event $$, 'ZD403', NULL, 'nor removed');
SELECT throws_ok($$ TRUNCATE collaboration.anonymous_grading_event $$, 'ZD403', NULL, 'nor truncated');

SELECT * FROM finish();
ROLLBACK;
