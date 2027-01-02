-- R-203: the receipt v4 of a submission whose record is incomplete or unreadable.
-- It confirms the submitted text and its time, names no head and claims no gap,
-- and is bound in a table of its own. Synthetic rows only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

\set d1 '00000000-0000-4000-8000-0000000000d1'
\set d2 '00000000-0000-4000-8000-0000000000d2'

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT k.name, '1', k.domain::uuid, pg_temp.id(k.faculty), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat(k.byte, 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day'
FROM (VALUES ('key-a', '00000000-0000-4000-8000-0000000000d1', 'fak_a', '11'),
             ('key-other', '00000000-0000-4000-8000-0000000000d2', 'fak_b', '33')) AS k (name, domain, faculty, byte);
RESET ROLE;

CREATE FUNCTION pg_temp.sig(p_key text DEFAULT 'key-a', p_fill text DEFAULT 'A') RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', p_key, 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat(p_fill, 85) || 'A')
$$;
CREATE FUNCTION pg_temp.sid() RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM evidence.submission WHERE principal_id = pg_temp.id('ana')
$$;
CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql)
$$;
CREATE FUNCTION pg_temp.keep(p_state text, p_hash text DEFAULT NULL, p_from text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    'SELECT app.worker_keep_submission_record_check(%L::uuid, %L::uuid, %L, %L, %L, NULL)',
    '00000000-0000-4000-8000-0000000000d1', pg_temp.sid(), p_state, p_hash, p_from))
$$;
CREATE FUNCTION pg_temp.listed(p_domain text DEFAULT '00000000-0000-4000-8000-0000000000d1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    'SELECT coalesce(string_agg(submission_id::text, '' ''), ''none'') FROM app.worker_submissions_awaiting_receipt(%L::uuid, 10, NULL)',
    p_domain))
$$;
CREATE FUNCTION pg_temp.prepare(
  p_domain text DEFAULT '00000000-0000-4000-8000-0000000000d1', p_key text DEFAULT 'key-a',
  p_version text DEFAULT '1', p_submission text DEFAULT pg_temp.sid()
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format('SELECT outcome FROM app.worker_prepare_submission_receipt(%L::uuid, %L::uuid, %L, %L)',
    p_domain, p_submission, p_key, p_version))
$$;
CREATE FUNCTION pg_temp.attach(
  p_signature jsonb DEFAULT pg_temp.sig(), p_digest text DEFAULT NULL,
  p_domain text DEFAULT '00000000-0000-4000-8000-0000000000d1'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format('SELECT outcome FROM app.worker_attach_submission_receipt(%L::uuid, %L::uuid, %L, %L::jsonb)',
    p_domain, i.id, coalesce(p_digest, i.payload_digest_sha256), p_signature::text))
  FROM evidence.submission_receipt_issuance i ORDER BY i.signed_at DESC LIMIT 1
$$;
CREATE FUNCTION pg_temp.mine(p_who text, p_assignment text DEFAULT '{z1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format(
    'SELECT concat_ws('' '', outcome, payload_digest_sha256) FROM app.my_unconfirmed_submission_receipt(%s::uuid)', p_assignment))
$$;
CREATE FUNCTION pg_temp.withdraw() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT outcome FROM app.withdraw_submission({z1}::uuid, 'key-a', '1') $q$)
$$;
CREATE FUNCTION pg_temp.bound() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', (SELECT count(*) FROM evidence.submission_receipt),
    (SELECT count(*) FROM evidence.submission_receipt_unconfirmed), (SELECT count(*) FROM evidence.submission_confirmation_code))
$$;

-- Catalogue.
SELECT is((SELECT concat_ws(' ', pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity) FROM pg_class
            WHERE oid = 'evidence.submission_receipt_unconfirmed'::regclass), 'ductus_evidence t t', 'the table: owner and forced RLS');
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p
      WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_evidence' AND NOT r.rolsuper
        AND NOT pg_has_role(r.oid, 'ductus_evidence', 'USAGE')
        AND has_table_privilege(r.oid, 'evidence.submission_receipt_unconfirmed', p) $$,
  'no other role has a privilege on it');
SELECT results_eq(
  $$ SELECT attname::text, format_type(atttypid, atttypmod), attnotnull FROM pg_attribute
      WHERE attrelid = 'evidence.submission_receipt_unconfirmed'::regclass AND attnum > 0 ORDER BY attnum $$,
  $$ SELECT attname::text, format_type(atttypid, atttypmod), attnotnull FROM pg_attribute
      WHERE attrelid = 'evidence.submission_receipt'::regclass AND attnum > 0 ORDER BY attnum $$,
  'it has the columns of evidence.submission_receipt, which a withdrawal reads from either');
SELECT is((SELECT string_agg(r.rolname, ' ' ORDER BY r.rolname) FROM pg_roles r
            WHERE r.rolname IN ('ductus_app','ductus_auth','ductus_worker','ductus_identity','ductus_evidence','ductus_migrator',
                                'ductus_retention','ductus_test_stranger')
              AND has_function_privilege(r.oid, f.sig, 'EXECUTE')), f.roles, f.sig || ': who executes it')
FROM (VALUES ('app.my_unconfirmed_submission_receipt(uuid)', 'ductus_app ductus_identity'),
             ('app.unconfirmed_submission_receipt_of(uuid,uuid)', 'ductus_evidence ductus_identity')) AS f (sig, roles);
SELECT is((SELECT concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proconfig::text,
                            has_function_privilege('public', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.oid = f.sig::regprocedure),
  f.owner || ' t s {"search_path=\"\""} f', f.sig || ': owner, rights, volatility and search path')
FROM (VALUES ('app.my_unconfirmed_submission_receipt(uuid)', 'ductus_identity'),
             ('app.unconfirmed_submission_receipt_of(uuid,uuid)', 'ductus_evidence')) AS f (sig, owner);

-- Ana submits; the check of her record waits.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'fixture: and requests it');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_requested_submission(%L::uuid)',
  (SELECT id FROM evidence.submission_request WHERE principal_id = pg_temp.id('ana')))), 'recorded', 'fixture: and it is recorded');
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare(), 'none unavailable', 'while the check waits no receipt is made');
SELECT is(pg_temp.mine('ana'), 'found', 'and Ana reads that there is none');

-- A record found different before the check had states.
SAVEPOINT waiting;
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.submission_reconstruction
  SELECT (jsonb_populate_record(NULL::evidence.submission_reconstruction, jsonb_build_object(
    'submission_id', s.id, 'institution_id', s.institution_id, 'principal_id', s.principal_id, 'status', 'mismatch',
    'expected_sha256', s.artifact_hash, 'rebuilt_sha256', repeat('0',64), 'checked_at', now(), 'created_at', now()))).*
    FROM evidence.submission s;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare(), pg_temp.sid() || ' prepared', 'an older verdict of a mismatch counts as unreadable');
ROLLBACK TO SAVEPOINT waiting;

-- The web process froze a receipt v2 just before the check ended.
SAVEPOINT raced;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')', pg_temp.sid())),
  'prepared', 'fixture: a receipt v2 of the web process');
SELECT is(pg_temp.keep('incomplete', pg_temp.h('d'), repeat('b',64)), 'incomplete', 'then the record is found incomplete');
SELECT is((SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb)',
             id, payload_digest_sha256, pg_temp.sig()::text)) FROM evidence.submission_receipt_issuance),
  'not_found', 'and that receipt is not bound any more');
SELECT is(pg_temp.bound(), '0 0 0', 'so nothing is bound');
ROLLBACK TO SAVEPOINT raced;

SELECT is(pg_temp.keep('unreadable'), 'unreadable', 'the record cannot be read');
SELECT is(pg_temp.listed(), pg_temp.sid(), 'so the submission waits for its receipt');
SELECT is(pg_temp.listed(:'d2') || ' ' || pg_temp.prepare(p_domain => :'d2', p_key => 'key-other'), 'none not_found',
  'not for the worker of another domain');
SELECT is(pg_temp.prepare(p_key => 'key-other'), 'key_unavailable', 'the key of another institution is refused');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')', pg_temp.sid())),
  'unavailable', 'and the web process makes none');
SELECT is((SELECT count(*)::text FROM evidence.submission_receipt_issuance), '0', 'refusals freeze nothing');

-- The frozen text: exactly these fields, in the order of the canonical form.
SELECT is(pg_temp.prepare(), 'prepared', 'the worker freezes the receipt');
SELECT is(i.receipt_payload, format(
    '{"afterDeadline":%s,"artifactSha256":"%s","assignmentId":"%s","assignmentVersion":%s,"documentId":"doc-a","dueAt":"%s",'
    '"evidenceDomainId":"%s","evidencePackageId":"pkg-a","evidenceRecord":"continuity_not_confirmed","principalId":"%s",'
    '"receiptSchema":"ductus-submission-receipt-v4","requestedAt":"%s","revision":1,"signedAt":"%s","submissionId":"%s"}',
    s.after_deadline::text, s.artifact_hash, s.assignment_id, s.assignment_version,
    to_char(s.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), :'d1', s.principal_id,
    to_char(s.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    to_char(i.signed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), s.id),
  'with the submitted text, its time and its deadline, and no head, segments or gap')
  FROM evidence.submission_receipt_issuance i JOIN evidence.submission s ON s.id = i.submission_id;
SELECT is((SELECT payload_digest_sha256 = encode(sha256(convert_to(receipt_payload, 'UTF8')), 'hex')
             FROM evidence.submission_receipt_issuance), true, 'and its own digest');
SELECT is(pg_temp.listed(), 'none', 'a receipt frozen a moment ago is not frozen again');

-- The signature, refused.
SELECT is(pg_temp.attach(p_domain => :'d2'), 'not_found', 'the worker of another domain');
SELECT is(pg_temp.attach(p_digest => repeat('0',64)), 'digest_mismatch', 'the digest of another text');
SELECT is(pg_temp.attach(pg_temp.sig('key-other')), 'key_mismatch', 'the signature of another key');

-- The kind of the receipt is the one that the record allows when it is bound.
SAVEPOINT changed;
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_record_check;
DELETE FROM evidence.submission_reconstruction;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.attach(), 'not_found', 'a receipt v4 is not bound while the check waits');
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'complete', 'fixture: the record is confirmed');
SELECT is(pg_temp.attach(), 'not_found', 'nor for a confirmed record');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_receipt_issuance SET signed_at = signed_at - interval '16 minutes';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.prepare(), 'prepared', 'fixture: a receipt v2');
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_reconstruction;
UPDATE evidence.submission_record_check SET state = 'unreadable';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.attach(), 'not_found', 'and a receipt v2 is not bound for an unreadable one');
SELECT is(pg_temp.bound(), '0 0 0', 'so nothing is bound');
ROLLBACK TO SAVEPOINT changed;

-- Bound.
CREATE TEMP TABLE notified AS SELECT id FROM institution.notification;
CREATE TEMP TABLE submitted AS SELECT * FROM evidence.submission;
SELECT is(pg_temp.attach(), 'attached', 'the signature of the frozen text is bound');
SELECT is(pg_temp.bound(), '0 1 0', 'in the new table, without a receipt v2 and without a confirmation code');
SELECT is((SELECT string_agg(DISTINCT CASE WHEN n.recipient_id = pg_temp.id('ana') THEN 'ana' ELSE 'teacher' END, ' ')
             FROM institution.notification n WHERE NOT EXISTS (SELECT 1 FROM notified WHERE notified.id = n.id)), 'ana teacher',
  'and Ana and her teacher are told, as of a receipt v2');
SELECT is(pg_temp.attach(pg_temp.sig('key-a', 'B')), 'existing', 'a second signature returns the first');
SELECT is((SELECT signature FROM evidence.submission_receipt_unconfirmed), pg_temp.sig(), 'which stays bound');
SELECT results_eq($$ SELECT * FROM evidence.submission $$, $$ SELECT * FROM submitted $$, 'the submission did not change');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_receipt_issuance SET signed_at = signed_at - interval '16 minutes';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.listed(), 'none', 'and waits for nothing, not even a quarter of an hour later');

-- Who reads it: the relation decides.
SELECT payload_digest_sha256 AS digest FROM evidence.submission_receipt_unconfirmed \gset
SELECT is(pg_temp.mine(c.who, c.assignment), replace(c.expected, 'DIGEST', :'digest'), format('%s on %s: %s', c.who, c.assignment, c.expected))
  FROM (VALUES ('ana', '{z1}', 'found DIGEST'), ('dora', '{z1}', 'found'), ('vesna', '{z1}', 'not_found'), ('marko', '{z1}', 'not_found'),
               ('boris', '{z1}', 'not_found'), ('iva', '{z1}', 'not_found'), ('nina', '{z1}', 'not_found'),
               ('tomo', '{z1}', 'not_found'), ('ana', '{z3}', 'not_found')) AS c (who, assignment, expected);
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.read_submission_receipt(%L::uuid)', pg_temp.sid())), 'none',
  'the reader of receipts v2 answers as before');

-- Append-only, and only a receipt v4.
SELECT throws_ok(format(c.sql), c.code, NULL, c.why) FROM (VALUES
  ('UPDATE evidence.submission_receipt_unconfirmed SET key_id = key_id', 'ZD403', 'a bound receipt does not change'),
  ('DELETE FROM evidence.submission_receipt_unconfirmed', 'ZD403', 'nor is it deleted'),
  ('TRUNCATE evidence.submission_receipt_unconfirmed', 'ZD403', 'nor truncated')) AS c (sql, code, why);
SAVEPOINT emptied;
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE kept AS SELECT * FROM evidence.submission_receipt_unconfirmed;
DELETE FROM evidence.submission_receipt_unconfirmed;
SET LOCAL session_replication_role = origin;
SELECT throws_ok(
  $$ INSERT INTO evidence.submission_receipt_unconfirmed
     SELECT submission_id, institution_id, principal_id, issuance_id, key_id, key_version, signed_at, t.text,
            encode(sha256(convert_to(t.text, 'UTF8')), 'hex'), signature
       FROM kept, LATERAL (SELECT replace(receipt_payload, 'receipt-v4', 'receipt-v2') AS text) t $$,
  '23514', NULL, 'a receipt of another kind does not enter the table');
ROLLBACK TO SAVEPOINT emptied;

-- A withdrawal names the digest of this receipt.
SELECT is(pg_temp.withdraw(), 'withdrawn', 'Ana withdraws the submission');
SELECT ok((SELECT bool_and(strpos(w.receipt_payload, :'digest') > 0) FROM evidence.submission_withdrawal w),
  'the receipt of the withdrawal names the digest of the receipt v4');
SELECT is(pg_temp.mine('ana'), 'found', 'and the receipt of a withdrawn submission is not read any more');
SELECT is(pg_temp.bound(), '0 1 0', 'though it stays bound');

SELECT * FROM finish();
ROLLBACK;
