-- Checked parts of the evidence chain (table evidence.chain_part_check) and the
-- three worker functions around it. The table is a reminder of what was read,
-- not evidence: a part counts only while it still matches the chain, its keys
-- are valid and the version of the check is the same. Names are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT k.id, k.version, '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
       'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat(k.byte, 32), 'hex'), 'base64'), '='), '+/', '-_'),
       date_trunc('minute', now()) - interval '1 day'
  FROM (VALUES ('key-a', '1', '11'), ('key-a2', '2', '12')) AS k (id, version, byte);
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'key-b', '1', d.id, d.institution_id, 'receipt', 'Ed25519',
       'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('13', 32), 'hex'), 'base64'), '='), '+/', '-_'),
       date_trunc('minute', now()) - interval '1 day'
  FROM evidence.domain d WHERE d.id = '00000000-0000-4000-8000-0000000000d2';

CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql)
$$;

CREATE FUNCTION pg_temp.next_parts(
  p_segments integer DEFAULT 10, p_bytes bigint DEFAULT 1000, p_version integer DEFAULT 1,
  p_domain text DEFAULT 'd1', p_after text DEFAULT ''
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$SELECT string_agg(concat_ws('|', evidence_package_id, 'tail', tail_position, coalesce(tail_sequence::text, '-'),
         CASE WHEN tail_since IS NULL THEN 'done' ELSE 'due' END, 'again', coalesce(again_position::text, '-'),
         coalesce(again_sequence::text, '-'), coalesce(again_segments::text, '-')), ',')
       FROM app.worker_packages_next_chain_part(%L, %s, %s, %s, %L, 500)$q$,
    '00000000-0000-4000-8000-0000000000' || p_domain, p_version, p_segments, p_bytes, p_after))
$$;

CREATE FUNCTION pg_temp.part(
  p_from bigint DEFAULT 0, p_sequence bigint DEFAULT NULL, p_segments integer DEFAULT 10,
  p_bytes bigint DEFAULT 1000, p_domain text DEFAULT 'd1', p_package text DEFAULT 'pkg-a'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    $q$SELECT coalesce(string_agg(concat_ws('|', chain_position, sequence_from, left(segment_hash, 1), payload_bytes,
         CASE WHEN is_last THEN 'last' ELSE 'more' END, CASE WHEN receipt_payload IS NULL THEN 'unsigned' ELSE 'signed' END,
         CASE WHEN initial_document IS NULL THEN '-' ELSE left(initial_document, 1) END,
         CASE WHEN start_document IS NULL THEN '-' ELSE left(start_document, 1) END), ','), 'none')
       FROM app.worker_package_chain_part(%L, %L, %s, %L, %s, %s)$q$,
    '00000000-0000-4000-8000-0000000000' || p_domain, p_package, p_from, p_sequence, p_segments, p_bytes))
$$;

CREATE FUNCTION pg_temp.record(
  p_from bigint, p_sequence bigint, p_to bigint, p_last bigint, p_hash text,
  p_outcome text DEFAULT 'verified', p_key text DEFAULT 'key-a', p_version integer DEFAULT 1,
  p_domain text DEFAULT 'd1', p_package text DEFAULT 'pkg-a'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format(
    'SELECT app.worker_record_chain_part(%L, %L, %s, %L, %s, %L, %s, %s, %L, %L, %L, %L::text[])',
    '00000000-0000-4000-8000-0000000000' || p_domain, p_package, p_version, p_outcome,
    p_from, p_sequence, p_to, p_last, repeat(p_hash, 64),
    CASE WHEN p_outcome = 'verified' THEN repeat('7', 64) END,
    CASE WHEN p_outcome = 'verified' THEN repeat('8', 64) END,
    CASE WHEN p_outcome = 'verified' THEN ARRAY[p_key] ELSE '{}'::text[] END))
$$;

-- The newest record of a part, stored again with something in it changed.
CREATE FUNCTION pg_temp.store_changed(p_from bigint, p_change jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO evidence.chain_part_check
  SELECT (jsonb_populate_record(c, p_change || jsonb_build_object('checked_at', clock_timestamp()))).*
    FROM evidence.chain_part_check c WHERE c.from_position = p_from ORDER BY c.checked_at DESC LIMIT 1
$$;

-- C1: who may reach the table and the functions.
SELECT ok((SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
             FROM pg_class c WHERE c.oid = 'evidence.chain_part_check'::regclass),
  'the table has forced row security and belongs to ductus_evidence');
SELECT bag_eq(
  $$SELECT policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',')
      FROM pg_policies WHERE schemaname = 'evidence' AND tablename = 'chain_part_check'$$,
  $$VALUES ('evidence_chain_part_check_owner ALL to ductus_evidence')$$, 'the only policy is the owner''s');
SELECT is_empty(
  $$SELECT r.name, p.name FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_identity','ductus_retention',
      'ductus_auth','public']) AS r (name),
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p (name)
     WHERE has_table_privilege(r.name, 'evidence.chain_part_check', p.name)$$,
  'no other role has any right on the table');
CREATE TEMP TABLE fn (sig text) ON COMMIT DROP;
INSERT INTO fn VALUES
  ('app.worker_packages_next_chain_part(uuid,integer,integer,bigint,text,integer)'),
  ('app.worker_package_chain_part(uuid,text,bigint,bigint,integer,bigint)'),
  ('app.worker_record_chain_part(uuid,text,integer,text,bigint,bigint,bigint,bigint,text,text,text,text[])');
SELECT ok(p.prosecdef AND p.proowner = 'ductus_evidence'::regrole AND 'search_path=""' = ANY (p.proconfig),
          fn.sig || ' runs as ductus_evidence with an empty search_path')
  FROM fn JOIN pg_proc p ON p.oid = fn.sig::regprocedure;
SELECT is((SELECT string_agg(r.name, ',' ORDER BY r.name)
             FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_identity','ductus_retention','ductus_auth',
               'public']) AS r (name) WHERE has_function_privilege(r.name, fn.sig, 'EXECUTE')),
          'ductus_worker', fn.sig || ': only the worker may run it') FROM fn;
SELECT ok(NOT has_schema_privilege(r.name, s.name, 'CREATE'), r.name || ' has no CREATE on ' || s.name)
  FROM (VALUES ('ductus_evidence'), ('ductus_identity')) AS r (name), (VALUES ('app'), ('evidence')) AS s (name);
SELECT ok(pg_temp.ask('ana', 'SELECT count(*) FROM evidence.chain_part_check') LIKE '42501%',
  'the web role cannot read the table');

-- The fixture has the hash of the empty work, not its text.
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 0, repeat('a',64), pg_temp.h('a'));

-- An empty domain, then three segments of one work.
SELECT ok(pg_temp.next_parts() IS NULL, 'a work without a chain is not listed');
SELECT is(pg_temp.part(), 'none', 'a work without a chain has no part');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
  repeat('a',64), repeat('d',64), repeat('b',64)), 'reserved', 'segment 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
  pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
    p_hash => repeat('c',64), p_predecessor => repeat('b',64)),
  1, repeat('d',64), repeat('e',64), repeat('c',64)), 'reserved', 'segment 2');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
  pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
    p_hash => repeat('9',64), p_predecessor => repeat('c',64)),
  2, repeat('e',64), repeat('f',64), repeat('9',64)), 'reserved', 'segment 3');
SELECT is(pg_temp.call('tomo', 'pkg-b', 'request-b1',
  pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1'),
  0, repeat('c',64), repeat('d',64), repeat('b',64)), 'reserved', 'segment of another domain');

-- The part read.
SELECT is(pg_temp.part(), '1|1|b|123|more|unsigned|a|-,2|2|c|123|more|unsigned|-|-,3|3|9|123|last|unsigned|-|-',
  'the first part starts at the first segment; only its first row carries the empty work');
SELECT is(pg_temp.part(p_segments => 3), pg_temp.part(), 'exactly at the segment limit the part is whole');
SELECT is(pg_temp.part(p_segments => 2), '1|1|b|123|more|unsigned|a|-,2|2|c|123|more|unsigned|-|-',
  'one over the segment limit is left for the next part');
SELECT is(pg_temp.part(p_bytes => 246), pg_temp.part(p_segments => 2), 'exactly at the byte limit');
SELECT is(pg_temp.part(p_bytes => 245), '1|1|b|123|more|unsigned|a|-', 'one byte under it');
SELECT is(pg_temp.part(p_bytes => 1), '1|1|b|123|more|unsigned|a|-', 'a larger segment is a part of its own');
SELECT is(pg_temp.part(1, 1, 1), '1|1|b|123|more|unsigned|a|-,2|2|c|123|more|unsigned|-|-',
  'a later part begins with the segment before it, which the limits do not count');
SELECT is(pg_temp.part(3, 3), '3|3|9|123|last|unsigned|a|-', 'after the last segment only that segment is left');
SELECT is(pg_temp.part(1, 7), 'none', 'no segment with that sequence');
SELECT is(pg_temp.part(p_domain => 'd2'), 'none', 'a work of another domain is not read');
SELECT is(pg_temp.part(p_package => 'pkg-x'), 'none', 'an unknown work is not read');
SELECT is(pg_temp.worker(format(
  'SELECT app.worker_record_reconstruction_checkpoint(%L, %L, 1, %L, %L)',
  '00000000-0000-4000-8000-0000000000d1', 'pkg-a', repeat('b',64), repeat('d',64))), 'recorded', 'the text of revision 1');
SELECT is(pg_temp.part(1, 1, 1), '1|1|b|123|more|unsigned|a|d,2|2|c|123|more|unsigned|-|-',
  'the saved text of exactly that revision comes with the first row');
SELECT is(pg_temp.part(2, 2, 1), '2|2|c|123|more|unsigned|a|-,3|3|9|123|last|unsigned|-|-',
  'an older saved text is not passed off as the start of a later part');
SET LOCAL ROLE ductus_evidence;
UPDATE evidence.receipt SET status = 'signed', signature = '{"algorithm":"Ed25519"}', key_id = 'key-a'
 WHERE client_request_id = 'request-1';
RESET ROLE;
SELECT is(pg_temp.part(p_segments => 1), '1|1|b|123|more|signed|a|-', 'a signed receipt comes with its segment');

-- The list before anything is checked, and what may be recorded.
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|0|-|due|again|-|-|-', 'a new work waits from its start');
SELECT is(pg_temp.next_parts(p_domain => 'd2'), 'pkg-b|tail|0|-|due|again|-|-|-', 'each domain lists its own works');
SELECT ok(pg_temp.next_parts(p_after => 'pkg-a') IS NULL, 'the page starts after the given work');
SELECT is(pg_temp.record(0, NULL, 1, 1, 'b', p_domain => 'd2'), 'not_found', 'a work of another domain');
SELECT is(pg_temp.record(0, NULL, 1, 1, 'b', p_package => 'pkg-x'), 'not_found', 'an unknown work');
SELECT is(pg_temp.record(1, 1, 2, 2, 'c'), 'not_found', 'a later part needs a checked part before it');
SELECT is(pg_temp.record(0, NULL, 2, 1, 'b'), 'not_found', 'the number of segments must match');
SELECT is(pg_temp.record(0, NULL, 1, 1, 'c'), 'not_found', 'the hash of the last segment must match');
SELECT is(pg_temp.record(0, NULL, 4, 4, '9'), 'not_found', 'the last segment must exist');
SELECT is(pg_temp.record(0, NULL, 1, 1, 'b', 'broken'), 'exists', 'a failed part that was never checked needs no row');
SELECT is((SELECT count(*) FROM evidence.chain_part_check), 0::bigint, 'none of these left a row');

-- Checked parts, one after another.
SELECT is(pg_temp.record(0, NULL, 1, 1, 'b'), 'recorded', 'the first part');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'the rest waits, the checked part can be read again');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', p_key => 'key-a2'), 'recorded', 'the second part');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|3|3|done|again|0|-|3', 'the whole chain is checked; short parts join when read again');
SELECT is(pg_temp.next_parts(p_segments => 3), 'pkg-a|tail|3|3|done|again|0|-|3', 'exactly at the segment limit');
SELECT is(pg_temp.next_parts(p_segments => 2), 'pkg-a|tail|3|3|done|again|0|-|1', 'one over is not joined');
SELECT is(pg_temp.next_parts(p_bytes => 369), 'pkg-a|tail|3|3|done|again|0|-|3', 'exactly at the byte limit');
SELECT is(pg_temp.next_parts(p_bytes => 368), 'pkg-a|tail|3|3|done|again|0|-|1', 'one byte over is not joined');
SELECT results_eq(
  $$SELECT from_position, to_position, first_sequence_from, last_sequence_from, left(previous_segment_hash, 1),
           left(first_segment_hash, 1), left(last_segment_hash, 1), payload_bytes::bigint, outcome, document_id,
           principal_id = pg_temp.id('ana'), institution_id = pg_temp.id('fak_a')
      FROM evidence.chain_part_check ORDER BY from_position$$,
  $$VALUES (0::bigint, 1::bigint, 1::bigint, 1::bigint, NULL, 'b', 'b', 123::bigint, 'verified', 'doc-a', true, true),
           (1, 3, 2, 3, 'b', 'c', '9', 246, 'verified', 'doc-a', true, true)$$,
  'the row is filled in from the chain, not from the caller');
SELECT is(pg_temp.record(0, NULL, 1, 1, 'b'), 'recorded', 'a part read again leaves a new row');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|3|3|done|again|1|1|2', 'the part read longest ago comes first');

-- What makes a part count as unchecked again.
SELECT is(pg_temp.next_parts(p_version => 2), 'pkg-a|tail|0|-|due|again|-|-|-', 'another version of the check');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', 'broken'), 'recorded', 'a part that failed after it was checked');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', 'broken'), 'exists', 'the same failure is recorded once');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'the failed part waits again');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', p_key => 'key-a2'), 'recorded', 'and is checked once it passes');
UPDATE evidence.signing_key SET revoked_at = now() WHERE key_id = 'key-a2';
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'a revoked key reopens only the parts it signed');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', p_key => 'key-x'), 'recorded', 'a key the domain does not have');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'does not make the part checked');
SELECT is(pg_temp.record(1, 1, 3, 3, '9', p_key => 'key-b'), 'recorded', 'a key of another domain');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'does not make the part checked either');
SELECT is(pg_temp.record(1, 1, 3, 3, '9'), 'recorded', 'checked with a valid key');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|3|3|done|again|0|-|3', 'and the work is whole again');
SELECT pg_temp.store_changed(1, jsonb_build_object('previous_segment_hash', repeat('0', 64)));
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'a record that does not fit the segment before the part');
SELECT is(pg_temp.record(1, 1, 3, 3, '9'), 'recorded', 'is replaced by checking again');
SELECT pg_temp.store_changed(1, jsonb_build_object('first_segment_hash', repeat('0', 64)));
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'a record that does not fit its first segment');
SELECT is(pg_temp.record(1, 1, 3, 3, '9'), 'recorded', 'is replaced by checking again');
SELECT pg_temp.store_changed(1, jsonb_build_object('last_segment_hash', repeat('0', 64)));
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|1|1|due|again|0|-|1', 'a record that does not fit its last segment');
SELECT is(pg_temp.record(1, 1, 3, 3, '9'), 'recorded', 'is replaced by checking again');
SELECT is(pg_temp.record(2, 1, 3, 2, 'c'), 'not_found', 'a part cannot start at a position no part ends at');
SELECT is(pg_temp.record(1, 1, 2, 2, 'c', 'broken'), 'recorded', 'a shorter part that failed');
SELECT is(pg_temp.record(2, 2, 3, 3, '9'), 'not_found', 'nothing is recorded after a part that failed');
SELECT is(pg_temp.record(1, 1, 3, 3, '9'), 'recorded', 'the part passes again');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-4',
  pg_temp.descriptor(p_segment => 'segment-a-4', p_sequence_from => 4, p_sequence_to => 4,
    p_hash => repeat('8',64), p_predecessor => repeat('9',64)),
  3, repeat('f',64), repeat('a',64), repeat('8',64)), 'reserved', 'segment 4');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|3|3|due|again|0|-|3', 'new writing waits after what was checked');
SELECT is(pg_temp.record(0, NULL, 2, 2, 'c'), 'recorded', 'a longer first part');
SELECT is(pg_temp.next_parts(), 'pkg-a|tail|2|2|due|again|0|-|2', 'parts that no longer meet end to end do not count');

-- Append only.
SELECT throws_ok($$UPDATE evidence.chain_part_check SET outcome = 'broken'$$, NULL, NULL, 'a row cannot be changed');
SELECT throws_ok($$TRUNCATE evidence.chain_part_check$$, NULL, NULL, 'the table cannot be emptied');

-- Requests that are refused, all with one answer.
CREATE TEMP TABLE bad (what text, sql text) ON COMMIT DROP;
INSERT INTO bad
SELECT v.fn || ' ' || v.args, format('SELECT count(*) FROM app.%s(%s)', v.fn, v.args)
  FROM (VALUES
    ('worker_packages_next_chain_part', $$NULL, 1, 1, 1, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 0, 1, 1, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 0, 1, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 10001, 1, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 1, 0, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 1, 1073741825, '', 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 1, 1, NULL, 1$$),
    ('worker_packages_next_chain_part', $$'@d', 1, 1, 1, '', 501$$),
    ('worker_package_chain_part', $$NULL, 'pkg-a', 0, NULL, 1, 1$$),
    ('worker_package_chain_part', $$'@d', 'PKG', 0, NULL, 1, 1$$),
    ('worker_package_chain_part', $$'@d', 'pkg-a', -1, NULL, 1, 1$$),
    ('worker_package_chain_part', $$'@d', 'pkg-a', 0, 1, 1, 1$$),
    ('worker_package_chain_part', $$'@d', 'pkg-a', 1, NULL, 1, 1$$),
    ('worker_package_chain_part', $$'@d', 'pkg-a', 0, NULL, 10001, 1$$),
    ('worker_package_chain_part', $$'@d', 'pkg-a', 0, NULL, 1, 0$$),
    ('worker_record_chain_part', $$NULL, 'pkg-a', 1, 'verified', 0, NULL, 1, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 0, 'verified', 0, NULL, 1, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'other', 0, NULL, 1, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, 1, 1, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 0, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 10001, 1, '@h', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 1, 1, 'x', '@h', '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 1, 1, '@h', NULL, '@h', '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 1, 1, '@h', '@h', NULL, '{key-a}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 1, 1, '@h', '@h', '@h', '{}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'verified', 0, NULL, 1, 1, '@h', '@h', '@h', '{NULL}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'broken', 0, NULL, 1, 1, '@h', '@h', NULL, '{}'$$),
    ('worker_record_chain_part', $$'@d', 'pkg-a', 1, 'broken', 0, NULL, 1, 1, '@h', NULL, NULL, '{key-a}'$$)
  ) AS v (fn, args);
UPDATE bad SET sql = replace(replace(sql, '@d', '00000000-0000-4000-8000-0000000000d1'), '@h', repeat('b', 64));
SELECT is(pg_temp.worker(bad.sql), '22023: invalid worker request', 'refused: ' || bad.what) FROM bad;

SELECT * FROM finish();
ROLLBACK;
