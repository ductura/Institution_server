-- F4S-PREDAJA (20261220910000): the state of a submission attempt is read the
-- same way by the request, the record, the declaration, the withdrawal, the
-- student's verdict and the rhythm of typing. Every person, key, comment and
-- date below is invented (fixtures/institution.inc: Vesna teaches K1, Ana
-- studies in it); each case is rolled back, so they do not depend on each other.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day';
RESET ROLE;

CREATE TEMP TABLE demo_conversation (
  conversation_id uuid PRIMARY KEY,
  student_id uuid NOT NULL,
  reason text NOT NULL,
  required_through_seq integer NOT NULL,
  message_hashes text[] NOT NULL
);
GRANT SELECT ON demo_conversation TO ductus_evidence;

-- Only this test transaction replaces the M9.5 source (as 228).
CREATE OR REPLACE FUNCTION declaration.conversation_snapshot(
  p_institution uuid, p_assignment uuid, p_student uuid, p_document text, p_revision bigint
) RETURNS TABLE (conversation_id uuid, reason text, required_through_seq integer, message_hashes text[])
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.conversation_id, c.reason, c.required_through_seq, c.message_hashes FROM pg_temp.demo_conversation c
    WHERE c.student_id = p_student AND p_institution = pg_temp.id('fak_a')
      AND p_assignment = pg_temp.id('z1') AND p_document = 'doc-a'
$$;

CREATE FUNCTION pg_temp.save(p_base int, p_confirm boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  form text := '{"formId":"test-izjava","formSchema":"ductura-declaration-form-v1","formVersion":1,"text":"Izmišljeni obrazac."}';
  body jsonb := jsonb_build_object('baseVersion',p_base,'revision',1,'confirm',p_confirm,
    'form',jsonb_build_object('formId','test-izjava','formVersion',1,'formSha256',pg_temp.sha(form)),
    'ownWork','{"confirmed":true}'::jsonb,'humanHelp','{"received":false,"entries":[]}'::jsonb,
    'ai',jsonb_build_object('use','not_used','attachments','[]'::jsonb,'declaredTools','[]'::jsonb,
      'externalAttachmentIds','[]'::jsonb));
  v text;
BEGIN
  v := pg_temp.ask('ana',format('SELECT declaration.save_statement({z1}, %L::jsonb, %L)',body,form));
  RETURN CASE WHEN v LIKE '{%' THEN v::jsonb ELSE jsonb_build_object('error', v) END;
END $$;
CREATE FUNCTION pg_temp.require(p_value text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT required::text FROM institution.set_declaration_required({z1}, %s)', p_value))
$$;
CREATE FUNCTION pg_temp.submit() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a', 1) $q$)
$$;
CREATE FUNCTION pg_temp.record(p_attempt integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', q.id, q.content_hash))
    FROM evidence.submission_request q WHERE q.document_id = 'doc-a' AND q.attempt = p_attempt
$$;
CREATE FUNCTION pg_temp.sub(p_attempt integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT s.id FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE q.document_id = 'doc-a' AND q.attempt = p_attempt
$$;
CREATE FUNCTION pg_temp.give_back(p_due timestamptz) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    $q$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Izmišljeni komentar za doradu.', %s) $q$,
    coalesce(quote_literal(p_due) || '::timestamptz', 'NULL')))
$$;
CREATE FUNCTION pg_temp.withdraw() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', 'SELECT outcome FROM app.withdraw_submission({z1}::uuid, ''key-a'', ''1'')')
$$;
CREATE FUNCTION pg_temp.mine() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT outcome || ' ' || coalesce(state, '-') FROM app.my_submission_reconstruction({z1}) $q$)
$$;
CREATE FUNCTION pg_temp.verdict(p_submission uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
    'SELECT app.worker_record_submission_reconstruction(%L::uuid, %L::uuid, %L)',
    '00000000-0000-4000-8000-0000000000d1', p_submission,
    (SELECT s.artifact_hash FROM evidence.submission s WHERE s.id = p_submission)))
$$;
-- A withdrawal of the given submission with its bound receipt, as their owner
-- writes them (the signing itself is not part of these cases).
CREATE FUNCTION pg_temp.withdrawn(p_submission uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_payload text := 'izmisljeno-povlacenje-' || p_submission::text;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
    withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  VALUES (v_id, p_submission, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'),
    now(), now() + interval '1 day', 'key-a', '1', now(), v_payload,
    encode(sha256(convert_to(v_payload, 'UTF8')), 'hex'));
  INSERT INTO evidence.submission_withdrawal_receipt (withdrawal_id, institution_id, principal_id, key_id,
    key_version, payload_digest_sha256, signature, bound_at)
  VALUES (v_id, pg_temp.id('fak_a'), pg_temp.id('ana'), 'key-a', '1',
    encode(sha256(convert_to(v_payload, 'UTF8')), 'hex'),
    jsonb_build_object('keyId', 'key-a', 'keyVersion', '1', 'value', 'izmisljeni-potpis'), now());
  RESET ROLE;
END $$;
CREATE FUNCTION pg_temp.burst() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT app.input_rhythm_record('doc-a', ARRAY[40, 60]) $q$)
$$;
CREATE FUNCTION pg_temp.rhythm_row(p_due timestamptz) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.input_rhythm (institution_id, assignment_id, student_id, gaps_ms, recorded_at, delete_after)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), ARRAY[100, 200], now() - interval '1 day', p_due)
  RETURNING id INTO v_id;
  RESET ROLE;
  RETURN v_id;
END $$;
-- The dates of Ana's bursts that the given submission set, and those with none.
CREATE FUNCTION pg_temp.dated_by(p_submission uuid) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM evidence.input_rhythm r, evidence.submission s
   WHERE s.id = p_submission AND r.student_id = pg_temp.id('ana')
     AND r.delete_after = s.requested_at + interval '30 days'
$$;
CREATE FUNCTION pg_temp.undated() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM evidence.input_rhythm r WHERE r.student_id = pg_temp.id('ana') AND r.delete_after IS NULL
$$;

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.submission_withdrawal_limit()'::regprocedure,
                      'evidence.input_rhythm_due_on_uncount()'::regprocedure)
        AND (p.proowner <> 'ductus_evidence'::regrole OR p.prosecdef OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the new helpers belong to the evidence role, are not SECURITY DEFINER and pin an empty search_path');
SELECT is_empty(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity']) AS r
      CROSS JOIN unnest(ARRAY['app.submission_withdrawal_limit()', 'evidence.input_rhythm_due_on_uncount()']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  'no runtime role executes the new helpers');
SELECT is(app.submission_withdrawal_limit(), 5, 'a work is withdrawn at most five times');
SELECT is(
  (SELECT string_agg(t.tgrelid::regclass::text || ' ' || t.tgtype::text || ' ' || t.tgenabled::text || ' '
                     || t.tgdeferrable::text, ', ' ORDER BY t.tgrelid::regclass::text)
     FROM pg_trigger t
    WHERE t.tgname IN ('evidence_submission_withdrawal_sets_rhythm_due', 'evidence_submission_return_sets_rhythm_due')
      AND t.tgfoid = 'evidence.input_rhythm_due_on_uncount()'::regprocedure),
  'evidence.submission_return 5 A false, evidence.submission_withdrawal 5 A false',
  'after each inserted withdrawal or return row; enabled, not deferrable');
SELECT ok(pg_get_functiondef('evidence.input_rhythm_due_on_uncount()'::regprocedure)
            LIKE '%evidence.input_rhythm_lock(NEW.institution_id, NEW.assignment_id, NEW.principal_id)%',
  'the date is set under the rhythm lock of the work');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
          AND NOT has_schema_privilege('ductus_evidence', 'declaration', 'CREATE'),
  'after the migration the evidence role keeps no CREATE on the schemas');

SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');

-- 2. F4S-04: a request written while no declaration was required.
SAVEPOINT declaration_later;
SELECT is(pg_temp.submit(), 'requested', 'the request is written while no declaration is required');
SELECT is(pg_temp.require('true'), 'true', 'the teacher then requires a declaration');
SELECT is(pg_temp.record(1), 'ZD428: declaration_required', 'the request without one is not recorded');
SELECT is(pg_temp.save(0, true) #>> '{statement,state}', 'confirmed', 'the student can confirm her declaration');
SELECT is(pg_temp.submit(), 'requested', 'the next click opens the next attempt');
SELECT is((SELECT string_agg(q.attempt || ':' || (q.declaration_version_id IS NOT NULL)::text, ' ' ORDER BY q.attempt)
             FROM evidence.submission_request q WHERE q.document_id = 'doc-a'),
  '1:false 2:true', 'the next attempt carries the declaration');
SELECT is(pg_temp.record(2), 'recorded', 'and is recorded');
SELECT is(pg_temp.require('false'), 'false', 'the teacher no longer requires one');
SELECT is(pg_temp.record(1), 'ZD428: declaration_required', 'the replaced request is never recorded');
SELECT is((SELECT count(*) FROM evidence.submission), 1::bigint, 'one submission of the work');
ROLLBACK TO SAVEPOINT declaration_later;

-- 3. F4S-05: the student's verdict is the one of the live submission of the latest attempt.
SAVEPOINT verdict;
SELECT is(pg_temp.submit(), 'requested', 'fixture: Ana requests revision 1');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her submission is recorded');
SELECT is(pg_temp.verdict(pg_temp.sub(1)), 'verified', 'the worker keeps a verdict');
SELECT is(pg_temp.mine(), 'found verified', 'she reads it');
SELECT is(pg_temp.give_back(NULL), 'returned', 'the teacher returns the work');
SELECT is(pg_temp.mine(), 'not_found -', 'a returned submission has no verdict for her');
SELECT is(pg_temp.submit(), 'requested', 'she submits again');
SELECT is(pg_temp.record(2), 'recorded', 'the next attempt is recorded');
SELECT is(pg_temp.mine(), 'found pending', 'she reads the state of the next attempt');
ROLLBACK TO SAVEPOINT verdict;

-- 4. F4S-10: a returned submission is not withdrawn.
SAVEPOINT returned;
SELECT is(pg_temp.submit(), 'requested', 'fixture: Ana requests revision 1');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her submission is recorded');
SELECT is(pg_temp.give_back(NULL), 'returned', 'the teacher returns the work');
SELECT is(pg_temp.withdraw(), 'returned', 'the withdrawal answers that the work was returned');
SELECT is((SELECT count(*) FROM evidence.submission_withdrawal), 0::bigint, 'and nothing is written');
ROLLBACK TO SAVEPOINT returned;

-- 5. F4S-11: the revision date of a return lets the next click through after the deadline.
SAVEPOINT revision_due;
SELECT is(pg_temp.submit(), 'requested', 'fixture: Ana requests revision 1 in time');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her submission is recorded');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now() - interval '2 days',
          now() - interval '1 day', 'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'));
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 3, pg_temp.id('ana'), pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.ask('vesna', $$ SELECT late_submission_allowed::text
  FROM institution.set_late_submission_allowed({z1}, false) $$), 'false', 'the teacher allows no late submission');
SAVEPOINT revision_open;
SELECT is(pg_temp.give_back(now() + interval '2 days'), 'returned', 'returned with a revision date in two days');
SELECT is(pg_temp.submit(), 'requested', 'within the revision date the next attempt is requested');
ROLLBACK TO SAVEPOINT revision_open;
SAVEPOINT revision_none;
SELECT is(pg_temp.give_back(NULL), 'returned', 'returned without a revision date');
SELECT is(pg_temp.submit(), 'not_open', 'after the deadline the next attempt is refused');
ROLLBACK TO SAVEPOINT revision_none;
SAVEPOINT revision_past;
SELECT is(pg_temp.give_back(now() - interval '1 hour'), 'returned', 'returned with a revision date already past');
SELECT is(pg_temp.submit(), 'not_open', 'after both dates the next attempt is refused');
ROLLBACK TO SAVEPOINT revision_past;
ROLLBACK TO SAVEPOINT revision_due;

-- 6. F4S-12: a withdrawal or a return gives the dates that submission set to the next one.
SAVEPOINT rhythm;
SELECT is(pg_temp.burst(), 'true', 'a burst is recorded before the submission');
CREATE TEMP TABLE other_row AS SELECT pg_temp.rhythm_row(now() + interval '5 days') AS id;
SELECT is(pg_temp.submit(), 'requested', 'fixture: Ana requests revision 1');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her submission is recorded');
SELECT is(pg_temp.dated_by(pg_temp.sub(1)), 1::bigint, 'the submission dates the burst');
SELECT is(pg_temp.give_back(NULL), 'returned', 'the teacher returns the work');
SELECT is(pg_temp.dated_by(pg_temp.sub(1)), 0::bigint, 'no burst keeps the date of the returned submission');
SELECT is(pg_temp.undated(), 1::bigint, 'the burst waits for the next submission');
SELECT is((SELECT delete_after FROM evidence.input_rhythm WHERE id = (SELECT id FROM other_row)),
  now() + interval '5 days', 'a burst with an earlier date of its own keeps it');
SELECT is(pg_temp.submit(), 'requested', 'she submits again');
SELECT is(pg_temp.record(2), 'recorded', 'the next attempt is recorded');
SELECT is(pg_temp.dated_by(pg_temp.sub(2)), 1::bigint, 'the next submission dates the burst');
DO $$ BEGIN PERFORM pg_temp.withdrawn(pg_temp.sub(2)); END $$;
SELECT is(pg_temp.dated_by(pg_temp.sub(2)), 0::bigint, 'no burst keeps the date of the withdrawn submission');
SELECT is(pg_temp.undated(), 1::bigint, 'the burst waits again for the next submission');
SELECT is((SELECT delete_after FROM evidence.input_rhythm WHERE id = (SELECT id FROM other_row)),
  now() + interval '5 days', 'the burst with its own date still keeps it');
ROLLBACK TO SAVEPOINT rhythm;

-- 7. F4S-14: a work is withdrawn at most app.submission_withdrawal_limit() times.
SAVEPOINT withdrawal_limit;
SELECT is(pg_temp.submit(), 'requested', 'fixture: Ana requests revision 1');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her submission is recorded');
DO $$ BEGIN PERFORM pg_temp.withdrawn(pg_temp.sub(1)); END $$;
SELECT is(pg_temp.submit(), 'requested', 'after the withdrawal she submits again');
SELECT is(pg_temp.record(2), 'recorded', 'the next attempt is recorded');
SELECT is(pg_temp.withdraw(), 'pending', 'below the limit the withdrawal goes on to its receipt');
CREATE OR REPLACE FUNCTION app.submission_withdrawal_limit() RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT 1 $$;
SELECT is(pg_temp.withdraw(), 'limit', 'at the limit the withdrawal is refused');
SELECT is((SELECT count(*) FROM evidence.submission_withdrawal), 1::bigint, 'and nothing is written');
ROLLBACK TO SAVEPOINT withdrawal_limit;
SELECT is(app.submission_withdrawal_limit(), 5, 'the limit is back after the case');

SELECT is((SELECT count(*) FROM evidence.submission_request), 0::bigint, 'every case was rolled back');

SELECT * FROM finish();
ROLLBACK;
