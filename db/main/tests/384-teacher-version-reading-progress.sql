-- SRV-PREDANO-7 (LAB-EDITOR proposal Ductus#2071 c.7667436658): the teacher's reading progress on
-- one submitted version of a work, the chapters marked as read in that version (20261223950000).
-- The access matrix of the table: only the author reads a row, only while a teacher of the work,
-- and only for a revision the student submitted and did not withdraw; the student of the work,
-- another teacher of the same work, a stranger, an administrator and another institution never
-- do. Nothing here touches the document, its hash chain or the access log, and the rows go with
-- the document. Every person, document, key and node below is invented; the documents are those
-- of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, so a second teacher of the same work is there to be refused.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

-- The key a withdrawal receipt names (as 294).
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day';
RESET ROLE;

CREATE FUNCTION pg_temp.submit(p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.request_submission(%L, %s)', 'doc-a', p_revision))
$$;
CREATE FUNCTION pg_temp.record(p_attempt integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', q.id, q.content_hash))
    FROM evidence.submission_request q WHERE q.document_id = 'doc-a' AND q.attempt = p_attempt
$$;
CREATE FUNCTION pg_temp.sub(p_attempt integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT s.id FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE q.document_id = 'doc-a' AND q.attempt = p_attempt
$$;
-- A withdrawal of the given submission with its bound receipt, as their owner writes them (294).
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
CREATE FUNCTION pg_temp.schema_print(p_schema text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  t text;
  part text;
  acc text := '';
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = p_schema::regnamespace AND relkind IN ('r', 'p') ORDER BY relname LOOP
    EXECUTE format('SELECT string_agg(row_to_json(x)::text, ''|'' ORDER BY row_to_json(x)::text) FROM %I.%I x', p_schema, t) INTO part;
    acc := acc || t || ':' || coalesce(part, '') || ';';
  END LOOP;
  RETURN md5(acc);
END
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname = 'teacher_version_reading_progress'
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('teacher_version_reading_progress') $$,
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'teacher_version_reading_progress' $$,
  $$ VALUES ('teacher_version_reading_progress_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.teacher_version_reading_progress', p) $$,
  'no runtime role reads or writes the version reading progress directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.submitted_revision_of(uuid,uuid,bigint)'::regprocedure,
        'collaboration.list_version_reading_progress(text,bigint)'::regprocedure,
        'collaboration.save_version_reading_progress(text,bigint,uuid[])'::regprocedure,
        'collaboration.delete_version_reading_progress(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the four functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.submitted_revision_of(uuid,uuid,bigint)',
        'collaboration.list_version_reading_progress(text,bigint)',
        'collaboration.save_version_reading_progress(text,bigint,uuid[])',
        'collaboration.delete_version_reading_progress(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_version_reading_progress(text,bigint)'),
            ('ductus_app collaboration.save_version_reading_progress(text,bigint,uuid[])'),
            ('ductus_retention collaboration.delete_version_reading_progress(text,uuid)') $$,
  'the web role reads and saves, the retention role alone deletes, and nobody calls the helper');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_arguments('collaboration.save_version_reading_progress(text,bigint,uuid[])'::regprocedure),
  'p_document_id text, p_revision bigint, p_node_ids uuid[]',
  'a save takes no author, owner, institution or time: they come from the session and the document');
SELECT is(pg_get_function_result('collaboration.list_version_reading_progress(text,bigint)'::regprocedure),
  'TABLE(node_id uuid, read_at timestamp with time zone)',
  'the listing names no person, no text and no measure: only the caller''s own chapters');

-- 2. The versions: Ana saves revision 1 and never submits it, submits revision 2, Vesna returns
-- it, and Ana submits revision 3. Revision 4 does not exist.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.submit(2), 'requested', 'fixture: Ana requests revision 2');
SELECT is(pg_temp.record(1), 'recorded', 'fixture: her first submission (revision 2) is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Izmišljeni komentar za doradu.', NULL) $$),
  'returned', 'fixture: Vesna returns the work for revision');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('f', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('9', 64), repeat('f', 64)), 'reserved', 'fixture: Ana commits revision 3');
SELECT is(pg_temp.submit(3), 'requested', 'fixture: Ana requests revision 3');
SELECT is(pg_temp.record(2), 'recorded', 'fixture: her second submission is recorded');

CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

-- 3. Reading: nothing at first, in either version.
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', %s) $$, r)),
  '0', 'the teacher of K1 reads no chapter of version ' || r || ' at first')
FROM (VALUES (2), (3)) AS v (r);

-- 4. Saving: the teacher of the work alone, and only in a version.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',' ORDER BY node_id) FROM collaboration.save_version_reading_progress('doc-a', 2,
    ARRAY['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']::uuid[]) $$),
  '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222',
  'Vesna marks two chapters as read in the returned version 2');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',') FROM collaboration.save_version_reading_progress('doc-a', 3,
    ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) $$),
  '11111111-1111-4111-8111-111111111111', 'and the same chapter in the live version 3, kept apart');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2,
    ARRAY['33333333-3333-4333-8333-333333333333']::uuid[]) $$),
  '1', 'a second teacher of the same work marks his own');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2,
    ARRAY['55555555-5555-4555-8555-555555555555']::uuid[]) $$), 'ZD403: forbidden',
  a.name || ' cannot mark a chapter of a version of Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', %s, ARRAY[]::uuid[]) $$, c.r)),
  'ZD403: forbidden', 'a save in ' || c.why || ' reads as a forbidden one')
FROM (VALUES ('1', 'a saved revision never submitted'), ('4', 'a revision that does not exist'),
             ('9007199254740991', 'the largest revision')) AS c (r, why);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-nema', 1, ARRAY[]::uuid[]) $$), 'ZD403: forbidden',
  'a missing document reads as a forbidden one');
SELECT matches(pg_temp.ask(t.name, $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2, ARRAY[]::uuid[]) $$), '^ZD401',
  'a save with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', %s, %s) $$, c.rev, c.arr)),
  'ZD422: invalid input', 'a save with ' || c.why || ' is refused')
FROM (VALUES ('2', 'NULL::uuid[]', 'no list'),
             ('NULL', 'ARRAY[]::uuid[]', 'no revision'),
             ('0', 'ARRAY[]::uuid[]', 'revision 0, the empty document'),
             ('-1', 'ARRAY[]::uuid[]', 'a negative revision'),
             ('2', 'ARRAY[NULL]::uuid[]', 'a null chapter'),
             ('2', $a$ARRAY['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111']::uuid[]$a$, 'a repeated chapter'),
             ('2', $a$ARRAY[ARRAY['11111111-1111-4111-8111-111111111111'], ARRAY['22222222-2222-4222-8222-222222222222']]::uuid[]$a$, 'a two-dimensional list'),
             ('2', '(SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 501))', '501 chapters')) AS c (rev, arr, why);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 2) $$), '2',
  'a refused save changes nothing');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 3,
    (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 500))) $$), '500',
  '500 chapters, the most, are kept whole');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 3,
    ARRAY['33333333-3333-4333-8333-333333333333']::uuid[]) $$), '1',
  'and a smaller list replaces them');

-- The row: scope from the document, author from the session, the version as asked.
SELECT row_eq(
  $$ SELECT institution_id, document_id, revision, assignment_id, owner_id, author_id
      FROM collaboration.teacher_version_reading_progress
      WHERE author_id = pg_temp.id('vesna') AND revision = 2 AND node_id = '11111111-1111-4111-8111-111111111111' $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, 2::bigint, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna')),
  'the row takes its scope from the document and its author from the session');

-- 5. Reading back: the author alone, per version, while a teacher of the work.
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',' ORDER BY node_id) FROM collaboration.list_version_reading_progress('doc-a', 2) $$),
  '11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222',
  'Vesna reads her two chapters of version 2 and not Marko''s');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text, ',') FROM collaboration.list_version_reading_progress('doc-a', 3) $$),
  '11111111-1111-4111-8111-111111111111', 'and her one chapter of version 3');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(node_id::text, ',') FROM collaboration.list_version_reading_progress('doc-a', 2) $$),
  '33333333-3333-4333-8333-333333333333', 'Marko reads his own');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 2) $$), 'ZD403: forbidden',
  a.name || ' reads no version reading progress on Ana''s document')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 1) $$), 'ZD403: forbidden',
  'a revision that was never submitted is no version to read');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 0) $$), 'ZD422: invalid input',
  'revision 0 is invalid input');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 2) $$), '^ZD401',
  'reading the progress needs a session');
SELECT is((SELECT count(*) FROM collaboration.teacher_reading_progress), 0::bigint,
  'the work''s own reading progress (SRV-PREDANO-3) is a separate note and stays empty');

-- 6. Replacing: a chapter that stays keeps its read_at, one left out is unmarked, empty clears,
-- and the other version is never touched.
UPDATE collaboration.teacher_version_reading_progress SET read_at = '2026-12-01T08:00:00Z'
 WHERE author_id = pg_temp.id('vesna') AND revision = 2 AND node_id = '11111111-1111-4111-8111-111111111111';
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(node_id::text || '@' || (read_at = '2026-12-01T08:00:00Z')::text, ',' ORDER BY read_at, node_id)
    FROM collaboration.save_version_reading_progress('doc-a', 2,
      ARRAY['11111111-1111-4111-8111-111111111111', '66666666-6666-4666-8666-666666666666']::uuid[]) $$),
  '11111111-1111-4111-8111-111111111111@true,66666666-6666-4666-8666-666666666666@false',
  'the kept chapter keeps its time and comes first, the left-out one is gone, the new one is read now');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2, ARRAY[]::uuid[]) $$), '0',
  'an empty list clears version 2');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE author_id = pg_temp.id('vesna')), 1::bigint,
  'and leaves only her chapter of version 3');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE author_id = pg_temp.id('marko')), 2::bigint,
  'clearing Vesna''s leaves Marko''s alone');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2,
    ARRAY['11111111-1111-4111-8111-111111111111']::uuid[]) $$), '1', 'Vesna marks one again');

-- 6b. A save holds a transaction lock per institution, work, version and author, so two concurrent
-- saves of one teacher replace one after another instead of keeping the union of both sets.
SELECT is(
  (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
      AND objid = (pg_catalog.hashtextextended('collaboration.save_version_reading_progress:' || pg_temp.id('fak_a') || ':'
        || pg_temp.id('vesna') || ':2:doc-a', 0) & 4294967295)::oid),
  1::bigint, 'the save holds the lock of its teacher, work and version until the transaction ends');

-- 7. Nothing written in the evidence schema or the access log (D-266, PRODUCT §5 rule 17).
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before),
  'no reading progress wrote anything in the evidence schema: the hash chain of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before),
  'reading and saving the progress leaves no row in the access log');

-- 8. A withdrawn submission is no version: its rows stay for retention, unread and unchanged.
SELECT pg_temp.withdrawn(pg_temp.sub(2));
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 3) $$), 'ZD403: forbidden',
  'once Ana withdraws revision 3 it is no version to read');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 3, ARRAY[]::uuid[]) $$), 'ZD403: forbidden',
  'nor to change');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 2) $$), '1',
  'the returned version 2 stays a version');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE revision = 3), 2::bigint,
  'the rows of the withdrawn version are still stored, for the retention rule');

-- 9. A teacher who leaves the course loses it at once; it stays for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_version_reading_progress('doc-a', 2) $$), 'ZD403: forbidden',
  'Vesna, no longer a teacher of K1, reads none of her chapters');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.save_version_reading_progress('doc-a', 2, ARRAY[]::uuid[]) $$), 'ZD403: forbidden',
  'nor changes them');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE author_id = pg_temp.id('vesna')), 2::bigint,
  'her chapters are still stored, for the retention rule');

-- 10. The reading progress goes with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_version_reading_progress('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.submitted_revision_of({z1}, {ana}, 1) $$), '^42501',
  'nor the helper');
INSERT INTO collaboration.teacher_version_reading_progress (institution_id, document_id, revision, assignment_id, owner_id, author_id, node_id)
VALUES (pg_temp.id('fak_b'), 'doc-b', 1, pg_temp.id('z3'), pg_temp.id('tomo'), pg_temp.id('petra'),
        '44444444-4444-4444-8444-444444444444');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_version_reading_progress('doc-b', pg_temp.id('fak_b'));
SELECT collaboration.delete_version_reading_progress('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_version_reading_progress('doc-nema', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE document_id = 'doc-b'), 0::bigint,
  'after the retention delete no chapter of the document is left');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE document_id = 'doc-a'), 4::bigint,
  'a delete with another institution leaves the other document''s chapters alone');

-- 11. The shared sweep counts and removes the version reading progress of a work that is gone.
INSERT INTO collaboration.teacher_version_reading_progress (institution_id, document_id, revision, assignment_id, owner_id, author_id, node_id)
VALUES (pg_temp.id('fak_a'), 'doc-otisao', 1, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'),
        '77777777-7777-4777-8777-777777777777');
SELECT is(collaboration.purge_orphan_work_data(), 1::bigint, 'the sweep counts the one chapter of a work that is gone');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE document_id = 'doc-otisao'), 0::bigint,
  'and removes it');
SELECT is((SELECT count(*) FROM collaboration.teacher_version_reading_progress WHERE document_id = 'doc-a'), 4::bigint,
  'the version reading progress of a work that is there stays');

SELECT * FROM finish();
ROLLBACK;
