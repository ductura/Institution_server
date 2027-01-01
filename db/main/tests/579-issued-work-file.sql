-- R-94: which file is the submitted work. The server keeps the hash of a PDF it issued from a live
-- submission; a reader of the work learns the revision a file shows, and nothing for another file.
-- Every person and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.shown(p_actor text, p_file text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format('SELECT app.submitted_file_revision(%L, %L)::text', p_document, p_file)), 'other') $$;
CREATE FUNCTION pg_temp.issue(p_actor text, p_content text, p_file text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.record_issued_work_file(%L, %L, %L)::text', p_document, p_content, p_file)) $$;
CREATE FUNCTION pg_temp.sig() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
    'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)) $$;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

-- 1. Catalogue.
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' ' || p.prosecdef || ' '
                     || ('search_path=""' = ANY (p.proconfig)), ', ' ORDER BY p.oid::regprocedure::text COLLATE "C")
     FROM pg_proc p
    WHERE p.oid IN ('app.issued_work_file_add(text,text,text)'::regprocedure, 'app.submitted_file_revision_of(text,text)'::regprocedure,
                    'app.record_issued_work_file(text,text,text)'::regprocedure, 'app.submitted_file_revision(text,text)'::regprocedure)),
  'app.issued_work_file_add(text,text,text) ductus_evidence true true, '
  || 'app.record_issued_work_file(text,text,text) ductus_identity true true, '
  || 'app.submitted_file_revision(text,text) ductus_identity true true, '
  || 'app.submitted_file_revision_of(text,text) ductus_evidence true true',
  'owners, SECURITY DEFINER and an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity', 'ductus_evidence',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['app.issued_work_file_add(text,text,text)', 'app.submitted_file_revision_of(text,text)',
                              'app.record_issued_work_file(text,text,text)', 'app.submitted_file_revision(text,text)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE')
        AND r <> (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  ARRAY['ductus_app app.record_issued_work_file(text,text,text)', 'ductus_app app.submitted_file_revision(text,text)',
        'ductus_identity app.issued_work_file_add(text,text,text)', 'ductus_identity app.submitted_file_revision_of(text,text)'],
  'the app runs the two RPCs, identity the private steps, nobody else anything');
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' ORDER BY a.attnum)
     FROM pg_attribute a WHERE a.attrelid = 'evidence.issued_work_file'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'id uuid, institution_id uuid, submission_id uuid, file_sha256 text, issued_at timestamp with time zone',
  'the record has the hash and the time: no person, no text, no file');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'after the migration no role keeps CREATE');
SELECT ok(EXISTS (SELECT 1 FROM app.institution_exit_sources() s WHERE s::text LIKE '%evidence.issued_work_file%'),
  'the exit package of the institution has the table');
SELECT is_empty($$ SELECT * FROM evidence.owner_separation_problems() $$, 'the nightly check knows the two triggers');

-- 2. Nothing is submitted yet.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64), repeat('b',64)),
  'reserved', 'fixture: Ana saves revision 1');
SELECT is(pg_temp.issue('ana', pg_temp.h('d'), pg_temp.h('p')), 'false', 'a PDF of a saved text that is not submitted leaves no record');
SELECT is(pg_temp.shown('ana', pg_temp.h('d')), 'other', 'and the saved text is not a submitted file');
SELECT is((SELECT count(*)::int FROM evidence.issued_work_file), 0, 'the table is empty');

-- 3. Ana submits revision 1.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'fixture: she asks');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request), pg_temp.h('d'))), 'recorded', 'fixture: and the submission is recorded');
SELECT is(pg_temp.shown(a, pg_temp.h('d')), '1', a || ': the canonical file is revision 1') FROM unnest(ARRAY['ana', 'vesna']) a;
SELECT is(pg_temp.shown('vesna', pg_temp.h('p')), 'other', 'a PDF nobody issued is another file');
SELECT is(pg_temp.issue('ana', pg_temp.h('d'), pg_temp.h('p')), 'true', 'the PDF Ana downloads is kept');
SELECT is(pg_temp.issue('ana', pg_temp.h('d'), pg_temp.h('p')), 'true', 'the same bytes again are the same record');
SELECT is(pg_temp.issue('vesna', pg_temp.h('d'), pg_temp.h('q')), 'true', 'so is the one of her teacher');
SELECT is((SELECT count(*)::int FROM evidence.issued_work_file), 2, 'two files, two records');
SELECT is(pg_temp.shown(a, pg_temp.h(f)), '1', format('%s: the PDF %s shows revision 1', a, f))
  FROM unnest(ARRAY['ana', 'vesna']) a CROSS JOIN unnest(ARRAY['p', 'q']) f;
SELECT is(pg_temp.shown('vesna', pg_temp.h('r')), 'other', 'the map does not open beside another file');
SELECT is(pg_temp.issue('ana', pg_temp.h('x'), pg_temp.h('r')), 'false', 'a PDF of another text of the work leaves no record');

-- 4. The role alone opens nothing (C-23), and errors carry no input.
SELECT is(pg_temp.shown(a, pg_temp.h('p')), e, a || ' does not learn whether the file is the work')
  FROM (VALUES ('iva', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'),
               ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')) c(a, e);
SELECT is(pg_temp.issue(a, pg_temp.h('d'), pg_temp.h('s')), e, a || ' records nothing')
  FROM (VALUES ('iva', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('lea', 'ZD403: forbidden'),
               ('closed', 'ZD401: not authenticated'), ('anon', 'ZD401: not authenticated')) c(a, e);
SELECT is(pg_temp.shown('ana', pg_temp.h('p'), 'doc-b'), 'ZD403: forbidden', 'nor does Ana for a work of someone else');
SELECT is(pg_temp.shown('ana', pg_temp.h('p'), 'nema-rada'), 'ZD403: forbidden', 'an unknown work is the same answer');
SELECT is(pg_temp.shown('ana', f), 'ZD422: invalid input', format('malformed hash %s is not read', n))
  FROM unnest(ARRAY['', 'abc', upper(pg_temp.h('p')), pg_temp.h('p') || E'\n']) WITH ORDINALITY u(f, n);
SELECT is(pg_temp.issue('ana', pg_temp.h('d'), f), 'ZD422: invalid input', format('malformed hash %s is not kept', n))
  FROM unnest(ARRAY['', 'abc', upper(pg_temp.h('p')), pg_temp.h('p') || E'\n']) WITH ORDINALITY u(f, n);

-- 5. Append-only, for the owner too.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', q), '^ZD403:', 'the owner cannot: ' || q)
  FROM unnest(ARRAY['UPDATE evidence.issued_work_file SET issued_at = now() RETURNING 1',
                    'DELETE FROM evidence.issued_work_file RETURNING 1', 'TRUNCATE evidence.issued_work_file']) q;

-- 6. A withdrawn submission has no file in force.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')',
  (SELECT id FROM evidence.submission))), 'prepared', 'fixture: her receipt is prepared');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb)',
    (SELECT id FROM evidence.submission_receipt_issuance), (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance),
    pg_temp.sig()::text)), 'attached', 'fixture: and bound');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1') $$), 'withdrawn', 'Ana withdraws');
SELECT is(pg_temp.shown(a, pg_temp.h(f)), 'other', format('%s: after the withdrawal %s is no submitted file', a, f))
  FROM unnest(ARRAY['ana', 'vesna']) a CROSS JOIN unnest(ARRAY['d', 'p', 'q']) f;
SELECT is(pg_temp.issue('ana', pg_temp.h('d'), pg_temp.h('t')), 'false', 'and a new PDF of the withdrawn text is not kept');

SELECT * FROM finish();
ROLLBACK;
