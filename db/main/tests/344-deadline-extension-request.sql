-- STU-PRODUZENJE-ZAHTJEV (Ductus#2071): the student asks for a longer deadline with a reason from
-- the closed list and a short note, reads the own requests, and the teacher of the assignment lists
-- them and approves or declines. Every cell of the four RPCs of 20261223010000, of the reason id of
-- institution.deadline_request and of the trail audit.deadline_request_event is here: privileges and
-- forced RLS, only the student of the assignment asks and only while the deadline in force lasts,
-- one open request of either kind, only the teacher of the assignment reads and decides, the trail
-- of every request whichever route made it, no change and no removal of the trail but with the
-- requests by the retention role. Every person, course and date is invented (fixtures/institution.inc:
-- Z1 of K1 is due in 30 days, Vesna teaches K1, Marko K2, Ana and Dora study in K1, Iva administers
-- fak-a, Petra and Tomo are of fak-b); Z4 of K1 below is already past its deadline.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(255);

CREATE TEMP TABLE req (name text PRIMARY KEY, id text);
GRANT SELECT ON req TO PUBLIC;

-- The id of a new request of the new route, or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.ext(p_actor text, p_assignment text, p_reason_id text, p_note text, p_days integer)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM institution.request_deadline_extension(%s, %L, %L, now() + interval %L)',
      p_assignment, p_reason_id, p_note, p_days || ' days')) AS r) x
$$;
-- The id of a new request of the old route (NF-S-PRODULJ-SRV), or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.old_ask(p_actor text, p_assignment text, p_kind text, p_days integer, p_reason text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM institution.request_deadline_change(%s, %L, now() + interval %L, %L)',
      p_assignment, p_kind, p_days || ' days', p_reason)) AS r) x
$$;
-- The state after a decision of the new route, or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.dec(p_actor text, p_request text, p_decision text, p_reason_id text, p_response text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT state FROM institution.decide_deadline_extension_request({z1}, %L, %L, %L, %L)',
      (SELECT id FROM req WHERE name = p_request), p_decision, p_reason_id, p_response)) AS r) x
$$;
CREATE FUNCTION pg_temp.old_decide(p_actor text, p_request text, p_decision text, p_reason_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT state FROM institution.decide_deadline_request({z1}, %L, %L, %L, NULL)',
      (SELECT id FROM req WHERE name = p_request), p_decision, p_reason_id)) AS r) x
$$;
CREATE FUNCTION pg_temp.withdraw(p_actor text, p_request text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT state FROM institution.withdraw_deadline_request({z1}, %L)',
      (SELECT id FROM req WHERE name = p_request))) AS r) x
$$;
-- The trail of a request as "action:actor" in the order written.
CREATE FUNCTION pg_temp.trail(p_request text) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(e.action || ':' || coalesce((SELECT p.name FROM person p WHERE p.id = e.actor_id), '?'), ','
                    ORDER BY e.seq)
    FROM audit.deadline_request_event e WHERE e.request_id = (SELECT id::uuid FROM req WHERE name = p_request)
$$;

-- Z4 of K1: its deadline passed yesterday.
INSERT INTO ref VALUES ('z4', '00000000-0000-4000-8000-0000000000a4');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES ('00000000-0000-4000-8000-0000000000a4', pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by, institution_id, work_language
) VALUES ('00000000-0000-4000-8000-0000000000a4', 1, 'Z4', 'Upute za izmišljeni zadatak.', 'essay',
          now() - interval '10 days', now() - interval '1 day', 'partially_allowed', '{proofreading}', 'extended',
          true, pg_temp.id('vesna'), pg_temp.id('fak_a'), 'hr');

-- 1. Catalogue: forced RLS, owner only, the nine RPCs for the web role only.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'audit.deadline_request_event'::regclass),
  't|t|ductus_identity', 'the trail belongs to the identity role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
    AND has_table_privilege(r.oid, 'audit.deadline_request_event', p)
) AND NOT has_table_privilege('public', 'audit.deadline_request_event', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'no role but the owner holds a privilege on the trail');
SELECT is((SELECT string_agg(polname || ' ' || polroles::regrole[]::text, ', ') FROM pg_policy
            WHERE polrelid = 'audit.deadline_request_event'::regclass),
  'deadline_request_event_owner {ductus_identity}', 'the only policy is the owner''s');
SELECT is(
  (SELECT string_agg(r || ' ' || f, ', ' ORDER BY r, f)
     FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth', 'public']) r
     CROSS JOIN unnest(ARRAY['institution.request_deadline_extension(uuid,text,text,timestamptz)',
                             'institution.request_deadline_extension(uuid,text,text,text,timestamptz,uuid)',
                             'institution.withdraw_deadline_extension_request(uuid,uuid)',
                             'institution.student_deadline_extension_requests(uuid)',
                             'institution.deadline_extension_requests(uuid)',
                             'institution.decide_deadline_extension_request(uuid,uuid,text,text,text)',
                             'institution.student_deadline_extension_requests_v2(uuid)',
                             'institution.deadline_extension_requests_v2(uuid)',
                             'institution.decide_deadline_extension_request_v2(uuid,uuid,text,text,text,text)',
                             'institution.deadline_request_trail()',
                             'audit.deadline_request_event_guard()']) f
    WHERE has_function_privilege(r, f, 'EXECUTE')),
  'ductus_app institution.deadline_extension_requests(uuid), '
    || 'ductus_app institution.deadline_extension_requests_v2(uuid), '
    || 'ductus_app institution.decide_deadline_extension_request(uuid,uuid,text,text,text), '
    || 'ductus_app institution.decide_deadline_extension_request_v2(uuid,uuid,text,text,text,text), '
    || 'ductus_app institution.request_deadline_extension(uuid,text,text,text,timestamptz,uuid), '
    || 'ductus_app institution.request_deadline_extension(uuid,text,text,timestamptz), '
    || 'ductus_app institution.student_deadline_extension_requests(uuid), '
    || 'ductus_app institution.student_deadline_extension_requests_v2(uuid), '
    || 'ductus_app institution.withdraw_deadline_extension_request(uuid,uuid)',
  'the nine RPCs are for the web role only; the trigger functions for nobody');
SELECT is((SELECT data_type FROM information_schema.columns
            WHERE table_schema = 'institution' AND table_name = 'deadline_request' AND column_name = 'reason_id'),
  'text', 'the request has a reason id column');

-- 2. Asking: only a student of the assignment, one answer for every refusal.
INSERT INTO req SELECT 'a1', pg_temp.ext('ana', '{z1}', 'justified', '  Bolest u obitelji.  ', 40);
SELECT ok((SELECT id FROM req WHERE name = 'a1') ~ '^[0-9a-f-]{36}$', 'Ana asks for a longer deadline on Z1');
SELECT is((SELECT format('%s|%s|%s|%s|%s', reason_id, reason, state, kind, (proposed_at = now() + interval '40 days')::text)
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a1')),
  'justified|Bolest u obitelji.|pending|extension|true', 'the reason id and the trimmed note are kept, the request is pending');
SELECT is((SELECT institution_id = pg_temp.id('fak_a') AND student_id = pg_temp.id('ana')
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a1')),
  true, 'the student and the institution come from the session');
SELECT is(pg_temp.ask('dora', $$ SELECT format('%s|%s|%s|%s', reason_id, note, state, (response IS NULL)::text)
            FROM institution.request_deadline_extension({z1}, 'technical', ' Kvar računala. ', now() + interval '41 days') $$),
  'technical|Kvar računala.|pending|true', 'the call returns the pending request with the reason id and the trimmed note');
INSERT INTO req SELECT 'd1', id::text FROM institution.deadline_request WHERE student_id = pg_temp.id('dora');
SELECT is(pg_temp.ext(a.name, '{z1}', 'justified', 'Razlog.', 40), 'ZD403', a.name || ' is no student of Z1 and cannot ask')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ext('anon', '{z1}', 'justified', 'Razlog.', 40), 'ZD401', 'without a session nothing is asked');
SELECT is(pg_temp.ext('ana', '{z3}', 'justified', 'Razlog.', 40), 'ZD403', 'Ana cannot ask on another institution''s assignment');
SELECT is(pg_temp.ext('ana', '''00000000-0000-4000-8000-00000000ffff''', 'justified', 'Razlog.', 40), 'ZD403',
  'an unknown assignment is the same refusal');

-- Deadline in force: asking is only for a deadline that has not passed.
SELECT is(pg_temp.ext('ana', '{z4}', 'justified', 'Razlog.', 40), 'ZD410', 'a deadline that has passed is refused');
SELECT is(pg_temp.ext('ana', '{z4}', 'justified', 'Razlog.', -5), 'ZD410', 'and before the proposed time is checked');

-- One open request of either kind per student and assignment.
SELECT is(pg_temp.ext('ana', '{z1}', 'technical', 'Opet.', 50), 'ZD409', 'a second pending extension request is refused');
SELECT is(pg_temp.old_ask('ana', '{z1}', 'late_exception', 45, 'Kasnim.'), 'ZD409',
  'a pending extension request of the new route also blocks a late-submission request of the old route');
INSERT INTO req SELECT 'late', pg_temp.old_ask('boris', '{z1}', 'late_exception', 45, 'Nije student.');
SELECT is((SELECT id FROM req WHERE name = 'late'), 'ZD403', 'Boris, in no course, cannot make a late-submission request');
DELETE FROM req WHERE name = 'late';
SELECT is(pg_temp.old_decide('vesna', 'd1', 'decline', NULL), 'declined', 'Vesna declines Dora''s first request, so nothing is open for Dora');
INSERT INTO req SELECT 'd_late', pg_temp.old_ask('dora', '{z1}', 'late_exception', 45, 'Tehnički problem.');
SELECT ok((SELECT id FROM req WHERE name = 'd_late') ~ '^[0-9a-f-]{36}$', 'Dora makes a late-submission request of the old route');
SELECT is(pg_temp.ext('dora', '{z1}', 'justified', 'Još jedan.', 50), 'ZD409', 'a pending late-submission request also blocks an extension request');

-- Input: reason from the closed list, a note of 1 to 500 characters, a time later than the deadline in force.
SELECT is(pg_temp.ask('ana', format($$ SELECT id::text FROM institution.request_deadline_extension({z1}, %L, %L, now() + interval %L) $$,
          k.reason_id, k.note, k.days || ' days')) ~ '^ZD422', true, k.what)
FROM (VALUES ('all', 'Razlog.', 40, 'the reason all is not a reason of a student'),
             ('other', 'Razlog.', 40, 'an unknown reason is refused'),
             (NULL, 'Razlog.', 40, 'a missing reason is refused'),
             ('justified', '', 40, 'an empty note is refused'),
             ('justified', E' \t\n ', 40, 'a blank note is refused'),
             ('justified', NULL, 40, 'a missing note is refused'),
             ('justified', repeat('x', 501), 40, 'a note over 500 characters is refused'),
             ('justified', 'Razlog.', 30, 'the deadline itself is no later time'),
             ('justified', 'Razlog.', 20, 'a time before the deadline is refused'),
             ('justified', 'Razlog.', -2, 'a time in the past is refused')) AS k (reason_id, note, days, what);
SELECT is(pg_temp.ask('ana', $$ SELECT id::text FROM institution.request_deadline_extension({z1}, 'justified', 'Razlog.', 'infinity') $$),
  'ZD422: invalid input', 'an infinite time is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT id::text FROM institution.request_deadline_extension({z1}, 'justified', 'Razlog.', NULL) $$),
  'ZD422: invalid input', 'a missing time is refused');
SELECT is((SELECT count(*)::int FROM institution.deadline_request), 3, 'refusals wrote nothing');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 4, 'and left nothing in the trail');

-- 3. Reading: the student only the own extension requests; the teacher of the assignment those of the extension kind.
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.student_deadline_extension_requests({z1})'), '1',
  'Ana reads her one request');
SELECT is(pg_temp.ask('ana', $$ SELECT reason_id || '|' || note || '|' || state FROM institution.student_deadline_extension_requests({z1}) $$),
  'justified|Bolest u obitelji.|pending', 'with its reason id, note and state');
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(note || ':' || state, ',' ORDER BY created_at) FROM institution.student_deadline_extension_requests({z1}) $$),
  'Kvar računala.:declined', 'Dora reads only her own, and not her late-submission request');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM institution.student_deadline_extension_requests({z1}) WHERE note LIKE 'Bolest%' $$), '0',
  'Ana''s note never reaches Dora');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.student_deadline_extension_requests({z1})'), 'ZD403: forbidden',
  a.name || ' is no student of Z1 and reads nothing')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.student_deadline_extension_requests({z1})'),
  'ZD401: not authenticated', 'no session, no list');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_extension_requests({z1})'), '2',
  'Vesna, the teacher of Z1, reads the two requests of the extension kind and not the late-submission one');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(reason_id || '|' || note || '|' || state, ',' ORDER BY created_at)
                                    FROM institution.deadline_extension_requests({z1}) $$),
  'justified|Bolest u obitelji.|pending,technical|Kvar računala.|declined', 'with their reason ids, notes and states');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.deadline_extension_requests({z1})'), 'ZD403: forbidden',
  a.name || ' is not the teacher of Z1 and reads nothing')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.deadline_extension_requests({z1})'),
  'ZD401: not authenticated', 'no session, no teacher''s list');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_extension_requests({z3})'), 'ZD403: forbidden',
  'Vesna reads nothing of another institution''s assignment');

-- 4. Deciding: only the teacher of the assignment, only an extension request; a refusal changes nothing.
SELECT is(pg_temp.dec(a.name, 'a1', 'approve', 'justified', NULL), 'ZD403', a.name || ' cannot decide on Z1')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.dec('anon', 'a1', 'approve', 'justified', NULL), 'ZD401', 'no session, no decision');
SELECT is(pg_temp.ask('vesna', $$ SELECT state FROM institution.decide_deadline_extension_request({z1}, '00000000-0000-4000-8000-00000000ffff', 'decline', NULL, NULL) $$),
  'ZD403: forbidden', 'an unknown request is the same refusal');
SELECT is(pg_temp.dec('vesna', 'd_late', 'approve', 'justified', NULL), 'ZD403',
  'a late-submission request is not one of these: Vesna cannot decide on it here');
SELECT is(pg_temp.dec('vesna', 'd_late', 'decline', NULL, NULL), 'ZD403', 'nor decline it here');
SELECT is((SELECT state FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'd_late')),
  'pending', 'it stays pending');
SELECT is(pg_temp.dec('vesna', 'a1', d.decision, d.reason_id, d.response), 'ZD422', d.what)
FROM (VALUES ('maybe', NULL, NULL, 'an unknown decision is refused'),
             ('approve', 'all', NULL, 'the reason all is not for one student'),
             ('approve', 'other', NULL, 'an unknown reason is refused'),
             ('decline', 'justified', NULL, 'a decline carries no reason id'),
             ('decline', NULL, repeat('x', 501), 'a response over 500 characters is refused')) AS d (decision, reason_id, response, what);
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE state = 'pending'), 2, 'the two open requests are still pending');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 0, 'and no extension was made');

-- 4b. ARH-E1b, the v2 functions: both kinds with the kind, for the same people as above. Here the
-- late-submission request d_late of the old route is pending beside the extension requests.
CREATE FUNCTION pg_temp.dec2(p_actor text, p_request text, p_kind text, p_decision text, p_reason_id text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT kind || ''|'' || state FROM institution.decide_deadline_extension_request_v2({z1}, %L, %L, %L, %L, NULL)',
      (SELECT id FROM req WHERE name = p_request), p_kind, p_decision, p_reason_id)) AS r) x
$$;
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(kind || ':' || note || ':' || state, ',' ORDER BY created_at)
                                   FROM institution.student_deadline_extension_requests_v2({z1}) $$),
  'extension:Kvar računala.:declined,late_exception:Tehnički problem.:pending', 'v2: Dora reads only her own, of either kind');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.student_deadline_extension_requests_v2({z1})'), 'ZD403: forbidden',
  'v2: ' || a.name || ' is no student of Z1 and reads nothing')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.student_deadline_extension_requests_v2({z1})'),
  'ZD401: not authenticated', 'v2: no session, no list');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(kind || '|' || coalesce(reason_id, '-') || '|' || note || '|' || state, ',' ORDER BY created_at)
                                    FROM institution.deadline_extension_requests_v2({z1}) $$),
  'extension|justified|Bolest u obitelji.|pending,extension|technical|Kvar računala.|declined,late_exception|-|Tehnički problem.|pending',
  'v2: Vesna reads the three requests with their kinds, reason ids, notes and states');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.deadline_extension_requests_v2({z1})'), 'ZD403: forbidden',
  'v2: ' || a.name || ' is not the teacher of Z1 and reads nothing')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.deadline_extension_requests_v2({z1})'),
  'ZD401: not authenticated', 'v2: no session, no teacher''s list');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_extension_requests_v2({z3})'), 'ZD403: forbidden',
  'v2: Vesna reads nothing of another institution''s assignment');
SELECT is(pg_temp.dec2(a.name, 'd_late', 'late_exception', 'approve', 'justified'), 'ZD403', 'v2: ' || a.name || ' cannot decide on Z1')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.dec2('anon', 'd_late', 'late_exception', 'approve', 'justified'), 'ZD401', 'v2: no session, no decision');
SELECT is(pg_temp.ask('vesna', $$ SELECT state FROM institution.decide_deadline_extension_request_v2({z1}, '00000000-0000-4000-8000-00000000ffff', 'extension', 'decline', NULL, NULL) $$),
  'ZD403: forbidden', 'v2: an unknown request is the same refusal');
SELECT is(pg_temp.dec2('vesna', k.request, k.kind, 'decline', NULL), 'ZD403', 'v2: ' || k.what)
FROM (VALUES ('d_late', 'extension', 'a late-submission request is not decided as an extension'),
             ('a1', 'late_exception', 'nor an extension request as a late submission'),
             ('a1', 'other', 'nor as an unknown kind'),
             ('a1', NULL, 'nor without a kind')) AS k (request, kind, what);
SELECT is(pg_temp.dec2('vesna', 'd_late', 'late_exception', 'approve', NULL), 'ZD422',
  'v2: a late-submission request of the old route has no reason id: approving it without one is refused');
SELECT is(pg_temp.dec2('vesna', 'd_late', 'late_exception', 'approve', 'all'), 'ZD422', 'v2: nor with the reason all');
SELECT is((SELECT string_agg(state, ',') FROM institution.deadline_request WHERE id::text IN (SELECT id FROM req WHERE name IN ('a1', 'd_late'))),
  'pending,pending', 'v2: both requests stay pending');

-- A request of the old route has no reason id: the approval has none to take.
INSERT INTO req SELECT 't_old', pg_temp.old_ask('ana', '{z1}', 'extension', 99, 'Staro.');
SELECT is((SELECT id FROM req WHERE name = 't_old'), 'ZD409', 'Ana has an open request, so the old route refuses her too');
SELECT is(pg_temp.dec('vesna', 'a1', 'decline', NULL, '  Ne.  '), 'declined', 'Vesna declines Ana''s first request');
INSERT INTO req SELECT 'a_old', pg_temp.old_ask('ana', '{z1}', 'extension', 45, 'Staro.');
SELECT ok((SELECT id FROM req WHERE name = 'a_old') ~ '^[0-9a-f-]{36}$', 'Ana asks by the old route');
SELECT is((SELECT reason_id FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_old')), NULL,
  'that request has no reason id');
SELECT is(pg_temp.dec('vesna', 'a_old', 'approve', NULL, NULL), 'ZD422', 'approving it without a reason id is refused');
SELECT is((SELECT state FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_old')), 'pending',
  'and it stays pending');
SELECT is(pg_temp.dec('vesna', 'a_old', 'decline', NULL, NULL), 'declined', 'it can be declined');

-- Approval with the student's reason: the extension is made, the deadline in force moves.
INSERT INTO req SELECT 'a2', pg_temp.ext('ana', '{z1}', 'agreement', 'Dogovor s nastavnicom.', 60);
SELECT ok((SELECT id FROM req WHERE name = 'a2') ~ '^[0-9a-f-]{36}$', 'Ana may ask again once nothing is open');
SELECT is(pg_temp.dec('vesna', 'a2', 'approve', NULL, '  U redu.  '), 'approved', 'Vesna approves with no reason id of her own');
SELECT is((SELECT format('%s|%s|%s|%s|%s', r.state, e.reason_id, e.student_id = pg_temp.id('ana'),
                         e.created_by = pg_temp.id('vesna'), e.id = r.extension_id)
             FROM institution.deadline_request r, institution.deadline_extension e
            WHERE r.id = (SELECT id::uuid FROM req WHERE name = 'a2') AND e.id = r.extension_id),
  'approved|agreement|t|t|t', 'the extension is Ana''s, with the student''s reason, the teacher as author, named by the request');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('ana')), now() + interval '60 days',
  'Ana''s deadline in force is the proposed time');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('dora')), now() + interval '30 days',
  'Dora''s deadline is unchanged');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(state || '|' || coalesce(response, '-'), ',' ORDER BY created_at)
                                  FROM institution.student_deadline_extension_requests({z1}) $$),
  'declined|Ne.,declined|-,approved|U redu.', 'Ana reads her three requests, oldest first, with the trimmed responses');
SELECT is(pg_temp.ask('vesna', $$ SELECT (decided_by = {vesna}::uuid)::text || '|' || (extension_id IS NOT NULL)
                                    FROM institution.deadline_extension_requests({z1}) WHERE state = 'approved' $$),
  'true|true', 'the teacher''s list names the deciding teacher and the extension');
SELECT is(pg_temp.dec('vesna', 'a2', 'decline', NULL, NULL), 'ZD409', 'a decided request cannot be decided again');
SELECT is(pg_temp.dec('vesna', 'a1', 'approve', 'justified', NULL), 'ZD409', 'nor a declined one approved');
SELECT is(pg_temp.withdraw('ana', 'a2'), 'ZD409', 'nor an approved one withdrawn');

-- The teacher's own reason overrides the student's.
INSERT INTO req SELECT 'a3', pg_temp.ext('ana', '{z1}', 'technical', 'Treći put.', 70);
SELECT is(pg_temp.dec('vesna', 'a3', 'approve', 'justified', NULL), 'approved', 'Vesna approves with a reason of her own');
SELECT is((SELECT format('%s|%s|%s', r.reason_id, e.reason_id, e.due_at = r.proposed_at)
             FROM institution.deadline_request r JOIN institution.deadline_extension e ON e.id = r.extension_id
            WHERE r.id = (SELECT id::uuid FROM req WHERE name = 'a3')),
  'technical|justified|t', 'the extension takes her reason, the request keeps the student''s');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 2, 'two extensions in all');

-- A note of exactly 500 characters is accepted; the deadline in force is now Ana's extended one.
SELECT is(pg_temp.ext('ana', '{z1}', 'agreement', repeat('x', 500), 71) ~ '^[0-9a-f-]{36}$', true,
  'a note of exactly 500 characters is accepted');
SELECT is(pg_temp.ext('dora', '{z1}', 'agreement', 'Razlog.', 50), 'ZD409', 'Dora still has her late-submission request open');
INSERT INTO req SELECT 'a4', id::text FROM institution.deadline_request
  WHERE student_id = pg_temp.id('ana') AND state = 'pending';
SELECT is((SELECT length(reason) FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a4')), 500,
  'the note of 500 characters is kept whole');
SELECT is(pg_temp.dec('vesna', 'a4', 'decline', NULL, NULL), 'declined', 'the extension request of the new route is declined without a reason id');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('ana')), now() + interval '70 days',
  'a decline leaves the deadline as it was');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 2, 'and makes no extension');
SELECT is((SELECT count(*)::int FROM institution.deadline_request
            WHERE id = (SELECT id::uuid FROM req WHERE name = 'a4') AND extension_id IS NULL), 1, 'a declined request names no record');

-- 5. The trail: every request has its events, whichever route wrote it.
SELECT is(pg_temp.trail('a1'), 'requested:ana,declined:vesna', 'the first request: requested by Ana, declined by Vesna');
SELECT is(pg_temp.trail('a_old'), 'requested:ana,declined:vesna', 'the old route''s request has its trail too');
SELECT is(pg_temp.trail('a2'), 'requested:ana,approved:vesna', 'an approval is written with the teacher as the actor');
SELECT is(pg_temp.trail('d1'), 'requested:dora,declined:vesna', 'Dora''s first request');
SELECT is(pg_temp.trail('d_late'), 'requested:dora', 'a pending late-submission request has only its requested event');
SELECT is(pg_temp.old_decide('vesna', 'd_late', 'decline', NULL), 'declined', 'Vesna declines Dora''s late-submission request by the old route');
SELECT is(pg_temp.trail('d_late'), 'requested:dora,declined:vesna', 'whose trail is written by the old route as well');
INSERT INTO req SELECT 'd3', pg_temp.ext('dora', '{z1}', 'justified', 'Povlačim.', 40);
SELECT is(pg_temp.withdraw('dora', 'd3'), 'withdrawn', 'Dora withdraws her own request');
SELECT is(pg_temp.trail('d3'), 'requested:dora,withdrawn:dora', 'the student is the actor of the withdrawal');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event e JOIN institution.deadline_request r ON r.id = e.request_id
            WHERE (e.action = 'requested' AND e.occurred_at = r.created_at)
               OR (e.action <> 'requested' AND e.action = r.state AND e.occurred_at = r.decided_at)), 16,
  'every event has the time of the request or of its decision');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 16, 'no other events: eight requests, eight decisions');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event e JOIN institution.deadline_request r ON r.id = e.request_id
            WHERE e.kind = r.kind AND e.student_id = r.student_id AND e.assignment_id = r.assignment_id
              AND e.institution_id = r.institution_id), 16, 'each carries the kind, the student, the assignment and the institution');
SELECT is((SELECT string_agg(DISTINCT e.action, ',' ORDER BY e.action) FROM audit.deadline_request_event e),
  'approved,declined,requested,withdrawn', 'all four actions occur');

-- 6. Append only: the trail changes and loses nothing, and the web role cannot reach it.
SELECT throws_ok($$ UPDATE audit.deadline_request_event SET actor_id = student_id $$, 'ZD403', 'deadline request event is append-only',
  'a trail row cannot be changed');
SELECT throws_ok($$ DELETE FROM audit.deadline_request_event $$, 'ZD403', 'deadline request event is append-only',
  'a trail row cannot be removed');
SELECT throws_ok($$ TRUNCATE audit.deadline_request_event $$, 'ZD403', 'deadline request event is append-only',
  'the trail cannot be truncated');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM audit.deadline_request_event'), '42501: permission denied for schema audit',
  'the web role cannot read the trail');
SELECT matches(pg_temp.ask('vesna', $$ INSERT INTO audit.deadline_request_event (institution_id, assignment_id, student_id, request_id, kind, action, actor_id, occurred_at)
  VALUES ({fak_a}, {z1}, {ana}, {z1}, 'extension', 'requested', {ana}, now())::text $$), '^42', 'nor write to it');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 16, 'the trail is whole');

-- 7. The reason id is fixed at the request; a request changes once, out of pending.
INSERT INTO req SELECT 'g1', pg_temp.ext('ana', '{z1}', 'justified', 'Za zaštitu.', 80);
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET reason_id = 'technical' WHERE id = %L $$, (SELECT id FROM req WHERE name = 'g1')),
  'ZD403', NULL, 'the reason id cannot be changed while pending');
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET state = 'declined', decided_at = now(), reason_id = 'technical' WHERE id = %L $$,
  (SELECT id FROM req WHERE name = 'g1')), 'ZD403', NULL, 'nor with the decision');
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET state = 'declined', decided_at = now(), reason_id = NULL WHERE id = %L $$,
  (SELECT id FROM req WHERE name = 'g1')), 'ZD403', NULL, 'nor taken away');
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET reason_id = 'technical' WHERE id = %L $$, (SELECT id FROM req WHERE name = 'a2')),
  'ZD403', NULL, 'nor changed on a decided request');
SELECT throws_ok(format($$ DO $do$ BEGIN
    INSERT INTO institution.deadline_request (institution_id, assignment_id, student_id, kind, proposed_at, reason, reason_id)
    VALUES (%L, %L, %L, 'late_exception', now() + interval '99 days', 'Razlog.', 'justified');
    RAISE EXCEPTION 'inserted' USING ERRCODE = 'ZX001';
  END $do$ $$, pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')), 'ZX001', NULL,
  'a late-submission request may carry a reason id: the check passes (the probe row is rolled back)');
SELECT throws_ok(format($$ INSERT INTO institution.deadline_request (institution_id, assignment_id, student_id, kind, proposed_at, reason, reason_id)
  VALUES (%L, %L, %L, 'late_exception', now() + interval '99 days', 'Razlog.', 'other') $$,
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')), '23514', NULL, 'not an unknown reason id');
SELECT throws_ok(format($$ INSERT INTO institution.deadline_request (institution_id, assignment_id, student_id, kind, proposed_at, reason, reason_id)
  VALUES (%L, %L, %L, 'extension', now() + interval '99 days', 'Razlog.', 'all') $$,
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')), '23514', NULL, 'nor the reason all');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 17, 'a refused change leaves no event; the one request has its own');
SELECT is(pg_temp.trail('g1'), 'requested:ana', 'only requested');

-- 8. Retention (D-12): the trail goes with the requests, only through app.delete_deadline_requests.
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z3'), pg_temp.id('ana'));
SELECT app.delete_deadline_requests('00000000-0000-4000-8000-00000000ffff', NULL);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 17,
  'a delete of another assignment or an unknown one removes no event');
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z1'), pg_temp.id('ana'));
RESET ROLE;
SELECT is((SELECT string_agg(DISTINCT p.name, ',') FROM audit.deadline_request_event e JOIN person p ON p.id = e.student_id),
  'dora', 'Ana''s events are gone with her requests; Dora''s stay');
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 6, 'Dora''s three requests keep their six events');
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE student_id = pg_temp.id('ana')), 0, 'no request of Ana''s is left');
SELECT is(current_setting('ductus.deadline_request_purge', true), '', 'the delete leaves no mark in the transaction');
SELECT throws_ok($$ DELETE FROM audit.deadline_request_event $$, 'ZD403', 'deadline request event is append-only',
  'after it a plain delete of the trail is refused again');
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z1'), NULL);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM audit.deadline_request_event), 0, 'with no student every event of the assignment goes');
SELECT is((SELECT count(*)::int FROM institution.deadline_request), 0, 'with every request');

-- 9. Both routes take the same lock of the student and the assignment before they look for an open
-- request, so two concurrent asks, by either route, cannot both find none (Z4 is Dora's alone here).
CREATE FUNCTION pg_temp.ask_locked(p_assignment text, p_student text) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM pg_locks l
                  WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted AND l.objsubid = 1
                    AND ((l.classid::bigint << 32) | l.objid::bigint)
                        = hashtextextended('deadline_request:' || pg_temp.id(p_assignment) || ':' || pg_temp.id(p_student), 0))
$$;
SELECT is(pg_temp.ask_locked('z4', 'dora'), false, 'nothing holds the lock of Dora on Z4 yet');
SELECT ok(pg_temp.old_ask('dora', '{z4}', 'late_exception', 5, 'Kasnim.') ~ '^[0-9a-f-]{36}$',
  'Dora makes a late-submission request on Z4 by the old route');
SELECT is(pg_temp.ask_locked('z4', 'dora'), true, 'the old route took the lock of the new one');
SELECT is(pg_temp.old_ask('dora', '{z4}', 'extension', 6, 'Još.'), 'ZD409',
  'and the old route itself now holds one open request of either kind');

-- 10. ARH-E1b: either kind with a reason of N-13 and an optional key, and the withdrawal of the new
-- route. Z1 has no request left; Dora's deadline on Z1 is in 30 days.
CREATE FUNCTION pg_temp.ask6(p_actor text, p_kind text, p_reason_id text, p_note text, p_days integer, p_key text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM institution.request_deadline_extension({z1}, %L, %L, %L, now() + interval %L, %L)',
      p_kind, p_reason_id, p_note, p_days || ' days', p_key)) AS r) x
$$;
CREATE FUNCTION pg_temp.wd(p_actor text, p_request text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT kind || ''|'' || state FROM institution.withdraw_deadline_extension_request({z1}, %L)',
      (SELECT id FROM req WHERE name = p_request))) AS r) x
$$;
SELECT is(pg_temp.ask6('dora', 'other', 'technical', 'Razlog.', 40, NULL), 'ZD422', 'an unknown kind is refused');
SELECT is(pg_temp.ask6('dora', 'late_exception', NULL, 'Razlog.', 40, NULL), 'ZD422', 'a late-submission request needs a reason too');
SELECT is(pg_temp.ask6('dora', 'late_exception', 'technical', 'Razlog.', 20, NULL), 'ZD422',
  'a late-submission time before the deadline in force is refused');
INSERT INTO req SELECT 'n1', pg_temp.ask6('dora', 'late_exception', 'technical', '  Sustav nije radio. ', 40,
  '00000000-0000-4000-8000-0000000000c1');
SELECT is((SELECT format('%s|%s|%s|%s|%s', kind, reason_id, reason, state, request_key)
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'n1')),
  'late_exception|technical|Sustav nije radio.|pending|00000000-0000-4000-8000-0000000000c1',
  'Dora asks for a late submission with a reason of N-13 and a key');
SELECT is(pg_temp.ask6('dora', 'late_exception', 'technical', 'Sustav nije radio.', 40, '00000000-0000-4000-8000-0000000000C1'),
  (SELECT id FROM req WHERE name = 'n1'), 'the same key with the same body answers the same request');
SELECT is(pg_temp.ask6('dora', 'late_exception', 'technical', 'Drugačije.', 40, '00000000-0000-4000-8000-0000000000c1'),
  'ZD409', 'the same key with another body is a conflict');
SELECT is(pg_temp.ask6('dora', 'extension', 'justified', 'Razlog.', 40, '00000000-0000-4000-8000-0000000000c2'),
  'ZD409', 'another key while a request is open is a conflict');
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE assignment_id = pg_temp.id('z1')), 1,
  'the repeat wrote no second request');
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET request_key = gen_random_uuid() WHERE id = %L $$,
  (SELECT id FROM req WHERE name = 'n1')), 'ZD403', NULL, 'the key cannot be changed');
-- The people of sections 2 to 4: the relation decides, also for one who knows the key or the id.
SELECT is(pg_temp.ask6(a.name, k.kind, 'technical', 'Sustav nije radio.', 40, '00000000-0000-4000-8000-0000000000c1'), 'ZD403',
  a.name || ' is no student of Z1 and cannot ask for ' || k.kind || ', even with Dora''s key')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name)
CROSS JOIN (VALUES ('extension'), ('late_exception')) AS k (kind);
SELECT is(pg_temp.ask6('anon', k.kind, 'technical', 'Razlog.', 40, NULL), 'ZD401', 'without a session nothing is asked: ' || k.kind)
FROM (VALUES ('extension'), ('late_exception')) AS k (kind);
SELECT is(pg_temp.ask('dora', format($$ SELECT id::text FROM institution.request_deadline_extension(%s, 'late_exception', 'technical', 'Razlog.', now() + interval '40 days', NULL) $$, z.id)),
  'ZD403: forbidden', z.what)
FROM (VALUES ('{z3}', 'Dora cannot ask on another institution''s assignment'),
             ('''00000000-0000-4000-8000-00000000ffff''', 'nor on an unknown one')) AS z (id, what);
SELECT is(pg_temp.wd(a.name, 'n1'), 'ZD403', a.name || ' cannot withdraw Dora''s request')
FROM (VALUES ('ana'), ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.wd('anon', 'n1'), 'ZD401', 'no session, no withdrawal');
SELECT is(pg_temp.ask('dora', format('SELECT state FROM institution.withdraw_deadline_extension_request(%s, %L)', w.assignment,
          coalesce(w.request, (SELECT id FROM req WHERE name = 'n1')))), 'ZD403: forbidden', w.what)
FROM (VALUES ('{z4}', NULL, 'Dora cannot withdraw it under another assignment'),
             ('{z3}', NULL, 'nor under another institution''s'),
             ('{z1}', '00000000-0000-4000-8000-00000000ffff', 'an unknown request is the same refusal')) AS w (assignment, request, what);
SELECT is((SELECT state FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'n1')), 'pending',
  'after every refusal the request is still pending');
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE assignment_id = pg_temp.id('z1')), 1, 'and no other was written');
SELECT is(pg_temp.wd('dora', 'n1'), 'late_exception|withdrawn', 'Dora withdraws it by the new route');
SELECT is(pg_temp.wd('dora', 'n1'), 'ZD409', 'a withdrawn request cannot be withdrawn again');
SELECT is(pg_temp.trail('n1'), 'requested:dora,withdrawn:dora', 'the withdrawal is in the trail');
SELECT is(pg_temp.ask6('dora', 'late_exception', 'technical', 'Sustav nije radio.', 40, '00000000-0000-4000-8000-0000000000c1'),
  (SELECT id FROM req WHERE name = 'n1'), 'the key still names the withdrawn request');
INSERT INTO req SELECT 'n2', pg_temp.ask6('dora', 'late_exception', 'agreement', 'Dogovor.', 45, NULL);
SELECT is(pg_temp.dec('vesna', 'n2', 'approve', NULL, NULL), 'ZD403', 'the function of the kind extension does not decide on it');
SELECT is(pg_temp.dec2('vesna', 'n2', 'late_exception', 'approve', NULL), 'late_exception|approved', 'Vesna approves the late submission with the student''s reason');
SELECT is((SELECT format('%s|%s|%s|%s', r.extension_id IS NULL, e.reason_id, e.until_at = r.proposed_at, e.created_by = pg_temp.id('vesna'))
             FROM institution.deadline_request r JOIN institution.late_submission_exception e ON e.id = r.exception_id
            WHERE r.id = (SELECT id::uuid FROM req WHERE name = 'n2')),
  't|agreement|t|t', 'a late-submission exception is made, named by the request');
SELECT is(pg_temp.ask('vesna', $$ SELECT kind || '|' || (exception_id IS NOT NULL)::text
                                    FROM institution.deadline_extension_requests_v2({z1}) WHERE state = 'approved' $$),
  'late_exception|true', 'the teacher''s list names the exception');
SELECT is(pg_temp.ask6('dora', 'late_exception', 'technical', 'Još.', 44, NULL), 'ZD422',
  'a new late-submission time must be later than the exception that holds');
INSERT INTO req SELECT 'n3', pg_temp.ask6('dora', 'late_exception', 'technical', 'Još.', 50, NULL);
SELECT ok((SELECT id FROM req WHERE name = 'n3') ~ '^[0-9a-f-]{36}$', 'a later one is accepted');

-- A key belongs to its student and names one request of one kind (nothing of Dora's is open here).
SELECT is(pg_temp.wd('dora', 'n3'), 'late_exception|withdrawn', 'Dora withdraws it');
SELECT is(pg_temp.ask6('dora', 'extension', 'technical', 'Sustav nije radio.', 40, '00000000-0000-4000-8000-0000000000c1'),
  'ZD409', 'the same key with only the kind changed is a conflict');
INSERT INTO req SELECT 'k_ana', pg_temp.ask6('ana', 'late_exception', 'technical', 'Isti tekst.', 75, '00000000-0000-4000-8000-0000000000c9');
INSERT INTO req SELECT 'k_dora', pg_temp.ask6('dora', 'late_exception', 'technical', 'Isti tekst.', 75, '00000000-0000-4000-8000-0000000000c9');
SELECT is((SELECT string_agg(q.name || ':' || p.name || ':' || r.state, ',' ORDER BY q.name)
             FROM req q JOIN institution.deadline_request r ON r.id::text = q.id JOIN person p ON p.id = r.student_id
            WHERE q.name IN ('k_ana', 'k_dora')),
  'k_ana:ana:pending,k_dora:dora:pending', 'Ana''s key with the same body makes Dora a request of her own, never Ana''s');

-- After the deadline: Z4 was due yesterday. A late submission is asked for by the new route, an
-- extension is not; the proposed time must be later than now, not only than the deadline.
CREATE FUNCTION pg_temp.ask_z4(p_kind text, p_after interval) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask('ana', format(
      'SELECT kind || ''|'' || reason_id || ''|'' || state FROM institution.request_deadline_extension({z4}, %L, %L, %L, now() + %L::interval, NULL)',
      p_kind, 'technical', 'Rok je prošao.', p_after)) AS r) x
$$;
SELECT is(pg_temp.ask_z4('extension', '5 days'), 'ZD410', 'after the deadline the new form refuses an extension');
SELECT is(pg_temp.ask_z4('late_exception', '-12 hours'), 'ZD422', 'a late-submission time after the deadline but already past is refused');
SELECT is(pg_temp.ask_z4('late_exception', '5 days'), 'late_exception|technical|pending', 'after the deadline Ana asks for a late submission');
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE assignment_id = pg_temp.id('z4') AND student_id = pg_temp.id('ana')), 1,
  'and only that request of hers is written');

-- 11. The teacher's boundary in the v2 list and decision: Dora started her work on Z1 before Vesna
-- became a teacher of K1, so her request is closed to Vesna; Ana has no work yet and stays.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(note || ':' || (student_id = {ana}::uuid)::text, ',' ORDER BY (student_id = {ana}::uuid) DESC)
                                    FROM institution.deadline_extension_requests_v2({z1}) WHERE state = 'pending' $$),
  'Isti tekst.:true,Isti tekst.:false', 'before that Vesna reads both open requests');
\ir fixtures/work-reach.inc
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 'project-doc-dora-z1', pg_temp.id('dora'), pg_temp.text_hash());
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.text_hash());
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 0, 'Prvi odlomak.', pg_temp.text_hash(), now());
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
UPDATE institution.course_member SET member_from = now() + interval '1 second'
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(DISTINCT (student_id = {ana}::uuid)::text, ',')
                                    FROM institution.deadline_extension_requests_v2({z1}) $$),
  'true', 'outside the boundary: the v2 list has Ana''s request and none of Dora''s');
SELECT is(pg_temp.dec2('vesna', 'k_dora', 'late_exception', 'decline', NULL), 'ZD403', 'nor can Vesna decide on Dora''s request');
SELECT is(pg_temp.dec2('vesna', 'k_ana', 'late_exception', 'decline', NULL), 'late_exception|declined', 'while Ana''s is hers to decide');

SELECT * FROM finish();
ROLLBACK;
