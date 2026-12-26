-- R-155 (20261228270000): the student's click binds the thresholds of origin in force to the request,
-- whole and for good, and the comparison of a submitted work follows them, not those of today. The
-- teacher and the student get one answer. Requests from before the record are in
-- tests/db/submission-origin-rules-migration.integration.test.ts. Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.put(p_percent integer, p_strictness text DEFAULT 'hard', p_kind text DEFAULT 'pasted_unknown')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format('SELECT app.origin_threshold_put(%L, %s, %L)::text', p_kind, p_percent, p_strictness)) $$;
CREATE FUNCTION pg_temp.clear() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', $q$ SELECT app.origin_threshold_clear('pasted_unknown')::text $q$) $$;
CREATE FUNCTION pg_temp.click(p_revision bigint DEFAULT 1, p_actor text DEFAULT 'ana') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.request_submission(''doc-a'', %s)', p_revision)) $$;
CREATE FUNCTION pg_temp.record(p_attempt integer, p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request
    WHERE attempt = %s), %L)', p_attempt, pg_temp.h(p_body))) $$;
-- What a person is told: the rules, whether those of now are others, and the comparison.
CREATE FUNCTION pg_temp.seen(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT string_agg(concat_ws(' ', basis, differs, kind, status, measured_percent, threshold_percent), ', ')
    FROM app.work_origin_comparison('doc-a') $q$) $$;
CREATE FUNCTION pg_temp.both(p_expected text, p_name text) RETURNS SETOF text LANGUAGE plpgsql AS $$
BEGIN
  RETURN NEXT is(pg_temp.seen('vesna'), p_expected, 'the teacher: ' || p_name);
  RETURN NEXT is(pg_temp.seen('ana'), p_expected, 'the student: ' || p_name);
  RETURN QUERY SELECT is(pg_temp.ask(a, format($q$ SELECT string_agg(concat_ws(' ', kind, status, measured_percent, threshold_percent), ', ') FROM app.%I('doc-a') $q$, f)),
                 pg_temp.ask('ana', $q$ SELECT string_agg(concat_ws(' ', kind, status, measured_percent, threshold_percent), ', ')
                   FROM app.work_origin_comparison('doc-a') WHERE kind IS NOT NULL $q$), f || ' says the same to ' || a)
    FROM unnest(ARRAY['work_origin_threshold_status', 'work_origin_threshold_status_v2']) f CROSS JOIN unnest(ARRAY['vesna', 'ana']) a;
END $$;
-- What each request has, by attempt.
CREATE FUNCTION pg_temp.bound() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(q.attempt || ': ' || CASE WHEN r.request_id IS NULL THEN 'unknown' ELSE coalesce(
           (SELECT string_agg(concat_ws(' ', t.kind, t.percent::integer, t.strictness), ' + ')
              FROM jsonb_to_recordset(r.thresholds) t(kind text, percent numeric, strictness text)), 'none') END, ', ' ORDER BY q.attempt)
    FROM evidence.submission_request q LEFT JOIN evidence.submission_request_origin_rules r ON r.request_id = q.id $$;

-- 1. Catalogue.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'evidence.submission_request_origin_rules'::regclass),
  't|t|ductus_evidence', 'the table belongs to the evidence role, with RLS enabled and forced');
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_auth', 'ductus_worker', 'ductus_retention',
                                            'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.submission_request_origin_rules', p) $$, 'no runtime role touches its rows');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention', 'public']) r
      CROSS JOIN unnest(ARRAY['app.origin_rules_in_force(uuid)', 'app.origin_rules_at_click(uuid,uuid)', 'app.work_origin_comparison(text)',
                              'evidence.bind_origin_rules()', 'evidence.is_origin_rules(jsonb)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_identity app.origin_rules_in_force(uuid)', 'ductus_evidence app.origin_rules_in_force(uuid)',
        'ductus_identity app.origin_rules_at_click(uuid,uuid)', 'ductus_evidence app.origin_rules_at_click(uuid,uuid)',
        'ductus_identity app.work_origin_comparison(text)', 'ductus_app app.work_origin_comparison(text)',
        'ductus_evidence evidence.bind_origin_rules()', 'ductus_evidence evidence.is_origin_rules(jsonb)'],
  'the web role asks only for the comparison');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
      AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'no CREATE is left');
SELECT hasnt_function('app', 'earlier_origin_rules', 'nor the reader of the trail');
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'evidence.submission_request_origin_rules'), '16',
  'it leaves with the institution, as the request does');

-- 2. The set is closed.
SELECT ok(evidence.is_origin_rules(v::jsonb), 'a set: ' || v)
  FROM unnest(ARRAY['[]', '[{"kind":"pasted_unknown","percent":0,"strictness":"hard"}]',
    '[{"kind":"assistant_match","percent":12.5,"strictness":"soft"},{"kind":"pasted_known","percent":100,"strictness":"hard"}]']) v;
SELECT is(evidence.is_origin_rules(v::jsonb), false, 'not a set: ' || v)
  FROM unnest(ARRAY['null', '{}', '3', '[1]', '[null]', '[{}]', '[{"kind":"typed","percent":5,"strictness":"hard"}]',
    '[{"kind":"unknown_input","percent":5,"strictness":"hard"}]', '[{"kind":"pasted_unknown","percent":101,"strictness":"hard"}]',
    '[{"kind":"pasted_unknown","percent":"5","strictness":"hard"}]', '[{"kind":"pasted_unknown","percent":5}]',
    '[{"kind":"pasted_unknown","percent":5,"strictness":"other"}]', '[{"kind":"pasted_unknown","percent":5,"strictness":"hard","who":1}]',
    '[{"kind":"pasted_unknown","percent":5,"strictness":"hard"},{"kind":"pasted_unknown","percent":6,"strictness":"hard"}]',
    '[{"kind":"pasted_unknown","percent":5,"strictness":"hard"},{"kind":"pasted_known","percent":6,"strictness":"hard"}]']) v;
SELECT is(evidence.is_origin_rules(NULL), false, 'nor is NULL');

-- 3. A work not submitted follows the rules of now.
SELECT is(pg_temp.ask('ana', $$ SELECT 'ok' FROM app.work_origin_record('doc-a', 'typed', 900) $$), 'ok', 'fixture: Ana types 900');
SELECT is(pg_temp.ask('ana', $$ SELECT 'ok' FROM app.work_origin_record('doc-a', 'pasted_unknown', 100) $$), 'ok', 'fixture: and pastes 100');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
SAVEPOINT bare;
SELECT pg_temp.both('current', 'nothing is set, nothing is compared');
SELECT is(pg_temp.put(5), 'true', 'the faculty allows 5');
SELECT pg_temp.both('current pasted_unknown exceeded 10.0 5.0', 'a work not submitted is over it');
SELECT is(pg_temp.put(15), 'true', 'then 15');
SELECT pg_temp.both('current pasted_unknown in_line 10.0 15.0', 'and is now in line');
SELECT is(pg_temp.click(9), 'stale_revision', 'a click on another revision is refused');
SELECT is(pg_temp.click(1, 'dora'), 'unauthorized', 'and a click on another''s work');
SELECT is((SELECT count(*) FROM evidence.submission_request_origin_rules), 0::bigint, 'nothing is bound');

-- 4. The fault of R-155, reversed: later changes reach no submitted work.
SELECT is(pg_temp.click(), 'requested', 'Ana clicks');
SAVEPOINT clicked;
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard', 'the rules of the click are bound');
SELECT is((SELECT r.in_force_since = (SELECT max(e.occurred_at) FROM audit.origin_threshold_event e)
             FROM evidence.submission_request_origin_rules r), true, 'with the time they hold from');
SELECT is(pg_temp.put(5), 'true', 'the faculty lowers it to 5 before the record');
SELECT is(pg_temp.click(), 'existing', 'she clicks again');
SELECT is(pg_temp.record(1, 'd'), 'recorded', 'the submission is recorded');
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard', 'the rules of the click stay');
SELECT pg_temp.both('submission t pasted_unknown in_line 10.0 15.0', 'the submitted work keeps 15, and it is said that the rules changed');
SELECT is(pg_temp.put(15, 'soft'), 'true', 'only the strictness is another');
SELECT pg_temp.both('submission t pasted_unknown in_line 10.0 15.0', 'that is a change too');
SELECT is(pg_temp.clear(), 'true', 'the faculty takes the rule out');
SELECT pg_temp.both('submission t pasted_unknown in_line 10.0 15.0', 'the submitted work still keeps it');
SELECT is(pg_temp.put(15), 'true', 'and writes it again');
SELECT pg_temp.both('submission f pasted_unknown in_line 10.0 15.0', 'the rules are the same as then');
SELECT is(pg_temp.put(50, 'soft', 'assistant_match'), 'true', 'a rule for another kind comes later');
SELECT pg_temp.both('submission t pasted_unknown in_line 10.0 15.0', 'it is not applied to the submitted work');
SELECT is(pg_temp.ask(a, $$ SELECT 1 FROM app.work_origin_comparison('doc-a') $$), 'ZD403: forbidden', 'nothing is said to ' || a)
  FROM unnest(ARRAY['dora', 'marko']) a;

-- 5. Withdrawn: not submitted, so the rules of now; submitted again: those of the new click.
SAVEPOINT recorded;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
RESET ROLE;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)) $$;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')',
  (SELECT id FROM evidence.submission))), 'prepared', 'fixture: her receipt is prepared');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb)',
    (SELECT id FROM evidence.submission_receipt_issuance), (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance),
    pg_temp.sig()::text)), 'attached', 'fixture: and bound');
SELECT is(pg_temp.put(5), 'true', 'the faculty allows 5 again');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn', 'Ana withdraws');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt(%L::uuid, %L, %L::jsonb)',
    (SELECT id FROM evidence.submission_withdrawal), (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal),
    pg_temp.sig()::text)), 'attached', 'fixture: with a signed receipt');
SELECT pg_temp.both('current assistant_match in_line 0.0 50.0, current pasted_unknown exceeded 10.0 5.0', 'a withdrawn work follows the rules of now');
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard', 'the withdrawn submission keeps its own');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'Ana commits revision 2');
SELECT is(pg_temp.click(2), 'requested', 'and submits it');
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard, 2: assistant_match 50 soft + pasted_unknown 5 hard', 'each submission has its own rules');
SELECT pg_temp.both('submission f assistant_match in_line 0.0 50.0, submission f pasted_unknown exceeded 10.0 5.0', 'the new one is compared with the new rules');
ROLLBACK TO SAVEPOINT recorded;

-- 6. Returned for revision: the rules of the submission until the next click, then those of that click.
SELECT is(pg_temp.put(5), 'true', 'the faculty allows 5 again');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', now() + interval '9 days') $$),
  'returned', 'Vesna returns the work');
SELECT pg_temp.both('submission t pasted_unknown in_line 10.0 15.0', 'a returned work keeps the rules of its submission');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'Ana commits revision 2');
SELECT is(pg_temp.click(2), 'requested', 'and clicks again');
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard, 2: assistant_match 50 soft + pasted_unknown 5 hard', 'the first submission keeps its own');

-- 7. Nobody changes what is bound.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', q), '^ZD403:', 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE evidence.submission_request_origin_rules SET thresholds = ''[]'' RETURNING 1',
                    'DELETE FROM evidence.submission_request_origin_rules RETURNING 1',
                    'TRUNCATE evidence.submission_request_origin_rules']) q;
SELECT matches(pg_temp.ask('ana', q), '^42501:', 'refused to the web role: ' || q)
  FROM unnest(ARRAY['SELECT thresholds FROM evidence.submission_request_origin_rules',
                    'SELECT thresholds FROM app.origin_rules_in_force({fak_a})',
                    'SELECT outcome FROM app.origin_rules_at_click({z1}, {ana})']) q;
ROLLBACK TO SAVEPOINT bare;

-- 8. Nothing set at the click is known too, and stays so.
SELECT is(pg_temp.click(), 'requested', 'Ana submits while nothing is set');
SELECT is(pg_temp.bound(), '1: none', 'that there were no rules is recorded');
SELECT pg_temp.both('submission f', 'nothing is compared');
SELECT is(pg_temp.put(5), 'true', 'the faculty sets 5 afterwards');
SELECT pg_temp.both('submission t', 'still nothing, and it is said that the rules changed');
ROLLBACK TO SAVEPOINT bare;

-- 9. A request without a row: the rules are not known, never those of today.
SELECT is(pg_temp.put(5), 'true', 'the faculty allows 5');
ALTER TABLE evidence.submission_request DISABLE TRIGGER bind_origin_rules;
SELECT is(pg_temp.click(), 'requested', 'a request from before the record');
ALTER TABLE evidence.submission_request ENABLE TRIGGER bind_origin_rules;
SELECT is(pg_temp.bound(), '1: unknown', 'it has no rules');
SELECT pg_temp.both('unknown', 'and nothing is compared');
SELECT is(pg_get_function_result('app.work_origin_comparison(text)'::regprocedure),
  'TABLE(basis text, differs boolean, kind text, status text, measured_percent numeric, threshold_percent numeric)',
  'the answer gives no time, which could tell whose work it is while the names are hidden');
ROLLBACK TO SAVEPOINT bare;

-- 10. Another institution, student or assignment never mixes in.
SELECT is(pg_temp.ask('lea', format('SELECT app.origin_threshold_put(%L, %s, ''hard'')::text', k, p)), 'true', 'another faculty sets ' || k)
  FROM (VALUES ('pasted_unknown', 3), ('assistant_match', 7)) AS other (k, p);
SELECT pg_temp.both('current', 'its rules are not those of this faculty');
SELECT is((SELECT in_force_since FROM app.origin_rules_in_force(pg_temp.id('fak_a'))), NULL, 'nor is the time of its change');
SELECT is(pg_temp.put(15), 'true', 'this faculty allows 15');
SELECT pg_temp.both('current pasted_unknown in_line 10.0 15.0', 'only its own rule is applied');
SELECT is(pg_temp.click(), 'requested', 'Ana submits');
SELECT is(pg_temp.bound(), '1: pasted_unknown 15 hard', 'and only its own rule is bound');
SELECT is(pg_temp.ask_as('ductus_identity', actor, format('SELECT outcome FROM app.origin_rules_at_click({%s}, {%s})', assignment, student)),
          expected, format('%s asks for %s and %s', actor, assignment, student))
  FROM (VALUES ('ana', 'z1', 'ana', 'bound'), ('ana', 'z1', 'dora', 'not_submitted'), ('ana', 'z2', 'ana', 'not_submitted'),
               ('lea', 'z1', 'ana', 'not_submitted')) AS q (actor, assignment, student, expected);

SELECT * FROM finish();
ROLLBACK;
