-- SRV-DNEVNIK-WORKER-PRAVA: the two reads of the nightly chain check, the
-- packages that accepted a segment in a window and the signed chain of one
-- package. Both run for the worker's own evidence domain only, read and write
-- nothing, and give no person. The texts are stand-ins such as
-- repeat('a', 64); every person, document, package, key and signature below
-- is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql)
$$;
-- Package ids in the order given, '-' for no row, or 'CODE: message'.
CREATE FUNCTION pg_temp.changed(p_domain text, p_from text, p_to text, p_after text, p_limit integer)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$ SELECT coalesce((SELECT string_agg(evidence_package_id, ',')
                           FROM app.worker_packages_with_segments_between(%s, %s, %s, %s, %s)), '-') $q$,
    coalesce(quote_literal(p_domain) || '::uuid', 'NULL::uuid'),
    coalesce(quote_literal(p_from) || '::timestamptz', 'NULL::timestamptz'),
    coalesce(quote_literal(p_to) || '::timestamptz', 'NULL::timestamptz'),
    coalesce(quote_literal(p_after), 'NULL::text'), coalesce(p_limit::text, 'NULL::integer')))
$$;
-- 'position:first letter of the hash:s (signed receipt) or p (none signed)'
-- in order, then '/head letter/', 'own' when the institution is the
-- package's, and '/first letter of the starting text or -/'; '-' for no row,
-- or 'CODE: message'.
CREATE FUNCTION pg_temp.chain(p_domain text, p_package text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$ SELECT coalesce((SELECT string_agg(chain_position || ':' || left(segment_hash, 1) || ':'
                                           || CASE WHEN receipt_payload IS NULL THEN 'p' ELSE 's' END,
                                           ',' ORDER BY chain_position)
                                || '/' || min(left(head_segment_hash, 1)) || '/'
                                || CASE WHEN bool_and(institution_id::text = %3$L) THEN 'own' ELSE 'other' END
                                || '/' || coalesce(min(left(initial_document, 1)), '-')
                           FROM app.worker_package_signed_chain(%1$s, %2$s)), '-') $q$,
    coalesce(quote_literal(p_domain) || '::uuid', 'NULL::uuid'), coalesce(quote_literal(p_package), 'NULL::text'),
    -- The package's own institution, read here by the test (the worker cannot read the table).
    (SELECT p.institution_id::text FROM evidence.package p WHERE p.id = p_package)))
$$;

-- C1: the catalogue: read-only definers of the evidence role with an empty
-- search_path, executed by the worker alone.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('app.worker_packages_with_segments_between(uuid,timestamptz,timestamptz,text,integer)'::regprocedure,
                      'app.worker_package_signed_chain(uuid,text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_evidence'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)
             OR p.provolatile <> 's') $$,
  'both reads are STABLE SECURITY DEFINER functions of the evidence role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_identity', 'ductus_retention',
                                              'ductus_auth', 'public']) AS r
       CROSS JOIN unnest(ARRAY['app.worker_packages_with_segments_between(uuid,timestamptz,timestamptz,text,integer)',
                               'app.worker_package_signed_chain(uuid,text)']) AS f
      WHERE has_function_privilege(r, f::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_worker app.worker_packages_with_segments_between(uuid,timestamptz,timestamptz,text,integer)',
        'ductus_worker app.worker_package_signed_chain(uuid,text)'],
  'the worker runs both reads, nobody else, nor PUBLIC');
SELECT is(pg_get_function_result('app.worker_packages_with_segments_between(uuid,timestamptz,timestamptz,text,integer)'::regprocedure),
  'TABLE(evidence_package_id text)', 'the list carries the package id alone');
SELECT is(pg_get_function_result('app.worker_package_signed_chain(uuid,text)'::regprocedure),
  'TABLE(chain_position bigint, institution_id uuid, segment_hash text, head_segment_hash text, receipt_payload text, receipt_signature jsonb, initial_document text)',
  'the chain carries positions, hashes, receipts, the institution and the starting text: no person or document id');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- Fixture: Ana commits revisions 1 to 3 of doc-a (segments b, c, 9) in d1;
-- Tomo commits revision 1 of doc-b (segment b) in d2. Revision 0 of doc-a has
-- its stored text (repeat('a', 64)), doc-b has none.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('f', 64), repeat('9', 64)), 'reserved', 'fixture: Ana commits revision 3');
SELECT is(pg_temp.call('tomo', 'pkg-b', 'request-b1',
    pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1'),
    0, repeat('c', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'fixture: Tomo commits revision 1');
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
  VALUES ('doc-a', pg_temp.id('fak_a'), 0, repeat('a', 64));
RESET ROLE;
-- The instants of acceptance and two signed receipts are set here, past the
-- immutability triggers, so the windows below are fixed.
ALTER TABLE evidence.segment DISABLE TRIGGER evidence_segment_immutable;
UPDATE evidence.segment SET accepted_at = v.at::timestamptz
  FROM (VALUES ('segment-a-1', '2026-12-11T10:00:00Z'), ('segment-a-2', '2026-12-12T23:59:59.999Z'),
               ('segment-a-3', '2026-12-13T00:00:00Z'), ('segment-b-1', '2026-12-12T12:00:00Z')) AS v (id, at)
 WHERE evidence.segment.id = v.id;
ALTER TABLE evidence.segment ENABLE TRIGGER evidence_segment_immutable;
ALTER TABLE evidence.receipt DISABLE TRIGGER evidence_receipt_immutable;
UPDATE evidence.receipt SET status = 'signed', key_id = 'key-a',
       signature = jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
                                      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))
 WHERE client_request_id IN ('request-1', 'request-2', 'request-b1');
ALTER TABLE evidence.receipt ENABLE TRIGGER evidence_receipt_immutable;

-- C2: the packages that accepted a segment in [from, to), of the worker's own
-- domain only, in byte order after the cursor.
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10),
  'pkg-a', 'segment a-2, accepted in the last millisecond of 12 Dec, puts pkg-a in that day');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-13T00:00:00Z', '2026-12-14T00:00:00Z', NULL, 10),
  'pkg-a', 'segment a-3, accepted at midnight, belongs to the day it starts');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-12T23:59:59.999Z', NULL, 10),
  '-', 'the end of the window is not in it');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z', NULL, 10),
  '-', 'a day without a segment gives no package');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d2', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10),
  'pkg-b', 'the domain of Tomo sees only its own package');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d2', '2026-12-13T00:00:00Z', '2026-12-14T00:00:00Z', NULL, 10),
  '-', 'pkg-a of d1 never shows under d2');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000ff', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10),
  '-', 'an unknown domain gives no row');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', 'pkg-a', 10),
  '-', 'the cursor excludes the package it names');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', 'pkg-', 10),
  'pkg-a', 'a cursor before the package keeps it');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', 'pkg_', 10),
  '-', 'the cursor compares bytes: pkg_ comes after pkg-a, whatever the collation of the database');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 1),
  'pkg-a', 'a page of one');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-11T12:00:00Z', '2026-12-12T12:00:00Z', NULL, 10),
  '-', 'a window of exactly one day is taken');
SELECT is(pg_temp.changed('00000000-0000-4000-8000-0000000000d1', '2026-12-11T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10),
  'pkg-a', 'a window of exactly two days is taken (the day checked and the one before it), one row per package');

SELECT is(pg_temp.changed(d.domain, d.f, d.t, d.after, d.lim), '22023: invalid worker request',
  'list refused: ' || d.label)
FROM (VALUES
  (NULL, '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10, 'a NULL domain'),
  ('00000000-0000-4000-8000-0000000000d1', NULL, '2026-12-13T00:00:00Z', NULL, 10, 'a NULL start'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', NULL, NULL, 10, 'a NULL end'),
  ('00000000-0000-4000-8000-0000000000d1', '-infinity', '2026-12-13T00:00:00Z', NULL, 10, 'an infinite start'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', 'infinity', NULL, 10, 'an infinite end'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 10, 'an empty window'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-13T00:00:00Z', '2026-12-12T00:00:00Z', NULL, 10, 'a window that ends before it starts'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-11T00:00:00Z', '2026-12-13T00:00:00.001Z', NULL, 10, 'a window over two days'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, NULL, 'a NULL limit'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 0, 'a limit of 0'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', NULL, 501, 'a limit over 500'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', 'Pkg-a', 10, 'an upper-case cursor'),
  ('00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z', 'pkg/../a', 10, 'a cursor with a path'))
  AS d (domain, f, t, after, lim, label);

-- C3: the signed chain of one package, in order, with the first signed
-- receipt of each segment; nothing of another domain, and the same answer for
-- a package that does not exist.
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d1', 'pkg-a'), '1:b:s,2:c:s,3:9:p/9/own/a',
  'pkg-a gives its three segments in order, two signed and one waiting, its head, its institution and its starting text');
SELECT is(pg_temp.worker($q$ SELECT string_agg(md5(receipt_payload) || md5(receipt_signature::text), ',' ORDER BY chain_position)
                               FROM app.worker_package_signed_chain('00000000-0000-4000-8000-0000000000d1', 'pkg-a')
                              WHERE receipt_payload IS NOT NULL $q$),
  (SELECT string_agg(md5(r.receipt_payload) || md5(r.signature::text), ',' ORDER BY s.sequence_from)
     FROM evidence.receipt r JOIN evidence.segment s
       ON s.id = r.segment_id AND s.evidence_package_id = r.evidence_package_id AND s.institution_id = r.institution_id
    WHERE r.evidence_package_id = 'pkg-a' AND r.status = 'signed'),
  'the receipt text and signature come back exactly as stored');
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d2', 'pkg-b'), '1:b:s/b/own/-',
  'a package whose revision 0 has no stored text gives NULL for it');
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d2', 'pkg-a'), '-', 'pkg-a of d1 asked under d2 gives no row');
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d1', 'pkg-b'), '-', 'pkg-b of d2 asked under d1 gives no row');
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d1', 'pkg-nema'), '-', 'an unknown package gives no row');
SELECT is(pg_temp.chain(d.domain, d.package), '22023: invalid worker request', 'chain refused: ' || d.label)
FROM (VALUES
  (NULL, 'pkg-a', 'a NULL domain'),
  ('00000000-0000-4000-8000-0000000000d1', NULL, 'a NULL package'),
  ('00000000-0000-4000-8000-0000000000d1', '', 'an empty package id'),
  ('00000000-0000-4000-8000-0000000000d1', 'Pkg-a', 'an upper-case package id'),
  ('00000000-0000-4000-8000-0000000000d1', 'pkg/../b', 'a package id with a path'))
  AS d (domain, package, label);

-- A starting text that no longer hashes to its key is never returned.
ALTER TABLE evidence.document_checkpoint DISABLE TRIGGER evidence_checkpoint_immutable;
UPDATE evidence.document_checkpoint SET body = repeat('z', 64) WHERE document_id = 'doc-a' AND revision = 0;
ALTER TABLE evidence.document_checkpoint ENABLE TRIGGER evidence_checkpoint_immutable;
SELECT is(pg_temp.chain('00000000-0000-4000-8000-0000000000d1', 'pkg-a'), '1:b:s,2:c:s,3:9:p/9/own/-',
  'a damaged starting text is passed over: the chain comes without it');

-- C4: nobody else reads them, and neither reads or writes anything.
SELECT is(pg_temp.ask('ana', format(
    'SELECT count(*) FROM app.worker_packages_with_segments_between(%L::uuid, %L::timestamptz, %L::timestamptz, NULL, 10)',
    '00000000-0000-4000-8000-0000000000d1', '2026-12-12T00:00:00Z', '2026-12-13T00:00:00Z')),
  '42501: permission denied for function worker_packages_with_segments_between',
  'the web role cannot list the changed packages, not even its own');
SELECT is(pg_temp.ask('ana', format('SELECT count(*) FROM app.worker_package_signed_chain(%L::uuid, %L)',
    '00000000-0000-4000-8000-0000000000d1', 'pkg-a')),
  '42501: permission denied for function worker_package_signed_chain', 'the web role cannot read a signed chain, not even its own');
SELECT is(pg_temp.ask('anon', format('SELECT count(*) FROM app.worker_package_signed_chain(%L::uuid, %L)',
    '00000000-0000-4000-8000-0000000000d1', 'pkg-a')),
  '42501: permission denied for function worker_package_signed_chain', 'a request without a session cannot read it either');
SELECT matches(pg_temp.worker('SELECT count(*) FROM evidence.receipt'), '^42501: ',
  'the worker has no way into the receipt table itself');
SELECT matches(pg_temp.worker('SELECT count(*) FROM evidence.segment'), '^42501: ',
  'nor into the segment table');

SELECT * FROM finish();
ROLLBACK;
