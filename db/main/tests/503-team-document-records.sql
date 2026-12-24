-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): the records of
-- a team's shared document. A current member reads what its holder reads. A former
-- member, the holder included, reads what was made while they were in the team; a
-- return to the team gives everything again. 502 covers the writing record.
-- Personas on Z1 of K1: Ana holds doc-a, Dora is in the same team, Boris in another
-- one, Iva in none, Tomo is at another faculty. Names and texts are invented.
--
-- One timeline: h1 (openings), h2 Ana leaves, h3 (openings, withdrawal, second
-- submission), h4 Ana is back, h5 (openings), h6 Dora leaves, h7 (openings,
-- return), h8 Dora joins the team of Boris, h9 (openings).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT plan(68);

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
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

CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.team(p_actor text, p_action text, p_team uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT ''ok'' FROM app.team_action({z1}, %L, %L)', p_action, p_team))
$$;
-- h0 lies after everything this file does through the server's own clock.
CREATE FUNCTION pg_temp.h(p_n integer) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT date_bin('5 minutes', now(), '2000-01-01Z') + interval '1 hour' * (p_n + 1)
$$;
-- A membership event at a chosen moment; after a submission no member leaves through the server.
CREATE FUNCTION pg_temp.event(p_who text, p_action text, p_team uuid, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role, at)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), p_team, pg_temp.id(p_who), p_action, pg_temp.id(p_who), 'student', p_at)
$$;
CREATE FUNCTION pg_temp.opened(p_document text, p_owner text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO audit.access_log (institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
  VALUES (pg_temp.id('fak_a'), p_document, pg_temp.id('z1'), pg_temp.id(p_owner), pg_temp.id('vesna'), 'teacher', 'process_summary', p_at)
$$;

-- What a person reads. The openings are named by their moment.
CREATE TEMP TABLE moment (name text PRIMARY KEY, at timestamptz NOT NULL);
INSERT INTO moment SELECT 'h' || n, pg_temp.h(n) FROM generate_series(1, 9) AS n;
INSERT INTO moment VALUES ('h2-', pg_temp.h(2) - interval '5 minutes');
GRANT SELECT ON moment TO ductus_app, ductus_worker;
CREATE FUNCTION pg_temp.log(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(m.name, '' '' ORDER BY m.at), ''-'')
    FROM app.read_my_access_log(%L, 50, NULL, NULL) l JOIN moment m ON m.at = l.opened_at', p_document))
$$;
CREATE FUNCTION pg_temp.workspace(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT coalesce(string_agg(concat_ws(' ', coalesce(document_id, 'none'), server_revision,
    submitted_revision, CASE WHEN submitted_at IS NOT NULL THEN 'submitted' END), ', '), '-')
    FROM app.student_workspace() WHERE assignment_id = {z1}$q$)
$$;
CREATE FUNCTION pg_temp.submitted(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT app.work_submitted({z1})::text')
$$;
-- The two reads the archive and the retention notice are built from; the identity role calls them.
CREATE FUNCTION pg_temp.archive(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, $q$SELECT coalesce(string_agg(concat_ws(' ', document_id, cardinality(submitted_at),
    withdrawn::text), ', ' ORDER BY document_id), '-') FROM app.student_own_archive_works() WHERE assignment_id = {z1}$q$)
$$;
CREATE FUNCTION pg_temp.retention(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, $q$SELECT coalesce(string_agg(document_id, ', ' ORDER BY document_id), '-')
    FROM app.own_retention_works() WHERE assignment_id = {z1}$q$)
$$;
-- The rows the web role itself is given: requests, submissions, issuances, withdrawals, returns.
CREATE FUNCTION pg_temp.own_rows(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$SELECT concat_ws(' ',
    (SELECT count(*) FROM evidence.submission_request WHERE assignment_id = {z1}),
    (SELECT count(*) FROM evidence.submission WHERE assignment_id = {z1}),
    (SELECT count(*) FROM evidence.submission_receipt_issuance),
    (SELECT count(*) FROM evidence.submission_withdrawal WHERE assignment_id = {z1}),
    (SELECT count(*) FROM evidence.submission_return WHERE assignment_id = {z1}))$q$)
$$;
CREATE FUNCTION pg_temp.submit(p_actor text, p_name text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_request text; v_out text;
BEGIN
  v_request := pg_temp.ask(p_actor, 'SELECT outcome || coalesce('' '' || submission_request_id, '''') FROM app.request_submission(''doc-a'', 1)');
  v_out := pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', split_part(v_request, ' ', 2), pg_temp.sha('prvi')));
  INSERT INTO ref (name, val) SELECT p_name, s.id::text FROM evidence.submission s
   WHERE s.submission_request_id = split_part(v_request, ' ', 2)::uuid;
  RETURN v_out;
EXCEPTION WHEN invalid_text_representation THEN RETURN v_request;
END $$;
CREATE FUNCTION pg_temp.issue(p_actor text, p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (issuance_id IS NOT NULL)::text FROM app.prepare_submission_receipt({%s}::uuid, ''key-a'', ''1'')', p_name))
$$;

SELECT is(pg_temp.team('ana', 'create'), 'ok', 'Ana creates a team');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins it');
SELECT is(pg_temp.team('boris', 'create'), 'ok', 'Boris has another team');
CREATE TEMP TABLE team AS SELECT pg_temp.team_of('ana') AS a, pg_temp.team_of('boris') AS b;
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({z1}, true)'), 'opened', 'the work becomes the shared document');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(''pkg-a'', ''r-1'', 0, %L, %L, %L::jsonb, %L, ''synthetic://pkg-a/r-1'', ''prvi'', NULL::jsonb, NULL::jsonb)',
    pg_temp.sha(repeat('a', 64)), pg_temp.sha('prvi'),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text, repeat('1', 64))),
  'reserved', 'and has a first revision');

-- Everyone is in: Dora reads what Ana reads.
SELECT is(pg_temp.submit('dora', 's1'), 'recorded', 'Dora submits the work');
SELECT is(pg_temp.issue('dora', 's1'), 'true', 'and prepares its receipt');
SELECT pg_temp.opened('doc-a', 'ana', at) FROM moment;
SELECT is(pg_temp.log(who), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9', who || ' reads every opening of the shared document')
  FROM unnest(ARRAY['ana', 'dora']) AS who;
SELECT is(pg_temp.workspace(who), 'doc-a 1 1 submitted', who || ' has the shared document and its submission in the workspace')
  FROM unnest(ARRAY['ana', 'dora']) AS who;
SELECT is(pg_temp.submitted(who), 'true', 'the work of ' || who || ' is submitted') FROM unnest(ARRAY['ana', 'dora']) AS who;
SELECT is(pg_temp.archive(who), 'doc-a 1 {f}', who || ' has it in the archive') FROM unnest(ARRAY['ana', 'dora']) AS who;
SELECT is(pg_temp.retention('dora'), pg_temp.retention('ana'), 'and both read the same retention');
SELECT is(concat_ws(' | ', pg_temp.log(who), pg_temp.submitted(who), pg_temp.archive(who), pg_temp.retention(who), pg_temp.own_rows(who)),
          'ZD403: forbidden | false | - | - | 0 0 0 0 0', who || ' has nothing of it') FROM unnest(ARRAY['boris', 'iva', 'tomo']) AS who;

-- h2: Ana, the holder, leaves. h3: the submission is withdrawn and Dora submits again.
SELECT pg_temp.event('ana', 'leave', a, pg_temp.h(2)) FROM team;
SELECT is(pg_temp.log('ana'), 'h1', 'a former holder reads the openings that ended before they left');
SELECT is(pg_temp.archive('ana'), 'doc-a 1 {f}', 'and the submission made with them');
SELECT is(pg_temp.own_rows('ana'), '1 1 1 0 0', 'with its request and receipt');
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
  withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, pg_temp.h(3), s.due_at, 'key-a', '1', pg_temp.h(3),
       '{}', pg_temp.sha('{}')
  FROM evidence.submission s JOIN ref r ON r.name = 's1' AND r.val = s.id::text;
INSERT INTO evidence.submission_withdrawal_receipt (withdrawal_id, institution_id, principal_id, key_id, key_version,
  payload_digest_sha256, signature, bound_at)
SELECT w.id, w.institution_id, w.principal_id, w.key_id, w.key_version, w.payload_digest_sha256,
       '{"keyId": "key-a", "keyVersion": "1", "value": "izmisljeni-potpis"}', pg_temp.h(3)
  FROM evidence.submission_withdrawal w;
RESET ROLE;
SELECT is(pg_temp.archive('dora'), 'doc-a 1 {t}', 'a member sees the withdrawal');
SELECT is(pg_temp.archive('ana'), 'doc-a 1 {f}', 'one who had left does not');
SELECT is(pg_temp.submit('dora', 's2'), 'recorded', 'Dora submits again');
SELECT is(pg_temp.issue('dora', 's2'), 'true', 'and prepares the receipt');
SELECT is(pg_temp.archive('dora'), 'doc-a 2 {t,f}', 'a member has both submissions');
SELECT is(pg_temp.workspace('dora') || ', ' || pg_temp.submitted('dora'), 'doc-a 1 1 submitted, true', 'and the shared document in the workspace');
SELECT is(pg_temp.log('dora'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9', 'and every opening');
SELECT is(pg_temp.archive('ana'), 'doc-a 1 {f}', 'the former holder has the first one only');
SELECT is(pg_temp.own_rows('ana'), '1 1 1 0 0', 'also in the rows of the web role');
SELECT is(pg_temp.workspace('ana') || ', ' || pg_temp.submitted('ana'), 'none, false', 'and no work in the workspace');

-- h4: Ana is back. Nothing made in between stays hidden.
SELECT pg_temp.event('ana', 'join', a, pg_temp.h(4)) FROM team;
SELECT is(pg_temp.log('ana'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9', 'a member who is back reads every opening');
SELECT is(pg_temp.archive('ana'), 'doc-a 2 {t,f}', 'both submissions and the withdrawal');
SELECT is(pg_temp.own_rows('ana'), '2 2 2 1 0', 'and all the rows');
SELECT is(pg_temp.workspace('ana') || ', ' || pg_temp.submitted('ana'), 'doc-a 1 1 submitted, true', 'and the workspace of a member');

-- h6: Dora leaves. h7: the second submission is returned. h8: Dora joins another team.
SELECT pg_temp.event('dora', 'leave', a, pg_temp.h(6)) FROM team;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment, returned_at)
SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', pg_temp.id('vesna'), 'Izmišljeni komentar.', pg_temp.h(7)
  FROM evidence.submission s JOIN ref r ON r.name = 's2' AND r.val = s.id::text;
RESET ROLE;
CREATE FUNCTION pg_temp.dora_left(p_when text) RETURNS SETOF text LANGUAGE plpgsql AS $$
BEGIN
  RETURN NEXT is(pg_temp.log('dora'), 'h1 h2- h2 h3 h4 h5', p_when || ' a former member reads the openings until they left');
  RETURN NEXT is(pg_temp.archive('dora'), 'doc-a 2 {t,f}', p_when || ' the submissions they were in');
  RETURN NEXT is(pg_temp.submitted('dora'), 'false', p_when || ' has no submitted work');
  RETURN NEXT is(pg_temp.workspace('dora'), 'none', p_when || ' nor one in the workspace');
  RETURN NEXT is(pg_temp.own_rows('dora'), '0 0 0 0 0', p_when || ' nor any row of the holder');
END $$;
SELECT * FROM pg_temp.dora_left('after leaving,');
SELECT is(pg_temp.archive('ana'), 'doc-a 2 {t,f}', 'the archive marks withdrawals only, so the holder reads the same');
SELECT is(pg_temp.own_rows('ana'), '2 2 2 1 1', 'and its row');
SELECT pg_temp.event('dora', 'join', b, pg_temp.h(8)) FROM team;
SELECT * FROM pg_temp.dora_left('in another team,');
SELECT is(pg_temp.log('boris') || ' ' || pg_temp.archive('boris'), 'ZD403: forbidden -', 'and that team has nothing of the document');

-- The export of a person's data holds the same openings.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref, approved_by, approved_at, job_ref)
SELECT x.id::uuid, pg_temp.id('fak_a'), pg_temp.id(x.who), 'approved', pg_temp.id('vesna'),
       'osobna iskaznica · Provjera 1/2026', pg_temp.id('iva'), now(), 'Posao ' || x.who
  FROM (VALUES ('00000000-0000-4000-8000-0000000005a1', 'ana'), ('00000000-0000-4000-8000-0000000005a2', 'dora'),
               ('00000000-0000-4000-8000-0000000005a3', 'boris')) AS x (id, who);
CREATE FUNCTION pg_temp.export_log(p_id text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format('SELECT coalesce(string_agg(m.name, '' '' ORDER BY m.at), ''-'')
    FROM app.worker_student_data_export_access_log(%L) l JOIN moment m ON m.at = l.opened_at', p_id))
$$;
SELECT is(pg_temp.export_log('00000000-0000-4000-8000-0000000005a1'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9', 'the export of a member has every opening');
SELECT is(pg_temp.export_log('00000000-0000-4000-8000-0000000005a2'), 'h1 h2- h2 h3 h4 h5', 'of a former member, those until they left');
SELECT is(pg_temp.export_log('00000000-0000-4000-8000-0000000005a3'), '-', 'of a person never in the team, none');

-- Membership also ends with the course and with teams switched off. Each case starts from the state
-- above: Ana in the team again since h4, Dora in it until h6.
CREATE FUNCTION pg_temp.removed(p_who text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE institution.course_member SET member_to = p_at
   WHERE user_id = pg_temp.id(p_who) AND course_id = pg_temp.id('k1') AND member_to IS NULL
$$;
CREATE FUNCTION pg_temp.enrolled(p_who text, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
  VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(p_who), 'student', p_at)
$$;
CREATE FUNCTION pg_temp.teams(p_enabled boolean, p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by, set_at)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), p_enabled, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'), p_at)
$$;
CREATE FUNCTION pg_temp.reads(p_who text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.log(p_who) || ' | ' || pg_temp.archive(p_who) || ' | ' || pg_temp.own_rows(p_who)
$$;

-- Removed from the course without leaving the team, a member first.
SAVEPOINT course_member_ends;
SELECT pg_temp.removed('dora', pg_temp.h(2) + interval '10 minutes');
SELECT is(pg_temp.reads('dora'), 'h1 h2- h2 | doc-a 2 {f,f} | 0 0 0 0 0', 'removed from the course, a member keeps neither a later opening nor a later withdrawal');
ROLLBACK TO SAVEPOINT course_member_ends;
SELECT pg_temp.event('dora', 'join', a, pg_temp.h(8) + interval '10 minutes') FROM team;
SELECT is(pg_temp.reads('dora'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9 | doc-a 2 {t,f} | 0 0 0 0 0', 'a member who is back reads it all');
SELECT pg_temp.removed('dora', pg_temp.h(9));
SELECT is(pg_temp.reads('dora'), 'h1 h2- h2 h3 h4 h5 | doc-a 2 {t,f} | 0 0 0 0 0', 'removed from the course, a member reads nothing opened from then on');
ROLLBACK TO SAVEPOINT course_member_ends;

-- The same for the one who holds the document, and enrolment again is a return.
SELECT pg_temp.removed('ana', pg_temp.h(6));
SELECT is(pg_temp.reads('ana'), 'h1 h5 | doc-a 1 {f} | 1 1 1 0 0', 'removed from the course, the holder keeps what was made while they were a member');
SELECT is(pg_temp.workspace('ana'), '-', 'and has no work in the workspace');
SELECT pg_temp.enrolled('ana', pg_temp.h(7));
SELECT is(pg_temp.reads('ana'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9 | doc-a 2 {t,f} | 2 2 2 1 1', 'enrolled again, the holder is back');
SELECT pg_temp.removed('ana', pg_temp.h(9));
SELECT is(pg_temp.log('ana'), 'h1 h5 h8', 'and the time between two enrolments stays outside');
ROLLBACK TO SAVEPOINT course_member_ends;

-- Teams switched off with nobody leaving, and on again: the holder keeps the document they hold.
SELECT pg_temp.event('dora', 'join', a, pg_temp.h(8) + interval '10 minutes') FROM team;
SELECT pg_temp.teams(false, pg_temp.h(9));
SELECT is(pg_temp.reads('ana'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9 | doc-a 2 {t,f} | 2 2 2 1 1', 'teams off, the holder still reads it all');
SELECT is(pg_temp.reads('dora'), 'h1 h2- h2 h3 h4 h5 | doc-a 2 {t,f} | 0 0 0 0 0', 'another member nothing opened from then on');
SELECT pg_temp.teams(true, pg_temp.h(9) + interval '10 minutes');
SELECT is(pg_temp.log('dora'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9', 'teams on again, the member is back');
ROLLBACK TO SAVEPOINT course_member_ends;
SELECT pg_temp.teams(false, pg_temp.h(3));
SELECT pg_temp.teams(true, pg_temp.h(5));
SELECT is(pg_temp.reads('dora'), 'h1 h2- h2 | doc-a 2 {f,f} | 0 0 0 0 0', 'the time with teams off stays outside for one who has left');
ROLLBACK TO SAVEPOINT course_member_ends;
SELECT pg_temp.teams(false, pg_temp.h(9));
SELECT is(pg_temp.log('dora') || ' | ' || pg_temp.archive('dora'), 'h1 h2- h2 h3 h4 h5 | doc-a 2 {t,f}', 'teams off, a former member reads no more than before');
SELECT pg_temp.removed('ana', pg_temp.h(9));
SELECT is(pg_temp.log('ana'), 'h1 h5 h6 h7 h8', 'teams off and removed from the course, the holder keeps what was theirs until then');
ROLLBACK TO SAVEPOINT course_member_ends;

-- The same through the teacher's own switch, which is now, before h1.
SELECT matches(pg_temp.ask('vesna', $$SELECT 'ok' FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document')$$), '^ok', 'the teacher switches teams off');
SELECT is(pg_temp.reads('ana'), 'h1 h2- h2 h3 h4 h5 h6 h7 h8 h9 | doc-a 2 {t,f} | 2 2 2 1 1', 'the holder still reads it all');
SELECT is(pg_temp.log('dora') || ' | ' || pg_temp.archive('dora'), '- | doc-a 2 {f,f}', 'another member nothing made since');

SELECT * FROM finish();
ROLLBACK;
