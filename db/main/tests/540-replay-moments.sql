-- R-13-SRV (20261229170000, docs/contracts/replay-moments-v1.md): where the comments and the declarations
-- of a work stand in its replay, and who reads which. The team reads are in 502 too (read_replay_moments). Every
-- person, text and date is invented (fixtures/evidence-acceptance.inc: Ana's work doc-a on Z1 of K1, which
-- Vesna teaches; Marko teaches K2; Dora studies in K1, Boris in none; Tomo and Petra are of another faculty).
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

-- One line per actor: the comments as body@revision, the declarations as attempt@revision.
CREATE FUNCTION pg_temp.comments(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((SELECT string_agg(c.body || '@' || (m.v ->> 'revision'), ' ' ORDER BY m.n)
      FROM jsonb_array_elements(a.answer) WITH ORDINALITY AS m (v, n) JOIN collaboration.comment c ON c.id = (m.v ->> 'comment_id')::uuid
        AND c.thread_id = (m.v ->> 'thread_id')::uuid), '-')
    FROM (SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM app.read_replay_moments(%L) r WHERE kind = 'comment' $q$, p_doc))::jsonb) AS a (answer)
$$;
CREATE FUNCTION pg_temp.declarations(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(attempt || '@' || revision, ' '), '-')
    FROM app.read_replay_moments(%L) WHERE kind = 'declaration' $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.refused(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.read_replay_moments(%L)', p_doc))
$$;
-- Threads and comments as rows with times of their own (the replica role skips the notifications).
CREATE FUNCTION pg_temp.thread(p_no integer, p_revision bigint, p_doc text DEFAULT 'doc-a') RETURNS void LANGUAGE sql AS $$
  INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, created_by, created_at, revision)
  SELECT ('00000000-0000-4000-8000-0000005400' || lpad(p_no::text, 2, '0'))::uuid, d.institution_id, d.id, p.assignment_id, d.principal_id,
         pg_temp.id('vesna'), timestamptz '2026-12-01 09:00+00' + p_no * interval '1 second', p_revision
    FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id AND p.institution_id = d.institution_id WHERE d.id = p_doc
$$;
CREATE FUNCTION pg_temp.say(p_no integer, p_position integer, p_role text, p_body text, p_at text, p_state text DEFAULT 'published')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body, created_at, published_at, deleted_at)
  SELECT t.id, t.institution_id, p_position, pg_temp.id(CASE p_role WHEN 'teacher' THEN 'vesna' ELSE 'ana' END), p_role,
         CASE WHEN p_state <> 'deleted' THEN p_body END, a.t, CASE WHEN p_state <> 'draft' THEN a.t END,
         CASE WHEN p_state = 'deleted' THEN a.t END
    FROM collaboration.comment_thread t, (SELECT ('2026-12-01 ' || p_at || '+00')::timestamptz) AS a (t)
   WHERE t.id = ('00000000-0000-4000-8000-0000005400' || lpad(p_no::text, 2, '0'))::uuid
$$;

-- 1. Catalogue.
CREATE TEMP TABLE f (name text, owner text, may text[]);
INSERT INTO f VALUES
  ('app.read_replay_moments(text)', 'ductus_identity', '{ductus_app,ductus_identity}'),
  ('app.replay_comment_revisions(text,bigint[],timestamptz[])', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.replay_declaration_marks(text,boolean)', 'ductus_evidence', '{ductus_evidence,ductus_identity}');
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proowner = f.owner::regrole,
  f.name || ' is SECURITY DEFINER with an empty search_path, owned by ' || f.owner)
  FROM f JOIN pg_proc p ON p.oid = f.name::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f.name
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') AS r CROSS JOIN f
     WHERE r.rolname <> ALL (f.may) AND has_function_privilege(r.rolname, f.name, 'EXECUTE') $$,
  'only the web role executes the RPC, only the identity its workers');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'after the migration no role keeps CREATE on app');

-- 2. Comments. Revision r of Ana's work was saved at 10:00 plus r times ten minutes, the first at 10:10.
SELECT is(pg_temp.comments('ana') || ' ' || pg_temp.declarations('ana'), '- -', 'a work without either has none');
SAVEPOINT comments;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h(chr(100 + r)), timestamptz '2026-12-01 10:00+00' + r * interval '10 minutes'
  FROM generate_series(1, 6) r;
UPDATE evidence.document SET current_revision = 6, current_content_hash = pg_temp.h(chr(106)) WHERE id = 'doc-a';
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL session_replication_role = replica;
DO $$ BEGIN
  PERFORM pg_temp.thread(n, r) FROM (VALUES (1, 2), (2, NULL), (3, NULL), (4, 5), (5, NULL), (6, NULL)) AS t (n, r);
  PERFORM pg_temp.say(1, 1, 'teacher', 'uz-drugu', '10:21');
  PERFORM pg_temp.say(1, 2, 'student', 'odgovor', '10:46');
  PERFORM pg_temp.say(1, 3, 'teacher', 'nacrt', '10:47', 'draft');
  PERFORM pg_temp.say(1, 4, 'teacher', 'obrisan', '10:48', 'deleted');
  PERFORM pg_temp.say(2, 1, 'teacher', 'prije-prve', '09:59');
  PERFORM pg_temp.say(3, 1, 'teacher', 'na-granici', '10:30');
  PERFORM pg_temp.say(3, 2, 'student', 'u-prozoru', '10:34:59');
  PERFORM pg_temp.say(4, 1, 'teacher', 'novija-revizija', '10:41');
  PERFORM pg_temp.say(5, 1, 'teacher', 'na-kraju', '23:00');
  PERFORM pg_temp.say(6, 1, 'teacher', 'obrisan-prvi', '10:51', 'deleted');
  PERFORM pg_temp.say(6, 2, 'student', 'odgovor-obrisanom', '10:52');
END $$;
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE placed AS SELECT 'uz-drugu@2 odgovor@4 prije-prve@0 na-granici@3 u-prozoru@3 novija-revizija@5 na-kraju@6 odgovor-obrisanom@5'::text AS shown;
SELECT is(pg_temp.comments('ana'), shown, 'each comment and reply has its own revision; a draft and a deleted one are absent, a reply under a deleted one stays') FROM placed;
SELECT is(pg_temp.comments('vesna'), shown, 'the teacher gets the same places') FROM placed;
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(comment_id::text, ' ' ORDER BY comment_id) FROM app.read_replay_moments('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT string_agg(comment_id::text, ' ' ORDER BY comment_id) FROM collaboration.list_comments('doc-a') WHERE body IS NOT NULL $$),
  'exactly the comments the list of comments gives with a text');
-- A revision saved within the window of a comment is not before it: the exact time does not come out.
SET LOCAL session_replication_role = replica;
UPDATE evidence.document_revision SET created_at = timestamptz '2026-12-01 10:45:30+00' WHERE document_id = 'doc-a' AND revision = 5;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.comments('ana'), shown, 'a comment is placed by its five-minute window') FROM placed;
SELECT is(pg_temp.ask('vesna', $$ SELECT note_id IS NOT NULL FROM collaboration.create_teacher_note('doc-a', 'Privatno.') $$), 'true', 'fixture: a private note of the teacher');
SELECT is(pg_temp.comments(who), shown, format('no private note comes out for %s', who)) FROM placed, unnest(ARRAY['ana', 'vesna']) AS who;

-- 3. Who may read. Everyone else gets one answer, that of an unknown work.
SELECT is(pg_temp.refused(who), 'ZD403: forbidden', format('%s reads nothing', who)) FROM unnest(ARRAY['marko', 'dora', 'boris', 'iva', 'tomo', 'petra']) AS who;
SELECT is(pg_temp.refused('ana', d), 'ZD403: forbidden', format('%s: another institution or unknown', d)) FROM unnest(ARRAY['doc-b', 'unknown', '']) AS d;
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.read_replay_moments(NULL)'), 'ZD403: forbidden', 'nor a missing id');
SELECT matches(pg_temp.refused('anon'), '^ZD401:', 'without a session it asks for one');
SELECT is((SELECT string_agg(DISTINCT e.surface, ',') FROM audit.access_log e WHERE e.document_id = 'doc-a'), 'replay', 'the teacher''s reads are logged as the replay');
SELECT is((SELECT count(DISTINCT e.reader_id) FROM audit.access_log e WHERE e.document_id = 'doc-a'), 1::bigint, 'the student''s and the refused ones are not');
SAVEPOINT former;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.refused('vesna'), 'ZD403: forbidden', 'a former teacher of the course reads nothing');
ROLLBACK TO SAVEPOINT former;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND member_to IS NULL;
SELECT is(pg_temp.refused('ana'), pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.list_comments('doc-a') $$),
  'who left the course is answered as by the list of comments');
ROLLBACK TO SAVEPOINT comments;

-- With hidden names the teacher reads by the label of the work, as the port resolves it, and the answer names nobody.
SAVEPOINT hidden;
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.set_anonymous_grading({z1}, true)::text $$), 'true', 'fixture: the names on Z1 are hidden');
SELECT is(pg_temp.require('true'), 'true', 'fixture: a declaration is required');
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)), 'reserved', 'fixture: Ana commits revision 1, hidden');
SELECT is(pg_temp.save(0, true) #>> '{statement,state}', 'confirmed', 'fixture: she confirms a declaration');
SELECT is(pg_temp.submit() || ' ' || pg_temp.record(1), 'requested recorded', 'fixture: and submits');
SET LOCAL session_replication_role = replica;
DO $$ BEGIN PERFORM pg_temp.thread(7, 1); PERFORM pg_temp.say(7, 1, 'student', 'uz-rad', '10:00'); END $$;
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE label AS SELECT pg_temp.ask('vesna', $$ SELECT shown_id::text FROM collaboration.shown_work_refs('{doc-a}') $$) AS shown;
SELECT matches(shown, '^[0-9a-f-]{36}$', 'fixture: the teacher is shown a label') FROM label;
CREATE TEMP TABLE hidden_answer AS SELECT pg_temp.ask('vesna', format(
  $q$ SELECT jsonb_agg(to_jsonb(m))::text FROM collaboration.resolve_work_ref(%L) w, app.read_replay_moments(w.document_id) m $q$, shown)) AS v FROM label;
SELECT is((SELECT string_agg(concat_ws(' ', m ->> 'kind', m ->> 'attempt', m ->> 'revision'), ', ' ORDER BY m ->> 'kind') FROM jsonb_array_elements(v::jsonb) m),
  'comment 1, declaration 1 1', 'by the label the teacher reads the same places') FROM hidden_answer;
SELECT ok(v !~ 'doc-a' AND v !~ pg_temp.id('ana')::text AND v !~ pg_temp.sub(1)::text,
  'and the answer has no id of the work, the student or the submission') FROM hidden_answer;
ROLLBACK TO SAVEPOINT hidden;

-- 4. Declarations: the student has the history, the teacher the live one.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.submit() || ' ' || pg_temp.record(1), 'requested recorded', 'fixture: a submission without a declaration');
SELECT is(pg_temp.declarations('ana'), '-', 'which has no mark');
SELECT is(pg_temp.give_back(NULL), 'returned', 'fixture: the teacher returns it');
SELECT is(pg_temp.require('true'), 'true', 'fixture: a declaration is now required');
SELECT is(pg_temp.save(0, false) #>> '{statement,state}', 'draft', 'fixture: a draft of a declaration');
SELECT is(pg_temp.declarations('ana'), '-', 'a draft has no mark');
SELECT is(pg_temp.save(1, true) #>> '{statement,state}', 'confirmed', 'fixture: she confirms it');
SELECT is(pg_temp.submit(), 'requested', 'fixture: she submits again');
SELECT is(pg_temp.declarations('ana'), '-', 'a request that is not recorded has no mark');
SELECT is(pg_temp.record(2), 'recorded', 'fixture: it is recorded');
SELECT is(pg_temp.declarations(who), '2@1', format('%s: the declaration of the second attempt', who)) FROM unnest(ARRAY['ana', 'vesna']) AS who;
SELECT is(pg_temp.give_back(NULL), 'returned', 'fixture: the teacher returns it');
SELECT is(pg_temp.declarations('ana') || ' | ' || pg_temp.declarations('vesna'), '2@1 | -', 'a returned one stays with the student only');
SELECT is(pg_temp.submit() || ' ' || pg_temp.record(3), 'requested recorded', 'fixture: a third attempt');
SELECT is(pg_temp.declarations('ana') || ' | ' || pg_temp.declarations('vesna'), '2@1 3@1 | 3@1', 'the student has both, the teacher the live one');
SELECT is(pg_temp.declarations('vesna') <> '-', pg_temp.ask('vesna', $$ SELECT payload_jcs IS NOT NULL FROM app.teacher_declaration({z1}, {ana}) $$) = 'true',
  'as the teacher''s view of the declaration');
-- A teacher of the seminar group and a member of the team who gave no declaration read the comments only.
SAVEPOINT others;
SET LOCAL session_replication_role = replica;
DO $$ BEGIN PERFORM pg_temp.thread(7, 1); PERFORM pg_temp.say(7, 1, 'teacher', 'uz-rad', '10:00'); END $$;
SET LOCAL session_replication_role = origin;
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$)::uuid);
SELECT is(pg_temp.ask('vesna', q), 'ok', 'fixture: ' || what) FROM (VALUES
  ('Vesna holds K1', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$),
  ('Marko teaches the group', $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$),
  ('Ana is in the group', $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$)) AS f (what, q);
SELECT is(pg_temp.comments('marko') || ' | ' || pg_temp.declarations('marko'), 'uz-rad@1 | -', 'the teacher of the seminar group: the comments, no declaration');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000540d01', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000540d01', pg_temp.id(who), 'join', pg_temp.id(who), 'student'
  FROM unnest(ARRAY['ana', 'dora']) AS who;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000540d01', pg_temp.id('ana'));
RESET ROLE;
SELECT is(pg_temp.comments('dora') || ' | ' || pg_temp.declarations('dora'), 'uz-rad@1 | -', 'another member of the team: the comments, not the declaration she did not give');
SELECT is(pg_temp.comments('ana') || ' | ' || pg_temp.declarations('ana'), 'uz-rad@1 | 2@1 3@1', 'the holder keeps both');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000540d01', pg_temp.id('dora'), 'leave', pg_temp.id('dora'), 'student');
RESET ROLE;
SELECT is(pg_temp.refused('dora'), 'ZD403: forbidden', 'a former member of the team reads nothing');
ROLLBACK TO SAVEPOINT others;
DO $$ BEGIN PERFORM pg_temp.withdrawn(pg_temp.sub(3)); END $$;
SELECT is(pg_temp.declarations('ana') || ' | ' || pg_temp.declarations('vesna'), '2@1 3@1 | -', 'a withdrawn one stays with the student only');
SELECT is(pg_temp.declarations(who), 'ZD403: forbidden', format('%s gets none', who)) FROM unnest(ARRAY['marko', 'dora', 'tomo', 'petra']) AS who;

-- 5. A comment does not stand after the last revision the replay shows, that of the live submission.
SAVEPOINT live;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
VALUES ('doc-a', pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), pg_temp.h('z'), now() - interval '1 day');
RESET ROLE;
SET LOCAL session_replication_role = replica;
DO $$ BEGIN PERFORM pg_temp.thread(9, 2); PERFORM pg_temp.say(9, 1, 'teacher', 'poslije', '10:00'); END $$;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.comments(who), 'poslije@2', format('%s: a returned or withdrawn submission is no limit', who)) FROM unnest(ARRAY['ana', 'vesna']) AS who;
ROLLBACK TO SAVEPOINT live;
SELECT is(pg_temp.submit() || ' ' || pg_temp.record(4), 'requested recorded', 'fixture: a live submission of revision 1');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
VALUES ('doc-a', pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), pg_temp.h('z'), now() - interval '1 day');
RESET ROLE;
SET LOCAL session_replication_role = replica;
DO $$ BEGIN PERFORM pg_temp.thread(9, 2); PERFORM pg_temp.say(9, 1, 'teacher', 'poslije', '10:00'); END $$;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.comments(who), 'poslije@1', format('%s: at the live submission', who)) FROM unnest(ARRAY['ana', 'vesna']) AS who;
ROLLBACK TO SAVEPOINT live;

-- 6. A thesis: its mentor reads it, the teacher of a course does not.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('mentorship', '00000000-0000-4000-8000-000000540c01'), ('thesis', '00000000-0000-4000-8000-000000540c02');
INSERT INTO institution.faculty_work_rule (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 'prohibited', '{}', 'basic', false);
INSERT INTO institution.faculty_rule_version (
  institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 1, 'prohibited', '{}', 'basic', false, 'operator');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('mentorship'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'master_thesis');
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('thesis'), pg_temp.id('mentorship'), pg_temp.id('fak_a'), 1, pg_temp.id('marko'));
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('thesis'), 1, 'Izmišljeni diplomski rad', 'Izmišljena uputa.', 'master_thesis',
        now(), now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('marko'));
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-m', pg_temp.id('fak_a'), pg_temp.id('thesis'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash, current_revision)
VALUES ('doc-m', pg_temp.id('fak_a'), 'project-m', pg_temp.id('ana'), pg_temp.h('n'), 1);
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-m', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), pg_temp.h('m')),
       ('doc-m', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('n'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SET LOCAL session_replication_role = replica;
DO $$ BEGIN PERFORM pg_temp.thread(8, 1, 'doc-m'); PERFORM pg_temp.say(8, 1, 'student', 'mentoru', '10:00'); END $$;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.comments(who, 'doc-m') || ' ' || pg_temp.declarations(who, 'doc-m'), 'mentoru@1 -', format('%s reads the thesis', who)) FROM unnest(ARRAY['ana', 'marko']) AS who;
SELECT is(pg_temp.refused('vesna', 'doc-m'), 'ZD403: forbidden', 'the teacher of a course does not');

SELECT * FROM finish();
ROLLBACK;
