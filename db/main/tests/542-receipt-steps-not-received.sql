-- OS-2 (2): the submission receipt states what the client stated
-- (20261229190000). Acceptance: (1) app.prepare_submission_receipt freezes
-- with_gaps when a segment up to the submitted revision carries the client's
-- statement and continuous otherwise, and nothing else of the payload differs;
-- (2) a frozen attempt and a bound receipt keep the value they have; (3) the two
-- reads of the statements answer only a record that ends at its head, as the
-- read of the process summary; (4) owners, rights and settings are unchanged.
-- Every person, document, text and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 0. Catalogue: what the migration rewrites stays what it was.
SELECT is((SELECT format('%s|%s|%s|%s', p.proowner::regrole, p.prosecdef, p.provolatile, 'search_path=""' = ANY (p.proconfig))
    FROM pg_proc p WHERE p.oid = f.fn::regprocedure), f.owner || '|t|v|t',
  f.fn || ': owner, SECURITY DEFINER, VOLATILE, empty search_path')
FROM (VALUES ('app.prepare_submission_receipt(uuid,text,text)', 'ductus_evidence'),
             ('app.read_replay_steps_not_received(text)', 'ductus_identity'),
             ('app.read_process_summary_steps_not_received(text,text)', 'ductus_identity')) AS f (fn, owner);
SELECT set_eq(
  format($$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, %L, 'EXECUTE') $$, f.fn),
  ARRAY['ductus_app', f.owner], f.fn || ': the web role executes it; its owner besides')
FROM (VALUES ('app.prepare_submission_receipt(uuid,text,text)', 'ductus_evidence'),
             ('app.read_replay_steps_not_received(text)', 'ductus_identity'),
             ('app.read_process_summary_steps_not_received(text,text)', 'ductus_identity')) AS f (fn, owner);
SELECT ok(NOT has_schema_privilege(r, 'app', 'CREATE'), 'the migration leaves no schema right behind: ' || r)
FROM unnest(ARRAY['ductus_evidence', 'ductus_identity']) r;

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT k.name, '1', k.domain::uuid, pg_temp.id(k.faculty), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat(k.byte, 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day'
FROM (VALUES ('key-a', '00000000-0000-4000-8000-0000000000d1', 'fak_a', '11'),
             ('key-b', '00000000-0000-4000-8000-0000000000d2', 'fak_b', '22')) AS k (name, domain, faculty, byte);
RESET ROLE;

-- A commit of revision p_revision from text p_from to text p_to (letters), with or without the statement.
CREATE FUNCTION pg_temp.commit(p_actor text, p_work text, p_revision bigint, p_from text, p_to text,
                               p_segment_hash text, p_predecessor text, p_mark boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, %L::boolean)',
    'pkg-' || p_work, 'request-' || p_revision, p_revision - 1, pg_temp.sha(repeat(p_from, 64)), pg_temp.sha(repeat(p_to, 64)),
    pg_temp.descriptor(p_package => 'pkg-' || p_work, p_document => 'doc-' || p_work,
                       p_segment => format('segment-%s-%s', p_work, p_revision), p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END)::text,
    repeat(p_segment_hash, 64), format('synthetic://pkg-%s/request-%s', p_work, p_revision), repeat(p_to, 64), p_mark))
$$;
CREATE FUNCTION pg_temp.record_submission(p_actor text, p_work text, p_letter text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-' || p_work), pg_temp.h(p_letter)))
$$;
-- "outcome|evidenceRecord" of a newly frozen attempt.
CREATE FUNCTION pg_temp.prepared(p_actor text, p_work text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT outcome || '|' || (receipt_payload::jsonb ->> 'evidenceRecord')
          FROM app.prepare_submission_receipt(%L::uuid, %L, '1') $q$,
    (SELECT s.id FROM evidence.submission s JOIN evidence.submission_request r ON r.id = s.submission_request_id
      WHERE r.document_id = 'doc-' || p_work), 'key-' || p_work))
$$;
CREATE FUNCTION pg_temp.stated(p_actor text, p_read text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || stated_by,
      ',' ORDER BY ordinality), '-') FROM %s WITH ORDINALITY $q$, p_read))
$$;

-- 1. A statement on the first segment of the submitted record.
SELECT is(pg_temp.commit('tomo', 'b', 1, 'c', 'd', 'b', NULL, true), 'reserved', 'fixture: Tomo''s revision 1 with the statement');
SELECT is(pg_temp.commit('tomo', 'b', 2, 'd', 'e', 'c', 'b', false), 'reserved', 'fixture: Tomo''s revision 2 without it');
SELECT is(pg_temp.ask('tomo', $$ SELECT outcome FROM app.request_submission('doc-b', 2) $$), 'requested', 'fixture: Tomo''s request');
SELECT is(pg_temp.record_submission('tomo', 'b', 'e'), 'recorded', 'fixture: Tomo''s submission');
SELECT is(pg_temp.prepared('tomo', 'b'), 'prepared|with_gaps', 'a statement on any segment of the submitted record gives with_gaps');
SELECT is(pg_temp.prepared('tomo', 'b'), 'prepared|with_gaps', 'and so does another attempt');

-- 2. No statement up to the submitted revision; one on the revision after it.
SELECT is(pg_temp.commit('ana', 'a', 1, 'a', 'd', 'b', NULL, false), 'reserved', 'fixture: revision 1 without the statement');
SELECT is(pg_temp.commit('ana', 'a', 2, 'd', 'e', 'c', 'b', false), 'reserved', 'fixture: revision 2 without it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested', 'fixture: revision 2 is requested');
SELECT is(pg_temp.commit('ana', 'a', 3, 'e', 'f', '7', 'c', true), 'reserved', 'fixture: revision 3 with the statement');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$),
  'not_found', 'an unrecorded attempt keeps the work private from the teacher');
SELECT is(pg_temp.stated('vesna', $$app.read_process_summary_steps_not_received('doc-a', 'process_summary')$$),
  '-', 'the later draft statement stays private before the submission is recorded');
SELECT is(pg_temp.record_submission('ana', 'a', 'e'), 'recorded', 'fixture: revision 2 is submitted');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$),
  'found', 'the recorded submission opens its valid summary to the teacher');
SELECT is(pg_temp.prepared('ana', 'a'), 'prepared|continuous', 'a statement after the submitted revision is not of the submitted record');
CREATE TEMP TABLE first_attempt AS
  SELECT i.* FROM evidence.submission_receipt_issuance i WHERE i.principal_id = pg_temp.id('ana');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb) $$,
    f.id, f.payload_digest_sha256, jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)))), 'attached', 'fixture: the receipt is bound')
FROM first_attempt f;
CREATE FUNCTION pg_temp.bound() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT concat_ws(''|'', outcome, receipt_payload, payload_digest_sha256) FROM app.read_submission_receipt(%L::uuid)',
    (SELECT submission_id FROM first_attempt)))
$$;
SELECT is(pg_temp.bound(), (SELECT concat_ws('|', 'found', receipt_payload, payload_digest_sha256) FROM first_attempt),
  'fixture: the bound receipt reads continuous');

-- 3. The same submission with the statement on its last segment: only the value differs.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.steps_not_received
  (receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at)
SELECT r.id, r.evidence_package_id, r.institution_id, r.principal_id, 'doc-a', 2, 'client', now()
  FROM evidence.receipt r WHERE r.evidence_package_id = 'pkg-a' AND r.client_request_id = 'request-2';
RESET ROLE;
SELECT is(pg_temp.prepared('ana', 'a'), 'prepared|with_gaps', 'a statement on the last submitted segment gives with_gaps');
SELECT is(
  (SELECT i.receipt_payload FROM evidence.submission_receipt_issuance i
    WHERE i.principal_id = pg_temp.id('ana') AND i.id <> f.id),
  (SELECT replace(replace(f.receipt_payload, '"evidenceRecord":"continuous"', '"evidenceRecord":"with_gaps"'),
                  f.receipt_payload::jsonb ->> 'signedAt', i.receipt_payload::jsonb ->> 'signedAt')
     FROM evidence.submission_receipt_issuance i WHERE i.principal_id = pg_temp.id('ana') AND i.id <> f.id),
  'the two payloads are the same bytes but for evidenceRecord and signedAt')
FROM first_attempt f;
SELECT is_empty($$ SELECT id FROM evidence.submission_receipt_issuance WHERE payload_digest_sha256 <> pg_temp.sha(receipt_payload) $$,
  'the digest is that of the exact payload for either value');
SELECT results_eq($$ SELECT row_to_json(i)::text FROM evidence.submission_receipt_issuance i JOIN first_attempt f USING (id) $$,
  $$ SELECT row_to_json(f)::text FROM first_attempt f $$, 'the frozen attempt is unchanged');
SELECT is(pg_temp.bound(), (SELECT concat_ws('|', 'found', receipt_payload, payload_digest_sha256) FROM first_attempt),
  'the bound receipt keeps the value it was signed with');

-- 4. The reads of the statements: a record that ends at its head, and one that does not.
CREATE TEMP TABLE reads (read text);
INSERT INTO reads VALUES ($$app.read_replay_steps_not_received('doc-a')$$),
  ($$app.read_process_summary_steps_not_received('doc-a', 'process_summary')$$),
  ($$app.read_process_summary_steps_not_received('doc-a', 'fast_path')$$);
SELECT is(pg_temp.stated(a.name, r.read), 'c:client', format('%s reads the statement of the submitted record: %s', a.name, r.read))
FROM reads r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);
ALTER TABLE evidence.receipt DISABLE TRIGGER evidence_receipt_immutable;
UPDATE evidence.receipt SET receipt_payload = jsonb_set(receipt_payload::jsonb, '{revision}', '9')::text
 WHERE evidence_package_id = 'pkg-a' AND client_request_id = 'request-2';
ALTER TABLE evidence.receipt ENABLE TRIGGER evidence_receipt_immutable;
SELECT is(pg_temp.ask(a.name, $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$), 'unavailable',
  'fixture: no receipt names the submitted revision, so the summary is unavailable to ' || a.name)
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.stated(a.name, r.read), '-', format('%s then reads no statement: %s', a.name, r.read))
FROM reads r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);

SELECT * FROM finish();
ROLLBACK;
