-- 3-R19: the server records that a revision put back one paragraph of an
-- earlier one (20270102060000). Acceptance: (1) only the owning student
-- records, and only when the signed exact revision holds the paragraph with
-- the content it has in the earlier revision and the revision just before does
-- not hold it at all; (2) the record is append-only and is never relabelled;
-- (3) the owner and the teacher read the marks with the replay, anyone else
-- none, the teacher's read is logged and the submission cuts it. Every person,
-- document, text, key and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- The id of a letter, and a paragraph, heading or quote with that id.
CREATE FUNCTION pg_temp.block(p_letter text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '00000000-0000-4000-8000-0000000000' || lpad(to_hex(ascii(p_letter)), 2, '0')
$$;
CREATE FUNCTION pg_temp.node(p_type text, p_letter text, p_text text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('type', p_type, 'id', pg_temp.block(p_letter), 'children',
    jsonb_build_array(jsonb_build_object('type', 'text', 'text', coalesce(p_text, 'Izmišljeni odlomak ' || p_letter))))
$$;
-- The stored text of each revision: p is a paragraph, h a heading, q a quote.
CREATE TEMP TABLE body (revision bigint PRIMARY KEY, body text NOT NULL, segment text NOT NULL);
INSERT INTO body
SELECT b.revision,
       coalesce(b.raw, jsonb_build_object('type', 'doc', 'version', 5, 'nodes', b.nodes)::text), b.segment
  FROM (VALUES
    (0, NULL::jsonb, repeat('a', 64), ''),
    (1, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b'),
                          pg_temp.node('paragraph', 'd'), pg_temp.node('quote', 'q')), NULL, 'b'),
    (2, jsonb_build_array(pg_temp.node('paragraph', 'a')), NULL, 'c'),
    (3, jsonb_build_array(pg_temp.node('paragraph', 'd'), pg_temp.node('paragraph', 'a'),
                          pg_temp.node('paragraph', 'b'), pg_temp.node('quote', 'q')), NULL, '7'),
    (4, jsonb_build_array(pg_temp.node('paragraph', 'a')), NULL, '8'),
    (5, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b')), NULL, '9'),
    (6, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('heading', 'b')), NULL, 'e'),
    (7, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b')), NULL, 'f'),
    (8, jsonb_build_array(pg_temp.node('paragraph', 'a')), NULL, '6'),
    (9, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b', 'Dotjerano prije spremanja')), NULL, '5'),
    (10, NULL, repeat('d', 64), '4'),
    (11, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b')), NULL, '3'),
    (12, jsonb_build_array(pg_temp.node('paragraph', 'a')), NULL, '2'),
    (13, jsonb_build_array(pg_temp.node('paragraph', 'a'), pg_temp.node('paragraph', 'b'),
                           pg_temp.node('paragraph', 'b')), NULL, '1')
  ) AS b (revision, nodes, raw, segment);
CREATE FUNCTION pg_temp.commit(p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(b.segment, 64),
                       p_predecessor => CASE WHEN p_revision > 1 THEN repeat(a.segment, 64) END),
    p_revision - 1, a.body, b.body, repeat(b.segment, 64))
    FROM body b JOIN body a ON a.revision = b.revision - 1
   WHERE b.revision = p_revision
$$;
-- The signature goes through its RPC with the synthetic envelope of the
-- database fixtures (not a crypto proof).
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES
  ('paragraph-key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
   'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
   date_trunc('minute', now()) - interval '1 day');
RESET ROLE;
CREATE FUNCTION pg_temp.sign(p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.attach_receipt_signature(%L::uuid, %L, %L::jsonb)',
    r.id, pg_temp.sha(r.receipt_payload),
    jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'paragraph-key-a', 'keyVersion', '1',
                      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))::text))
    FROM evidence.receipt r
   WHERE r.evidence_package_id = 'pkg-a' AND r.client_request_id = 'request-' || p_revision
$$;
CREATE FUNCTION pg_temp.restore(p_actor text, p_from bigint, p_revision bigint, p_letter text,
                                p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_paragraph_restore(%L, %L::bigint, %L::bigint, %L::uuid) $q$,
    p_document, p_from, p_revision, pg_temp.block(p_letter)))
$$;
CREATE FUNCTION pg_temp.records() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(revision || chr(('x' || right(block_id::text, 2))::bit(8)::int) || '<' || restored_from_revision,
                             ',' ORDER BY revision, block_id), '')
    FROM evidence.paragraph_restore
$$;
-- What a reader gets: "first letter of the segment hash:revision paragraph<restored from", in order, or "-".
CREATE FUNCTION pg_temp.marks(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || revision
      || right(block_id::text, 2) || '<' || restored_from_revision, ',' ORDER BY ordinality), '-')
      FROM app.read_replay_paragraph_restores(%L) WITH ORDINALITY $q$, p_document))
$$;

-- 0. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole,
  'the record of a restored paragraph has forced RLS and belongs to the evidence role')
  FROM pg_class c WHERE c.oid = 'evidence.paragraph_restore'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, 'evidence.paragraph_restore', p) $$,
  'no runtime role reads or writes the record directly');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = f.fn::regprocedure), f.shape, f.fn || ': owner, rights and settings')
FROM (VALUES
  ('app.record_paragraph_restore(text,bigint,bigint,uuid)', 'ductus_identity|t|v|t'),
  ('app.read_replay_paragraph_restores(text)', 'ductus_identity|t|v|t'),
  ('app.paragraph_restore_record(text,bigint,bigint,uuid)', 'ductus_evidence|t|v|t'),
  ('app.replay_paragraph_restore_marks(text,text[])', 'ductus_evidence|t|s|t'),
  ('app.paragraph_content(jsonb,uuid)', 'ductus_evidence|f|i|t')) AS f (fn, shape);
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.record_paragraph_restore(text,bigint,bigint,uuid)',
                              'app.read_replay_paragraph_restores(text)',
                              'app.paragraph_restore_record(text,bigint,bigint,uuid)',
                              'app.replay_paragraph_restore_marks(text,text[])',
                              'app.paragraph_content(jsonb,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.record_paragraph_restore(text,bigint,bigint,uuid)'),
            ('ductus_identity app.record_paragraph_restore(text,bigint,bigint,uuid)'),
            ('ductus_app app.read_replay_paragraph_restores(text)'),
            ('ductus_identity app.read_replay_paragraph_restores(text)'),
            ('ductus_identity app.paragraph_restore_record(text,bigint,bigint,uuid)'),
            ('ductus_evidence app.paragraph_restore_record(text,bigint,bigint,uuid)'),
            ('ductus_identity app.replay_paragraph_restore_marks(text,text[])'),
            ('ductus_evidence app.replay_paragraph_restore_marks(text,text[])'),
            ('ductus_evidence app.paragraph_content(jsonb,uuid)') $$,
  'the web role executes the two entries, never a helper');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty('SELECT * FROM evidence.owner_separation_problems()', 'the guards of the new table are on the list and in place');

-- 1. Revision 3 puts back b and d of revision 1, which revision 2 does not hold.
SAVEPOINT empty_record;
SELECT is(pg_temp.marks(a.name), '-', a.name || ' reads no mark of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
ROLLBACK TO SAVEPOINT empty_record;
SELECT is(pg_temp.commit(n), 'reserved', 'fixture: revision ' || n) FROM generate_series(1, 3) AS n ORDER BY n;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
SELECT is(pg_temp.restore('ana', 1, 3, 'b'), 'no_matching_revision', 'a receipt not yet signed records nothing');
SELECT is(pg_temp.sign(3), 'signed', 'fixture: the receipt of revision 3 is signed');
SELECT is(pg_temp.restore(a.name, 1, 3, 'b'), 'not_found', a.name || ' gets not_found and records nothing')
FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.records(), '', 'nothing is recorded yet');
SELECT is(pg_temp.restore('ana', 1, 3, 'b'), 'recorded@3', 'Ana records that revision 3 put back paragraph b of revision 1');
SELECT is(pg_temp.restore('ana', 1, 3, 'b'), 'already_recorded@3', 'the same again changes nothing');
SELECT is(pg_temp.restore('ana', 1, 3, 'd'), 'recorded@3', 'a second paragraph of the same save has its own record');
SELECT is(pg_temp.restore('ana', 1, 3, 'a'), 'no_matching_revision', 'a paragraph that never left was not restored');
SELECT is(pg_temp.restore('ana', 1, 3, 'q'), 'no_matching_revision', 'a quote is not a paragraph');
SELECT is(pg_temp.restore('ana', 1, 3, 'x'), 'no_matching_revision', 'a paragraph of no revision is not recorded');
SELECT is(pg_temp.restore('ana', 2, 3, 'b'), 'no_matching_revision', 'revision 2 does not hold the paragraph');
SELECT is(pg_temp.records(), '3b<1,3d<1', 'two records');

-- 2. The later revisions.
SELECT is(pg_temp.commit(n), 'reserved', 'fixture: revision ' || n) FROM generate_series(4, 13) AS n ORDER BY n;
SELECT is(pg_temp.sign(n), 'signed', 'fixture: the receipt of revision ' || n || ' is signed')
FROM unnest(ARRAY[5, 7, 9, 11, 13]) AS n;
SELECT is(pg_temp.restore('ana', 3, 5, 'b'), 'recorded@5', 'revision 5 put it back from revision 3');
SELECT is(pg_temp.restore('ana', 1, 5, 'b'), 'no_matching_revision', 'a record is never relabelled with another source');
SELECT is(pg_temp.restore('ana', 1, 7, 'b'), 'no_matching_revision', 'the revision before holds it as a heading: a change of kind is no restore');
SELECT is(pg_temp.restore('ana', 1, 9, 'b'), 'no_matching_revision', 'a paragraph changed before the save is not recorded');
SELECT is(pg_temp.restore('ana', 1, 11, 'b'), 'no_matching_revision', 'a stored text that is not a document proves nothing');
SELECT is(pg_temp.restore('ana', 1, 13, 'b'), 'no_matching_revision', 'a paragraph that stands twice is not one paragraph');
SELECT is(pg_temp.restore('ana', 1, 99, 'b'), 'no_matching_revision', 'a missing revision records nothing');
SELECT is(pg_temp.restore('ana', 1, 3, 'b', 'doc-b'), 'not_found', 'Ana gets not_found for Tomo''s work');
SELECT is(pg_temp.restore('tomo', 1, 3, 'b', 'doc-b'), 'no_matching_revision', 'Tomo is answered for his own work alone');
SELECT is(pg_temp.restore('ana', 1, 3, 'b', d.id), 'not_found', 'Ana gets not_found for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'),
             (NULL, 'no id')) AS d (id, label);
SELECT is(pg_temp.restore(a.name, 0, 0, 'b'), 'ZD401: not authenticated', a.name || ' is not signed in, whatever is asked')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS a (name);
SELECT is(pg_temp.restore('ana', n.source, n.target, 'b'), 'ZD422: invalid input',
  format('Ana is refused %s to %s', coalesce(n.source::text, 'NULL'), coalesce(n.target::text, 'NULL')))
FROM (VALUES (0::bigint, 3::bigint), (-1, 3), (NULL, 3), (1, NULL), (1, 1), (3, 2), (1, 9007199254740992)) AS n (source, target);
SELECT is(pg_temp.restore('ana', 1, 3, NULL), 'ZD422: invalid input', 'no paragraph is refused');
SELECT is(pg_temp.records(), '3b<1,3d<1,5b<3', 'no refused call wrote a record');

-- 3. The record is append-only, even for its owner.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', w.q), w.answer, w.label)
FROM (VALUES
  ($$ UPDATE evidence.paragraph_restore SET restored_from_revision = 2 WHERE revision = 3 $$, '^ZD403:', 'a record cannot be changed'),
  ($$ DELETE FROM evidence.paragraph_restore $$, '^ZD403:', 'a record cannot be deleted'),
  ($$ TRUNCATE evidence.paragraph_restore $$, '^ZD403:', 'the records cannot be truncated')) AS w (q, answer, label);
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', format($$ INSERT INTO evidence.paragraph_restore
  (document_id, institution_id, revision, block_id, restored_from_revision, principal_id)
  VALUES ('doc-a', %L, 2, %L, 2, %L) $$, pg_temp.id('fak_a'), pg_temp.block('b'), pg_temp.id('ana'))),
  '^23514:', 'a revision restores nothing of itself');
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.paragraph_restore $$),
  '^42501:', 'the web role cannot read the table directly');
SET CONSTRAINTS ALL DEFERRED;

-- 4. The read: the owner and the teacher, nobody else.
SELECT is(pg_temp.marks('ana'), '7:362<1,7:364<1,9:562<3',
  'the owner reads each restored paragraph with its segment, revision and source, nothing else');
SAVEPOINT private_marks;
SELECT is(pg_temp.marks('vesna'), '-', 'the teacher sees no restore marks before the submission is recorded');
SELECT is(
  (SELECT array_agg(format('%s|%s|%s', l.document_id, r.name, l.reader_role) ORDER BY l.document_id, r.name)
     FROM audit.access_log l JOIN ref r ON r.val = l.reader_id::text WHERE l.surface = 'replay'),
  ARRAY['doc-a|vesna|teacher'], 'the empty authorized visit is logged');
ROLLBACK TO SAVEPOINT private_marks;
SELECT is(pg_temp.marks(a.name), '-', a.name || ' reads no mark of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.marks('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no mark');
SELECT is(pg_temp.marks(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.marks('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters')) AS d (id, label);
SELECT is(
  (SELECT array_agg(format('%s|%s|%s', l.document_id, r.name, l.reader_role) ORDER BY l.document_id, r.name)
     FROM audit.access_log l JOIN ref r ON r.val = l.reader_id::text WHERE l.surface = 'replay'),
  NULL::text[],
  'the owner and the refused reads do not log a replay');
SELECT is(pg_temp.ask_as('ductus_identity', h.actor, format($$ SELECT count(*)::text
    FROM app.replay_paragraph_restore_marks(%L, ARRAY[repeat(%L, 64)]) $$, h.doc, h.hash)), h.n, h.label)
FROM (VALUES
  ('ana', 'doc-a', '7', '2', 'the helper answers the marks of the segment it is given'),
  ('ana', 'doc-a', 'c', '0', 'a segment whose revision restored nothing has no row'),
  ('ana', 'doc-b', '7', '0', 'a hash of another document''s record is no row of this one'),
  ('tomo', 'doc-a', '7', '0', 'the helper stays in the session''s institution')) AS h (actor, doc, hash, n, label);

-- 5. A record that does not end at its head answers no mark.
SAVEPOINT head;
SET LOCAL session_replication_role = replica;
UPDATE evidence.package SET head_segment_hash = repeat('0', 64) WHERE id = 'pkg-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.marks('ana'), '-', 'a head that is not the last segment answers no mark');
ROLLBACK TO SAVEPOINT head;

-- 6. The submission of revision 3 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'),
    (SELECT pg_temp.sha(body) FROM body WHERE revision = 3))), 'recorded',
  'fixture: the submission of revision 3 is recorded');
SELECT is(pg_temp.marks(a.name), '7:362<1,7:364<1', a.name || ' reads only the marks up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(
  (SELECT array_agg(format('%s|%s|%s', l.document_id, r.name, l.reader_role) ORDER BY l.document_id, r.name)
     FROM audit.access_log l JOIN ref r ON r.val = l.reader_id::text WHERE l.surface = 'replay'),
  ARRAY['doc-a|vesna|teacher'],
  'the teacher''s read of the submission is logged as replay');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Dopuni uvod.', NULL) $$),
  'returned', 'fixture: the submission of revision 3 is returned');
INSERT INTO body SELECT 14, body, 'a' FROM body WHERE revision = 5;
SELECT is(pg_temp.commit(14), 'reserved', 'fixture: revision 14 saves a valid snapshot');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 14) $$), 'requested',
  'fixture: the submission of revision 14 is requested');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 14),
    (SELECT pg_temp.sha(body) FROM body WHERE revision = 14))), 'recorded',
  'fixture: the submission of revision 14 is recorded');
SELECT is(pg_temp.marks('vesna'), '7:362<1,7:364<1,9:562<3',
  'the teacher sees the later restore mark once revision 14 is submitted');

SELECT * FROM finish();
ROLLBACK;
