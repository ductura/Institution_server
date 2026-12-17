-- NF-S-PRODULJ-SRV: the student asks the teacher of an assignment for a longer deadline or a late
-- submission; the teacher approves or declines. Every cell of institution.deadline_request and of
-- its five RPCs is here: forced RLS and no direct privilege; a student reads and writes only the
-- own requests, at most one pending of either kind (STU-PRODUZENJE-ZAHTJEV); only the teacher of the assignment reads them and
-- decides; an administrator, another teacher, another institution and an unknown id are the same
-- refusal; an approval makes the extension or the exception through the existing command in the
-- same transaction, a decline changes nothing else. Every person, course and date below is
-- invented (fixtures/institution.inc: Z1 of K1 is due in 30 days, Vesna teaches K1, Marko K2,
-- Ana and Dora study in K1, Iva administers fak-a, Petra and Tomo are of fak-b).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

CREATE TEMP TABLE req (name text PRIMARY KEY, id text);
GRANT SELECT ON req TO PUBLIC;

-- The id of a new request, or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.ask_for(p_actor text, p_assignment text, p_kind text, p_days integer, p_reason text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM institution.request_deadline_change(%s, %L, now() + interval %L, %L)',
      p_assignment, p_kind, p_days || ' days', p_reason)) AS r) x
$$;
CREATE FUNCTION pg_temp.decide(p_actor text, p_request text, p_decision text, p_reason_id text, p_response text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT state FROM institution.decide_deadline_request({z1}, %L, %L, %L, %L)',
      (SELECT id FROM req WHERE name = p_request), p_decision, p_reason_id, p_response)) AS r) x
$$;
CREATE FUNCTION pg_temp.withdraw(p_actor text, p_request text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT state FROM institution.withdraw_deadline_request({z1}, %L)',
      (SELECT id FROM req WHERE name = p_request))) AS r) x
$$;

-- 1. Catalogue: forced RLS, owner only, no direct privilege for any runtime role.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'institution.deadline_request'::regclass),
  't|t|ductus_identity', 'the table belongs to the identity role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                             'ductus_migrator', 'public']) AS r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  WHERE has_table_privilege(r, 'institution.deadline_request', p)
), 'no runtime role reads or writes the requests directly');
SELECT is(
  (SELECT string_agg(r || ' ' || f, ', ' ORDER BY r, f)
     FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence', 'ductus_auth', 'public']) r
     CROSS JOIN unnest(ARRAY['institution.request_deadline_change(uuid,text,timestamptz,text)',
                             'institution.student_deadline_requests(uuid)',
                             'institution.withdraw_deadline_request(uuid,uuid)',
                             'institution.deadline_requests(uuid)',
                             'institution.decide_deadline_request(uuid,uuid,text,text,text)',
                             'institution.deadline_request_student(uuid)',
                             'institution.deadline_request_guard()',
                             'app.delete_deadline_requests(uuid,uuid)']) f
    WHERE has_function_privilege(r, f, 'EXECUTE')),
  'ductus_app institution.deadline_requests(uuid), '
    || 'ductus_app institution.decide_deadline_request(uuid,uuid,text,text,text), '
    || 'ductus_app institution.request_deadline_change(uuid,text,timestamptz,text), '
    || 'ductus_app institution.student_deadline_requests(uuid), '
    || 'ductus_app institution.withdraw_deadline_request(uuid,uuid), '
    || 'ductus_retention app.delete_deadline_requests(uuid,uuid)',
  'the five RPCs are for the web role only, the delete for the retention role only; the helpers for nobody');

-- 2. Asking: only a student of the assignment; one answer for every refusal.
INSERT INTO req SELECT 'a_ext', pg_temp.ask_for('ana', '{z1}', 'extension', 40, '  Bolest u obitelji.  ');
SELECT ok((SELECT id FROM req WHERE name = 'a_ext') ~ '^[0-9a-f-]{36}$', 'Ana asks for a longer deadline on Z1');
SELECT is((SELECT reason || '|' || state || '|' || kind FROM institution.deadline_request
            WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_ext')),
  'Bolest u obitelji.|pending|extension', 'the reason is kept trimmed and the request is pending');
SELECT is((SELECT institution_id = pg_temp.id('fak_a') AND student_id = pg_temp.id('ana')
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_ext')),
  true, 'the student and the institution come from the session');
SELECT is(pg_temp.ask_for(a.name, '{z1}', 'extension', 40, 'Razlog.'), 'ZD403', a.name || ' is no student of Z1 and cannot ask')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask_for('anon', '{z1}', 'extension', 40, 'Razlog.'), 'ZD401', 'without a session nothing is asked');
SELECT is(pg_temp.ask_for('ana', '{z3}', 'extension', 40, 'Razlog.'), 'ZD403', 'Ana cannot ask on another institution''s assignment');
SELECT is(pg_temp.ask_for('ana', '''00000000-0000-4000-8000-00000000ffff''', 'extension', 40, 'Razlog.'), 'ZD403',
  'an unknown assignment is the same refusal');

-- At most one pending request of either kind (STU-PRODUZENJE-ZAHTJEV, 20261223010000): Ana's
-- late-submission request waits until her extension request is decided (section 4).
SELECT is(pg_temp.ask_for('ana', '{z1}', 'extension', 50, 'Opet.'), 'ZD409', 'a second pending extension request is refused');
SELECT is(pg_temp.ask_for('ana', '{z1}', 'late_exception', 45, 'Tehnički problem.'), 'ZD409',
  'and so is a late-submission request while the extension request is pending');

-- Input: the kind, a time later than now and the deadline, a reason of 1 to 500 characters.
SELECT is(pg_temp.ask_for('dora', '{z1}', k.kind, k.days, k.reason), 'ZD422', k.what)
FROM (VALUES ('other', 40, 'Razlog.', 'an unknown kind is refused'),
             (NULL, 40, 'Razlog.', 'a missing kind is refused'),
             ('extension', 20, 'Razlog.', 'a time before the deadline is refused'),
             ('extension', 30, 'Razlog.', 'the deadline itself is refused'),
             ('late_exception', -2, 'Razlog.', 'a time in the past is refused'),
             ('extension', 40, '   ', 'a blank reason is refused'),
             ('extension', 40, NULL, 'a missing reason is refused'),
             ('extension', 40, repeat('x', 501), 'a reason over 500 characters is refused')) AS k (kind, days, reason, what);
SELECT is(pg_temp.ask('dora', $$ SELECT id::text FROM institution.request_deadline_change({z1}, 'extension', 'infinity', 'Razlog.') $$),
  'ZD422: invalid input', 'an infinite time is refused');
SELECT is(pg_temp.ask_for('dora', '{z1}', 'extension', 40, repeat('x', 500)) ~ '^[0-9a-f-]{36}$', true,
  'a reason of exactly 500 characters is accepted');
SELECT is((SELECT count(*)::int FROM institution.deadline_request), 2, 'refusals wrote nothing');

-- 3. Reading: the student only the own requests; the teacher of the assignment all of them.
SELECT is(pg_temp.ask('ana', 'SELECT string_agg(kind, '','') FROM institution.student_deadline_requests({z1})'),
  'extension', 'Ana reads her own request');
SELECT is(pg_temp.ask('dora', 'SELECT count(*)::text FROM institution.student_deadline_requests({z1})'), '1',
  'Dora reads only her own request, nothing of Ana''s');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM institution.student_deadline_requests({z1}) WHERE reason LIKE 'Bolest%' $$), '0',
  'Ana''s reason never reaches Dora');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.student_deadline_requests({z1})'), 'ZD403: forbidden',
  a.name || ' is no student of Z1 and reads nothing')
FROM (VALUES ('vesna'), ('marko'), ('iva'), ('boris'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_requests({z1})'), '2',
  'Vesna, the teacher of Z1, reads its two requests');
SELECT is(pg_temp.ask('vesna', $$ SELECT reason FROM institution.deadline_requests({z1}) WHERE student_id = {ana} $$),
  'Bolest u obitelji.', 'and their reasons');
SELECT is(pg_temp.ask(a.name, 'SELECT count(*)::text FROM institution.deadline_requests({z1})'), 'ZD403: forbidden',
  a.name || ' is not the teacher of Z1 and reads nothing, the reason included')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM institution.deadline_requests({z1})'),
  'ZD401: not authenticated', 'no session, no list');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_requests({z3})'), 'ZD403: forbidden',
  'Vesna reads nothing of another institution''s assignment');

-- 4. Deciding: only the teacher of the assignment; a refusal changes nothing.
SELECT is(pg_temp.decide(a.name, 'a_ext', 'approve', 'justified', NULL), 'ZD403', a.name || ' cannot decide on Z1')
FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('nina'), ('petra'), ('lea'), ('tomo')) AS a (name);
SELECT is(pg_temp.decide('anon', 'a_ext', 'approve', 'justified', NULL), 'ZD401', 'no session, no decision');
SELECT is(pg_temp.ask('vesna', $$ SELECT state FROM institution.decide_deadline_request({z1}, '00000000-0000-4000-8000-00000000ffff', 'decline', NULL, NULL) $$),
  'ZD403: forbidden', 'an unknown request is the same refusal');
SELECT is(pg_temp.decide('vesna', 'a_ext', d.decision, d.reason_id, d.response), 'ZD422', d.what)
FROM (VALUES ('maybe', NULL, NULL, 'an unknown decision is refused'),
             ('approve', NULL, NULL, 'an approval without a reason is refused'),
             ('approve', 'all', NULL, 'the reason all is not for one student'),
             ('decline', 'justified', NULL, 'a decline carries no reason id'),
             ('decline', NULL, repeat('x', 501), 'a response over 500 characters is refused')) AS d (decision, reason_id, response, what);
SELECT is((SELECT count(*)::int FROM institution.deadline_request WHERE state <> 'pending'), 0, 'every request is still pending');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 0, 'and no extension was made');

-- Approval of an extension: the same record as a manual extension, in the same command.
SELECT is(pg_temp.decide('vesna', 'a_ext', 'approve', 'justified', '  U redu.  '), 'approved', 'Vesna approves Ana''s extension');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('ana')), now() + interval '40 days',
  'Ana''s deadline is now the proposed one');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('dora')), now() + interval '30 days',
  'Dora''s deadline is unchanged');
SELECT is((SELECT format('%s|%s|%s|%s', e.student_id = pg_temp.id('ana'), e.reason_id, e.created_by = pg_temp.id('vesna'),
                         e.id = r.extension_id)
             FROM institution.deadline_extension e, institution.deadline_request r
            WHERE r.id = (SELECT id::uuid FROM req WHERE name = 'a_ext')),
  't|justified|t|t', 'the extension is Ana''s, with the teacher''s reason and author, named by the request');
SELECT is((SELECT format('%s|%s|%s', response, decided_by = pg_temp.id('vesna'), decided_at IS NOT NULL)
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_ext')),
  'U redu.|t|t', 'the request keeps the trimmed response, the teacher and the time');
SELECT is(pg_temp.ask('ana', $$ SELECT state || '|' || response FROM institution.student_deadline_requests({z1}) WHERE kind = 'extension' $$),
  'approved|U redu.', 'Ana reads the decision and the response');
SELECT is(pg_temp.decide('vesna', 'a_ext', 'decline', NULL, NULL), 'ZD409', 'a decided request cannot be decided again');
SELECT is(pg_temp.withdraw('ana', 'a_ext'), 'ZD409', 'nor withdrawn');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 1, 'one extension, no second one');

-- With nothing pending, Ana asks for a late submission (STU-PRODUZENJE-ZAHTJEV: not while the
-- extension request was pending), and Vesna reads its reason.
INSERT INTO req SELECT 'a_late', pg_temp.ask_for('ana', '{z1}', 'late_exception', 45, 'Tehnički problem.');
SELECT ok((SELECT id FROM req WHERE name = 'a_late') ~ '^[0-9a-f-]{36}$', 'Ana makes a late-submission request once nothing is pending');
SELECT is(pg_temp.ask('vesna', $$ SELECT reason FROM institution.deadline_requests({z1}) WHERE kind = 'late_exception' $$),
  'Tehnički problem.', 'Vesna reads its reason');

-- Approval of a late submission: the exception through its own command, with its audit row.
SELECT is(pg_temp.decide('vesna', 'a_late', 'approve', 'technical', NULL), 'approved', 'Vesna approves Ana''s late submission');
SELECT is((SELECT format('%s|%s|%s', x.until_at = r.proposed_at, x.reason_id, x.id = r.exception_id)
             FROM institution.late_submission_exception x, institution.deadline_request r
            WHERE r.id = (SELECT id::uuid FROM req WHERE name = 'a_late')),
  't|technical|t', 'the exception has the proposed time and is named by the request');
SELECT is((SELECT count(*)::int FROM audit.late_submission_exception_event), 1, 'its audit row is written by the same command');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.deadline_requests({z1}) WHERE record_id IS NOT NULL $$),
  '2', 'the teacher''s list names the two records');

-- After an approval a new request of the kind may be made.
INSERT INTO req SELECT 'a_ext2', pg_temp.ask_for('ana', '{z1}', 'extension', 60, 'Još malo.');
SELECT ok((SELECT id FROM req WHERE name = 'a_ext2') ~ '^[0-9a-f-]{36}$', 'Ana may ask again once nothing is pending');
SELECT is(pg_temp.ask_for('ana', '{z1}', 'extension', 70, 'Kasnije.'), 'ZD409', 'still only one pending');

-- Decline: nothing else changes.
SELECT is(pg_temp.decide('vesna', 'a_ext2', 'decline', NULL, 'Nažalost ne.'), 'declined', 'Vesna declines the second one');
SELECT is(institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('ana')), now() + interval '40 days',
  'a decline leaves the deadline as it was');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension), 1, 'and makes no extension');
SELECT is((SELECT count(*)::int FROM institution.deadline_request
            WHERE id = (SELECT id::uuid FROM req WHERE name = 'a_ext2') AND extension_id IS NULL AND exception_id IS NULL),
  1, 'a declined request names no record');

-- An approval the existing command refuses writes nothing and leaves the request pending.
INSERT INTO req SELECT 'd_ext', id::text FROM institution.deadline_request WHERE student_id = pg_temp.id('dora');
SELECT is(pg_temp.ask('vesna', $$ SELECT id::text FROM institution.extend_assignment_deadline({z1}, {dora}, now() + interval '45 days', 'agreement') $$) ~ '^[0-9a-f-]{36}$',
  true, 'meanwhile Vesna extends Dora''s deadline by hand past the proposed time');
SELECT is(pg_temp.decide('vesna', 'd_ext', 'approve', 'justified', NULL), 'ZD422', 'the approval is now refused by the deadline in force');
SELECT is((SELECT state FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'd_ext')),
  'pending', 'and the request stays pending');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension WHERE student_id = pg_temp.id('dora')), 1,
  'with only the manual extension');

-- 5. Withdrawing: only the own pending request.
SELECT is(pg_temp.withdraw(a.name, 'd_ext'), 'ZD403', a.name || ' cannot withdraw Dora''s request')
FROM (VALUES ('ana'), ('vesna'), ('iva'), ('tomo')) AS a (name);
SELECT is(pg_temp.withdraw('dora', 'd_ext'), 'withdrawn', 'Dora withdraws her own request');
SELECT is(pg_temp.withdraw('dora', 'd_ext'), 'ZD409', 'a withdrawn request cannot be withdrawn again');
SELECT is(pg_temp.decide('vesna', 'd_ext', 'approve', 'justified', NULL), 'ZD409', 'nor decided');
SELECT is((SELECT format('%s|%s|%s', decided_by IS NULL, decided_at IS NOT NULL, response IS NULL)
             FROM institution.deadline_request WHERE id = (SELECT id::uuid FROM req WHERE name = 'd_ext')),
  't|t|t', 'a withdrawal has a time, no teacher and no response');

-- 6. Every request of her students stays in the teacher's list, decided or not.
INSERT INTO req SELECT 'd_ext3', pg_temp.ask_for('dora', '{z1}', 'extension', 70, 'Molim.');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.deadline_requests({z1})'), '5',
  'Vesna sees the five requests of her students');

-- 7. A request changes once, out of pending, and is never removed.
SELECT throws_ok($$ UPDATE institution.deadline_request SET reason = 'Drugo.' $$, 'ZD403', NULL, 'a reason cannot be changed');
SELECT throws_ok(format($$ UPDATE institution.deadline_request SET state = 'pending', decided_at = NULL, decided_by = NULL, response = NULL,
                          extension_id = NULL WHERE id = %L $$, (SELECT id FROM req WHERE name = 'a_ext')),
  'ZD403', NULL, 'a decided request cannot go back to pending');
SELECT throws_ok($$ DELETE FROM institution.deadline_request $$, 'ZD403', NULL, 'a request cannot be removed');
SELECT throws_ok($$ TRUNCATE institution.deadline_request $$, 'ZD403', NULL, 'the table cannot be truncated');

-- 8. Retention (D-12): the student's reasons go with the work, only through the retention role.
SELECT matches(pg_temp.ask('ana', $$ SELECT app.delete_deadline_requests({z1}, {ana}) $$), '^42501',
  'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z3'), pg_temp.id('ana'));
SELECT app.delete_deadline_requests(pg_temp.id('z1'), '00000000-0000-4000-8000-00000000ffff');
SELECT app.delete_deadline_requests('00000000-0000-4000-8000-00000000ffff', NULL);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM institution.deadline_request), 5,
  'a delete of another assignment, another student or an unknown assignment removes nothing');
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z1'), pg_temp.id('ana'));
RESET ROLE;
SELECT is((SELECT string_agg(DISTINCT p.name, ',') FROM institution.deadline_request r JOIN person p ON p.id = r.student_id),
  'dora', 'Ana''s requests are gone, approved ones included; Dora''s stay');
SELECT is((SELECT count(*)::int FROM institution.deadline_extension WHERE student_id = pg_temp.id('ana')), 1,
  'the extension an approval made stays: it holds no text of the student');
SELECT is(current_setting('ductus.deadline_request_purge', true), '', 'the delete leaves no mark in the transaction');
SELECT throws_ok($$ DELETE FROM institution.deadline_request $$, 'ZD403', NULL, 'after it a plain delete is refused again');
SET LOCAL ROLE ductus_retention;
SELECT app.delete_deadline_requests(pg_temp.id('z1'), NULL);
RESET ROLE;
SELECT is((SELECT count(*)::int FROM institution.deadline_request), 0, 'with no student every request of the assignment goes');

-- 9. PRODUCT §5 rule 3: nothing of a request reaches the process summary, the evidence or the submission.
-- PRAVO-IZVOZ-USTANOVA (345): the source list of an institution's exit names
-- the table as one of the institution's own data (class 9); the package goes
-- to the institution on its written request, never into a summary, the
-- evidence or a submission.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure FROM pg_proc p
      WHERE p.pronamespace IN ('evidence'::regnamespace, 'app'::regnamespace)
        AND p.prosrc LIKE '%deadline_request%'
        AND p.oid <> 'app.delete_deadline_requests(uuid,uuid)'::regprocedure
        AND p.oid <> 'app.institution_exit_sources()'::regprocedure $$,
  'no function of the evidence or the app schema reads the requests; the retention delete only removes them, the exit only lists the table');

SELECT * FROM finish();
ROLLBACK;
