-- OC-60 (docs/contracts/change-criteria-v1.md): the teacher's links of the changed blocks between
-- two versions of a work to the criteria of the rubric (20270101013000). The access matrix of the
-- table: only the author reads a link, only while a teacher of the work and only for two versions
-- the versions list shows; the student of the work, another teacher of the same work, a stranger,
-- an administrator and another institution never do. No link is made by itself, nothing here
-- touches the evidence or the access log, and the rows go with the work. Every person, document
-- and block below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, so a second teacher of the same work is there.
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
-- A withdrawal of the given attempt with its bound receipt, as their owner writes them (294).
CREATE FUNCTION pg_temp.withdraw(p_attempt integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_submission uuid := (SELECT s.id FROM evidence.submission s
    JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE q.document_id = 'doc-a' AND q.attempt = p_attempt);
  v_payload text := 'izmisljeno-povlacenje-' || v_submission::text;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
    withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  VALUES (v_id, v_submission, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'),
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
-- The links of one pair as "version:block=criterion,...", and one save.
CREATE FUNCTION pg_temp.links(p_who text, p_from text, p_to text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format(
    'SELECT max(rubric_version) || '':'' || coalesce(string_agg(block_id || ''='' || criterion_id, '','' ORDER BY block_id COLLATE "C"), '''')
       FROM collaboration.list_change_criteria(%L, %s, %s)', p_document, p_from, p_to))
$$;
CREATE FUNCTION pg_temp.link(p_who text, p_from text, p_to text, p_block text, p_criterion text, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT collaboration.save_change_criterion(%L, %s, %s, %L, %L)',
    p_document, p_from, p_to, p_block, p_criterion))
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE oid = 'collaboration.work_change_criterion'::regclass
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('work_change_criterion') $$, 'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'work_change_criterion' $$,
  $$ VALUES ('work_change_criterion_owner', '{ductus_identity}', 'ALL') $$, 'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.work_change_criterion', p) $$,
  'no runtime role reads or writes the links directly');
CREATE TEMP TABLE fn AS SELECT unnest(ARRAY['collaboration.shows_teacher_version(text,bigint)',
  'collaboration.list_change_criteria(text,bigint,bigint)',
  'collaboration.save_change_criterion(text,bigint,bigint,text,text)',
  'collaboration.delete_change_criteria(text,uuid)']) AS name;
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN fn ON p.oid = fn.name::regprocedure
      WHERE NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig) $$,
  'the four functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || name FROM fn CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention',
        'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r WHERE has_function_privilege(r, name, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_change_criteria(text,bigint,bigint)'),
            ('ductus_app collaboration.save_change_criterion(text,bigint,bigint,text,text)'),
            ('ductus_retention collaboration.delete_change_criteria(text,uuid)') $$,
  'the web role reads and saves, the retention role alone deletes, and nobody calls the helper');
SELECT ok(NOT has_schema_privilege('ductus_identity', s, 'CREATE'), 'the identity role keeps no CREATE on ' || s)
  FROM unnest(ARRAY['collaboration', 'app']) AS s;
SELECT is(pg_get_function_arguments('collaboration.save_change_criterion(text,bigint,bigint,text,text)'::regprocedure),
  'p_document_id text, p_from bigint, p_to bigint, p_block_id text, p_criterion_id text',
  'a save takes no author, owner, institution or rubric version: they come from the session and the work');

-- 2. Saved revisions stay private until a submission is recorded; no link is there by itself.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.links('vesna','1','2'),'ZD403: forbidden','the teacher cannot read a pair of private revisions');
SELECT is(pg_temp.link('vesna','1','2','blok-1','sources'),'ZD403: forbidden','nor link a private pair');
SELECT is(pg_temp.submit(2), 'requested', 'fixture: Ana requests revision 2');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('f', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('9', 64), repeat('f', 64)), 'reserved', 'fixture: Ana commits revision 3');
SELECT is(pg_temp.links('vesna','1','2'),'ZD403: forbidden','the pair stays private while the request is pending');
SELECT is(pg_temp.record(1),'recorded','fixture: revision 2 is submitted before the link tests');
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;
SELECT is(pg_temp.links('vesna', '1', '2'), '0:', 'no block has a criterion until the teacher links one');

-- 3. Linking: one criterion per block and pair; the last one stays.
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', 'sources'), '0', 'Vesna links a block to a default criterion');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-2', 'method'), '0', 'and another one');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', 'structure'), '0', 'a new criterion takes the place of the old one');
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure,blok-2=method', 'she reads both blocks, each with one criterion');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-2', NULL), '0', 'she unlinks one');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-2', NULL), '0', 'and unlinking again changes nothing');
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure', 'the other link stays');
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, from_revision, to_revision, rubric_version
      FROM collaboration.work_change_criterion $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1::bigint, 2::bigint, 0),
  'the row takes its scope from the work and its author from the session');

-- 4. Only the author, while a teacher of the work.
SELECT is(pg_temp.links('marko', '1', '2'), '0:', 'a second teacher of the same work does not see her links');
SELECT is(pg_temp.link('marko', '1', '2', 'blok-1', 'topic'), '0', 'and links the same block for himself');
SELECT is(pg_temp.link('marko', '1', '2', 'blok-9', NULL), '0', 'and unlinks only his own');
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure', 'hers did not change');
SELECT is(pg_temp.links(a.name, '1', '2'), 'ZD403: forbidden', a.name || ' reads no link on Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.link(a.name, '1', '2', 'blok-1', c.criterion), 'ZD403: forbidden',
  a.name || ' cannot ' || CASE WHEN c.criterion IS NULL THEN 'remove' ELSE 'write' END || ' a link on Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name)
CROSS JOIN (VALUES ('topic'), (NULL)) AS c (criterion);
SELECT matches(pg_temp.links(t.name, '1', '2') , '^ZD401', 'session ' || t.name || ' reads nothing')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT matches(pg_temp.link(t.name, '1', '2', 'blok-1', 'topic'), '^ZD401', 'session ' || t.name || ' writes nothing')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.links('vesna', '1', '2', 'doc-nema'), 'ZD403: forbidden', 'a work that does not exist reads as a forbidden one');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', 'topic', 'doc-nema'), 'ZD403: forbidden', 'also for a save');

-- 5. Input. A stranger's malformed input reads as forbidden (above); a teacher's is invalid.
SELECT is(pg_temp.links('vesna', c.f, c.t), 'ZD422: invalid input', 'reading ' || c.why || ' is refused')
FROM (VALUES ('2', '2', 'a version against itself'), ('2', '1', 'a pair the wrong way round'), ('0', '1', 'from revision 0'),
             ('NULL', '2', 'without the first'), ('1', 'NULL', 'without the second'),
             ('1', '9007199254740992', 'past the largest revision')) AS c (f, t, why);
SELECT is(pg_temp.link('vesna', c.f, c.t, c.b, 'topic'), 'ZD422: invalid input', 'saving ' || c.why || ' is refused')
FROM (VALUES ('2', '2', 'blok-1', 'a version against itself'), ('2', '1', 'blok-1', 'a pair the wrong way round'),
             ('NULL', '2', 'blok-1', 'without a version'), ('1', '2', NULL, 'without a block'), ('1', '2', '', 'an empty block'),
             ('1', '2', 'blok 1', 'a block with a space'), ('1', '2', E'blok-1\n', 'a block with a line feed'),
             ('1', '2', repeat('b', 129), 'a block of 129 characters')) AS c (f, t, b, why);
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', c), 'ZD403: forbidden', 'criterion "' || c || '" is not in the rubric')
FROM unnest(ARRAY['nepoznat', '', 'Topic']) AS c;
SELECT is(pg_temp.links('vesna', '1', '3'), 'ZD403: forbidden', 'a revision that does not exist reads as a forbidden one');
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure', 'a refused save changes nothing');

-- 6. The limit of one pair.
INSERT INTO collaboration.work_change_criterion (institution_id, document_id, assignment_id, owner_id, author_id,
  from_revision, to_revision, rubric_version, block_id, criterion_id)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 2, 0, 'pun-' || n, 'topic'
  FROM generate_series(1, 999) AS n;
SELECT is(pg_temp.link('marko', '1', '2', 'blok-novi', 'topic'), 'ZD422: invalid input', 'the 1001st link of a pair is refused');
SELECT is(pg_temp.link('marko', '1', '2', 'pun-7', 'method'), '0', 'one that is there still changes');
SELECT is(pg_temp.link('marko', '1', '2', 'pun-7', NULL), '0', 'and can go');
SELECT is(pg_temp.link('marko', '1', '2', 'blok-novi', 'topic'), '0', 'which makes room for another');
SELECT is((SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()
      AND objid = (hashtextextended('collaboration.save_change_criterion:' || pg_temp.id('fak_a') || ':'
        || pg_temp.id('marko') || ':1:2:doc-a', 0) & 4294967295)::oid),
  1::bigint, 'a save holds the lock of its author and pair, so two at once cannot pass the limit');
DELETE FROM collaboration.work_change_criterion WHERE block_id LIKE 'pun-%' OR block_id = 'blok-novi';

-- 7. Nothing is written in the evidence schema or the access log.
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before), 'the evidence of the work is untouched');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before), 'and no row is left in the access log');

-- 8. The private next revision cannot receive a link, even when the previous submission is withdrawn.
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure', 'the pair up to the submission is still read');
SELECT is(pg_temp.links('vesna', '2', '3'), 'ZD403: forbidden', 'revision 3, past the submission, is private');
SELECT is(pg_temp.link('vesna', '2', '3', 'blok-1', 'method'), 'ZD403: forbidden', 'nor can a link be written on it');
SELECT pg_temp.withdraw(1);
SELECT is(pg_temp.links('vesna', '1', '2'), 'ZD403: forbidden', 'withdrawal closes the formerly submitted pair');
SELECT is(pg_temp.links('vesna', '2', '3'), 'ZD403: forbidden', 'withdrawal does not reveal the next pair');
SELECT is(pg_temp.submit(3), 'requested', 'fixture: Ana requests revision 3');
SELECT is(pg_temp.links('vesna', '2', '3'), 'ZD403: forbidden', 'a request alone does not reveal revision 3');
SELECT is(pg_temp.record(2), 'recorded', 'fixture: revision 3 is submitted');
SELECT is(pg_temp.link('vesna', '2', '3', 'blok-1', 'topic'), '0', 'Vesna links a block of the newly submitted pair');
SELECT is(pg_temp.links('vesna', '2', '3'), '0:blok-1=topic', 'and reads it there');
SELECT is(pg_temp.links('vesna', '1', '2'), '0:blok-1=structure', 'each pair keeps its own');
SELECT is(pg_temp.links('vesna', '1', '3'), '0:', 'and nothing is carried to another pair');

-- 9. A new rubric version: the old links are not read, and a criterion of the old one is not taken.
SELECT is(pg_temp.ask('vesna', format($$ SELECT version FROM app.publish_assignment_rubric(%L::uuid, 0, %L::jsonb) $$,
  pg_temp.id('z1'), jsonb_build_array(jsonb_build_object('id', 'argument', 'title', 'Izmišljeni kriterij', 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Niže', 'descriptor', ''), jsonb_build_object('label', 'Srednje', 'descriptor', ''),
    jsonb_build_object('label', 'Više', 'descriptor', ''))))::text)), '1', 'fixture: Vesna publishes rubric version 1');
SELECT is(pg_temp.links('vesna', '1', '2'), '1:', 'under a new rubric version no block is linked');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', 'structure'), 'ZD403: forbidden', 'a criterion of the old rubric is not taken');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', 'argument'), '1', 'one of the new rubric is');
SELECT is(pg_temp.links('vesna', '1', '2'), '1:blok-1=argument', 'and is read back');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', NULL), '1', 'unlinking touches the rubric in force');
SELECT is((SELECT count(*) FROM collaboration.work_change_criterion WHERE author_id = pg_temp.id('vesna')), 2::bigint,
  'the two links of the old rubric are still stored, until the work goes');

-- 10. A teacher who leaves the course loses the links at once.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.links('vesna', '1', '2'), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, reads none');
SELECT is(pg_temp.link('vesna', '1', '2', 'blok-1', NULL), 'ZD403: forbidden', 'nor changes one');

-- 11. The rows go with the work, only through the retention role, and the sweep takes them.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_change_criteria('doc-a', {fak_a}) $$), '^42501',
  'the web role cannot call the retention delete');
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.shows_teacher_version('doc-a', 1) $$), '^42501', 'nor the helper');
CREATE FUNCTION pg_temp.stored(p_document text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM collaboration.work_change_criterion WHERE document_id = p_document
$$;
INSERT INTO collaboration.work_change_criterion (institution_id, document_id, assignment_id, owner_id, author_id,
  from_revision, to_revision, rubric_version, block_id, criterion_id)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'), pg_temp.id('tomo'), pg_temp.id('petra'), 1, 2, 0, 'blok-1', 'topic'),
       (pg_temp.id('fak_a'), 'doc-otisao', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 1, 2, 0, 'blok-1', 'topic');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_change_criteria('doc-b', pg_temp.id('fak_b'));
SELECT collaboration.delete_change_criteria('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is(pg_temp.stored('doc-b'), 0::bigint, 'the retention delete removes the links of its work');
SELECT is(pg_temp.stored('doc-a'), 3::bigint, 'and none of a work of another institution');
SELECT is(collaboration.purge_orphan_work_data(), 1::bigint, 'the sweep counts the one link of a work that is gone');
SELECT is(pg_temp.stored('doc-otisao'), 0::bigint, 'and removes it');
SELECT is(pg_temp.stored('doc-a'), 3::bigint, 'the links of a work that is there stay');

SELECT * FROM finish();
ROLLBACK;
