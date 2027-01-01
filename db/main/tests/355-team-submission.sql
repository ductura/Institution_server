-- NF-S-TIM-DOK-SRV-3 (docs/contracts/work-team-v1.md, "Zajednički dokument",
-- step 3): the submission of a team's shared document. Any current member
-- submits it in the name of the chain's holder (one chain, rule 14); every
-- current member at that moment gets a confirmation with the server time
-- (rule 11); any current member reads the receipt, the record and the
-- reconstruction, and withdraws it; a member who left, the holder included,
-- does none of it. The holder's declaration is the team's one (decision A).
-- Personas of institution.inc and evidence-acceptance.inc on Z1 of K1
-- (Vesna): doc-a is Ana's work and becomes the team's document; Dora and Nina
-- join Ana's team, Nina leaves before the submission, Boris joins after it.
-- Names, keys, signatures and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić'), ('nina', 'Nina', 'Kovač'))
       AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s.who), 'student'
  FROM (VALUES ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                    WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id(s.who));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
  FROM (VALUES ('dora'), ('boris'), ('nina')) AS s (who)
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s.who));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 85) || 'A')
$$;
CREATE FUNCTION pg_temp.request(p_actor text, p_revision bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT outcome || coalesce(' ' || submission_request_id, '') FROM app.request_submission('doc-a', %s) $q$, p_revision))
$$;
-- kind:attempt:revision:signed per event, oldest first.
CREATE FUNCTION pg_temp.history(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws(':', kind, attempt, revision, (signature IS NOT NULL)::text), ' '), '-')
      FROM app.my_submission_history({z1}) $q$)
$$;
CREATE FUNCTION pg_temp.confirmations(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT count(*) || '|' || coalesce(string_agg(c.submission_id || '@' || c.confirmed_at, ','), '-')
      FROM app.my_team_submission_confirmations({z1}) c $q$)
$$;
-- GR-23-SRV: who submitted and the members with the time of confirmation: name:submitted:the time of the click.
CREATE FUNCTION pg_temp.members(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r = '-' THEN r ELSE replace(r, (SELECT requested_at::text FROM evidence.submission
                                                     WHERE assignment_id = pg_temp.id('z1')), 'click') END
    FROM (SELECT pg_temp.ask(p_actor, $q$
      SELECT coalesce(string_agg(concat_ws(':', coalesce(given_name || ' ' || family_name, '?'), submitted, confirmed_at), ', '
                                 ORDER BY family_name), '-')
        FROM app.my_team_submission_members({z1}) $q$) AS r) x
$$;
-- The teacher's acceptance of the live submission; with an expected id, the decision.
CREATE FUNCTION pg_temp.acceptance(p_actor text, p_expected text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^ZD[0-9]{3}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$ SELECT (accepted_at IS NOT NULL)::text FROM app.submission_acceptance('doc-a', %L) $q$, p_expected)) AS r) x
$$;
-- What a member's confirmation reads: the submission and its server time.
CREATE FUNCTION pg_temp.confirmed() RETURNS text LANGUAGE sql AS $$
  SELECT '1|' || id || '@' || requested_at FROM evidence.submission WHERE assignment_id = pg_temp.id('z1')
$$;

-- Catalogue: forced RLS, owned by the evidence role, no runtime role on the rows.
SELECT is((SELECT string_agg(format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole), ',' ORDER BY c.relname)
             FROM pg_class c WHERE c.oid = ANY (ARRAY['evidence.team_submission'::regclass, 'evidence.team_submission_member'::regclass,
                                                      'evidence.team_submission_withdrawal'::regclass,
                                                      'evidence.team_submission_request'::regclass])),
  't|t|ductus_evidence,t|t|ductus_evidence,t|t|ductus_evidence,t|t|ductus_evidence',
  'the team submission tables belong to the evidence role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity']) AS r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['evidence.team_submission', 'evidence.team_submission_member',
                          'evidence.team_submission_withdrawal', 'evidence.team_submission_request']) AS t
  WHERE has_table_privilege(r, t, p)
), 'no runtime role reads or writes the team submission tables directly');
SELECT is(
  (SELECT string_agg(f || ':' || has_function_privilege('ductus_app', f, 'EXECUTE'), ',' ORDER BY f)
     FROM unnest(ARRAY['app.shared_document_members_now(uuid,uuid)', 'app.team_submission_holder(uuid,uuid)',
                       'app.team_submission_principal(uuid,uuid)', 'app.team_submission_principal_of_document(text,uuid)',
                       'app.team_submission_acts_for(uuid,uuid,uuid)', 'evidence.record_team_submission(uuid)',
                       'evidence.record_team_withdrawal(uuid,uuid)', 'app.my_team_submission_confirmations(uuid)']) AS f),
  'app.my_team_submission_confirmations(uuid):true,app.shared_document_members_now(uuid,uuid):false,'
  'app.team_submission_acts_for(uuid,uuid,uuid):false,app.team_submission_holder(uuid,uuid):false,'
  'app.team_submission_principal(uuid,uuid):false,app.team_submission_principal_of_document(text,uuid):false,'
  'evidence.record_team_submission(uuid):false,evidence.record_team_withdrawal(uuid,uuid):false',
  'the web role calls only the reader of its own confirmations; the helpers stay with the owners');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
  CROSS JOIN unnest(ARRAY['evidence.record_team_submission_request(uuid,uuid)', 'app.team_effective_due_at(uuid)']) AS f
  WHERE has_function_privilege(r, f, 'EXECUTE')
), 'the request''s record and the team''s deadline stay with the owners too');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
  CROSS JOIN unnest(ARRAY['app.my_team_submission_confirmations(uuid)', 'app.team_submission_acts_for(uuid,uuid,uuid)']) AS f
  WHERE has_function_privilege(r, f, 'EXECUTE')
), 'no other runtime role calls them');
-- GR-23-SRV: the names go out only through the reader for the team's current members.
SELECT is((SELECT string_agg(concat_ws(':', r, has_function_privilege(r, 'app.my_team_submission_members(uuid)', 'EXECUTE'),
                                       has_function_privilege(r, 'app.work_team_member_names(uuid)', 'EXECUTE')), ',' ORDER BY r)
             FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r),
  'ductus_app:t:f,ductus_auth:f:f,ductus_evidence:t:t,ductus_retention:f:f,ductus_worker:f:f',
  'the web role reads the members only through the check of the relation');

-- The team: Ana, Dora and Nina; Ana's work becomes the team's document at revision 1.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code(s.who, format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  s.who || ' joins it')
FROM (VALUES ('dora'), ('nina')) AS s (who);
INSERT INTO ref SELECT 'team', pg_temp.team_of('ana')::text;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'Ana opens her work, now the team''s document');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-ana-1', pg_temp.sha(repeat('a', 64)), pg_temp.sha('prvi odlomak'),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text,
    repeat('1', 64), 'synthetic://pkg-a/tx-ana-1', 'prvi odlomak')),
  'reserved', 'Ana commits revision 1');
SELECT is(pg_temp.code('nina', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok',
  'Nina leaves the team before anything is submitted');

-- AI-IZJAVA-UVIJEK-SRV: with a published form the declaration is required also
-- when a member who is not the holder submits; the switch starts off.
CREATE FUNCTION pg_temp.form_gate(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT declaration.submission_gate_for_form('doc-a', 1, true) $q$)
$$;
CREATE FUNCTION pg_temp.declaration_required() RETURNS boolean LANGUAGE sql AS $$
  SELECT declaration_required FROM institution.assignment WHERE id = pg_temp.id('z1')
$$;
SAVEPOINT form_gate;
SELECT is(pg_temp.declaration_required(), false, 'the switch of the assignment is off');
SELECT is(pg_temp.form_gate('nina'), 'proceed', 'who left the team takes no step on its document');
SELECT is(pg_temp.declaration_required(), false, 'and the switch stays off');
SELECT is(pg_temp.code('dora', $$ SELECT declaration.submission_gate_for_form('doc-a', 1, true) $$), 'ok',
  'Dora, not the holder, asks to submit the team''s document');
SELECT is(pg_temp.declaration_required(), true, 'the declaration is now required');
SELECT matches(pg_temp.request('dora'), '^ZD428', 'and her request without the holder''s declaration is refused');
SELECT is((SELECT count(*) FROM evidence.submission_request), 0::bigint, 'nothing of it is written');
ROLLBACK TO SAVEPOINT form_gate;

-- Dora's own extension; the team's document keeps the team's deadline.
INSERT INTO institution.deadline_extension (institution_id, assignment_id, student_id, previous_due_at, due_at,
                                            reason_id, created_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), institution.effective_due_at(pg_temp.id('z1'), NULL),
        institution.effective_due_at(pg_temp.id('z1'), NULL) + interval '10 days', 'justified', pg_temp.id('vesna'));

-- A member's own late-submission exception does not open the team's document
-- once the team's deadline has passed (patch 20 of 20261224040000). Tried in a
-- subtransaction that is rolled back, so the rest of the file keeps the open
-- deadline: a past version, late submission not allowed, an exception for Dora.
CREATE FUNCTION pg_temp.late_try(p_actor text, p_exception_for text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  r text;
BEGIN
  BEGIN
    SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, created_by)
    SELECT v.assignment_id, v.version_no + 1, v.title, v.instructions, v.work_type, now() - interval '2 days',
           now() - interval '1 day', v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
      FROM institution.assignment_version v
      JOIN institution.assignment a ON a.id = v.assignment_id AND a.current_version = v.version_no
     WHERE a.id = pg_temp.id('z1');
    UPDATE institution.assignment SET current_version = current_version + 1, late_submission_allowed = false
     WHERE id = pg_temp.id('z1');
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    SELECT a.id, a.current_version, pg_temp.id(s), a.institution_id
      FROM institution.assignment a CROSS JOIN unnest(ARRAY['ana', 'dora']) AS s
     WHERE a.id = pg_temp.id('z1');
    INSERT INTO institution.late_submission_exception
      (institution_id, assignment_id, student_id, until_at, reason_id, created_by)
    SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id(p_exception_for), now() + interval '1 day', 'justified',
           pg_temp.id('vesna')
     WHERE p_exception_for IS NOT NULL;
    RESET ROLE;
    r := pg_temp.request(p_actor);
    RAISE EXCEPTION 'late_try' USING DETAIL = r;
  EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS r = PG_EXCEPTION_DETAIL;
  END;
  RETURN r;
END
$f$;
SELECT is(pg_temp.late_try('dora', 'dora'), 'not_open',
  'Dora''s own late exception does not let her ask to submit the team''s document after the team''s deadline');
SELECT is(pg_temp.late_try('ana', 'dora'), 'not_open', 'nor Ana, the holder');
SELECT is((SELECT count(*)::integer FROM evidence.submission_request WHERE document_id = 'doc-a'), 0,
  'nothing was requested, and the trial left no row behind');

-- Who asks to submit: any current member, in the holder's name.
SELECT is(pg_temp.request('nina'), 'unauthorized', 'Nina, who left, does not ask to submit the team''s document');
SELECT is(pg_temp.request('boris'), 'unauthorized', 'Boris, never a member, does not either');
-- RITAM-ROK-SRV, part C2 (Ductus#2084, 6.6d): one retention rule per submission of the team.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 5, 'closed', 'Popis (test)', NULL)::text $$),
  '', 'essays are kept 5 years');
INSERT INTO ref SELECT 'request', split_part(r, ' ', 2) FROM (SELECT pg_temp.request('dora') AS r) x
 WHERE split_part(r, ' ', 1) = 'requested';
SELECT is((SELECT count(*)::integer FROM ref WHERE name = 'request'), 1,
  'Dora, a member who does not hold the chain, asks to submit revision 1');
SELECT is((SELECT concat_ws('|', q.principal_id = pg_temp.id('ana'), q.document_id, q.revision)
             FROM evidence.submission_request q WHERE q.id = pg_temp.id('request')),
  't|doc-a|1', 'the request is in the holder''s name, of the team''s document: one chain');
SELECT is((SELECT concat_ws('|', q.due_at = institution.effective_due_at(pg_temp.id('z1'), NULL),
                            q.due_at < institution.effective_due_at(pg_temp.id('z1'), pg_temp.id('dora')))
             FROM evidence.submission_request q WHERE q.id = pg_temp.id('request')),
  't|t', 'the request has the team''s deadline, not Dora''s own extension');
SELECT is(split_part(pg_temp.request('ana'), ' ', 2), pg_temp.id('request')::text,
  'a second click, by the holder, finds the same request');
SELECT is((SELECT string_agg(concat_ws('|', q.requested_by = pg_temp.id('dora'), q.team_id = pg_temp.id('team'),
                                       q.member_ids = ARRAY(SELECT unnest(ARRAY[pg_temp.id('ana'), pg_temp.id('dora')]) ORDER BY 1)), ',')
             FROM evidence.team_submission_request q),
  't|t|t', 'one record of the click: Dora, the team and its members at the click; the holder''s second click adds none');
SELECT is((SELECT count(*)::integer FROM evidence.submission_request WHERE document_id = 'doc-a'), 1, 'so one request');
SELECT is(pg_temp.ask('dora', 'SELECT outcome FROM app.read_submission_record({request}::uuid)'), 'found',
  'Dora reads the record of the request');
SELECT is(pg_temp.ask(a.who, 'SELECT outcome FROM app.read_submission_record({request}::uuid)'), 'not_found',
  a.who || ' does not')
FROM (VALUES ('nina'), ('boris')) AS a (who);

-- Recording: a former member records nothing; a current member records it.
SELECT is(pg_temp.ask('nina', format('SELECT outcome FROM app.record_submission({request}::uuid, %L)', pg_temp.sha('prvi odlomak'))),
  'unauthorized', 'Nina does not record the submission');
SELECT is((SELECT count(*)::integer FROM evidence.submission WHERE assignment_id = pg_temp.id('z1')), 0, 'nothing was submitted');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission({request}::uuid, %L)', pg_temp.sha('prvi odlomak'))),
  'recorded', 'Ana, the holder, records the submission Dora asked for');
-- R-146: every current member may report a source left out of the team's submission.
SELECT is(pg_temp.ask(a.who, $$ SELECT revision::text FROM app.add_source_self_report({z1}, NULL, 'Izostavljen izvor') $$),
  a.result, a.who || ' reports an omitted source: ' || a.result)
FROM (VALUES ('ana', '1'), ('dora', '1'), ('nina', 'ZD410: not submitted'), ('boris', 'ZD410: not submitted')) AS a (who, result);
INSERT INTO ref SELECT 'submission', id::text FROM evidence.submission WHERE assignment_id = pg_temp.id('z1');

-- The signer receives the same stored facts from either current member at
-- this click. This does not grant a read of the holder's private row.
SELECT is(pg_temp.ask(a.who, $q$ SELECT count(*)::text FROM app.recorded_submission_for_receipt(
    {request}::uuid, {submission}::uuid) WHERE id = {submission}::uuid AND assignment_id = {z1}::uuid $q$),
  a.n, a.who || ' gets only the facts of this request and submission')
FROM (VALUES ('ana', '1'), ('dora', '1'), ('boris', '0'), ('nina', '0'), ('vesna', '0'), ('anon', '0')) AS a(who, n);
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM evidence.submission WHERE id = {submission}::uuid $$),
  '0', 'the other member still cannot read the holder''s submission directly');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.recorded_submission_for_receipt(
    {submission}::uuid, {submission}::uuid) $$), '0', 'cannot substitute another request');

-- The reconstruction of the team's submission from the rows.
SELECT is((SELECT concat_ws('|', s.principal_id = pg_temp.id('ana'), u.team_id = pg_temp.id('team'),
                            u.submitted_by = pg_temp.id('dora'), u.submitted_at = s.requested_at, u.assignment_id = s.assignment_id,
                            u.institution_id = s.institution_id)
             FROM evidence.submission s JOIN evidence.team_submission u ON u.submission_id = s.id),
  't|t|t|t|t|t', 'the submission keeps the holder; the team''s row names the team, Dora who clicked (not Ana who recorded) and the click''s time');
SELECT is((SELECT string_agg(n.family_name || ':' || (m.confirmed_at = s.requested_at), ',' ORDER BY n.family_name)
             FROM evidence.team_submission_member m
             JOIN evidence.submission s ON s.id = m.submission_id
             JOIN identity.person_name n ON n.user_id = m.member_id),
  'Babić:true,Horvat:true', 'every current member, and only they, has a confirmation with the server time');
SELECT is((SELECT count(*)::integer FROM evidence.team_submission_withdrawal), 0, 'nothing is withdrawn');

-- A later member cannot initiate or bind a receipt, even with both ids.
SAVEPOINT late_signer;
SELECT pg_temp.code('boris', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.id('team')))
  AS joined_later \gset
SELECT pg_temp.ask('boris', $$ SELECT outcome FROM app.prepare_submission_receipt({submission}::uuid, 'key-a', '1') $$)
  AS late_prepare \gset
INSERT INTO ref SELECT 'lateissuance', pg_temp.ask('dora',
  $$ SELECT issuance_id::text FROM app.prepare_submission_receipt({submission}::uuid, 'key-a', '1') $$);
SELECT pg_temp.ask('boris', format('SELECT outcome FROM app.attach_submission_receipt({lateissuance}::uuid, %L, %L::jsonb)',
    (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance), pg_temp.sig()::text))
  AS late_attach \gset
ROLLBACK TO late_signer;
SELECT is(:'joined_later'::text, 'ok', 'Boris joins after the request');
SELECT is(:'late_prepare'::text, 'unauthorized', 'a later member cannot initiate signing');
SELECT is(:'late_attach'::text, 'not_found', 'a later member cannot bind the signature');

-- The receipt: prepared by one member, bound by another, in the holder's name.
INSERT INTO ref SELECT 'issuance', pg_temp.ask('dora',
  'SELECT issuance_id::text FROM app.prepare_submission_receipt({submission}::uuid, ''key-a'', ''1'')');
SELECT is((SELECT (i.principal_id = pg_temp.id('ana'))::text FROM evidence.submission_receipt_issuance i
            WHERE i.id = pg_temp.id('issuance')), 'true', 'the issuance is in the holder''s name');
SELECT is(pg_temp.ask('nina', 'SELECT outcome FROM app.prepare_submission_receipt({submission}::uuid, ''key-a'', ''1'')'),
  'unauthorized', 'Nina prepares no receipt of it');
SELECT is(pg_temp.ask('nina', format('SELECT outcome FROM app.attach_submission_receipt({issuance}::uuid, %L, %L::jsonb)',
                                          (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance), pg_temp.sig()::text)),
  'not_found', 'nor binds it');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt({issuance}::uuid, %L, %L::jsonb)',
                                         (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance), pg_temp.sig()::text)),
  'attached', 'Ana binds the receipt');

-- Every current member reads the receipt, the record, the reconstruction and the state.
SELECT is(pg_temp.ask(a.who, 'SELECT outcome FROM app.read_submission_receipt({submission}::uuid)'), 'found',
  a.who || ' reads the receipt')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.ask(a.who, $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'found',
  a.who || ' reads the reconstruction')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.history(a.who), 'submission:1:1:true', a.who || '''s history is the team''s confirmed submission')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.ask('dora', $$ SELECT outcome || ' ' || code FROM app.my_submission_confirmation_code({z1}) $$),
  pg_temp.ask('ana', $$ SELECT outcome || ' ' || code FROM app.my_submission_confirmation_code({z1}) $$),
  'Dora reads the same confirmation code as the holder');
SELECT is(pg_temp.ask('dora', $$ SELECT state FROM app.my_submission_state({z1}) $$),
  pg_temp.ask('ana', $$ SELECT state FROM app.my_submission_state({z1}) $$), 'and the same submission state');
SELECT is(pg_temp.confirmations(a.who), pg_temp.confirmed(), a.who || ' reads her own confirmation with the server time')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.ask(a.who, 'SELECT outcome FROM app.read_submission_receipt({submission}::uuid)'), 'not_found',
  a.who || ' reads no receipt of it')
FROM (VALUES ('nina'), ('boris'), ('vesna')) AS a (who);
SELECT is(pg_temp.ask(a.who, $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'not_found',
  a.who || ' reads no reconstruction of it')
FROM (VALUES ('nina'), ('boris')) AS a (who);
SELECT is(pg_temp.history(a.who), '-', a.who || '''s own history stays empty')
FROM (VALUES ('nina'), ('boris')) AS a (who);
SELECT is(pg_temp.ask(a.who, $$ SELECT state FROM app.my_submission_state({z1}) $$), 'none',
  a.who || '''s own state names no submission')
FROM (VALUES ('nina'), ('boris')) AS a (who);
SELECT is(pg_temp.confirmations(a.who), '0|-', a.who || ' has no confirmation')
FROM (VALUES ('nina'), ('boris'), ('vesna')) AS a (who);
SELECT is(pg_temp.members(a.who), 'Dora Babić:t:click, Ana Horvat:f:click',
  a.who || ' reads that Dora submitted and both confirmations with the server time')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.members(a.who), '-', a.who || ', who left, has no team or teaches, reads no member')
FROM (VALUES ('nina'), ('boris'), ('vesna')) AS a (who);
SAVEPOINT erased_name;
DELETE FROM identity.person_name WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.members('ana'), 'Ana Horvat:f:click, ?:t:click', 'a member without a stored name stays, without the name');
ROLLBACK TO erased_name;

-- The acceptance: the teacher decides, every current member reads it, no member decides.
SELECT is(pg_temp.acceptance(a.who), 'false', a.who || ' reads that the team''s submission is not accepted yet')
FROM (VALUES ('ana'), ('dora'), ('vesna')) AS a (who);
SELECT is(pg_temp.acceptance(a.who, pg_temp.id('submission')::text), 'ZD403', a.who || ', a member, does not accept it')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.acceptance(a.who, pg_temp.id('submission')::text), 'ZD404', a.who || ', not a member, does not either')
FROM (VALUES ('nina'), ('boris')) AS a (who);
SELECT is((SELECT count(*)::integer FROM evidence.submission_acceptance), 0, 'so nothing is accepted');
SELECT is(pg_temp.acceptance('vesna', pg_temp.id('submission')::text), 'true', 'Vesna, the teacher, accepts it');
SELECT is(pg_temp.acceptance(a.who), 'true', a.who || ' reads the acceptance')
FROM (VALUES ('ana'), ('dora')) AS a (who);
SELECT is(pg_temp.acceptance(a.who), 'ZD404', a.who || ' reads no acceptance of it')
FROM (VALUES ('nina'), ('boris')) AS a (who);

-- A member who joins later is a current member without a confirmation.
SELECT is(pg_temp.code('boris', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.id('team'))),
  'ok', 'Boris joins the team after the submission');
SELECT is(pg_temp.confirmations('boris'), '0|-', 'he has no confirmation of a submission made before he joined');
SELECT is(pg_temp.history('boris'), 'submission:1:1:true', 'but reads the team''s submission as a current member');
SELECT is((SELECT count(*)::integer FROM evidence.team_submission_member), 2, 'and no row was added for him');
SELECT is(pg_temp.members('boris'), 'Dora Babić:t:click, Ana Horvat:f:click',
  'GR-23-SRV: he reads who submitted and who confirmed, himself not among them');

SELECT is(pg_temp.ask('boris', $$ SELECT count(*)::text FROM app.recorded_submission_for_receipt(
    {request}::uuid, {submission}::uuid) $$), '0', 'membership after submission is not confirmation at the click');

-- Withdrawal: any current member, in the holder's name.
SELECT is(pg_temp.ask('nina', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'none',
  'Nina, who left, withdraws nothing of it (she has no submission of her own)');
SELECT is(pg_temp.ask('boris', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn',
  'Boris withdraws the team''s submission');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.prepare_submission_receipt({submission}::uuid, 'key-a', '1') $$),
  'unauthorized', 'a withdrawn submission cannot be signed again');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.recorded_submission_for_receipt(
    {request}::uuid, {submission}::uuid) $$), '0', 'no signing facts after withdrawal');
INSERT INTO ref SELECT 'withdrawal', id::text FROM evidence.submission_withdrawal;
SELECT is((SELECT concat_ws('|', w.principal_id = pg_temp.id('ana'), w.submission_id = pg_temp.id('submission'),
                            t.withdrawn_by = pg_temp.id('boris'), t.withdrawn_at = w.withdrawn_at)
             FROM evidence.submission_withdrawal w JOIN evidence.team_submission_withdrawal t ON t.withdrawal_id = w.id),
  't|t|t|t', 'the withdrawal keeps the holder; the team''s row names Boris and the time');
SELECT is(pg_temp.ask('nina', format('SELECT outcome FROM app.attach_withdrawal_receipt({withdrawal}::uuid, %L, %L::jsonb)',
                                          (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal), pg_temp.sig()::text)),
  'not_found', 'Nina binds no withdrawal receipt');
SELECT is(pg_temp.ask('dora', format('SELECT outcome FROM app.attach_withdrawal_receipt({withdrawal}::uuid, %L, %L::jsonb)',
                                          (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal), pg_temp.sig()::text)),
  'attached', 'Dora binds the withdrawal receipt');
SELECT is(pg_temp.history('ana'), 'submission:1:1:true withdrawal:1:1:true', 'the holder''s history shows both');
SELECT is(pg_temp.history('dora'), pg_temp.history('ana'), 'so does every current member''s');
SELECT is(pg_temp.ask('dora', 'SELECT outcome FROM app.read_submission_receipt({submission}::uuid)'), 'not_found',
  'a withdrawn submission''s receipt is not read as a live one');

-- The declaration (decision A): the holder's one is the team's.
SELECT is(pg_temp.ask('vesna', 'SELECT required::text FROM institution.set_declaration_required({z1}, true)'), 'true',
  'Vesna requires a declaration on Z1');
SELECT is(pg_temp.request('dora'), 'ZD428: declaration_required',
  'without the holder''s declaration, a member''s request is refused');
SELECT is((SELECT count(*)::integer FROM evidence.submission_request WHERE document_id = 'doc-a'), 1, 'and nothing is written');
SELECT is(pg_temp.ask('vesna', 'SELECT required::text FROM institution.set_declaration_required({z1}, false)'), 'false',
  'Vesna switches it off again');

-- The holder who leaves reads nothing of the team's submission any more.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok',
  'Ana, the holder, leaves the team once the submission is withdrawn');
SELECT is(pg_temp.members('ana'), '-', 'GR-23-SRV: who left the team reads its members no more');
SELECT is(pg_temp.request('ana'), 'unauthorized', 'she asks to submit nothing of it');
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 1, 'closed', 'Popis (test)', NULL)::text $$),
  '', 'then essays are kept 1 year');
SELECT is((SELECT string_agg(concat_ws(' ', r.years, r.principal_id = q.principal_id), ',')
             FROM evidence.submission_request q JOIN evidence.submission_request_retention r ON r.request_id = q.id),
  '5 t', 'the team''s submission keeps its one rule after the change and after a member left');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'not_found',
  'nor reads its reconstruction');
SELECT is(pg_temp.ask('ana', $$ SELECT state FROM app.my_submission_state({z1}) $$), 'not_found',
  'nor reads her own state, though the chain is in her name');
SELECT is(pg_temp.history('ana'), 'ZD403: forbidden', 'nor does her history');
SELECT is(pg_temp.ask('ana', $$ SELECT concat_ws(' ', outcome, coalesce(code, '-')) FROM app.my_submission_confirmation_code({z1}) $$),
  'not_found -', 'nor her confirmation code');
SELECT is(pg_temp.confirmations('ana'), '0|-', 'nor her confirmation');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.read_submission_record({request}::uuid)'), 'not_found', 'nor the record');
SELECT is(pg_temp.history('dora'), 'submission:1:1:true withdrawal:1:1:true', 'Dora, still a member, reads the history');
SELECT is(pg_temp.confirmations('dora'), pg_temp.confirmed(), 'and her confirmation');

-- The team submits again without its former holder; only its members read the acceptance.
INSERT INTO ref SELECT 'request2', split_part(r, ' ', 2) FROM (SELECT pg_temp.request('dora') AS r) x
 WHERE split_part(r, ' ', 1) = 'requested';
SELECT is(pg_temp.code('nina', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.id('team'))), 'ok',
  'Nina joins the team again after Dora''s click');
SELECT is(pg_temp.ask('boris', format('SELECT outcome FROM app.record_submission({request2}::uuid, %L)', pg_temp.sha('prvi odlomak'))),
  'recorded', 'Boris records the team''s second submission, which Dora asked for after Ana left');
SELECT is((SELECT (u.submitted_by = pg_temp.id('dora'))::text || '|' ||
                  string_agg(n.family_name || ':' || (m.confirmed_at = s.requested_at), ',' ORDER BY n.family_name)
             FROM evidence.submission s
             JOIN evidence.team_submission u ON u.submission_id = s.id
             JOIN evidence.team_submission_member m ON m.submission_id = s.id
             JOIN identity.person_name n ON n.user_id = m.member_id
            WHERE s.submission_request_id = pg_temp.id('request2')
            GROUP BY u.submitted_by),
  'true|Anić:true,Babić:true', 'Dora clicked; the members at her click are confirmed with its time, Nina who joined after it not');
SELECT is(pg_temp.acceptance(a.who), 'false', a.who || ' reads the new attempt as undecided')
FROM (VALUES ('dora'), ('boris')) AS a (who);
SELECT is(pg_temp.acceptance('ana'), 'ZD404', 'Ana, the holder who left, reads no acceptance of it');

-- The rows are only added. The owner cannot change or remove them either.
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.team_submission SET submitted_at = now() RETURNING 1 $$),
  'ZD403: append-only row', 'a team submission is never changed');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ DELETE FROM evidence.team_submission_member RETURNING 1 $$),
  'ZD403: append-only row', 'a confirmation is never removed');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.team_submission_withdrawal SET withdrawn_by = withdrawn_by RETURNING 1 $$),
  'ZD403: append-only row', 'a withdrawal''s member is never rewritten');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ TRUNCATE evidence.team_submission_member $$), 'ZD403: append-only row', 'no truncate');

SELECT * FROM finish();
ROLLBACK;
