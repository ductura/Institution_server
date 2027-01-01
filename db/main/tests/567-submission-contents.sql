-- TEH-54 (20261231160000): the student's click fixes what the submission is made of: the pictures of the
-- submitted text, the drawings in their newest version and the included research attachments, each with its
-- version and SHA-256. The student and a reader of the work read the same list; a withdrawn submission is
-- not shown to the reader. Every person, file and hash is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.drawing(p_name text, p_sha text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT bool_or(created)::text FROM institution.add_work_drawing({z1}, %L, NULL, %L,
    ''image/png'', 4096, %L, %L, ''image/png'', 4096, %L, %L)', 'Tlocrt', p_name, p_sha, 'crtezi/' || left(p_sha, 8),
    p_sha, 'crtezi/' || left(p_sha, 8))) $$;
CREATE FUNCTION pg_temp.redraw(p_sha text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT bool_or(created)::text FROM institution.add_work_drawing_version(%L, 1, %L, %L,
    ''image/png'', 4096, %L, %L, ''image/png'', 4096, %L, %L)', (SELECT id FROM institution.work_drawing), 'Novi zid.', 'tlocrt-2.png',
    p_sha, 'crtezi/' || left(p_sha, 8), p_sha, 'crtezi/' || left(p_sha, 8))) $$;
CREATE FUNCTION pg_temp.attach(p_kind text, p_name text, p_sha text, p_included boolean DEFAULT true) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT created::text FROM institution.add_research_attachment({z1}, %L, %L, ''text/csv'', 2048,
    %L, %L, ''Izmišljena anketa'', ARRAY[''Horvat, A.''], 2026, NULL, NULL, NULL, %L)', p_kind, p_name, p_sha,
    'prilozi/' || left(p_sha, 8), p_included)) $$;
CREATE FUNCTION pg_temp.click(p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.request_submission(''doc-a'', %s)', p_revision)) $$;
CREATE FUNCTION pg_temp.record(p_attempt integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L, %L)', q.id, q.content_hash))
    FROM evidence.submission_request q WHERE q.attempt = p_attempt $$;
-- Each submission as attempt.revision: kind name version hash, …; 'unknown' without a list.
CREATE FUNCTION pg_temp.contents(p_actor text, p_call text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(attempt || '.' || revision || ': ' || CASE WHEN elements IS NULL THEN 'unknown'
      ELSE coalesce((SELECT string_agg(concat_ws(' ', e ->> 'kind', e ->> 'name', 'v' || (e ->> 'version'), left(e ->> 'sha256', 2)), ', ' ORDER BY n)
                       FROM jsonb_array_elements(elements) WITH ORDINALITY x(e, n)), 'empty') END, ' | ' ORDER BY attempt), 'none')
    FROM app.%s $q$, p_call)) $$;
CREATE FUNCTION pg_temp.both(p_expected text, p_name text) RETURNS SETOF text LANGUAGE sql AS $$
  SELECT is(pg_temp.contents('ana', 'my_submission_contents({z1})'), p_expected, 'the student: ' || p_name)
  UNION ALL SELECT is(pg_temp.contents('vesna', 'teacher_submission_contents({z1}, {ana})'), p_expected, 'the teacher: ' || p_name) $$;

-- 1. Catalogue.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'evidence.submission_request_contents'::regclass),
  't|t|ductus_evidence', 'the table belongs to the evidence role, with RLS enabled and forced');
SELECT is_empty(
  $$ SELECT r || ':' || p FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_auth', 'ductus_worker', 'ductus_retention',
                                            'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.submission_request_contents', p) $$, 'no runtime role touches its rows');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_auth', 'ductus_worker', 'ductus_retention', 'public']) r
      CROSS JOIN unnest(ARRAY['app.submission_files_of(uuid,uuid)', 'app.submission_contents_of(uuid,uuid)', 'app.my_submission_contents(uuid)',
                              'app.teacher_submission_contents(uuid,uuid)', 'evidence.bind_contents()', 'evidence.document_pictures(text)',
                              'evidence.is_submission_contents(jsonb)', 'app.worker_student_data_export_submission_contents(uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_identity app.submission_files_of(uuid,uuid)', 'ductus_evidence app.submission_files_of(uuid,uuid)',
        'ductus_identity app.submission_contents_of(uuid,uuid)', 'ductus_evidence app.submission_contents_of(uuid,uuid)',
        'ductus_identity app.my_submission_contents(uuid)', 'ductus_app app.my_submission_contents(uuid)',
        'ductus_identity app.teacher_submission_contents(uuid,uuid)', 'ductus_app app.teacher_submission_contents(uuid,uuid)',
        'ductus_evidence evidence.bind_contents()', 'ductus_evidence evidence.document_pictures(text)',
        'ductus_evidence evidence.is_submission_contents(jsonb)',
        'ductus_worker app.worker_student_data_export_submission_contents(uuid)', 'ductus_evidence app.worker_student_data_export_submission_contents(uuid)'],
  'the web role calls only the two readers');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
      AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'no CREATE is left');
SELECT is((SELECT data_class::text FROM app.institution_exit_sources() WHERE source = 'evidence.submission_request_contents'), '16',
  'it leaves with the institution, as the request does');

-- 2. The list is closed.
CREATE FUNCTION pg_temp.one(p_change jsonb, p_kind text DEFAULT 'dataset') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('kind', p_kind, 'name', 'anketa.csv', 'version', 3, 'sha256', repeat('a', 64)) || p_change) $$;
SELECT ok(evidence.is_submission_contents('[]'), 'an empty list is a list');
SELECT ok(evidence.is_submission_contents(pg_temp.one('{}', k)), 'a list with ' || k) FROM unnest(ARRAY['drawing', 'dataset', 'questionnaire', 'code']) k;
SELECT ok(evidence.is_submission_contents(pg_temp.one('{"kind":"picture","name":null,"version":1}')), 'and with a picture');
SELECT is(evidence.is_submission_contents(v::jsonb), false, 'not a list: ' || v) FROM unnest(ARRAY['null', '{}', '3', '[1]', '[null]', '[{}]', '[[]]']) v;
SELECT is(evidence.is_submission_contents(pg_temp.one(v::jsonb)), false, 'refused: ' || v)
  FROM unnest(ARRAY['{"kind":"other"}', '{"kind":null}', '{"kind":"picture"}', '{"kind":"picture","name":null}', '{"name":null}', '{"name":""}', '{"name":5}',
    '{"version":0}', '{"version":1001}', '{"version":1.5}', '{"version":"3"}', '{"version":null}', '{"sha256":"A"}', '{"sha256":null}', '{"who":1}']) v;
SELECT is(evidence.is_submission_contents(pg_temp.one(jsonb_build_object('name', repeat('a', 256)))), false, 'a name of 256');
SELECT is((SELECT evidence.is_submission_contents(jsonb_agg(pg_temp.one('{}') -> 0)) FROM generate_series(1, 501)), false, 'a list of 501');
SELECT is(evidence.is_submission_contents(NULL), false, 'nor is NULL');

-- 3. The pictures of a text: in reading order, each once, whatever holds them; other blocks and other values are not.
SELECT is((SELECT string_agg(left(e ->> 'sha256', 1), '' ORDER BY n) FROM jsonb_array_elements(evidence.document_pictures(format(
    '{"content":[{"type":"image","attachmentSha256":"%1$s"},{"type":"table","rows":[{"cells":[{"content":[{"type":"image","attachmentSha256":"%2$s"}]}]}]},
      {"type":"image","attachmentSha256":"%1$s"},{"type":"image","alt":"bez priloga"},{"type":"image","attachmentSha256":7},
      {"type":"paragraph","attachmentSha256":"%3$s"}]}', repeat('b', 64), repeat('a', 64), repeat('c', 64)))) WITH ORDINALITY x(e, n)),
  'ba', 'the pictures of a text');
SELECT is(evidence.document_pictures('{"content":[]}'), '[]'::jsonb, 'a text without pictures has an empty list');
SELECT is(evidence.document_pictures(v), NULL, 'not a text') FROM unnest(ARRAY[NULL, '', 'dddd', '{"a":"\u0000"}']) v;

-- 4. The click fixes the list.
CREATE TEMP TABLE body AS SELECT format('{"schemaVersion":5,"content":[{"type":"image","attachmentSha256":"%s"}]}', repeat('1', 64)) AS final;
SELECT is(pg_temp.drawing('tlocrt.png', repeat('2', 64)), 'true', 'fixture: a drawing');
SELECT is(pg_temp.redraw(repeat('3', 64)), 'true', 'fixture: and its second version');
SELECT is(pg_temp.attach('dataset', 'anketa.csv', repeat('4', 64)), 'true', 'fixture: a data set');
SELECT is(pg_temp.attach('code', 'obrada.csv', repeat('5', 64), false), 'true', 'fixture: a file left out of the submission');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), (SELECT final FROM body), repeat('b', 64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT pg_temp.both('none', 'nothing is submitted');
SELECT is(pg_temp.click(9), 'stale_revision', 'a click on another revision is refused');
SELECT is((SELECT count(*) FROM evidence.submission_request_contents), 0::bigint, 'and fixes nothing');
SAVEPOINT ready;
SELECT is(pg_temp.click(1), 'requested', 'Ana clicks');
SELECT pg_temp.both('none', 'a request without a record is not a submission');
SELECT is(pg_temp.click(1), 'existing', 'she clicks again');
SELECT is(pg_temp.record(1), 'recorded', 'the submission is recorded');
SELECT pg_temp.both('1.1: picture v1 11, drawing tlocrt-2.png v2 33, dataset anketa.csv v1 44',
  'each element with its version and hash, without the one left out');
SELECT is(pg_temp.ask(q.a, 'SELECT string_agg(submission_id::text, '','') FROM app.' || q.c), (SELECT id::text FROM evidence.submission), q.a || ' reads which submission it is')
  FROM (VALUES ('ana', 'my_submission_contents({z1})'), ('vesna', 'teacher_submission_contents({z1}, {ana})')) q(a, c);
SELECT alike(pg_temp.attach('dataset', 'druga.csv', repeat('6', 64)), 'ZD423%', 'nothing is added to a submitted work');
SELECT is(pg_temp.contents(a, c), 'ZD403: forbidden', format('%s is refused %s', a, c))
  FROM (VALUES ('dora', 'teacher_submission_contents({z1}, {ana})'), ('marko', 'teacher_submission_contents({z1}, {ana})'),
               ('iva', 'teacher_submission_contents({z1}, {ana})'), ('ana', 'teacher_submission_contents({z1}, {ana})'),
               ('tomo', 'my_submission_contents({z1})'), ('vesna', 'my_submission_contents({z1})'),
               ('ana', 'my_submission_contents({nobody})'), ('vesna', 'teacher_submission_contents({nobody}, {ana})')) q(a, c);
SELECT is(pg_temp.contents('dora', 'my_submission_contents({z1})'), 'none', 'another student sees only the own');

-- The package of Ana's data export: only the worker reads its lists, only while the export is approved.
INSERT INTO app.student_data_export (id, institution_id, student_id, status, requested_by, identity_check_ref, approved_by, approved_at, job_ref)
VALUES ('00000000-0000-4000-8000-0000000002f1', pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('boris'),
        'osobna iskaznica: Provjera 1/2026', pg_temp.id('iva'), now(), 'Posao 1/2026'),
       ('00000000-0000-4000-8000-0000000002f2', pg_temp.id('fak_a'), pg_temp.id('dora'), 'requested', pg_temp.id('boris'),
        'osobna iskaznica: Provjera 2/2026', NULL, NULL, NULL);
CREATE FUNCTION pg_temp.packed(p_export text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format('SELECT coalesce(string_agg(submission_id || elements::text, '';''), ''none'')
    FROM app.worker_student_data_export_submission_contents(%L)', p_export)) $$;
SELECT is(pg_temp.packed('00000000-0000-4000-8000-0000000002f1'),
  (SELECT s.id || c.elements::text FROM evidence.submission s JOIN evidence.submission_request_contents c ON c.request_id = s.submission_request_id),
  'the worker reads the list of her submission');
SELECT is(pg_temp.packed(e), 'none', 'and none for ' || coalesce(e, 'no export'))
  FROM unnest(ARRAY['00000000-0000-4000-8000-0000000002f2', '00000000-0000-4000-8000-0000000002ff', NULL]) e;

SELECT matches(pg_temp.ask_as('ductus_evidence', 'ana', q), '^ZD403:', 'refused also to the owner: ' || q)
  FROM unnest(ARRAY['UPDATE evidence.submission_request_contents SET elements = ''[]'' RETURNING 1',
                    'DELETE FROM evidence.submission_request_contents RETURNING 1',
                    'TRUNCATE evidence.submission_request_contents']) q;
SELECT matches(pg_temp.ask('ana', q), '^42501:', 'refused to the web role: ' || q)
  FROM unnest(ARRAY['SELECT elements FROM evidence.submission_request_contents', 'SELECT app.submission_files_of({z1}, {ana})',
                    'SELECT elements FROM app.submission_contents_of({z1}, {ana})']) q;

-- 5. Withdrawn: the student keeps the list, the reader no longer sees it.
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
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn', 'Ana withdraws');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_withdrawal_receipt(%L::uuid, %L, %L::jsonb)',
    (SELECT id FROM evidence.submission_withdrawal), (SELECT payload_digest_sha256 FROM evidence.submission_withdrawal),
    pg_temp.sig()::text)), 'attached', 'fixture: with a signed receipt');
SELECT is(pg_temp.contents('ana', 'my_submission_contents({z1})'),
  '1.1: picture v1 11, drawing tlocrt-2.png v2 33, dataset anketa.csv v1 44', 'the student still sees what it was');
SELECT is(pg_temp.contents('vesna', 'teacher_submission_contents({z1}, {ana})'), 'none', 'the teacher does not');
SELECT is(pg_temp.packed('00000000-0000-4000-8000-0000000002f1'), 'none', 'nor does the package of her data');
SELECT is(pg_temp.attach('dataset', 'druga.csv', repeat('6', 64)), 'true', 'a file is added after the withdrawal');
SELECT is(pg_temp.click(1), 'requested', 'she submits again');
SELECT is(pg_temp.record(2), 'recorded', 'and it is recorded');
SELECT is(pg_temp.contents('vesna', 'teacher_submission_contents({z1}, {ana})'),
  '2.1: picture v1 11, drawing tlocrt-2.png v2 33, dataset anketa.csv v1 44, dataset druga.csv v1 66', 'the new submission has its own list');

-- 6. A text that cannot be read never stops a submission; its list is not known.
ROLLBACK TO SAVEPOINT ready;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2, p_hash => repeat('e', 64), p_predecessor => repeat('b', 64)),
    1, (SELECT final FROM body), repeat('d', 64), repeat('e', 64)), 'reserved', 'fixture: revision 2 is not JSON');
SELECT is(pg_temp.click(2), 'requested', 'it is submitted all the same');
SELECT is(pg_temp.record(1), 'recorded', 'and recorded');
SELECT pg_temp.both('1.2: unknown', 'the contents are not known, and are not said to be empty');

SELECT * FROM finish();
ROLLBACK;
