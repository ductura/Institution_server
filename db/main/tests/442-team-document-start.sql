-- How a team's shared document starts (docs/contracts/work-team-v1.md,
-- "Zajednički dokument"): only a member's explicit start makes it, an opening
-- binds nothing, and a work with a submission request stays its author's own,
-- whether the submission is requested, recorded or withdrawn. Another member
-- starts the document then. Personas of institution.inc and
-- evidence-acceptance.inc on Z1 of K1 (Vesna): doc-a is Ana's own work; Ana and
-- Dora are one team, Boris and Nina another. Names,
-- keys, signatures and texts are invented.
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
CREATE FUNCTION pg_temp.open(p_actor text, p_start boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT outcome || coalesce(' ' || document_id, '') FROM app.open_student_work({z1}, %L) $q$, p_start))
$$;
-- The member's own work of the assignment.
CREATE FUNCTION pg_temp.own(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id
   WHERE p.assignment_id = pg_temp.id('z1') AND p.principal_id = pg_temp.id(p_student)
$$;
-- The team's document and its holder, '-' without one.
CREATE FUNCTION pg_temp.bound(p_student text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT t.document_id || ' ' || n.given_name FROM evidence.team_document t
                     JOIN identity.person_name n ON n.user_id = t.holder_id
                    WHERE t.team_id = pg_temp.team_of(p_student)), '-')
$$;
-- Whether the caller's team still has to start its document, as ductus_app reads it.
CREATE FUNCTION pg_temp.waits(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT app.team_document_not_started({z1})::text $q$)
$$;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 85) || 'A')
$$;
CREATE FUNCTION pg_temp.history(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws(':', kind, attempt, revision), ' '), '-') FROM app.my_submission_history({z1}) $q$)
$$;
-- What a member without the document may do with another member's own work.
CREATE FUNCTION pg_temp.reach(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|',
    pg_temp.ask(p_actor, $q$ SELECT count(*)::text FROM evidence.document WHERE id = 'doc-a' $q$),
    pg_temp.ask(p_actor, $q$ SELECT count(*)::text FROM evidence.segment WHERE document_id = 'doc-a' $q$),
    pg_temp.ask(p_actor, $q$ SELECT outcome FROM app.request_submission('doc-a', 1) $q$),
    pg_temp.history(p_actor))
$$;

-- Boris writes revision 1 of his work, from revision 0.
CREATE FUNCTION pg_temp.write_own() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.call('boris', k.id, 'request-b', pg_temp.descriptor(k.id, k.document_id, 'segment-b-1'), 0,
                      evidence.revision_zero_document_v4(), repeat('d', 64), repeat('b', 64))
    FROM evidence.package k WHERE k.document_id = pg_temp.own('boris')
$$;

-- 0. The question behind the work state: only about the caller, only for the session.
SELECT is((SELECT string_agg(r.rolname, ' ' ORDER BY r.rolname) FROM pg_catalog.pg_roles r
                      WHERE r.rolname IN ('ductus_app', 'ductus_auth', 'ductus_worker', 'ductus_identity', 'ductus_migrator')
                        AND has_function_privilege(r.oid, 'app.team_document_not_started(uuid)', 'EXECUTE')), 'ductus_app', 'only the session role asks it');
SELECT is((SELECT concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proconfig::text,
                            has_function_privilege('public', p.oid, 'EXECUTE'))
             FROM pg_catalog.pg_proc p WHERE p.oid = 'app.team_document_not_started(uuid)'::regprocedure),
  'ductus_evidence t s {"search_path=\"\""} f', 'its owner, rights, volatility and search path; nothing for PUBLIC');
SELECT is(pg_temp.waits(a.who), 'false', format('%s, without a team, waits for no document', a.who))
FROM (VALUES ('ana'), ('dora'), ('boris'), ('nina'), ('vesna'), ('marko'), ('iva'), ('tomo'), ('lea'), ('petra'), ('anon')) AS a (who);

-- 1. A work never submitted: opening binds nothing, starting binds it.
SELECT is(pg_temp.open('boris', false), 'not_started', 'Boris, alone, has no work before he starts one');
SELECT matches(pg_temp.open('boris', true), '^opened ', 'alone, he starts his own work');
SELECT is(pg_temp.open('boris', false), 'opened ' || pg_temp.own('boris'), 'and opens it without a start');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Boris creates a team');
SELECT is(pg_temp.code('nina', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('boris'))),
  'ok', 'Nina joins it');
SELECT is(pg_temp.open('boris', false), 'not_started', 'in the team, opening answers that nothing is started');
SELECT is(pg_temp.open('boris', NULL), 'not_started', 'a missing start is no start');
SELECT is(pg_temp.bound('boris'), '-', 'and the team has no document');
SELECT is(pg_temp.waits(a.who), a.answer, format('waits for the document: %s %s', a.who, a.answer))
FROM (VALUES ('boris', 'true'), ('nina', 'true'), ('ana', 'false'), ('dora', 'false'), ('vesna', 'false'), ('marko', 'false'),
             ('iva', 'false'), ('tomo', 'false'), ('lea', 'false'), ('petra', 'false'), ('anon', 'false')) AS a (who, answer);
SELECT is(pg_temp.write_own(), 'ZD403: a member writes only into the team''s document',
  'nor could Boris write into that work before the start');
SELECT is(pg_temp.open('nina', false), 'not_started', 'Nina opens nothing of it');
SELECT is(pg_temp.open('boris', true), 'opened ' || pg_temp.own('boris'), 'Boris starts the team''s document with his work');
SELECT is(pg_temp.bound('boris'), pg_temp.own('boris') || ' Boris', 'now it is the team''s, held by Boris');
SELECT is(pg_temp.write_own(), 'reserved', 'and he writes into it');
SELECT is(pg_temp.waits(a.who), 'false', format('%s waits for it no more', a.who)) FROM (VALUES ('boris'), ('nina')) AS a (who);
SELECT is(pg_temp.open(a.who, a.start), 'opened ' || pg_temp.own('boris'), format('%s opens it (start %s)', a.who, a.start))
FROM (VALUES ('nina', false), ('nina', true), ('boris', false)) AS a (who, start);
SELECT is(pg_temp.own('nina'), NULL, 'Nina has no work of her own');

-- 2. Ana, alone, requests the submission of revision 1, then founds a team.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'Ana commits revision 1 of her own work');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'and requests its submission');
INSERT INTO ref SELECT 'request', id::text FROM evidence.submission_request WHERE document_id = 'doc-a';
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))),
  'ok', 'Dora joins it');

-- The same answers in each of the three states.
CREATE FUNCTION pg_temp.stays_own(p_state text) RETURNS SETOF text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN NEXT is(pg_temp.open('ana', false), 'not_started', p_state || ': opening binds nothing');
  RETURN NEXT is(pg_temp.open('ana', true), 'not_accepting', p_state || ': nor does a start with that work');
  RETURN NEXT is(pg_temp.bound('ana'), '-', p_state || ': the team has no document');
  RETURN NEXT is(pg_temp.waits('ana') || ' ' || pg_temp.waits('dora'), 'true true', p_state || ': both wait for it');
  RETURN NEXT is(pg_temp.own('ana'), 'doc-a', p_state || ': Ana has that one work and no other');
  RETURN NEXT is(pg_temp.open('dora', false), 'not_started', p_state || ': Dora opens nothing');
  RETURN NEXT is(pg_temp.reach('dora'), '0|0|unauthorized|-', p_state || ': Dora reads, requests and lists nothing of it');
  RETURN NEXT is((SELECT count(*)::integer FROM evidence.team_submission_request), 0, p_state || ': the request is not the team''s');
END
$f$;
SELECT pg_temp.stays_own('requested');
SELECT is(pg_temp.ask('dora', format('SELECT outcome FROM app.record_submission({request}::uuid, %L)', pg_temp.h('d'))),
  'unauthorized', 'Dora does not record Ana''s request');
SELECT is((SELECT count(*)::integer FROM evidence.submission), 0, 'and nothing is submitted');

SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission({request}::uuid, %L)', pg_temp.h('d'))),
  'recorded', 'Ana records it herself');
INSERT INTO ref SELECT 'submission', id::text FROM evidence.submission;
SELECT pg_temp.stays_own('submitted');
INSERT INTO ref SELECT 'issuance', pg_temp.ask('ana',
  'SELECT issuance_id::text FROM app.prepare_submission_receipt({submission}::uuid, ''key-a'', ''1'')');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt({issuance}::uuid, %L, %L::jsonb)',
                                    (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance), pg_temp.sig()::text)),
  'attached', 'Ana binds the receipt');
SELECT is(pg_temp.ask('dora', 'SELECT outcome FROM app.read_submission_receipt({submission}::uuid)'), 'not_found',
  'Dora does not read it');

SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn',
  'Ana withdraws the submission');
SELECT pg_temp.stays_own('withdrawal requested');
INSERT INTO ref SELECT 'withdrawal', id::text FROM evidence.submission_withdrawal;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt({withdrawal}::uuid, %L, %L::jsonb)',
                                    (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal), pg_temp.sig()::text)),
  'attached', 'Ana binds the receipt of the withdrawal');
SELECT pg_temp.stays_own('withdrawn');
SELECT is(pg_temp.history('ana'), 'submission:1:1 withdrawal:1:1', 'her history is her own submission and its withdrawal');

-- What Ana may still do with it: read it, not continue it.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.segment WHERE document_id = 'doc-a' $$), '1',
  'Ana still reads her own work');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2', pg_temp.descriptor('pkg-a', 'doc-a', 'segment-a-2', 2, 2, 1,
  repeat('c', 64), repeat('b', 64)), 1, repeat('d', 64), repeat('e', 64), repeat('c', 64)),
  'ZD403: a member writes only into the team''s document', 'a member writes no further revision of it');
SELECT is((SELECT current_revision::integer FROM evidence.document WHERE id = 'doc-a'), 1, 'and the work stays at its revision');

-- 3. The other member starts the team's document; Ana works in that one.
SELECT matches(pg_temp.open('dora', true), '^opened ', 'Dora starts the team''s document');
SELECT is(pg_temp.bound('ana'), pg_temp.own('dora') || ' Dora', 'it is a new work, held by Dora');
SELECT isnt(pg_temp.own('dora'), 'doc-a', 'not Ana''s earlier one');
SELECT is(pg_temp.open('ana', s.start), 'opened ' || pg_temp.own('dora'), format('Ana opens the team''s document (start %s)', s.start))
FROM (VALUES (false), (true)) AS s (start);
SELECT is(pg_temp.reach('dora'), '0|0|unauthorized|-', 'Dora still reaches nothing of Ana''s earlier work');
SELECT is((SELECT count(*)::integer FROM evidence.team_document), 2, 'each team has one document');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.document WHERE id = 'doc-a' $$), '1',
  'and Ana still reads the earlier work as her own');

SELECT * FROM finish();
ROLLBACK;
