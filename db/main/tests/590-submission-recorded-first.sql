-- R-203 (20270102070000): the state of the record of origin never refuses a
-- submission. The submission is recorded from the text the database keeps of
-- exactly that work; what the worker finds out about the record is a separate
-- row, which the submission never waits for. Synthetic rows only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

\set d1 '00000000-0000-4000-8000-0000000000d1'
\set d2 '00000000-0000-4000-8000-0000000000d2'

CREATE FUNCTION pg_temp.req(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM evidence.submission_request WHERE principal_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_request text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_requested_submission(%s)',
    coalesce(quote_literal(p_request) || '::uuid', 'NULL')))
$$;
CREATE FUNCTION pg_temp.sid(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT s.id::text FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE q.principal_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.keep(
  p_state text, p_hash text DEFAULT NULL, p_from text DEFAULT NULL, p_to text DEFAULT NULL,
  p_domain text DEFAULT '00000000-0000-4000-8000-0000000000d1', p_submission text DEFAULT pg_temp.sid('ana')
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
    'SELECT app.worker_keep_submission_record_check(%L::uuid, %L::uuid, %L, %L, %L, %L)',
    p_domain, p_submission, p_state, p_hash, p_from, p_to))
$$;
CREATE FUNCTION pg_temp.listed(p_domain text DEFAULT '00000000-0000-4000-8000-0000000000d1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
    'SELECT count(*)::text FROM app.worker_submissions_to_reconstruct(%L::uuid, 10, NULL)', p_domain))
$$;
CREATE FUNCTION pg_temp.checks() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(attempt || ':' || state, ' ' ORDER BY attempt), 'none') FROM evidence.submission_record_check
$$;
CREATE FUNCTION pg_temp.verdict() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', 'SELECT state FROM app.my_submission_reconstruction({z1}::uuid)')
$$;

-- Catalogue: the table keeps RLS with no privilege for a runtime role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the state table enables and forces RLS')
  FROM pg_class c WHERE c.oid = 'evidence.submission_record_check'::regclass;
SELECT is_empty(
  $$ SELECT r || ':' || p
       FROM unnest(ARRAY['ductus_app','ductus_migrator','ductus_identity','ductus_auth','ductus_worker',
                         'ductus_retention','ductus_test_stranger']) AS r
       CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
      WHERE has_table_privilege(r, 'evidence.submission_record_check', p) $$,
  'no runtime role holds a privilege on the state table');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.record_requested_submission(uuid)'::regprocedure,
                      'app.worker_keep_submission_record_check(uuid,uuid,text,text,text,text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'both functions are SECURITY DEFINER of the evidence role with an empty search_path');
SELECT set_eq(
  $$ SELECT r || ' ' || p.proname
       FROM unnest(ARRAY['ductus_app','ductus_identity','ductus_auth','ductus_worker','ductus_retention',
                         'ductus_test_stranger']) AS r
       CROSS JOIN pg_proc p
      WHERE p.oid IN ('app.record_requested_submission(uuid)'::regprocedure,
                      'app.worker_keep_submission_record_check(uuid,uuid,text,text,text,text)'::regprocedure)
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_app record_requested_submission', 'ductus_worker worker_keep_submission_record_check'],
  'the web role only records, the worker only keeps the state');
SELECT is((SELECT proargnames[1:pronargs]::text FROM pg_proc
  WHERE oid = 'app.record_requested_submission(uuid)'::regprocedure),
  '{p_submission_request_id}', 'the web process sends neither a text, a hash nor a state of the record');
SELECT ok(pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure) NOT LIKE '%withdrawal_unsigned%',
  'an unsigned withdrawal is no reason to refuse a request');

-- Ana and Tomo each commit a text and ask to submit it.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.call('tomo','pkg-b','request-b1',
    pg_temp.descriptor(p_package=>'pkg-b',p_document=>'doc-b',p_segment=>'segment-b-1'),0,repeat('c',64),repeat('e',64),repeat('b',64)),
  'reserved', 'fixture: Tomo commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');

-- Only the author's own request; everyone else gets the same answer.
SELECT is(pg_temp.record(p.name, pg_temp.req('ana')), 'unauthorized', p.why)
  FROM (VALUES ('dora', 'a classmate cannot record the submission of Ana'),
               ('vesna', 'nor the teacher of the course'),
               ('marko', 'nor a teacher of another course'),
               ('iva', 'nor the administrator'),
               ('tomo', 'nor a student of another institution')) AS p(name, why);
SELECT is(pg_temp.record('ana', '00000000-0000-4000-8000-0000000000ff'), 'unauthorized', 'an unknown request reads the same');
SELECT is(pg_temp.record('ana', NULL), 'unauthorized', 'and so does no request');
SELECT isnt(pg_temp.record('anon', pg_temp.req('ana')), 'recorded', 'without a session nothing is recorded');
SELECT is((SELECT count(*)::text FROM evidence.submission), '0', 'refusals write nothing');

-- What stays a refusal: the database has no text of that revision, or the text
-- it has is not the one the student saw when they asked.
SAVEPOINT text_gone;
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.document_checkpoint WHERE document_id = 'doc-a' AND revision = 1;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.record('ana', pg_temp.req('ana')), 'text_unavailable', 'without the saved text nothing is recorded');
SELECT is((SELECT count(*)::text FROM evidence.submission), '0', 'and no submission is written');
ROLLBACK TO SAVEPOINT text_gone;
SAVEPOINT text_changed;
SET LOCAL session_replication_role = replica;
UPDATE evidence.document_checkpoint SET body = repeat('e', 64) WHERE document_id = 'doc-a' AND revision = 1;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.record('ana', pg_temp.req('ana')), 'text_unavailable',
  'a text whose own hash is not the requested one is not submitted, whatever hash is stored beside it');
SELECT is((SELECT count(*)::text FROM evidence.submission), '0', 'and no submission is written');
ROLLBACK TO SAVEPOINT text_changed;

-- The submission is recorded at once, with the hash of the saved text of that
-- work and author; the text of Tomo cannot get into it.
SELECT is(pg_temp.record('ana', pg_temp.req('ana')), 'recorded', 'Ana submits with no word about the record');
SELECT is((SELECT artifact_hash FROM evidence.submission WHERE id = pg_temp.sid('ana')::uuid), pg_temp.h('d'),
  'what is submitted is the text saved with her revision');
SELECT is(pg_temp.record('ana', pg_temp.req('ana')), 'existing', 'a repeated click finds the same submission');
SELECT is((SELECT count(*)::text FROM evidence.submission), '1', 'and writes no second one');
CREATE TEMP TABLE submitted AS SELECT * FROM evidence.submission;

-- A deadline that passes while the record is being checked changes nothing: the
-- time that counts is that of the click (P6).
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('z3'), 2, 'Z3', 'Upute za izmišljeni zadatak.', 'essay', now() - interval '2 days',
   now() - interval '1 minute', 'encouraged', '{translation}', 'basic', true, pg_temp.id('petra'));
UPDATE institution.assignment SET current_version = 2 WHERE id = pg_temp.id('z3');
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_request (
  institution_id, assignment_id, assignment_version, project_id, document_id, principal_id, revision, content_hash, requested_at
) VALUES (pg_temp.id('fak_b'), pg_temp.id('z3'), 2, 'project-b', 'doc-b', pg_temp.id('tomo'), 1, pg_temp.h('e'),
  now() - interval '2 minutes');
RESET ROLE;
SELECT is(pg_temp.record('tomo', pg_temp.req('tomo')), 'recorded', 'Tomo clicked a minute before the deadline that has passed since');
SELECT is((SELECT concat_ws(' ', after_deadline, requested_at = now() - interval '2 minutes', artifact_hash = pg_temp.h('e'))
             FROM evidence.submission WHERE id = pg_temp.sid('tomo')::uuid), 'f t t',
  'the submission is on time and has the text of Tomo');

-- The worker: the own domain only, and nothing invalid is kept.
SELECT is(pg_temp.listed(), '1', 'the submission of Ana waits for its check');
SELECT is(pg_temp.keep('complete', pg_temp.h('d'), p_domain => :'d2'), 'not_found', 'the worker of another domain keeps nothing');
SELECT is(pg_temp.keep('complete', pg_temp.h('d'), p_submission => '00000000-0000-4000-8000-0000000000ff'), 'not_found',
  'an unknown submission keeps nothing');
SELECT matches(pg_temp.keep(c.state, c.hash, c.break_from, c.break_to), '^22023', c.why)
  FROM (VALUES (NULL, NULL, NULL, NULL, 'no state is invalid'),
               ('copied', NULL, NULL, NULL, 'a state that is not one of the four is invalid'),
               ('complete', 'XYZ', NULL, NULL, 'a malformed hash is invalid'),
               ('incomplete', NULL, NULL, NULL, 'an incomplete record says from where'),
               ('unreadable', NULL, repeat('b',64), NULL, 'an unreadable record has no range'),
               ('complete', pg_temp.h('d'), NULL, repeat('b',64), 'a range has a beginning'),
               ('incomplete', NULL, repeat('9',64), NULL, 'a range begins at a segment of this record'),
               ('incomplete', NULL, repeat('b',64), repeat('9',64), 'and ends at one'))
    AS c(state, hash, break_from, break_to, why);
SELECT matches(pg_temp.ask('ana', format(
    $$ SELECT app.worker_keep_submission_record_check(%L::uuid, %L::uuid, 'complete', %L, NULL, NULL) $$,
    :'d1', pg_temp.sid('ana'), pg_temp.h('d'))), 'permission denied', 'the web role cannot keep a state');
SELECT is(pg_temp.checks(), 'none', 'refusals write nothing');

-- A complete record that gives the submitted text.
SAVEPOINT verdicts;
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'complete', 'the record gives the submitted text');
SELECT is(pg_temp.checks() || ' ' || pg_temp.verdict(), '1:complete verified', 'the state and the verdict of today agree');
SELECT is(pg_temp.keep('unreadable'), 'exists', 'a final state stays');
SELECT is(pg_temp.checks(), '1:complete', 'and nothing is written over it');
SELECT is(pg_temp.listed(), '0', 'the submission is not checked again');
ROLLBACK TO SAVEPOINT verdicts;
-- The database compares the hash: the worker cannot declare another text complete.
SELECT is(pg_temp.keep('complete', h), 'unreadable', why)
  FROM (VALUES (pg_temp.h('e'), 'a record that gives the text of another work is unreadable, not complete')) AS c(h, why);
SELECT is(pg_temp.checks() || ' ' || pg_temp.verdict(), '1:unreadable mismatch', 'and is kept as that');
ROLLBACK TO SAVEPOINT verdicts;
SELECT is(pg_temp.keep('complete'), 'unreadable', 'complete without a text is unreadable too');
ROLLBACK TO SAVEPOINT verdicts;
SELECT is(pg_temp.keep('unreadable'), 'unreadable', 'an unreadable record');
SELECT is((SELECT concat_ws(' ', state, affected_from IS NULL, affected_to IS NULL) FROM evidence.submission_record_check),
  'unreadable t t', 'has no range');
SELECT is(pg_temp.listed(), '0', 'and is not checked again');
ROLLBACK TO SAVEPOINT verdicts;
-- An incomplete record: from the last confirmed segment, here the opening of the
-- work, to the submission or to the last break.
SELECT is(pg_temp.keep('incomplete', pg_temp.h('d'), repeat('b',64)), 'incomplete', 'an incomplete record');
SELECT is((SELECT concat_ws(' ', c.affected_from = k.created_at, c.affected_to = s.requested_at)
             FROM evidence.submission_record_check c JOIN evidence.submission s ON s.id = c.submission_id
             CROSS JOIN evidence.package k WHERE k.id = 'pkg-a'), 't t', 'says from when to when it is not confirmed');
ROLLBACK TO SAVEPOINT verdicts;
SELECT is(pg_temp.keep('incomplete', NULL, repeat('b',64), repeat('b',64)), 'incomplete', 'with a last break');
SELECT is((SELECT c.affected_to = g.accepted_at FROM evidence.submission_record_check c
             CROSS JOIN evidence.segment g WHERE g.evidence_package_id = 'pkg-a'), true, 'the range ends there');
ROLLBACK TO SAVEPOINT verdicts;

-- A check that cannot be made: it waits, says nothing to the student and is
-- counted once an hour; the 72nd makes the record unreadable.
SELECT is(pg_temp.keep('unavailable'), 'unavailable', 'the storage of the record does not answer');
SELECT is(pg_temp.checks() || ' ' || pg_temp.verdict(), '1:unavailable pending', 'the student still reads pending');
SELECT is(pg_temp.listed(), '1', 'the submission stays on the list');
SELECT is(pg_temp.keep('unavailable'), 'waiting', 'within the hour the next failure is not counted');
SELECT is(pg_temp.checks(), '1:unavailable', 'nor written');
SAVEPOINT recovered;
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'complete', 'a check that succeeds does not wait for the hour');
SELECT is(pg_temp.checks() || ' ' || pg_temp.verdict(), '1:unavailable 2:complete verified', 'and the state is final');
ROLLBACK TO SAVEPOINT recovered;
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_record_check SET checked_at = checked_at - interval '80 hours';
INSERT INTO evidence.submission_record_check (submission_id, institution_id, attempt, state, checked_at)
SELECT submission_id, institution_id, n, state, checked_at + n * interval '1 hour'
  FROM evidence.submission_record_check CROSS JOIN generate_series(2, 70) AS n;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.keep('unavailable'), 'unavailable', 'the 71st failed check still waits');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_record_check SET checked_at = checked_at - interval '2 hours' WHERE attempt = 71;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.keep('unavailable'), 'unreadable', 'after the 72nd the record is unreadable');
SELECT is((SELECT count(*) || ' ' || max(attempt) FROM evidence.submission_record_check), '72 72', 'the last row says so');
SELECT is(pg_temp.verdict(), 'pending', 'a check that was never made keeps no verdict about the text');
SELECT is(pg_temp.listed(), '0', 'and the submission is not checked for ever');
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'exists', 'the state is final');

-- Append-only, also for the owner; the submission never changed.
SELECT throws_ok($$ UPDATE evidence.submission_record_check SET state = 'complete' $$, NULL, NULL, 'a state is not changed');
SELECT throws_ok($$ DELETE FROM evidence.submission_record_check $$, NULL, NULL, 'nor deleted');
SELECT throws_ok($$ TRUNCATE evidence.submission_record_check $$, NULL, NULL, 'nor truncated');
SELECT results_eq($$ SELECT * FROM evidence.submission WHERE id = pg_temp.sid('ana')::uuid $$, $$ SELECT * FROM submitted $$,
  'no state of the record changed the submission');

SELECT * FROM finish();
ROLLBACK;
