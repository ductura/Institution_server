-- F4-PM2-R01 (Ductus#2059): the worker's verdict of a recorded submission
-- (20261220460000). The worker of the domain lists the submissions without a
-- verdict, reads the record of one and keeps a verdict the database decides
-- by comparing hashes; the student reads only the own state. Synthetic rows only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql)
$$;
CREATE FUNCTION pg_temp.req(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM evidence.submission_request WHERE principal_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.sid() RETURNS text LANGUAGE sql AS $$ SELECT id::text FROM evidence.submission LIMIT 1 $$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT outcome || ' ' || coalesce(state, '-') FROM app.my_submission_reconstruction(%s) $q$, p_assignment))
$$;
CREATE FUNCTION pg_temp.record_verdict(p_domain text, p_submission text, p_hash text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format('SELECT app.worker_record_submission_reconstruction(%L::uuid, %s, %s)',
    p_domain, coalesce(quote_literal(p_submission) || '::uuid', 'NULL'), coalesce(quote_literal(p_hash), 'NULL')))
$$;
CREATE FUNCTION pg_temp.listed(p_domain text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$ SELECT count(*)::text FROM app.worker_submissions_to_reconstruct(%L::uuid, 10, NULL) $q$, p_domain))
$$;

\set d1 '00000000-0000-4000-8000-0000000000d1'
\set d2 '00000000-0000-4000-8000-0000000000d2'

SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');

-- Before a submission exists nothing is listed and the student reads not_found.
SELECT is(pg_temp.listed(:'d1'), '0', 'no submission, nothing to reconstruct');
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'not_found -', 'no submission reads not_found');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.record_submission(%L::uuid, %L) $$,
  pg_temp.req('ana'), pg_temp.h('d'))), 'recorded', 'fixture: Ana submits');

-- Catalogue: the table keeps RLS with no privilege for a runtime role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity
    AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT')
    AND NOT has_table_privilege('ductus_worker', c.oid, 'SELECT')
    AND NOT has_table_privilege('ductus_app', c.oid, 'INSERT')
    AND NOT has_table_privilege('ductus_worker', c.oid, 'INSERT'),
  'the verdict table has forced RLS and no privilege for the web or the worker role')
FROM pg_class c WHERE c.oid = 'evidence.submission_reconstruction'::regclass;
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.worker_submissions_to_reconstruct(uuid,integer,uuid)'::regprocedure,
                      'app.worker_submission_record(uuid,uuid)'::regprocedure,
                      'app.worker_record_submission_reconstruction(uuid,uuid,text)'::regprocedure,
                      'app.my_submission_reconstruction(uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the four functions are SECURITY DEFINER of the evidence role with an empty search_path');
SELECT is_empty(
  $$ SELECT r || ' ' || p.oid::regprocedure::text FROM pg_proc p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_retention', 'ductus_auth', 'ductus_identity', 'ductus_test_stranger']) AS r
      WHERE p.oid IN ('app.worker_submissions_to_reconstruct(uuid,integer,uuid)'::regprocedure,
                      'app.worker_submission_record(uuid,uuid)'::regprocedure,
                      'app.worker_record_submission_reconstruction(uuid,uuid,text)'::regprocedure)
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  'no other runtime role executes a worker function');
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, 'app.my_submission_reconstruction(uuid)'::regprocedure, 'EXECUTE') $$,
  'only the web role executes the student read');

-- The worker of the domain lists it; another domain and invalid input do not.
SELECT is(pg_temp.listed(:'d1'), '1', 'the worker of the domain lists the submission without a verdict');
SELECT is(pg_temp.listed(:'d2'), '0', 'the worker of another domain lists nothing of it');
SELECT matches(pg_temp.worker($$ SELECT * FROM app.worker_submissions_to_reconstruct(NULL, 10, NULL) $$), '^22023', 'NULL domain is invalid');
SELECT matches(pg_temp.worker(format($$ SELECT * FROM app.worker_submissions_to_reconstruct(%L::uuid, 0, NULL) $$, :'d1')),
  '^22023', 'limit 0 is invalid');
SELECT matches(pg_temp.worker(format($$ SELECT * FROM app.worker_submissions_to_reconstruct(%L::uuid, 1001, NULL) $$, :'d1')),
  '^22023', 'limit 1001 is invalid');
SELECT matches(pg_temp.ask('ana', format($$ SELECT * FROM app.worker_submissions_to_reconstruct(%L::uuid, 10, NULL) $$, :'d1')),
  'permission denied', 'the web role cannot list');

-- The cursor: after the submission's own id nothing is listed, after a smaller id it is.
SELECT is(pg_temp.worker(format($$ SELECT count(*)::text FROM app.worker_submissions_to_reconstruct(%L::uuid, 10, %L::uuid) $$, :'d1', pg_temp.sid())),
  '0', 'after the last id nothing is listed');
SELECT is(pg_temp.worker(format($$ SELECT count(*)::text FROM app.worker_submissions_to_reconstruct(%L::uuid, 10, '00000000-0000-0000-0000-000000000000') $$, :'d1')),
  '1', 'after a smaller id it is listed');

-- The record: the domain of another worker reads not_found.
SELECT is(pg_temp.worker(format($$ SELECT outcome FROM app.worker_submission_record(%L::uuid, %L::uuid) $$, :'d2', pg_temp.sid())),
  'not_found', 'another domain reads not_found');
SELECT is(pg_temp.worker(format($$ SELECT outcome FROM app.worker_submission_record(%L::uuid, %L::uuid) $$, :'d1', pg_temp.sid())),
  'found', 'the worker of the domain reads the record of the submission');
SELECT is(pg_temp.worker(format($$ SELECT outcome FROM app.worker_submission_record(%L::uuid, '00000000-0000-4000-8000-0000000000ff') $$, :'d1')),
  'not_found', 'an unknown submission reads not_found');

-- Pending until a verdict; another student reads the same as for nothing.
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'found pending', 'the owner reads pending');
SELECT is(pg_temp.mine('dora', format('%L::uuid', pg_temp.id('z1'))), 'not_found -', 'a classmate reads not_found');
SELECT is(pg_temp.mine('vesna', format('%L::uuid', pg_temp.id('z1'))), 'not_found -', 'the teacher reads not_found');
SELECT is(pg_temp.mine('tomo', format('%L::uuid', pg_temp.id('z1'))), 'not_found -', 'a student of another institution reads not_found');
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z3'))), 'not_found -', 'another assignment reads not_found');
SELECT is(pg_temp.mine('ana', 'NULL'), 'not_found -', 'NULL assignment reads not_found');
SELECT matches(pg_temp.mine('anon', format('%L::uuid', pg_temp.id('z1'))), '^ZD401', 'no session is ZD401');

-- The receipt of S1 is bound before its verdict: a submission whose record did not
-- rebuild its text gets no such receipt (R-203).
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', :'d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
RESET ROLE;
INSERT INTO ref SELECT 's1', pg_temp.sid();

CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))
$$;
CREATE FUNCTION pg_temp.bind(p_submission text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_issuance text := pg_temp.ask('ana', format(
    $q$ SELECT issuance_id::text FROM app.prepare_submission_receipt(%L::uuid, 'key-a', '1') $q$, p_submission));
BEGIN
  RETURN pg_temp.ask('ana', format($q$ SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb) $q$,
    v_issuance, (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance WHERE id = v_issuance::uuid),
    pg_temp.sig()::text));
END
$$;
SELECT is(pg_temp.bind(pg_temp.id('s1')::text), 'attached', 'fixture: the receipt of S1 is bound');

-- The verdict is the database's: a hash that is not the recorded one is a mismatch.
SELECT is(pg_temp.record_verdict(:'d2', pg_temp.sid(), pg_temp.h('d')), 'not_found', 'another domain keeps nothing');
SELECT is(pg_temp.record_verdict(:'d1', '00000000-0000-4000-8000-0000000000ff', pg_temp.h('d')), 'not_found', 'an unknown submission keeps nothing');
SELECT matches(pg_temp.record_verdict(:'d1', pg_temp.sid(), 'XYZ'), '^22023', 'a malformed hash is invalid');
SELECT is((SELECT count(*)::text FROM evidence.submission_reconstruction), '0', 'refusals write nothing');
SELECT is(pg_temp.record_verdict(:'d1', pg_temp.sid(), repeat('f', 64)), 'mismatch', 'another hash is a mismatch');
SELECT is(pg_temp.record_verdict(:'d1', pg_temp.sid(), pg_temp.h('d')), 'exists', 'the first verdict stays');
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'found mismatch', 'the owner reads the verdict');
SELECT is(pg_temp.listed(:'d1'), '0', 'a submission with a verdict is not listed again');
SELECT matches(pg_temp.ask('ana', format($$ SELECT app.worker_record_submission_reconstruction(%L::uuid, %L::uuid, NULL) $$, :'d1', pg_temp.sid())),
  'permission denied', 'the web role cannot keep a verdict');

-- F4S-V4-POTVRDA (stanje provjere predaje): the state and the confirmation of a
-- submission follow its latest live attempt. A withdrawn or returned submission
-- reads not_found to the student and no_match to the public, by pair and by code.
CREATE FUNCTION pg_temp.code(p_submission text) RETURNS text LANGUAGE sql AS $$
  SELECT code FROM evidence.submission_confirmation_code WHERE submission_id = p_submission::uuid
$$;
-- pair, code and the student's receipt read, as "pair code receipt".
CREATE FUNCTION pg_temp.confirmed(p_submission text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ',
    pg_temp.ask('anon', format($q$ SELECT string_agg(outcome, ';') FROM app.public_receipt_verification(%L::uuid, %L) $q$,
      p_submission, (SELECT artifact_hash FROM evidence.submission WHERE id = p_submission::uuid))),
    pg_temp.ask('anon', format($q$ SELECT string_agg(outcome, ';') FROM app.public_receipt_verification_by_code(%L) $q$,
      pg_temp.code(p_submission))),
    pg_temp.ask('ana', format($q$ SELECT string_agg(outcome, ';') FROM app.read_submission_receipt(%L::uuid) $q$,
      p_submission)))
$$;

SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.public_receipt_verification(uuid,text)'::regprocedure,
                      'app.public_receipt_verification_by_code(text)'::regprocedure,
                      'app.read_submission_receipt(uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)
             OR has_function_privilege('ductus_worker', p.oid, 'EXECUTE')
             OR NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')) $$,
  'the three confirming reads stay SECURITY DEFINER of the evidence role, for the web role only');

SELECT is(pg_temp.confirmed(pg_temp.id('s1')::text), 'match match found', 'the live S1 is confirmed by pair, by code and to Ana');
CREATE TEMP TABLE first_receipt AS
  SELECT * FROM evidence.submission_receipt WHERE submission_id = pg_temp.id('s1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}::uuid, 'key-a', '1') $$),
  'withdrawn', 'Ana withdraws S1');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.attach_withdrawal_receipt(
    (SELECT id FROM evidence.submission_withdrawal), (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal),
    %L::jsonb) $$, pg_temp.sig()::text)), 'attached', 'fixture: the withdrawal receipt is bound');
SELECT is(pg_temp.confirmed(pg_temp.id('s1')::text), 'no_match no_match not_found',
  'a withdrawn S1 is no longer confirmed: no_match by pair and by code, not_found to Ana');
SELECT is(pg_temp.ask('anon', format($$ SELECT string_agg(outcome, ';') FROM app.public_receipt_verification(%L::uuid, %L) $$,
    '00000000-0000-4000-8000-0000000000ff', pg_temp.h('d'))), 'no_match',
  'the same answer as for a submission that does not exist');
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'not_found -',
  'every attempt withdrawn: the state reads not_found, not the old verdict');
SELECT is((SELECT count(*)::text FROM evidence.submission_receipt), '1', 'the receipt of S1 stays stored');

-- R-194, R-96: two attempts with identical content and revision, separated by a withdrawal.
-- The student alone reads the new verdict. Both readers still see the signed history.
SAVEPOINT same_revision;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$),
  'requested', 'Ana requests the unchanged revision after withdrawal');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.record_submission(
    (SELECT id FROM evidence.submission_request WHERE attempt = 2), %L) $$, pg_temp.h('d'))),
  'recorded', 'the same revision can be submitted as a new attempt');
INSERT INTO ref SELECT 'same_rev', s.id::text FROM evidence.submission s
  JOIN evidence.submission_request q ON q.id = s.submission_request_id WHERE q.attempt = 2;
SELECT isnt(pg_temp.id('same_rev'), pg_temp.id('s1'), 'the submissions have separate identities');
SELECT is(pg_temp.mine('ana', '{z1}'), 'found pending', 'the new attempt does not inherit the earlier mismatch');
SELECT is(pg_temp.bind(pg_temp.id('same_rev')::text), 'attached', 'the second attempt has its own receipt');
SELECT is(pg_temp.record_verdict(:'d1', pg_temp.id('same_rev')::text, repeat('a', 64)), 'mismatch',
  'the worker records a mismatch on the new attempt');
SELECT is(pg_temp.mine('ana', '{z1}'), 'found mismatch', 'the student reads the current mismatch');
SELECT is(pg_temp.mine('vesna', '{z1}'), 'not_found -', 'the teacher cannot read the private verdict');
SELECT is(pg_temp.ask('vesna', $$ SELECT concat_ws(' ', submitted, revision, after_deadline)
  FROM app.assignment_submissions({z1}) WHERE student_id = {ana} $$), 't 1 f',
  'the teacher still sees an on-time submission of revision one');
SELECT is(pg_temp.confirmed(pg_temp.id('same_rev')::text), 'match match found',
  'the mismatch does not invalidate the current receipt');
SELECT is(pg_temp.confirmed(pg_temp.id('s1')::text), 'no_match no_match not_found',
  'submitting the same revision does not revive the withdrawn receipt');
SELECT results_eq($$ SELECT * FROM evidence.submission_receipt WHERE submission_id = pg_temp.id('s1') $$,
  $$ SELECT * FROM first_receipt $$, 'the original receipt remains unchanged');
SELECT is(pg_temp.ask(actor, format(
  $$ SELECT string_agg(concat_ws(':', kind, attempt, revision, submission_id, signature IS NOT NULL), ' ')
       FROM %s $$, history)),
  format('submission:1:1:%s:t withdrawal:1:1:%s:t submission:2:1:%s:t',
    pg_temp.id('s1'), pg_temp.id('s1'), pg_temp.id('same_rev')),
  actor || ' sees the withdrawal bound to the first attempt and both signed submissions')
FROM (VALUES ('ana', 'app.my_submission_history({z1})'),
             ('vesna', 'app.teacher_submission_history({z1}, {ana})')) AS readers(actor, history);
ROLLBACK TO SAVEPOINT same_revision;

-- S2: the next attempt reads its own state, never the verdict of S1.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested',
  'fixture: Ana requests revision 2');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.record_submission(
    (SELECT id FROM evidence.submission_request WHERE attempt = 2), %L) $$, pg_temp.h('e'))), 'recorded',
  'fixture: Ana submits S2');
INSERT INTO ref SELECT 's2', s.id::text FROM evidence.submission s
  JOIN evidence.submission_request q ON q.id = s.submission_request_id WHERE q.attempt = 2;
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'found pending',
  'S2 reads pending, not the mismatch of the withdrawn S1');
SELECT is(pg_temp.bind(pg_temp.id('s2')::text), 'attached', 'fixture: the receipt of S2 is bound');
SELECT is(pg_temp.confirmed(pg_temp.id('s2')::text), 'match match found', 'the live S2 is confirmed');
SELECT is(pg_temp.confirmed(pg_temp.id('s1')::text), 'no_match no_match not_found', 'and the withdrawn S1 still is not');

-- A return for revision ends the confirmation of S2 the same way.
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', NULL) $$),
  'returned', 'Vesna returns the work for revision');
SELECT is(pg_temp.confirmed(pg_temp.id('s2')::text), 'no_match no_match not_found', 'a returned S2 is no longer confirmed');
SELECT is(pg_temp.mine('ana', format('%L::uuid', pg_temp.id('z1'))), 'not_found -', 'nor has a state');
SELECT is(pg_temp.confirmed(pg_temp.id('s1')::text), 'no_match no_match not_found', 'nor is S1');

SELECT * FROM finish();
ROLLBACK;
