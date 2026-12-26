-- Ductus#2084, 4.5-6 and 6.6. Invented institutions, works, key and signatures.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE FUNCTION pg_temp.read_rule(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT concat_ws(''|'', outcome, kind, years, starts, list_name, list_mark) FROM app.read_work_retention(%L)', p_doc)), 'absent')
$$;
CREATE FUNCTION pg_temp.set_years(p_years integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', format(
    'SELECT institution.admin_set_retention_rule(NULL, ''essay'', ''years'', %s, ''closed'', %L, ''8.1'')::text',
    p_years, 'Popis ' || p_years))
$$;
CREATE FUNCTION pg_temp.click(p_revision integer DEFAULT 1) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.request_submission(''doc-a'', %s)', p_revision))
$$;
CREATE FUNCTION pg_temp.record_first() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request), %L)', pg_temp.h('d')))
$$;

SELECT is(pg_get_function_result('app.read_work_retention(text)'::regprocedure),
  'TABLE(outcome text, kind text, years integer, starts text, list_name text, list_mark text)',
  'only the rule, never the work, the owner, the administrator or a date');
SELECT is_empty($$
  SELECT r, f FROM unnest(ARRAY['public', 'ductus_app', 'ductus_auth', 'ductus_worker', 'ductus_retention']) r
  CROSS JOIN unnest(ARRAY['app.document_retention_at_click(text,uuid)', 'app.read_work_retention(text)']) f
  WHERE has_function_privilege(r, f, 'EXECUTE') <> (r = 'ductus_app' AND f = 'app.read_work_retention(text)')
$$, 'only the checked reader is public to the application');
SELECT matches(pg_temp.read_rule('closed'), '^ZD401:', 'closed session');
SELECT matches(pg_temp.read_rule('expired'), '^ZD401:', 'expired session');

SAVEPOINT fresh;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
                       repeat('b', 64)), 'reserved', 'Ana commits revision 1');
SAVEPOINT bare;
SELECT is(pg_temp.click(), 'requested', 'a click without a setting');
SELECT is(pg_temp.set_years(5), '', 'a setting only afterwards');
SELECT is(pg_temp.record_first(), 'recorded', 'the submission is recorded after the setting');
SELECT is(pg_temp.read_rule('ana'), 'not_set', 'no backfill for a click with no bound row (6.6f)');
ROLLBACK TO bare;

SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 5,
  'not_stated', 'Popis bez početka', NULL)::text $$), '', 'a list with no starting point');
SELECT is(pg_temp.click(), 'requested', 'a click with years but no starting point');
SELECT is(pg_temp.read_rule('ana'), 'bound|years|5|not_stated|Popis bez početka', 'not_stated is not an absent rule');
ROLLBACK TO bare;
SELECT is(pg_temp.set_years(5), '', 'five years');
SELECT is(pg_temp.read_rule('ana'), 'not_submitted', 'an unsubmitted work has no rule (6.6e)');
SELECT is(pg_temp.click(), 'requested', 'the click by Ana');
SELECT is(pg_temp.set_years(1), '', 'one year for later clicks');
SELECT is(pg_temp.read_rule(who), 'bound|years|5|closed|Popis 5|8.1', who || ' reads the same rule before recording')
  FROM unnest(ARRAY['ana', 'vesna', 'iva']) who;
SELECT is(pg_temp.record_first(), 'recorded', 'the submission is recorded');
SELECT is(pg_temp.read_rule(who), 'bound|years|5|closed|Popis 5|8.1', who || ' reads the same rule after recording')
  FROM unnest(ARRAY['ana', 'vesna', 'iva']) who;
SELECT is(pg_temp.read_rule(who), 'absent', who || ' cannot read this rule')
  FROM unnest(ARRAY['dora', 'marko', 'lea', 'tomo']) who;
SELECT is(pg_temp.read_rule(who, 'missing'), 'absent', who || ' sees the same absence for a missing work')
  FROM unnest(ARRAY['dora', 'marko', 'lea', 'iva']) who;

SAVEPOINT taught;
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.read_rule('vesna'), 'absent', 'the former teacher of the course still has a teacher role');
ROLLBACK TO taught;
SELECT lives_ok($$ SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev Marko/2026') $$,
  'a second administrator');
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('iva') AND role = 'admin';
SELECT is(pg_temp.read_rule('iva'), 'absent', 'an administrator who lost the role gets no row');
ROLLBACK TO taught;
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.grant_work_access(
    {z1}, {ana}, {marko}, 'co_mentor', '{read_text}', NULL, now() + interval '1 day')::text $$),
  '^[0-9a-f-]{36}$', 'a grant to read text');
SELECT is(pg_temp.read_rule('marko'), 'absent', 'a text grant alone grants no retention information');
ROLLBACK TO taught;
UPDATE institution.institution_role SET confirmed_at = now() - interval '1 day', expires_at = now(),
  grant_reason = 'Ogledna zamjena' WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.read_rule('vesna'), 'absent', 'the teacher role expired while still signed in');
ROLLBACK TO taught;

-- A return keeps the rule until the next click (6.6c).
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', now() + interval '9 days') $$),
  'returned', 'returned for revision');
SELECT is(pg_temp.read_rule('ana'), 'bound|years|5|closed|Popis 5|8.1', 'a return is not a withdrawal');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'Ana commits revision 2');
SELECT is(pg_temp.click(2), 'requested', 'new click on revision 2');
SELECT is(pg_temp.read_rule('vesna'), 'bound|years|1|closed|Popis 1|8.1', 'new rule at the new click');
SELECT is((SELECT sum(years)::integer FROM evidence.submission_request_retention), 6, 'both copies remain');
ROLLBACK TO taught;

-- Withdrawal needs a bound receipt. As in 205, the test key and signature are synthetic.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
RESET ROLE;
INSERT INTO ref SELECT 's1', id::text FROM evidence.submission;
INSERT INTO ref SELECT 'i1', pg_temp.ask('ana', $$ SELECT issuance_id::text
  FROM app.prepare_submission_receipt({s1}::uuid, 'key-a', '1') $$);
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome FROM app.attach_submission_receipt({i1}::uuid, %L, %L::jsonb)',
    (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance),
    jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))::text)),
  'attached', 'receipt bound');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$),
  'withdrawn', 'Ana withdraws the submission');
SELECT is(pg_temp.read_rule(who), 'not_submitted', who || ' sees no current submission (6.6a)')
  FROM unnest(ARRAY['ana', 'iva', 'vesna']) who;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt(%L::uuid, %L, %L::jsonb)',
    w.id, w.payload_digest_sha256, jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))::text)),
  'attached', 'withdrawal receipt bound') FROM evidence.submission_withdrawal w;
SELECT is(pg_temp.click(), 'requested', 'a new click after withdrawal');
SELECT is(pg_temp.read_rule('ana'), 'bound|years|1|closed|Popis 1|8.1', 'only the new rule holds (6.6b)');
SELECT is((SELECT r.years FROM evidence.submission_request_retention r
             JOIN evidence.submission_request q ON q.id = r.request_id WHERE q.attempt = 1), 5, 'the withdrawn copy remains');
ROLLBACK TO fresh;

-- The shared document belongs to the current members, not merely its holder (6.6d).
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(who), pg_temp.id('fak_a'), given, 'Ogledna'
  FROM (VALUES ('ana', 'Ana'), ('dora', 'Dora'), ('boris', 'Boris')) AS n (who, given);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(who), pg_temp.id('fak_a') FROM unnest(ARRAY['dora', 'boris']) who;
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), '1', 'team created');
INSERT INTO ref SELECT 'team', team_id::text FROM institution.work_team_members_now(pg_temp.id('z1'));
SELECT is(pg_temp.ask(who, $$ SELECT 1 FROM app.team_action({z1}, 'join', {team}) $$), '1', who || ' joins')
  FROM unnest(ARRAY['dora', 'boris']) who;
SELECT is(pg_temp.ask('ana', $$ SELECT document_id FROM app.open_student_work({z1}, true) $$), 'doc-a', 'shared work');
SELECT is(pg_temp.set_years(5), '', 'five years');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-ana-1', pg_temp.h('a'), pg_temp.h('d'), pg_temp.descriptor()::text,
    repeat('b', 64), 'synthetic://pkg-a/tx-ana-1', repeat('d', 64))),
  'reserved', 'the holder commits');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'Dora submits');
SELECT is(pg_temp.set_years(1), '', 'shorter period after the team click');
SELECT is(pg_temp.read_rule(who), 'bound|years|5|closed|Popis 5|8.1', who || ' has the same team rule')
  FROM unnest(ARRAY['dora', 'boris']) who;
SELECT is(pg_temp.record_first(), 'recorded', 'the shared submission is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', now() + interval '9 days') $$),
  'returned', 'returned to the team');
SELECT is(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), '1', 'the holder leaves');
SELECT is(pg_temp.read_rule('dora'), 'bound|years|5|closed|Popis 5|8.1', 'the rule remains for a current member');
SELECT is(pg_temp.read_rule('ana'), 'absent', 'the former holder has no access to the team submission');
ROLLBACK TO fresh;

-- Mentor and student see the same bound rule, unrelated teacher gets no row.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'master_thesis', 'permanent',
  NULL, NULL, 'Popis teza', NULL)::text $$), '', 'a permanent rule');
INSERT INTO ref SELECT 'doc_m', pg_temp.ask('ana', $$ SELECT document_id FROM app.open_student_work({zm1}) $$);
SELECT is(pg_temp.call('ana', p.id, 'request-m',
    pg_temp.descriptor(p_package => p.id, p_document => p.document_id, p_segment => 'segment-m'),
    0, evidence.revision_zero_document_v4(), repeat('d', 64), repeat('b', 64)), 'reserved', 'mentor work')
  FROM evidence.package p WHERE p.document_id = (SELECT val FROM ref WHERE name = 'doc_m');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission({doc_m}, 1) $$), 'requested', 'thesis submitted');
SELECT is(pg_temp.read_rule(who, (SELECT val FROM ref WHERE name = 'doc_m')), 'bound|permanent|Popis teza',
  who || ' sees the permanent rule without a date') FROM unnest(ARRAY['ana', 'marko', 'iva']) who;
SELECT is(pg_temp.read_rule('vesna', (SELECT val FROM ref WHERE name = 'doc_m')), 'absent', 'not her mentor');
SELECT is(app.work_retention_days(), NULL, 'no deletion period (7.2)');
SELECT * FROM finish();
ROLLBACK;
