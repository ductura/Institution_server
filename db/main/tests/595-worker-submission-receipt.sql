-- R-203: the worker signs the receipt of a submission of its own domain once its
-- record has been checked. The receipt v2 speaks of a confirmed record; an
-- incomplete or unreadable one gets the receipt v4 (597). Synthetic rows only.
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
CREATE FUNCTION pg_temp.said() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws(' ', receipt_payload::jsonb ->> 'receiptSchema', receipt_payload::jsonb ->> 'evidenceRecord'), ', ')
    FROM evidence.submission_receipt_issuance
$$;

-- Catalogue.
CREATE TEMP TABLE rpc AS SELECT unnest(ARRAY[
  'app.worker_submissions_awaiting_receipt(uuid,integer,uuid)',
  'app.worker_prepare_submission_receipt(uuid,uuid,text,text)',
  'app.worker_attach_submission_receipt(uuid,uuid,text,jsonb)'])::regprocedure::oid AS oid;
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN rpc USING (oid)
      WHERE NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig) $$,
  'the three functions are SECURITY DEFINER of the evidence role with an empty search_path');
SELECT set_eq(
  $$ SELECT DISTINCT r FROM rpc CROSS JOIN unnest(ARRAY['ductus_app','ductus_migrator','ductus_identity','ductus_auth',
       'ductus_worker','ductus_retention','ductus_test_stranger']) AS r WHERE has_function_privilege(r, oid, 'EXECUTE') $$,
  ARRAY['ductus_worker'], 'only the worker executes them');
SELECT is_empty(
  $$ SELECT r || ' ' || p.proname FROM pg_proc p
       CROSS JOIN unnest(ARRAY['ductus_app','ductus_migrator','ductus_identity','ductus_auth','ductus_worker',
                               'ductus_retention','ductus_test_stranger']) AS r
      WHERE p.pronamespace = 'evidence'::regnamespace
        AND p.proname IN ('freeze_submission_receipt','bind_submission_receipt','submission_receipt_signature_valid',
                          'submission_record_confirmed','submission_record_unconfirmed')
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  'nobody reaches the shared internal functions directly');

-- Ana submits; her record has not been checked yet.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'fixture: and requests it');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_requested_submission(%L::uuid)',
  (SELECT id FROM evidence.submission_request WHERE principal_id = pg_temp.id('ana')))), 'recorded', 'fixture: and it is recorded');
SELECT is(pg_temp.listed(), 'none', 'a record that was not checked has no receipt to sign');
SELECT is(pg_temp.prepare(), 'unavailable', 'nor is one prepared on request');

-- States in which no receipt v2 is made.
SAVEPOINT unchecked;
SELECT is(pg_temp.keep('unavailable'), 'unavailable', 'a check that could not be made');
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare(), 'none unavailable', 'signs nothing');
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'complete', 'until one that succeeds');
SELECT is(pg_temp.listed(), pg_temp.sid(), 'and then the submission is listed');
ROLLBACK TO SAVEPOINT unchecked;
SELECT is(pg_temp.keep('incomplete', pg_temp.h('d'), repeat('b',64)), 'incomplete', 'an incomplete record that still gives the text');
SELECT is((SELECT status FROM evidence.submission_reconstruction), 'verified', 'has a verdict about the text');
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare(), pg_temp.sid() || ' prepared', 'and is listed and prepared');
SELECT is(pg_temp.said(), 'ductus-submission-receipt-v4 continuity_not_confirmed', 'but no receipt calls it unbroken');
ROLLBACK TO SAVEPOINT unchecked;
SELECT is(pg_temp.keep('unreadable'), 'unreadable', 'an unreadable record');
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare(), pg_temp.sid() || ' prepared', 'is listed and prepared too');
SELECT is(pg_temp.said(), 'ductus-submission-receipt-v4 continuity_not_confirmed', 'with the same statement');
ROLLBACK TO SAVEPOINT unchecked;

-- A confirmed record.
SELECT is(pg_temp.keep('complete', pg_temp.h('d')), 'complete', 'the record gives the submitted text');
SELECT is(pg_temp.listed(), pg_temp.sid(), 'the submission waits for its receipt');
SELECT is(pg_temp.listed(:'d2'), 'none', 'not for the worker of another domain');
SELECT is(pg_temp.prepare(p_domain => :'d2', p_key => 'key-other'), 'not_found', 'who cannot prepare it either');
SELECT is(pg_temp.prepare(p_submission => '00000000-0000-4000-8000-0000000000ff'), 'not_found', 'an unknown submission');
SELECT is(pg_temp.prepare(p_key => ''), 'invalid', 'an empty key name');
SELECT is(pg_temp.prepare(p_key => k.key, p_version => k.version), 'key_unavailable', k.why)
  FROM (VALUES ('key-other', '1', 'the key of another institution is refused'), ('key-a', '2', 'another version too'),
               ('key-none', '1', 'and an unknown key')) AS k(key, version, why);
SELECT matches(pg_temp.worker(format('SELECT count(*)::text FROM app.worker_submissions_awaiting_receipt(%s, %s, NULL)', a.d, a.l)),
  '^22023', 'an invalid request: ' || a.l)
  FROM (VALUES ('NULL', '10'), (quote_literal(:'d1'), '0'), (quote_literal(:'d1'), '1001'), (quote_literal(:'d1'), 'NULL')) AS a(d, l);
SELECT is((SELECT count(*)::text FROM evidence.submission_receipt_issuance), '0', 'refusals freeze nothing');

-- The same text as the one the web process freezes, but for the time.
SAVEPOINT web;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')', pg_temp.sid())),
  'prepared', 'the web process freezes the receipt');
SELECT (receipt_payload::jsonb - 'signedAt')::text AS web_payload, pg_temp.listed() AS web_listed
  FROM evidence.submission_receipt_issuance \gset
SELECT is(:'web_listed'::text, 'none', 'while it signs, the worker leaves the submission alone');
ROLLBACK TO SAVEPOINT web;
SELECT is(pg_temp.prepare(), 'prepared', 'the worker freezes the receipt');
SELECT is((SELECT (receipt_payload::jsonb - 'signedAt')::text FROM evidence.submission_receipt_issuance), :'web_payload'::text,
  'with the same text');
SELECT is((SELECT receipt_payload::jsonb ->> 'evidenceRecord' FROM evidence.submission_receipt_issuance), 'continuous',
  'of an unbroken record');
SELECT is((SELECT payload_digest_sha256 = encode(sha256(convert_to(receipt_payload, 'UTF8')), 'hex')
             FROM evidence.submission_receipt_issuance), true, 'and its own digest');
SELECT is(pg_temp.listed(), 'none', 'a receipt frozen a moment ago is not frozen again');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_receipt_issuance SET signed_at = signed_at - interval '16 minutes';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.listed(), pg_temp.sid(), 'after a quarter of an hour without a signature it is listed again');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission_receipt_issuance SET signed_at = signed_at + interval '16 minutes';
SET LOCAL session_replication_role = origin;

-- Steps the client says did not reach the server: with_gaps, as on the web.
SAVEPOINT gaps;
SET LOCAL session_replication_role = replica;
INSERT INTO evidence.steps_not_received
  (receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at)
SELECT r.id, r.evidence_package_id, pg_temp.id('fak_a'), pg_temp.id('ana'), 'doc-a', 1, 'client', now()
  FROM evidence.receipt r WHERE r.evidence_package_id = 'pkg-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.prepare(), 'prepared', 'a submission with steps that did not arrive');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')', pg_temp.sid())),
  'prepared', 'prepared by both processes');
SELECT is((SELECT string_agg(receipt_payload::jsonb ->> 'evidenceRecord', ' ' ORDER BY signed_at)
             FROM evidence.submission_receipt_issuance), 'continuous with_gaps with_gaps', 'says so in both');
ROLLBACK TO SAVEPOINT gaps;

-- The signature.
SELECT is(pg_temp.attach(pg_temp.sig() - 'algorithm'), 'invalid', 'an envelope without a field');
SELECT is(pg_temp.attach(pg_temp.sig() || '{"signatureBase64Url":"x"}'), 'invalid', 'a short signature');
SELECT is(pg_temp.attach('[]'), 'invalid', 'an envelope that is no object');
SELECT is(pg_temp.attach(p_digest => 'x'), 'invalid', 'a malformed digest');
SELECT is(pg_temp.attach(p_domain => :'d2'), 'not_found', 'the worker of another domain');
SELECT is(pg_temp.attach(p_digest => repeat('0',64)), 'digest_mismatch', 'the digest of another text');
SELECT is(pg_temp.attach(pg_temp.sig('key-other')), 'key_mismatch', 'the signature of another key');
SAVEPOINT revoked;
SET LOCAL session_replication_role = replica;
UPDATE evidence.signing_key SET revoked_at = now() WHERE key_id = 'key-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.attach() || ' ' || pg_temp.prepare(), 'key_revoked key_unavailable', 'a revoked key signs nothing');
ROLLBACK TO SAVEPOINT revoked;
SELECT is((SELECT count(*)::text FROM evidence.submission_receipt), '0', 'refusals bind nothing');
CREATE TEMP TABLE notified AS SELECT id FROM institution.notification;
CREATE TEMP TABLE submitted AS SELECT * FROM evidence.submission;
SELECT is(pg_temp.attach(), 'attached', 'the signature of the frozen text is bound');
SELECT is((SELECT count(*)::text FROM evidence.submission_confirmation_code), '1', 'the submission gets its confirmation code');
SELECT is((SELECT count(*)::text FROM institution.notification n WHERE recipient_id = pg_temp.id('ana')
             AND NOT EXISTS (SELECT 1 FROM notified WHERE notified.id = n.id)), '1', 'and Ana is told that her receipt is ready');
SELECT is(pg_temp.attach(pg_temp.sig('key-a', 'B')), 'existing', 'a second signature returns the first');
SELECT is((SELECT signature FROM evidence.submission_receipt), pg_temp.sig(), 'which stays bound');
SELECT is(pg_temp.listed(), 'none', 'the submission waits for nothing');
SELECT results_eq($$ SELECT * FROM evidence.submission $$, $$ SELECT * FROM submitted $$, 'and did not change');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.read_submission_receipt(%L::uuid)', pg_temp.sid())), 'found',
  'Ana reads the receipt');

-- Withdrawn: no receipt is made for it any more. Her receipt is taken away only
-- to tell the two reasons apart.
CREATE FUNCTION pg_temp.take_receipt() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  DELETE FROM evidence.submission_receipt;
  UPDATE evidence.submission_receipt_issuance SET signed_at = signed_at - interval '16 minutes';
  SET LOCAL session_replication_role = origin;
END
$$;
SAVEPOINT bound;
SELECT lives_ok('SELECT pg_temp.take_receipt()', 'fixture: a submission without its receipt');
SELECT is(pg_temp.listed(), pg_temp.sid(), 'would be listed');
ROLLBACK TO SAVEPOINT bound;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}::uuid, 'key-a', '1') $$), 'withdrawn',
  'Ana withdraws the submission');
SELECT lives_ok('SELECT pg_temp.take_receipt()', 'fixture: the same without its receipt');
SELECT is(pg_temp.listed() || ' ' || pg_temp.prepare() || ' ' || pg_temp.attach(), 'none unavailable not_found',
  'a withdrawn submission is not listed, prepared or bound');

SELECT * FROM finish();
ROLLBACK;
