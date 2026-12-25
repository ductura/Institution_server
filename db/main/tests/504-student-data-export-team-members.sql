-- The person's data export and the submissions of a team's shared document
-- (C-23, 20261227580000): a submission made while the person was a member
-- stays in both packages, the one the registry office asks for and the
-- person's own; one made while they were not a member enters neither. Both
-- packages always hold the same submissions. Individual works are unchanged.
-- Personas of institution.inc and evidence-acceptance.inc on Z1 of K1
-- (Vesna): doc-a is Ana's work and becomes the team's document; Dora and Nina
-- are members too. Names, keys, signatures and texts are invented.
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
INSERT INTO ref VALUES ('team-work', 'doc-a'), ('own-work', 'doc-own');

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.work(p_sql text) RETURNS text
LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
-- The declaration of the team's document at a revision, in the holder's name;
-- the next submission request of that revision pins it.
CREATE FUNCTION pg_temp.declare_revision(p_revision integer, p_version integer) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO declaration.statement (id, institution_id, assignment_id, assignment_version, project_id, principal_id,
                                     document_id, revision, version, form_text, payload_jcs, content_sha256)
  SELECT gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', pg_temp.id('ana'), 'doc-a',
         p_revision, p_version, 'Izmišljeni obrazac izjave.', j.payload, encode(sha256(convert_to(j.payload, 'UTF8')), 'hex')
    FROM (SELECT declaration.canonical_payload(jsonb_build_object(
            'declarationSchema', 'ductura-declaration-v1', 'principalId', pg_temp.id('ana')::text,
            'assignmentId', pg_temp.id('z1')::text, 'assignmentVersion', 2, 'documentId', 'doc-a',
            'revision', p_revision)) AS payload) j;
  RESET ROLE;
END
$$;
-- A member submits revision 1; the submission's id is kept under p_name.
CREATE FUNCTION pg_temp.submit(p_actor text, p_name text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_request text := pg_temp.ask(p_actor, 'SELECT submission_request_id::text FROM app.request_submission(''doc-a'', 1)');
  v_result text;
BEGIN
  v_result := pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
                                          v_request, pg_temp.sha('prva inačica')));
  INSERT INTO ref SELECT p_name, s.id::text FROM evidence.submission s WHERE s.submission_request_id::text = v_request;
  RETURN v_result;
END
$$;
-- A submission written as its owner, for the states the calls do not allow
-- (a standing one beside another, or left standing by a member). p_members
-- NULL is an individual submission.
CREATE FUNCTION pg_temp.place(p_name text, p_assignment text, p_project text, p_document text, p_revision integer,
                              p_text text, p_members text[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_due timestamptz := (SELECT v.due_at FROM institution.assignment_version v JOIN institution.assignment a
                          ON a.id = v.assignment_id AND a.current_version = v.version_no
                         WHERE a.id = pg_temp.id(p_assignment));
  v_version integer := (SELECT current_version FROM institution.assignment WHERE id = pg_temp.id(p_assignment));
  v_request uuid;
  v_submission uuid;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES (p_document, pg_temp.id('fak_a'), p_revision, p_revision - 1, pg_temp.id('ana'), pg_temp.sha(p_text));
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
  VALUES (p_document, pg_temp.id('fak_a'), p_revision, p_text, pg_temp.sha(p_text), now());
  IF p_members IS NOT NULL THEN
    PERFORM pg_temp.declare_revision(p_revision, p_revision);
    SET LOCAL ROLE ductus_evidence;
  END IF;
  INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id, document_id,
                                           principal_id, revision, content_hash, requested_at, due_at, attempt)
  VALUES (pg_temp.id('fak_a'), pg_temp.id(p_assignment), v_version, p_project, p_document, pg_temp.id('ana'),
          p_revision, pg_temp.sha(p_text), v_due - interval '1 day', v_due,
          (SELECT count(*) + 1 FROM evidence.submission_request q WHERE q.document_id = p_document))
  RETURNING id INTO v_request;
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                   revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
         q.requested_at, v_due, q.requested_at + interval '2 seconds'
    FROM evidence.submission_request q WHERE q.id = v_request
  RETURNING id INTO v_submission;
  IF p_members IS NOT NULL THEN
    INSERT INTO evidence.team_submission (submission_id, institution_id, assignment_id, team_id, submitted_by, submitted_at)
    SELECT s.id, s.institution_id, s.assignment_id, pg_temp.id('team'), pg_temp.id(p_members[1]), s.requested_at
      FROM evidence.submission s WHERE s.id = v_submission;
    INSERT INTO evidence.team_submission_member (submission_id, member_id, institution_id, confirmed_at)
    SELECT s.id, pg_temp.id(m), s.institution_id, s.requested_at
      FROM evidence.submission s CROSS JOIN unnest(p_members) AS m WHERE s.id = v_submission;
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
  INSERT INTO ref VALUES (p_name, v_submission::text);
  PERFORM pg_temp.issue_code(p_name);
END
$$;
-- The confirmation code of a submission, by its place in this test.
CREATE FUNCTION pg_temp.issue_code(p_name text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO evidence.submission_confirmation_code (submission_id, institution_id, principal_id, code)
  SELECT s.id, s.institution_id, s.principal_id,
         '0000-0000-0000-' || lpad((SELECT count(*) FROM evidence.submission_confirmation_code)::text, 4, '0')
    FROM evidence.submission s WHERE s.id = pg_temp.id(p_name) ON CONFLICT DO NOTHING
$$;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 85) || 'A')
$$;
-- Ana's membership changes (written as its owner: a team with a standing
-- submission is not changed by the calls).
CREATE FUNCTION pg_temp.membership(p_action text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'), p_action, pg_temp.id('ana'), 'student')
$$;
-- What a worker's read returns for Ana's package of a kind: 'clerk' (the
-- registry office asked, an administrator approved) or 'own' (she asked
-- herself). A person has one open export at a time, so each read undoes its own.
CREATE FUNCTION pg_temp.read_package(p_kind text, p_query text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_export uuid := gen_random_uuid();
  v_result text;
BEGIN
  IF p_kind = 'own' THEN
    PERFORM pg_temp.ask('ana', $q$ SELECT app.request_own_student_data_export(sha256('izmišljeni-token'::bytea))::text $q$);
    SELECT id INTO STRICT v_export FROM app.student_data_export WHERE student_id = pg_temp.id('ana') AND source = 'self';
  ELSE
    INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref,
                                         approved_by, approved_at, job_ref)
    VALUES (v_export, pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('boris'),
            'osobna iskaznica · Provjera 1/2026', pg_temp.id('iva'), now(), 'Posao 1/2026');
  END IF;
  v_result := pg_temp.work(format(p_query, v_export));
  RAISE EXCEPTION USING ERRCODE = 'ZZ504', MESSAGE = v_result;
EXCEPTION WHEN SQLSTATE 'ZZ504' THEN
  RETURN SQLERRM;
END
$$;
-- The names of the submissions a read returns.
CREATE FUNCTION pg_temp.submissions(p_kind text, p_read text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(coalesce(r.name, '?'), ',' ORDER BY r.name), '-')
    FROM unnest(string_to_array(pg_temp.read_package(p_kind,
           format('SELECT coalesce(string_agg(submission_id::text, '',''), '''') FROM app.%I', p_read) || '(%L)'), ',')) AS v
    LEFT JOIN ref r ON r.val = v
$$;
-- The clerk's package as texts / codes, then the own one as submissions / texts.
CREATE FUNCTION pg_temp.packages() RETURNS text LANGUAGE sql AS $$
  SELECT format('clerk %s / %s; own %s / %s',
    pg_temp.submissions('clerk', 'worker_student_data_export_submissions'),
    pg_temp.submissions('clerk', 'worker_student_data_export_confirmation_codes'),
    pg_temp.submissions('own', 'worker_own_student_data_export_submission_documents'),
    pg_temp.submissions('own', 'worker_student_data_export_submissions'))
$$;
-- The declarations of the own package, as document:revision.
CREATE FUNCTION pg_temp.declarations() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package('own',
    $q$ SELECT coalesce(string_agg(r.name || ':' || d.revision, ',' ORDER BY r.name, d.revision), '-')
          FROM app.worker_own_student_data_export_declarations(%L) d JOIN ref r ON r.val = d.document_id::text $q$)
$$;
-- The works of the own package, each with its latest version.
CREATE FUNCTION pg_temp.works() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.read_package('own',
    $q$ SELECT coalesce(string_agg(r.name || ':' || coalesce(w.latest_body, '-'), ',' ORDER BY r.name), '-')
          FROM app.worker_own_student_data_export_works(%L) w JOIN ref r ON r.val = w.document_id::text $q$)
$$;
-- Ana leaves with no standing submission and Dora submits: both packages and
-- the works, undone afterwards.
CREATE FUNCTION pg_temp.only_after_leaving() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.membership('leave');
  PERFORM pg_temp.place('only-later', 'z1', 'project-a', 'doc-a', 2, 'druga inačica', ARRAY['dora']);
  RAISE EXCEPTION USING ERRCODE = 'ZZ504', MESSAGE = pg_temp.packages() || '; works ' || pg_temp.works()
    || '; declarations ' || pg_temp.declarations();
EXCEPTION WHEN SQLSTATE 'ZZ504' THEN
  RETURN SQLERRM;
END
$$;

-- 1. The rule itself is called only by the reads, as their owner.
SELECT is((SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig::text)
             FROM pg_proc p WHERE p.oid = 'app.team_submission_left(uuid,uuid)'::regprocedure),
  'ductus_evidence|t|s|{"search_path=\"\""}', 'the rule is the evidence owner''s, with a fixed search path');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity']) AS r
   WHERE has_function_privilege(r, 'app.team_submission_left(uuid,uuid)', 'EXECUTE')
), 'no runtime role calls it');

-- 2. A member's packages have the team's standing submission.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.admin_set_retention_rule(NULL, 'essay', 'years', 5, 'closed', 'Popis (test)', NULL)::text $$),
  '', 'essays are kept 5 years');
INSERT INTO ref SELECT 'team', pg_temp.ask('ana', $$ SELECT app.team_action({z1}, 'create', NULL)::text $$);
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.id('team'))), 'ok',
  'Dora joins Ana''s team');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'Ana''s work is the team''s document');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'tx-1', pg_temp.sha(repeat('a', 64)), pg_temp.sha('prva inačica'),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text,
    repeat('1', 64), 'synthetic://pkg-a/tx-1', 'prva inačica')),
  'reserved', 'Ana writes revision 1');
SELECT pg_temp.declare_revision(1, 1);
SELECT is(pg_temp.submit('ana', 'withdrawn'), 'recorded', 'the team submits it');
INSERT INTO ref SELECT 'issuance', pg_temp.ask('ana',
  $$ SELECT issuance_id::text FROM app.prepare_submission_receipt({withdrawn}::uuid, 'key-a', '1') $$);
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt({issuance}::uuid, %L, %L::jsonb)',
                                    (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance), pg_temp.sig()::text)),
  'attached', 'and binds the receipt');
SELECT pg_temp.issue_code('withdrawn');
SELECT is(pg_temp.packages(), 'clerk withdrawn / withdrawn; own withdrawn / withdrawn', 'both packages have it while it stands');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn', 'it is withdrawn');
INSERT INTO ref SELECT 'withdrawal', id::text FROM evidence.submission_withdrawal;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt({withdrawal}::uuid, %L, %L::jsonb)',
                                    (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal), pg_temp.sig()::text)),
  'attached', 'with its receipt');
SELECT is(pg_temp.packages(), 'clerk - / -; own - / -', 'a withdrawn submission is in neither package');
SELECT is(pg_temp.only_after_leaving(), 'clerk - / -; own - / -; works team-work:-; declarations -',
  'when the team submits only after Ana left, the submission is in neither package and the work stays, without its text, for Ana''s own segments');
SELECT is(pg_temp.submit('ana', 'as-member'), 'recorded', 'the team submits again');
SELECT pg_temp.issue_code('as-member');
SELECT is(pg_temp.packages(), 'clerk as-member / as-member; own as-member / as-member', 'both packages have the new one');
SELECT is(pg_temp.declarations(), 'team-work:1', 'with its declaration');
SELECT is(pg_temp.works(), 'team-work:prva inačica', 'and the latest version of the work');

-- 3. Ana's individual work, beside the team's.
SET LOCAL ROLE ductus_evidence;
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-own', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-own', pg_temp.id('fak_a'), 'project-own', pg_temp.id('ana'), pg_temp.h('b'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-own', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('b'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT pg_temp.place('individual', 'z2', 'project-own', 'doc-own', 1, 'samostalni rad', NULL);
SELECT is(pg_temp.packages(), 'clerk as-member,individual / as-member,individual; own as-member,individual / as-member,individual',
  'an individual submission has no team and is in both packages');

-- 4. Ana leaves: what the team submitted with Ana stays, what it does later does not enter.
SELECT pg_temp.membership('leave');
SELECT is(pg_temp.packages(), 'clerk as-member,individual / as-member,individual; own as-member,individual / as-member,individual',
  'a submission made while Ana was a member stays in both packages');
SELECT is(pg_temp.declarations(), 'team-work:1', 'and so does its declaration');
SELECT is(pg_temp.works(), 'own-work:samostalni rad,team-work:-',
  'the work is listed for that submission, without the latest version; the individual work is whole');
SELECT pg_temp.place('after-leaving', 'z1', 'project-a', 'doc-a', 2, 'druga inačica', ARRAY['dora']);
SELECT is(pg_temp.packages(), 'clerk as-member,individual / as-member,individual; own as-member,individual / as-member,individual',
  'a submission made after Ana left enters neither package, nor does its code');
SELECT is(pg_temp.declarations(), 'team-work:1', 'nor its declaration');
SELECT is(pg_temp.works(), 'own-work:samostalni rad,team-work:-', 'nor its version of the work');
SELECT is(pg_temp.read_package('clerk',
  $$ SELECT string_agg(body, ',' ORDER BY body) FROM app.worker_student_data_export_submissions(%L) $$),
  'prva inačica,samostalni rad', 'the texts are those of the two submissions');

-- 5. Ana returns: the work is Ana's again, the submission made in between is not.
SELECT pg_temp.membership('join');
SELECT is(pg_temp.packages(), 'clerk as-member,individual / as-member,individual; own as-member,individual / as-member,individual',
  'a submission made while Ana was away stays out after the return');
SELECT is(pg_temp.works(), 'own-work:samostalni rad,team-work:druga inačica', 'a member has the latest version');

SELECT * FROM finish();
ROLLBACK;
