-- OC-308 (20270102270000): the same window after the deadline for everyone. Only the teacher of the assignment
-- gives it, ahead of the deadline and never taking back promised time; a student of the assignment and its
-- teacher read it, anyone else the same not_found as for an assignment that does not exist (C-23). A submission
-- made in the window is in time. Synthetic rows only; everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Z1 gets a version 3 that opens tomorrow; Ana and Dora
-- acknowledge it. Dora gets her own document of Z1 (as 167).
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now() + interval '1 day',
          now() + interval '3 days', 'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'));
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 3, pg_temp.id(s), pg_temp.id('fak_a') FROM unnest(ARRAY['ana', 'dora']) AS s;
RESET ROLE;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('a'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('a'));
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes
) VALUES ('pkg-d', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-d', 'project-d',
          pg_temp.id('dora'), 'standard-v1', 2097152);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;


-- Time passes: a new version of Z1 with these times, acknowledged by both.
CREATE FUNCTION pg_temp.move(p_version integer, p_opens interval, p_due interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
    evidence_profile, import_allowed, created_by
  ) VALUES (pg_temp.id('z1'), p_version, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now() + p_opens,
            now() + p_due, 'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'));
  UPDATE institution.assignment SET current_version = p_version WHERE id = pg_temp.id('z1');
  INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
  SELECT pg_temp.id('z1'), p_version, pg_temp.id(s), pg_temp.id('fak_a') FROM unnest(ARRAY['ana', 'dora']) AS s;
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.set_window(p_actor text, p_assignment text, p_hours text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(window_hours::text, %L) FROM institution.set_assignment_deadline_window({%s}, %s)', '-', p_assignment, p_hours))
$$;
CREATE FUNCTION pg_temp.read_window(p_actor text, p_read text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome || coalesce(%L || window_hours, %L) || coalesce(%L || (due_at - now())::text, %L) FROM app.%s({%s})',
    ' ', '', ' due ', '', p_read, p_assignment))
$$;
CREATE FUNCTION pg_temp.bridge(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask_as('ductus_evidence', p_actor,
    format('SELECT app.student_deadline_window({%s})::text', p_assignment)), 'null')
$$;
CREATE FUNCTION pg_temp.record() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(coalesce(w.hours::text, '-'), ', ' ORDER BY w.change_seq), 'none')
    FROM institution.assignment_deadline_window w WHERE w.assignment_id = pg_temp.id('z1')
$$;
CREATE FUNCTION pg_temp.request(p_student text, p_document text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_student, format($q$ SELECT outcome FROM app.request_submission(%L, 1) $q$, p_document))
$$;
-- The requests of a student on Z1: the pinned deadline against now(), and whether the click was after it.
CREATE FUNCTION pg_temp.requests(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg((due_at - now())::text || CASE WHEN requested_at > due_at THEN ' late' ELSE ' in time' END, ', '), 'none')
    FROM evidence.submission_request WHERE principal_id = pg_temp.id(p_student) AND assignment_id = pg_temp.id('z1')
$$;

-- The table: forced RLS, no role but the owner; each function for its one role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the table has forced row security')
  FROM pg_class c WHERE c.oid = 'institution.assignment_deadline_window'::regclass;
SELECT ok(NOT has_table_privilege(r, 'institution.assignment_deadline_window', p), format('%s has no %s on the table', r, p))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT is(has_function_privilege(r, f.name, 'EXECUTE'), r = f.role, format('%s: %s', r, f.name))
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN (VALUES ('institution.set_assignment_deadline_window(uuid,integer)', 'ductus_app'),
                     ('app.my_assignment_deadline_window(uuid)', 'ductus_app'),
                     ('app.teacher_assignment_deadline_window(uuid)', 'ductus_app'),
                     ('app.student_deadline_window(uuid)', 'ductus_evidence'),
                     ('institution.deadline_window_of(uuid)', 'nobody'),
                     ('institution.reject_assignment_deadline_window_change()', 'nobody')) f (name, role);

-- Who sets: only the teacher of the assignment.
SELECT is(pg_temp.set_window(c.actor, c.assignment, '24'), c.result, format('%s cannot set %s', c.actor, c.assignment))
FROM (VALUES
  ('ana', 'z1', 'ZD403: forbidden'), ('dora', 'z1', 'ZD403: forbidden'), ('boris', 'z1', 'ZD403: forbidden'),
  ('marko', 'z1', 'ZD403: forbidden'), ('nina', 'z1', 'ZD403: forbidden'), ('petra', 'z1', 'ZD403: forbidden'),
  ('iva', 'z1', 'ZD403: forbidden'), ('tomo', 'z1', 'ZD403: forbidden'), ('vesna', 'z3', 'ZD403: forbidden'),
  ('vesna', 'nobody', 'ZD403: forbidden'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.set_window('vesna', 'z1', h), 'ZD422: invalid input', h || ' hours are invalid')
  FROM unnest(ARRAY['0', '-1', '337']) h;
SELECT is(pg_temp.set_window('vesna', 'z1', 'NULL'), '-', 'taking away a window that is not there is answered');
SELECT is(pg_temp.record(), 'none', 'and, like a refused call, writes nothing');

-- Before the assignment opens any change is allowed; the window in force again is not recorded twice.
SELECT is(pg_temp.set_window('vesna', 'z1', h), h, format('before the opening: %s hours', h))
  FROM unnest(ARRAY['336', '336', '48']) WITH ORDINALITY t (h, n) ORDER BY n;
SELECT is(pg_temp.set_window('vesna', 'z1', 'NULL'), '-', 'before the opening: taken away');
SELECT is(pg_temp.set_window('vesna', 'z1', '24'), '24', 'before the opening: 24 hours');
SELECT is(pg_temp.record(), '336, 48, -, 24', 'every change is on record once');

-- Who reads.
SELECT is(pg_temp.read_window(c.actor, 'my_assignment_deadline_window', c.assignment), c.result,
  format('student read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('ana', 'z1', 'found 24 due 3 days'), ('dora', 'z1', 'found 24 due 3 days'),
  ('ana', 'z2', 'not_found'), ('ana', 'z3', 'not_found'), ('ana', 'nobody', 'not_found'), ('tomo', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('vesna', 'z1', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.read_window(c.actor, 'teacher_assignment_deadline_window', c.assignment), c.result,
  format('teacher read: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES
  ('vesna', 'z1', 'found 24 due 3 days'),
  ('vesna', 'z3', 'not_found'), ('vesna', 'nobody', 'not_found'), ('marko', 'z1', 'not_found'), ('nina', 'z1', 'not_found'),
  ('petra', 'z1', 'not_found'), ('iva', 'z1', 'not_found'), ('ana', 'z1', 'not_found'), ('dora', 'z1', 'not_found'),
  ('boris', 'z1', 'not_found'), ('tomo', 'z1', 'not_found'), ('anon', 'z1', 'ZD401: not authenticated')
) AS c (actor, assignment, result);
SELECT is(pg_temp.bridge(c.actor, c.assignment), c.result, format('bridge: %s reads %s: %s', c.actor, c.assignment, c.result))
FROM (VALUES ('ana', 'z1', '24:00:00'), ('dora', 'z1', '24:00:00'), ('tomo', 'z3', '00:00:00'), ('ana', 'z3', 'null'),
             ('vesna', 'z1', 'null'), ('marko', 'z1', 'null'), ('boris', 'z1', 'null'), ('tomo', 'z1', 'null'),
             ('anon', 'z1', 'null')) AS c (actor, assignment, result);

-- Once it is open the promised time is never taken back.
SELECT pg_temp.move(4, '-1 day', '1 day');
SELECT is(pg_temp.set_window('vesna', 'z1', c.hours), c.result, format('open: %s hours: %s', c.hours, c.result))
FROM (VALUES ('12', 'ZD409: deadline window cannot change now'), ('NULL', 'ZD409: deadline window cannot change now'),
             ('24', '24'), ('36', '36')) AS c (hours, result);

-- After the deadline of everyone nothing changes any more, the window in force again is still answered.
SELECT pg_temp.move(5, '-3 days', '-1 day');
SELECT is(pg_temp.set_window('vesna', 'z1', c.hours), c.result, format('after the deadline: %s hours: %s', c.hours, c.result))
FROM (VALUES ('48', 'ZD409: deadline window cannot change now'), ('NULL', 'ZD409: deadline window cannot change now'),
             ('36', '36')) AS c (hours, result);
SELECT is(pg_temp.record(), '336, 48, -, 24, 36', 'only the lengthening was recorded');

-- Both commit revision 1 a day after the deadline, inside the window of 36 hours.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64), repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.call('dora', 'pkg-d', 'request-d1',
    pg_temp.descriptor(p_package=>'pkg-d', p_document=>'doc-d', p_segment=>'segment-d-1', p_session=>'capture-session-d'),
    0, repeat('a',64), repeat('e',64), repeat('b',64)),
  'reserved', 'fixture: Dora commits revision 1');

-- A submission in the window is in time, also where a late one is not allowed.
SELECT is(pg_temp.ask('vesna', 'SELECT late_submission_allowed::text FROM institution.set_late_submission_allowed({z1}, false)'),
  'false', 'Vesna does not allow late submission');
SELECT is(pg_temp.request('ana', 'doc-a'), 'requested', 'Ana submits in the window');
SELECT is(pg_temp.requests('ana'), '12:00:00 in time', 'her deadline is the end of the window and she is in time');

-- After the window the rule about late submission holds as before: refused, then allowed and late.
SELECT pg_temp.move(6, '-4 days', '-2 days');
SELECT is(pg_temp.request('dora', 'doc-d'), 'not_open', 'Dora is refused after the window');
SELECT is(pg_temp.requests('dora'), 'none', 'and nothing is written');
-- Her own extension moves her deadline and the same window follows it.
SELECT is(pg_temp.ask('vesna', $$ SELECT (due_at - now())::text FROM institution.extend_assignment_deadline(
            {z1}, {dora}, now() - interval '1 day', 'justified') $$), '-1 days', 'Vesna extends Dora''s deadline by a day');
SELECT is(pg_temp.read_window('dora', 'my_assignment_deadline_window', 'z1'), 'found 36 due -1 days', 'Dora reads her own deadline');
SELECT is(pg_temp.read_window('ana', 'my_assignment_deadline_window', 'z1'), 'found 36 due -2 days', 'Ana the one of everyone');
SELECT is(pg_temp.request('dora', 'doc-d'), 'requested', 'Dora submits in the window of her extended deadline');
SELECT is(pg_temp.requests('dora'), '12:00:00 in time', 'and is in time');

-- The record never changes, not even for its owner.
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', stmt), 'ZD409: assignment deadline window is immutable', what)
FROM (VALUES
  ('UPDATE institution.assignment_deadline_window SET hours = 1', 'a row cannot be updated'),
  ('DELETE FROM institution.assignment_deadline_window', 'a row cannot be deleted'),
  ('TRUNCATE institution.assignment_deadline_window', 'the table cannot be truncated')
) AS t (stmt, what);

SELECT * FROM finish();
ROLLBACK;
