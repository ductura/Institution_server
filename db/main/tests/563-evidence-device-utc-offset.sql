-- R-169: the UTC offset of the student's device beside a revision
-- (20261231130000). Acceptance: (1) the 13-argument app.commit_evidence_segment
-- stores the offset only with a reserved commit, never with a refused one, and
-- takes only a quarter of an hour from -720 to 840; (2) a retry must send the
-- same offset, absence included; (3) it changes no answer of the 12-argument
-- function, and a client that states no offset writes none; (4) the row is a
-- statement of the client, append only, and no runtime role reaches the table;
-- (5) a row that cannot be written undoes the commit; (6) the receipt and the
-- revision cannot be removed while the offset stays, and the institution's exit
-- names the table; (7) the offset orders nothing. Every person, document and
-- text below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- The 13-argument acceptance; p_offset NULL sends SQL NULL.
CREATE FUNCTION pg_temp.send(
  p_actor text, p_package text, p_request text, p_descriptor jsonb, p_revision bigint, p_initial text,
  p_final text, p_payload_hash text, p_offset integer, p_resolution jsonb DEFAULT NULL, p_column text DEFAULT 'outcome'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT %I::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, %L::jsonb, false, %L::integer)',
    p_column, p_package, p_request, p_revision, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    p_descriptor::text, p_payload_hash, 'synthetic://' || p_package || '/' || p_request, p_final,
    p_resolution::text, p_offset
  ))
$$;
CREATE FUNCTION pg_temp.seg(p_n integer, p_hash text, p_predecessor text, p_session text DEFAULT 'capture-session-a')
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.descriptor(p_segment => 'segment-a-' || p_n, p_sequence_from => p_n, p_sequence_to => p_n,
                            p_hash => repeat(p_hash, 64), p_predecessor => repeat(p_predecessor, 64),
                            p_session => p_session)
$$;
-- Ana's revision 2 and 3 of doc-a, with what varies in these tests.
CREATE FUNCTION pg_temp.two(p_request text, p_offset integer, p_column text DEFAULT 'outcome') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.send('ana', 'pkg-a', p_request, pg_temp.seg(2, 'c', 'b'), 1, repeat('d', 64), repeat('e', 64),
                      repeat('c', 64), p_offset, NULL, p_column)
$$;
CREATE FUNCTION pg_temp.three(p_request text, p_offset integer, p_resolution jsonb DEFAULT NULL, p_actor text DEFAULT 'ana')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.send(p_actor, 'pkg-a', p_request, pg_temp.seg(3, '9', 'c', 'capture-session-b'), 2, repeat('e', 64),
                      repeat('f', 64), repeat('9', 64), p_offset, p_resolution)
$$;
CREATE FUNCTION pg_temp.owner_reads(p_query text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask_as('ductus_evidence', 'ana', p_query)
$$;
-- The revisions with an offset, "document:revision:minutes", as the owner sees them.
CREATE FUNCTION pg_temp.marked() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads($q$ SELECT coalesce(string_agg(document_id || ':' || revision || ':' || utc_offset_minutes, ','
    ORDER BY document_id, revision), '') FROM evidence.device_utc_offset $q$)
$$;
CREATE FUNCTION pg_temp.receipts(p_like text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads(format('SELECT count(*)::text FROM evidence.receipt WHERE client_request_id LIKE %L', p_like))
$$;
CREATE FUNCTION pg_temp.head() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads($q$ SELECT current_revision::text FROM evidence.document WHERE id = 'doc-a' $q$)
$$;

-- 0. Catalogue.
CREATE FUNCTION pg_temp.f13() RETURNS regprocedure LANGUAGE sql STABLE AS $$
  SELECT 'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean,integer)'::regprocedure
$$;
SELECT is((SELECT format('%s|%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig),
      pronargdefaults) FROM pg_proc WHERE oid = pg_temp.f13()),
  'ductus_evidence|t|v|t|0', 'the acceptance: evidence owner, SECURITY DEFINER, VOLATILE, empty search_path, no default');
SELECT is(pg_get_function_result(pg_temp.f13()),
  pg_get_function_result('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean)'::regprocedure),
  'it returns what the 12-argument acceptance returns');
SELECT set_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                'ductus_evidence', 'ductus_test_stranger', 'public']) r
      WHERE has_function_privilege(r, pg_temp.f13(), 'EXECUTE') $$,
  ARRAY['ductus_app', 'ductus_evidence'], 'only the web role executes it; the owner besides');
SELECT is((SELECT format('%s|%s|%s', c.relowner::regrole, c.relrowsecurity, c.relforcerowsecurity)
             FROM pg_class c WHERE c.oid = 'evidence.device_utc_offset'::regclass),
  'ductus_evidence|t|t', 'the table: evidence owner and forced RLS');
SELECT results_eq(
  $$ SELECT (polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text) COLLATE "default"
       FROM pg_policy WHERE polrelid = 'evidence.device_utc_offset'::regclass $$,
  ARRAY['evidence_device_utc_offset_owner * {ductus_evidence}'], 'only the owner''s policy');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'evidence.device_utc_offset', p) $$,
  'besides the owner nobody reads or writes the table directly; the client only through the RPC');
SELECT results_eq(
  $$ SELECT attname::text COLLATE "default" FROM pg_attribute
      WHERE attrelid = 'evidence.device_utc_offset'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum $$,
  ARRAY['receipt_id', 'evidence_package_id', 'institution_id', 'principal_id', 'document_id', 'revision',
        'utc_offset_minutes', 'stated_by', 'created_at'], 'no column for the name of a zone, a place or a text');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'the migration leaves no schema right behind');
SELECT is_empty($$ SELECT * FROM evidence.owner_separation_problems() $$, 'the nightly check of the triggers holds');
SELECT results_eq(
  $$ SELECT source::text COLLATE "default" FROM app.institution_exit_sources() WHERE source = 'evidence.device_utc_offset' $$,
  ARRAY['evidence.device_utc_offset'], 'the institution''s exit names the table once');

-- 1. Revision 1 without an offset, revision 2 with one.
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), NULL), 'reserved', 'a commit without an offset is accepted');
SELECT is(pg_temp.marked(), '', 'and none is stored');
SELECT is(pg_temp.two('no-range', o.minutes), 'invalid', 'an offset of ' || o.minutes || ' minutes is invalid')
FROM (VALUES (-735), (-721), (1), (61), (-7), (841), (855), (2147483647), (-2147483648)) AS o (minutes);
SELECT is(pg_temp.two('r-2', -300), 'reserved', 'a commit with an offset is accepted');
SELECT is(pg_temp.marked(), 'doc-a:2:-300', 'the offset is stored with revision 2');
SELECT is(pg_temp.owner_reads($$
    SELECT (x.created_at = d.created_at AND x.principal_id = r.principal_id AND x.institution_id = r.institution_id
            AND x.evidence_package_id = 'pkg-a' AND x.stated_by = 'client')::text
      FROM evidence.device_utc_offset x
      JOIN evidence.document_revision d ON d.document_id = x.document_id AND d.institution_id = x.institution_id
                                       AND d.revision = x.revision
      JOIN evidence.receipt r ON r.id = x.receipt_id AND r.client_request_id = 'r-2' $$),
  'true', 'the row names the receipt, package and student of the commit, its time, and that the client stated it');
SELECT is(pg_temp.owner_reads($$ SELECT (r.receipt_payload ILIKE '%offset%' OR r.descriptor::text ILIKE '%offset%')::text
    FROM evidence.receipt r WHERE r.client_request_id = 'r-2' $$), 'false', 'the receipt and the descriptor stay as they were');

-- 2. Retries.
SELECT is(pg_temp.two('r-2', -300), 'duplicate_pending', 'a retry with the same offset returns the receipt');
SELECT is(pg_temp.two('r-2', -300, 'committed_revision'), '2', 'and its revision');
SELECT is(pg_temp.two('r-2', NULL), 'idempotency_conflict', 'a retry without the offset is an idempotency conflict');
SELECT is(pg_temp.two('r-2', 0), 'idempotency_conflict', 'and so is one with another offset');
SELECT is(pg_temp.two('r-2', NULL, 'receipt_id'), NULL, 'and returns no receipt');
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), 0), 'idempotency_conflict', 'a retry that adds an offset, zero included, is an idempotency conflict');
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), NULL), 'duplicate_pending', 'a retry of a commit without an offset returns the receipt');
SELECT is(pg_temp.marked(), 'doc-a:2:-300', 'no retry changes the offsets');

-- 3. A refused commit stores no offset and answers as before.
SELECT is(pg_temp.three('no-foreign', 60, NULL, 'tomo'), 'unauthorized', 'another student cannot commit into Ana''s package');
SELECT is(pg_temp.three('no-anon', 1, NULL, 'anon'), 'unauthorized', 'no session is unauthorized before the offset is looked at');
SELECT is(pg_temp.two('no-stale', 60), 'stale_base', 'an offset on an old base is still stale');
SELECT is(pg_temp.two('no-stale', 60, 'current_revision'), '2', 'and answers the current revision');
SELECT is(pg_temp.send('ana', 'pkg-a', 'no-chain', pg_temp.seg(3, '9', 'b'), 2, repeat('e', 64), repeat('f', 64),
    repeat('9', 64), 60), 'chain_conflict', 'an offset on another chain head is a chain conflict');
SELECT is(pg_temp.send('ana', 'pkg-a', 'no-gap', pg_temp.seg(4, '9', 'c'), 2, repeat('e', 64), repeat('f', 64),
    repeat('9', 64), 60), 'not_continuous', 'an offset does not let a commit skip numbers');
SELECT is(pg_temp.three('no-resolution', 60, '{"kind": "keep_local", "conflictBaseRevision": 2}'), 'invalid',
  'an offset does not make a resolution valid');
SELECT is(pg_temp.receipts('no-%'), '0', 'the refused commits leave no receipt');
SELECT is(pg_temp.marked(), 'doc-a:2:-300', 'and no offset');

-- 4. A row that cannot be written undoes the commit.
ALTER TABLE evidence.device_utc_offset ADD CONSTRAINT device_utc_offset_test_refuse CHECK (revision > 100) NOT VALID;
SELECT matches(pg_temp.three('undo-3', 60), '^23514:', 'when the offset cannot be stored, the commit fails');
SELECT is(pg_temp.receipts('undo-%') || ' ' || pg_temp.head(), '0 2', 'and leaves neither a receipt nor a revision');
ALTER TABLE evidence.device_utc_offset DROP CONSTRAINT device_utc_offset_test_refuse;

-- 5. The offset beside a resolution: each is kept and compared on its own. The
-- device is now fourteen hours ahead of revision 2; the revision and the
-- sequence follow the chain and not the offset.
SELECT is(pg_temp.three('r-3', 840, '{"kind": "keep_local", "conflictBaseRevision": 1}'), 'reserved',
  'a commit with a resolution and the largest offset is accepted');
SELECT is(pg_temp.marked(), 'doc-a:2:-300,doc-a:3:840', 'the offset is stored');
SELECT is(pg_temp.owner_reads($$ SELECT string_agg(sequence_from::text, ',' ORDER BY accepted_at, sequence_from)
    FROM evidence.segment WHERE document_id = 'doc-a' $$), '1,2,3', 'the segments stay in the order of their numbers');
SELECT is(pg_temp.owner_reads($$ SELECT string_agg(revision || ':' || conflict_base_revision, ',')
    FROM evidence.revision_resolution $$), '3:1', 'and so is the resolution');
SELECT is(pg_temp.three('r-3', NULL, '{"kind": "keep_local", "conflictBaseRevision": 1}'), 'idempotency_conflict',
  'a retry with the resolution alone is an idempotency conflict');
SELECT is(pg_temp.three('r-3', 840), 'idempotency_conflict', 'and so is one with the offset alone');

-- 6. The mark that steps were not received goes through unchanged, and a
-- client of the 12-argument acceptance works as before and writes no offset.
CREATE FUNCTION pg_temp.tomo(p_rest text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('tomo', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, ',
    'pkg-b', 'tb-1', pg_temp.h('c'), pg_temp.h('d'),
    pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1')::text,
    repeat('b', 64), 'synthetic://pkg-b/tb-1', repeat('d', 64)) || p_rest)
$$;
SELECT is(pg_temp.tomo('NULL::boolean, 60)'), 'invalid', 'an unknown mark of steps not received is still invalid');
SELECT is(pg_temp.tomo('true)'), 'reserved', 'the 12-argument acceptance still accepts');
SELECT is(pg_temp.tomo('true, NULL::integer)'), 'duplicate_pending', 'and the 13-argument one without an offset knows its commit');
SELECT is(pg_temp.tomo('false, NULL::integer)'), 'idempotency_conflict', 'and compares its mark');
SELECT is(pg_temp.marked(), 'doc-a:2:-300,doc-a:3:840', 'and no offset is written');

-- 7. Append only, for the owner too; no runtime role reaches the table.
SELECT is(pg_temp.owner_reads(s.stmt), 'ZD403: append-only row', 'the owner cannot ' || s.label)
FROM (VALUES
  ($$ UPDATE evidence.device_utc_offset SET utc_offset_minutes = 0 RETURNING 'changed' $$, 'change an offset'),
  ($$ DELETE FROM evidence.device_utc_offset RETURNING 'deleted' $$, 'delete an offset'),
  ('TRUNCATE evidence.device_utc_offset', 'empty the table')
) AS s (stmt, label);
SELECT matches(pg_temp.owner_reads($$ INSERT INTO evidence.device_utc_offset
    SELECT receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, utc_offset_minutes, 'server', created_at
      FROM evidence.device_utc_offset LIMIT 1 RETURNING 'x' $$), '^23514:', 'nobody but the client states an offset');
SELECT is(left(pg_temp.ask_as(r.role, 'ana', s.stmt), 6), '42501:', r.role || ' is refused: ' || s.label)
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention'), ('ductus_identity'), ('ductus_auth')) AS r (role)
CROSS JOIN (VALUES
  ('SELECT count(*)::text FROM evidence.device_utc_offset', 'a read'),
  ($$ INSERT INTO evidence.device_utc_offset SELECT * FROM evidence.device_utc_offset LIMIT 0 RETURNING 'x' $$, 'a write'),
  ($$ DELETE FROM evidence.device_utc_offset RETURNING 'x' $$, 'a delete')
) AS s (stmt, label);

-- 8. Removal: the offset holds its receipt and its revision, without a cascade
-- or a NULL, so an erasure of either has to take the offset first.
SELECT results_eq(
  $$ SELECT confrelid::regclass::text COLLATE "default", confdeltype::text COLLATE "default" FROM pg_constraint
      WHERE conrelid = 'evidence.device_utc_offset'::regclass AND contype = 'f' ORDER BY 1 $$,
  $$ VALUES ('evidence.document_revision', 'a'), ('evidence.receipt', 'a') $$,
  'no receipt and no revision is removed while its offset stays');
SELECT is(pg_temp.marked(), 'doc-a:2:-300,doc-a:3:840', 'nothing changed');

SELECT * FROM finish();
ROLLBACK;
