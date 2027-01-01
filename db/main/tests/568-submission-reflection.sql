-- EF-14 (20261231170000): a student's reflection on one submission, with the comment threads it answers. One of
-- a submission, never changed, and the submission itself does not depend on it. The student and a reader of the
-- work read it; that of a withdrawn submission is not shown to the reader. Every person and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.submit(p_attempt integer) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT is(pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a', 1) $q$), 'requested', 'fixture: Ana submits, attempt ' || p_attempt) $$;
CREATE FUNCTION pg_temp.record(p_attempt integer) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L, %L)', q.id, q.content_hash)), 'recorded', 'fixture: it is recorded')
    FROM evidence.submission_request q WHERE q.attempt = p_attempt $$;
-- As a row, or the refusal. p_threads is an array expression of the caller's names.
CREATE FUNCTION pg_temp.reflect(p_actor text, p_submission text, p_text text, p_threads text DEFAULT 'ARRAY[]::uuid[]',
                                p_assignment text DEFAULT '{z1}', p_key text DEFAULT 'NULL') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT concat_ws(''|'', attempt, revision, text, cardinality(thread_ids))
    FROM app.add_submission_reflection(%s, %s, %L, %s::uuid[], %s)', p_assignment, p_submission, p_text, p_threads, p_key)) $$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_assignment text DEFAULT '{z1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(concat_ws(''|'', attempt, revision, text, thread_ids::text), '' ; ''), ''none'')
    FROM app.my_submission_reflections(%s)', p_assignment)) $$;
CREATE FUNCTION pg_temp.read_as(p_actor text, p_assignment text DEFAULT '{z1}', p_student text DEFAULT '{ana}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(concat_ws(''|'', attempt, revision, text, thread_ids::text), '' ; ''), ''none'')
    FROM app.teacher_submission_reflections(%s, %s)', p_assignment, p_student)) $$;

-- 1. Catalogue.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'evidence.submission_reflection'::regclass),
  't|t|ductus_evidence', 'the table belongs to the evidence role, with RLS enabled and forced');
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_auth', 'ductus_worker', 'ductus_retention',
                                            'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.submission_reflection', p) $$, 'no runtime role touches its rows');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention', 'public']) r
      CROSS JOIN unnest(ARRAY['app.submission_reflection_append(uuid,uuid,text,uuid[])', 'app.submission_reflections_of(uuid,uuid)',
                              'app.my_submission_reflections(uuid)', 'app.teacher_submission_reflections(uuid,uuid)',
                              'app.add_submission_reflection(uuid,uuid,text,uuid[],uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_identity app.submission_reflection_append(uuid,uuid,text,uuid[])', 'ductus_evidence app.submission_reflection_append(uuid,uuid,text,uuid[])',
        'ductus_identity app.submission_reflections_of(uuid,uuid)', 'ductus_evidence app.submission_reflections_of(uuid,uuid)',
        'ductus_identity app.my_submission_reflections(uuid)', 'ductus_app app.my_submission_reflections(uuid)',
        'ductus_identity app.teacher_submission_reflections(uuid,uuid)', 'ductus_app app.teacher_submission_reflections(uuid,uuid)',
        'ductus_identity app.add_submission_reflection(uuid,uuid,text,uuid[],uuid)', 'ductus_app app.add_submission_reflection(uuid,uuid,text,uuid[],uuid)'],
  'the web role calls only the writer and the two readers');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
      AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'identity', 'USAGE')
      AND NOT has_table_privilege('ductus_evidence', 'identity.user_account', 'REFERENCES'), 'nothing granted for the migration is left');
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'evidence.submission_reflection'), '16',
  'it leaves with the institution, as the submission does');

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
-- Ana's receipt of {s1} is issued, and she withdraws it.
CREATE FUNCTION pg_temp.withdraw() RETURNS SETOF text LANGUAGE plpgsql AS $f$
BEGIN
  RETURN NEXT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.prepare_submission_receipt({s1}, 'key-a', '1') $$), 'prepared', 'fixture: her receipt is prepared');
  RETURN NEXT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb)',
      (SELECT id FROM evidence.submission_receipt_issuance), (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance),
      pg_temp.sig()::text)), 'attached', 'fixture: and bound');
  RETURN NEXT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn', 'Ana withdraws');
  RETURN NEXT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt(%L::uuid, %L, %L::jsonb)',
      (SELECT id FROM evidence.submission_withdrawal), (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal),
      pg_temp.sig()::text)), 'attached', 'fixture: with a signed receipt');
END
$f$;

-- 2. A team's submission: one reflection for the team, by any current member, read by all of them. Rolled back, so
-- the rest of the file has Ana's own work.
SAVEPOINT own_work;
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id(s), 'student' FROM unnest(ARRAY['dora', 'boris', 'nina']) s
 WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id(s));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s), pg_temp.id('fak_a') FROM unnest(ARRAY['dora', 'boris', 'nina']) s
 WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                    WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2 AND a.student_id = pg_temp.id(s));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
CREATE FUNCTION pg_temp.team(p_actor text, p_action text) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT doesnt_match(pg_temp.ask(p_actor, format('SELECT 1 FROM app.team_action({z1}, %L, %L)', p_action,
      CASE p_action WHEN 'join' THEN (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1'))
                                       WHERE student_id = pg_temp.id('ana')) END)),
    '^[0-9A-Z]{5}: ', format('fixture: %s, %s', p_actor, p_action)) $$;
SELECT pg_temp.team('ana', 'create');
SELECT pg_temp.team(s, 'join') FROM unnest(ARRAY['dora', 'nina']) s;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.open_student_work({z1}, true) $$), 'opened', 'fixture: her work is the team''s document');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), '{"schemaVersion":5,"content":[]}', repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT pg_temp.team('nina', 'leave');
SELECT pg_temp.submit(1);
SELECT pg_temp.record(1);
INSERT INTO ref SELECT 's1', id FROM evidence.submission;
SELECT is(pg_temp.reflect(a, '{s1}', 'Nije moj tim.'), 'ZD403: forbidden', n)
  FROM (VALUES ('nina', 'who left the team writes none'), ('boris', 'nor who was never in it')) q(a, n);
SELECT is(pg_temp.reflect('dora', '{s1}', 'Skratili smo uvod.'), '1|1|Skratili smo uvod.|0', 'a member who does not hold the document writes it');
SELECT matches(pg_temp.reflect(a, '{s1}', 'Drugi osvrt.'), '^ZD409:', format('then %s cannot write another', a)) FROM unnest(ARRAY['ana', 'dora']) a;
SELECT is(pg_temp.mine(a), '1|1|Skratili smo uvod.|{}', a || ' reads the team''s reflection') FROM unnest(ARRAY['ana', 'dora']) a;
SELECT is(pg_temp.read_as('vesna'), '1|1|Skratili smo uvod.|{}', 'the teacher reads it with the team''s work');
SELECT is(pg_temp.mine(a), 'none', n) FROM (VALUES ('nina', 'who left does not read it'), ('boris', 'nor who was never in it')) q(a, n);
SELECT pg_temp.withdraw();
SELECT pg_temp.team('dora', 'leave');
SELECT is(pg_temp.mine('dora'), 'none', 'its author, once out of the team, does not read it either');
SELECT is(pg_temp.mine('ana'), '1|1|Skratili smo uvod.|{}', 'the member who stays does');
ROLLBACK TO SAVEPOINT own_work;

-- 3. A submission with three threads: one the teacher published, a teacher's draft and one of another work.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), '{"schemaVersion":5,"content":[]}', repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
INSERT INTO ref VALUES ('t_ana', '00000000-0000-4000-8000-00000000e101'), ('t_draft', '00000000-0000-4000-8000-00000000e102'),
                       ('t_dora', '00000000-0000-4000-8000-00000000e103'), ('kljuc', '00000000-0000-4000-8000-00000000e201');
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, created_by)
SELECT pg_temp.id(t), pg_temp.id('fak_a'), d, pg_temp.id('z1'), pg_temp.id(o), pg_temp.id('vesna')
  FROM (VALUES ('t_ana', 'doc-a', 'ana'), ('t_draft', 'doc-a', 'ana'), ('t_dora', 'doc-d', 'dora')) q(t, d, o);
INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body, published_at)
SELECT pg_temp.id(t), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), 'teacher', 'Dopuni uvod.', p
  FROM (VALUES ('t_ana', now()), ('t_draft', NULL), ('t_dora', now())) q(t, p);
RESET ROLE;
SELECT is(pg_temp.reflect('ana', '{z1}', 'Preradila sam uvod.'), 'ZD403: forbidden', 'nothing is submitted yet');
SELECT pg_temp.submit(1);
SELECT pg_temp.record(1);
INSERT INTO ref SELECT 's1', id FROM evidence.submission;
SELECT is(pg_temp.mine('ana'), 'none', 'a submission without a reflection is whole');
SELECT is(pg_temp.read_as('vesna'), 'none', 'the teacher sees none either');

-- 4. What is refused leaves nothing behind.
SELECT is(pg_temp.reflect(a, '{s1}', 'Tuđe.', p_assignment => z), 'ZD403: forbidden', format('%s is refused with %s', a, z))
  FROM (VALUES ('dora', '{z1}'), ('vesna', '{z1}'), ('marko', '{z1}'), ('tomo', '{z1}'), ('tomo', '{z3}'), ('ana', '{nobody}')) q(a, z);
SELECT is(pg_temp.reflect('ana', s, 'Nepoznata predaja.'), 'ZD403: forbidden', 'a submission that is not hers: ' || s) FROM unnest(ARRAY['{nobody}', 'NULL']) s;
SELECT matches(pg_temp.reflect('ana', '{s1}', t), '^ZD422:', 'the text is refused: ' || n)
  FROM (VALUES ('', 'empty'), (E' \n\t', 'only white space'), (repeat('a', 2001), '2001 characters'), (NULL, 'NULL')) q(t, n);
SELECT matches(pg_temp.reflect('ana', '{s1}', 'Preradila sam uvod.', t), '^ZD422:', 'the threads are refused: ' || t)
  FROM unnest(ARRAY['ARRAY[{t_dora}]', 'ARRAY[{t_draft}]', 'ARRAY[{nobody}]', 'ARRAY[{t_ana}, {t_draft}]', 'ARRAY[{t_ana}, {t_ana}]',
                    'ARRAY[NULL::uuid]', 'NULL', 'array_fill({t_ana}::uuid, ARRAY[51])']) t;
SELECT is((SELECT count(*) FROM evidence.submission_reflection), 0::bigint, 'nothing is stored');

-- 5. One reflection of a submission.
SAVEPOINT submitted;
SELECT is(pg_temp.reflect('ana', '{s1}', repeat('č', 2000)), '1|1|' || repeat('č', 2000) || '|0', '2000 characters and no thread');
ROLLBACK TO SAVEPOINT submitted;
SELECT is(pg_temp.reflect('ana', '{s1}', 'Preradila sam uvod.', 'ARRAY[{t_ana}]', p_key => '{kljuc}'), '1|1|Preradila sam uvod.|1', 'Ana reflects on her submission');
SELECT is(pg_temp.reflect('ana', '{s1}', 'Preradila sam uvod.', 'ARRAY[{t_ana}]', p_key => '{kljuc}'), '1|1|Preradila sam uvod.|1', 'a repeat with the key gives the same');
SELECT matches(pg_temp.reflect('ana', '{s1}', 'Nešto drugo.', p_key => '{kljuc}'), '^ZD409:', 'the key with other content is a conflict');
SELECT matches(pg_temp.reflect('ana', '{s1}', 'Nešto drugo.'), '^ZD409:', 'a second reflection is a conflict');
SELECT is((SELECT count(*) FROM evidence.submission_reflection), 1::bigint, 'one is stored');
SELECT is(f, format('1|1|Preradila sam uvod.|{%s}', pg_temp.id('t_ana')), n)
  FROM (VALUES (pg_temp.mine('ana'), 'the student reads it with the thread'), (pg_temp.read_as('vesna'), 'the teacher reads the same')) q(f, n);
SELECT is(pg_temp.read_as(a, z), 'ZD403: forbidden', format('%s does not read it with %s', a, z))
  FROM (VALUES ('dora', '{z1}'), ('marko', '{z1}'), ('iva', '{z1}'), ('ana', '{z1}'), ('vesna', '{nobody}')) q(a, z);
SELECT is(pg_temp.mine(a), 'ZD403: forbidden', a || ' does not read it as a student') FROM unnest(ARRAY['vesna', 'tomo']) a;
SELECT is(pg_temp.mine('dora'), 'none', 'another student sees only the own');

SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', q), '^ZD403:', 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE evidence.submission_reflection SET text = ''x'' RETURNING 1',
                    'DELETE FROM evidence.submission_reflection RETURNING 1', 'TRUNCATE evidence.submission_reflection']) q;
SELECT matches(pg_temp.ask('ana', q), '^42501:', 'refused to the web role: ' || q)
  FROM unnest(ARRAY['SELECT text FROM evidence.submission_reflection', 'SELECT text FROM app.submission_reflections_of({z1}, {ana})',
                    'SELECT app.submission_reflection_append({s1}, {ana}, ''x'', ''{}'')']) q;
SELECT throws_ok(format($$ INSERT INTO evidence.submission_reflection (submission_id, institution_id, author_id, text, thread_ids)
    VALUES (%L, %L, %L, %L, %s) $$, pg_temp.id('s1'), pg_temp.id('fak_a'), pg_temp.id('ana'), t, a), '23514', NULL, 'the table refuses ' || n)
  FROM (VALUES ('  ', '''{}''', 'a blank text'), (repeat('a', 2001), '''{}''', 'a long text'), ('Tekst.', 'ARRAY[NULL::uuid]', 'a thread that is NULL'),
               ('Tekst.', 'array_fill(gen_random_uuid(), ARRAY[51])', '51 threads')) q(t, a, n);

-- 6. Withdrawn: the student keeps it, the reader no longer sees it, and the next submission has its own.
SELECT pg_temp.withdraw();
SELECT is(pg_temp.mine('ana'), format('1|1|Preradila sam uvod.|{%s}', pg_temp.id('t_ana')), 'the student still sees it');
SELECT is(pg_temp.read_as('vesna'), 'none', 'the teacher does not');
SELECT pg_temp.submit(2);
SELECT pg_temp.record(2);
INSERT INTO ref SELECT 's2', id FROM evidence.submission WHERE id <> pg_temp.id('s1');
SELECT is(pg_temp.reflect('ana', '{s1}', 'Povučena.'), 'ZD403: forbidden', 'none is written on a withdrawn submission');
SELECT is(pg_temp.reflect('ana', '{s2}', 'Nova predaja.'), '2|1|Nova predaja.|0', 'the new submission has its own');
SELECT is(pg_temp.read_as('vesna'), '2|1|Nova predaja.|{}', 'which the teacher reads');

SELECT * FROM finish();
ROLLBACK;
