-- OPORAVAK-SLANJA (2a-1): the mark that earlier steps from the device were not
-- received before a revision (20261229130000). Acceptance: (1) the 12-argument
-- app.commit_evidence_segment stores the mark only with a reserved commit,
-- never with a refused one; (2) a retry must send the same mark, absence
-- included; (3) it changes no answer of the 11-argument function, and a client
-- that knows no mark writes none; (4) the row is a statement of the client,
-- append only, and no runtime role reaches the table; (5) a row that cannot be
-- written undoes the commit; (6) the receipt and the revision cannot be removed
-- while the mark stays, and the institution's exit names the table; (7) R-143:
-- the 13-argument acceptance stores what the client says interrupted it, only
-- with the mark, and a retry must send the same. Every person,
-- document and text below is invented; the documents are those of the shared
-- fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- The 12-argument acceptance; p_mark NULL sends SQL NULL.
CREATE FUNCTION pg_temp.send(
  p_actor text, p_package text, p_request text, p_descriptor jsonb, p_revision bigint, p_initial text,
  p_final text, p_payload_hash text, p_mark boolean, p_resolution jsonb DEFAULT NULL, p_column text DEFAULT 'outcome'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT %I::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, %L::jsonb, %L::boolean)',
    p_column, p_package, p_request, p_revision, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    p_descriptor::text, p_payload_hash, 'synthetic://' || p_package || '/' || p_request, p_final,
    p_resolution::text, p_mark
  ))
$$;
CREATE FUNCTION pg_temp.seg(p_n integer, p_hash text, p_predecessor text, p_session text DEFAULT 'capture-session-a')
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.descriptor(p_segment => 'segment-a-' || p_n, p_sequence_from => p_n, p_sequence_to => p_n,
                            p_hash => repeat(p_hash, 64), p_predecessor => repeat(p_predecessor, 64),
                            p_session => p_session)
$$;
-- Ana's revision 2 and 3 of doc-a, with what varies in these tests.
CREATE FUNCTION pg_temp.two(p_request text, p_mark boolean, p_column text DEFAULT 'outcome') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.send('ana', 'pkg-a', p_request, pg_temp.seg(2, 'c', 'b'), 1, repeat('d', 64), repeat('e', 64),
                      repeat('c', 64), p_mark, NULL, p_column)
$$;
CREATE FUNCTION pg_temp.three(p_request text, p_mark boolean, p_resolution jsonb DEFAULT NULL, p_actor text DEFAULT 'ana')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.send(p_actor, 'pkg-a', p_request, pg_temp.seg(3, '9', 'c', 'capture-session-b'), 2, repeat('e', 64),
                      repeat('f', 64), repeat('9', 64), p_mark, p_resolution)
$$;
CREATE FUNCTION pg_temp.owner_reads(p_query text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask_as('ductus_evidence', 'ana', p_query)
$$;
-- The marked revisions, "document:revision", as the owner sees them.
CREATE FUNCTION pg_temp.marked() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads($q$ SELECT coalesce(string_agg(document_id || ':' || revision, ','
    ORDER BY document_id, revision), '') FROM evidence.steps_not_received $q$)
$$;
CREATE FUNCTION pg_temp.receipts(p_like text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads(format('SELECT count(*)::text FROM evidence.receipt WHERE client_request_id LIKE %L', p_like))
$$;
CREATE FUNCTION pg_temp.head() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads($q$ SELECT current_revision::text FROM evidence.document WHERE id = 'doc-a' $q$)
$$;

-- 0. Catalogue.
CREATE FUNCTION pg_temp.f12() RETURNS regprocedure LANGUAGE sql STABLE AS $$
  SELECT 'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean)'::regprocedure
$$;
SELECT is((SELECT format('%s|%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig),
      pronargdefaults) FROM pg_proc WHERE oid = pg_temp.f12()),
  'ductus_evidence|t|v|t|0', 'the acceptance: evidence owner, SECURITY DEFINER, VOLATILE, empty search_path, no default');
SELECT is(pg_get_function_result(pg_temp.f12()),
  pg_get_function_result('app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb)'::regprocedure),
  'it returns what the 11-argument acceptance returns');
SELECT set_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                'ductus_evidence', 'ductus_test_stranger', 'public']) r
      WHERE has_function_privilege(r, pg_temp.f12(), 'EXECUTE') $$,
  ARRAY['ductus_app', 'ductus_evidence'], 'only the web role executes it; the owner besides');
SELECT is((SELECT format('%s|%s|%s', c.relowner::regrole, c.relrowsecurity, c.relforcerowsecurity)
             FROM pg_class c WHERE c.oid = 'evidence.steps_not_received'::regclass),
  'ductus_evidence|t|t', 'the table: evidence owner and forced RLS');
SELECT results_eq(
  $$ SELECT (polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text) COLLATE "default"
       FROM pg_policy WHERE polrelid = 'evidence.steps_not_received'::regclass $$,
  ARRAY['evidence_steps_not_received_owner * {ductus_evidence}'], 'only the owner''s policy');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'evidence.steps_not_received', p) $$,
  'besides the owner nobody reads or writes the table directly; the client only through the RPC');
SELECT results_eq(
  $$ SELECT attname::text COLLATE "default" FROM pg_attribute
      WHERE attrelid = 'evidence.steps_not_received'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum $$,
  ARRAY['receipt_id', 'evidence_package_id', 'institution_id', 'principal_id', 'document_id', 'revision',
        'stated_by', 'created_at', 'interruption_cause'], 'no column for a number of steps, a device or a text');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'), 'the migration leaves no schema right behind');
SELECT is_empty($$ SELECT * FROM evidence.owner_separation_problems() $$, 'the nightly check of the triggers holds');
SELECT results_eq(
  $$ SELECT source::text COLLATE "default" FROM app.institution_exit_sources() WHERE source = 'evidence.steps_not_received' $$,
  ARRAY['evidence.steps_not_received'], 'the institution''s exit names the table once');

-- 1. Revision 1 without the mark, revision 2 with it.
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), false), 'reserved', 'a commit without the mark is accepted');
SELECT is(pg_temp.marked(), '', 'and none is stored');
SELECT is(pg_temp.two('no-null', NULL), 'invalid', 'an unknown mark is invalid');
SELECT is(pg_temp.two('r-2', true), 'reserved', 'a commit with the mark is accepted');
SELECT is(pg_temp.marked(), 'doc-a:2', 'the mark is stored with revision 2');
SELECT is(pg_temp.owner_reads($$
    SELECT (x.created_at = d.created_at AND x.principal_id = r.principal_id AND x.institution_id = r.institution_id
            AND x.evidence_package_id = 'pkg-a' AND x.stated_by = 'client')::text
      FROM evidence.steps_not_received x
      JOIN evidence.document_revision d ON d.document_id = x.document_id AND d.institution_id = x.institution_id
                                       AND d.revision = x.revision
      JOIN evidence.receipt r ON r.id = x.receipt_id AND r.client_request_id = 'r-2' $$),
  'true', 'the row names the receipt, package and student of the commit, its time, and that the client stated it');
SELECT is(pg_temp.owner_reads($$ SELECT (r.receipt_payload LIKE '%otReceived%' OR r.descriptor::text LIKE '%not_received%')::text
    FROM evidence.receipt r WHERE r.client_request_id = 'r-2' $$), 'false', 'the receipt and the descriptor stay as they were');

-- 2. Retries.
SELECT is(pg_temp.two('r-2', true), 'duplicate_pending', 'a retry with the same mark returns the receipt');
SELECT is(pg_temp.two('r-2', true, 'committed_revision'), '2', 'and its revision');
SELECT is(pg_temp.two('r-2', false), 'idempotency_conflict', 'a retry without the mark is an idempotency conflict');
SELECT is(pg_temp.two('r-2', false, 'receipt_id'), NULL, 'and returns no receipt');
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), true), 'idempotency_conflict', 'a retry that adds the mark is an idempotency conflict');
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64), false), 'duplicate_pending', 'a retry of a commit without the mark returns the receipt');
SELECT is(pg_temp.marked(), 'doc-a:2', 'no retry changes the marks');

-- 3. A refused commit stores no mark and answers as before.
SELECT is(pg_temp.three('no-foreign', true, NULL, 'tomo'), 'unauthorized', 'another student cannot commit into Ana''s package');
SELECT is(pg_temp.three('no-anon', NULL, NULL, 'anon'), 'unauthorized', 'no session is unauthorized before the mark is looked at');
SELECT is(pg_temp.two('no-stale', true), 'stale_base', 'the mark on an old base is still stale');
SELECT is(pg_temp.two('no-stale', true, 'current_revision'), '2', 'and answers the current revision');
SELECT is(pg_temp.send('ana', 'pkg-a', 'no-chain', pg_temp.seg(3, '9', 'b'), 2, repeat('e', 64), repeat('f', 64),
    repeat('9', 64), true), 'chain_conflict', 'the mark on another chain head is a chain conflict');
SELECT is(pg_temp.send('ana', 'pkg-a', 'no-gap', pg_temp.seg(4, '9', 'c'), 2, repeat('e', 64), repeat('f', 64),
    repeat('9', 64), true), 'not_continuous', 'the mark does not let a commit skip numbers');
SELECT is(pg_temp.three('no-resolution', true, '{"kind": "keep_local", "conflictBaseRevision": 2}'), 'invalid',
  'the mark does not make a resolution valid');
SELECT is(pg_temp.receipts('no-%'), '0', 'the refused commits leave no receipt');
SELECT is(pg_temp.marked(), 'doc-a:2', 'and no mark');

-- 4. A row that cannot be written undoes the commit.
ALTER TABLE evidence.steps_not_received ADD CONSTRAINT steps_not_received_test_refuse CHECK (revision > 100) NOT VALID;
SELECT matches(pg_temp.three('undo-3', true), '^23514:', 'when the mark cannot be stored, the commit fails');
SELECT is(pg_temp.receipts('undo-%') || ' ' || pg_temp.head(), '0 2', 'and leaves neither a receipt nor a revision');
ALTER TABLE evidence.steps_not_received DROP CONSTRAINT steps_not_received_test_refuse;

-- 5. The mark beside a resolution: each is kept and compared on its own.
SELECT is(pg_temp.three('r-3', true, '{"kind": "keep_local", "conflictBaseRevision": 1}'), 'reserved',
  'a commit with a resolution and the mark is accepted');
SELECT is(pg_temp.marked(), 'doc-a:2,doc-a:3', 'the mark is stored');
SELECT is(pg_temp.owner_reads($$ SELECT string_agg(revision || ':' || conflict_base_revision, ',')
    FROM evidence.revision_resolution $$), '3:1', 'and so is the resolution');
SELECT is(pg_temp.three('r-3', false, '{"kind": "keep_local", "conflictBaseRevision": 1}'), 'idempotency_conflict',
  'a retry with the resolution alone is an idempotency conflict');
SELECT is(pg_temp.three('r-3', true), 'idempotency_conflict', 'and so is one with the mark alone');

-- 6. A client of the 11-argument acceptance works as before and writes no mark.
SELECT is(pg_temp.ask('tomo', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-b', 'tb-1', pg_temp.h('c'), pg_temp.h('d'),
    pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1')::text,
    repeat('b', 64), 'synthetic://pkg-b/tb-1', repeat('d', 64))), 'reserved', 'the 11-argument acceptance still accepts');
SELECT is(pg_temp.marked(), 'doc-a:2,doc-a:3', 'and writes no mark');

-- 7. Append only, for the owner too; no runtime role reaches the table.
SELECT is(pg_temp.owner_reads(s.stmt), 'ZD403: append-only row', 'the owner cannot ' || s.label)
FROM (VALUES
  ($$ UPDATE evidence.steps_not_received SET revision = 1 RETURNING 'changed' $$, 'change a mark'),
  ($$ DELETE FROM evidence.steps_not_received RETURNING 'deleted' $$, 'delete a mark'),
  ('TRUNCATE evidence.steps_not_received', 'empty the table')
) AS s (stmt, label);
SELECT matches(pg_temp.owner_reads($$ INSERT INTO evidence.steps_not_received
    SELECT receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, 'server', created_at
      FROM evidence.steps_not_received LIMIT 1 RETURNING 'x' $$), '^23514:', 'nobody but the client states a mark');
SELECT is(left(pg_temp.ask_as(r.role, 'ana', s.stmt), 6), '42501:', r.role || ' is refused: ' || s.label)
FROM (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_retention'), ('ductus_identity'), ('ductus_auth')) AS r (role)
CROSS JOIN (VALUES
  ('SELECT count(*)::text FROM evidence.steps_not_received', 'a read'),
  ($$ INSERT INTO evidence.steps_not_received SELECT * FROM evidence.steps_not_received LIMIT 0 RETURNING 'x' $$, 'a write'),
  ($$ DELETE FROM evidence.steps_not_received RETURNING 'x' $$, 'a delete')
) AS s (stmt, label);

-- 8. Removal: the mark holds its receipt and its revision, without a cascade
-- or a NULL, so an erasure of either has to take the mark first.
SELECT results_eq(
  $$ SELECT confrelid::regclass::text COLLATE "default", confdeltype::text COLLATE "default" FROM pg_constraint
      WHERE conrelid = 'evidence.steps_not_received'::regclass AND contype = 'f' ORDER BY 1 $$,
  $$ VALUES ('evidence.document_revision', 'a'), ('evidence.receipt', 'a') $$,
  'no receipt and no revision is removed while its mark stays');
SELECT is(pg_temp.marked(), 'doc-a:2,doc-a:3', 'nothing changed');

-- 9. R-143: the cause of the interruption, of the 13-argument acceptance.
CREATE FUNCTION pg_temp.f13() RETURNS regprocedure LANGUAGE sql STABLE AS $$
  SELECT 'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb,jsonb,boolean,text)'::regprocedure
$$;
SELECT is((SELECT format('%s|%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig),
      pronargdefaults) FROM pg_proc WHERE oid = pg_temp.f13()),
  'ductus_evidence|t|v|t|0', 'the acceptance: evidence owner, SECURITY DEFINER, VOLATILE, empty search_path, no default');
SELECT is(pg_get_function_result(pg_temp.f13()), pg_get_function_result(pg_temp.f12()),
  'it returns what the 12-argument acceptance returns');
SELECT set_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                'ductus_evidence', 'ductus_test_stranger', 'public']) r
      WHERE has_function_privilege(r, pg_temp.f13(), 'EXECUTE') $$,
  ARRAY['ductus_app', 'ductus_evidence'], 'only the web role executes it; the owner besides');
SELECT is((SELECT convalidated FROM pg_constraint WHERE conname = 'steps_not_received_interruption_cause_check'
              AND conrelid = 'evidence.steps_not_received'::regclass), true, 'the check of the cause is validated');
-- Ana's revision p_n of doc-a on the head p_n - 1, with the mark and the cause.
CREATE FUNCTION pg_temp.caused(p_request text, p_n integer, p_hash text, p_predecessor text, p_initial text, p_final text,
  p_mark boolean, p_cause text, p_actor text DEFAULT 'ana', p_column text DEFAULT 'outcome') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT %I::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, %L::boolean, %L::text)',
    p_column, 'pkg-a', p_request, p_n - 1, pg_temp.sha(repeat(p_initial, 64)), pg_temp.sha(repeat(p_final, 64)),
    pg_temp.seg(p_n, p_hash, p_predecessor)::text, repeat(p_hash, 64), 'synthetic://pkg-a/' || p_request,
    repeat(p_final, 64), p_mark, p_cause))
$$;
CREATE FUNCTION pg_temp.four(p_request text, p_mark boolean, p_cause text, p_actor text DEFAULT 'ana',
  p_column text DEFAULT 'outcome') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.caused(p_request, 4, '7', '9', 'f', 'd', p_mark, p_cause, p_actor, p_column)
$$;
CREATE FUNCTION pg_temp.causes() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.owner_reads($q$ SELECT string_agg(revision || ':' || coalesce(interruption_cause, '-'), ','
    ORDER BY revision) FROM evidence.steps_not_received WHERE document_id = 'doc-a' $q$)
$$;
SELECT is(pg_temp.causes(), '2:-,3:-', 'the 12-argument acceptance states no cause');
SELECT is(pg_temp.four('no-cause', c.mark, c.cause), 'invalid', c.label)
FROM (VALUES (false, 'offline', 'a cause without the mark is invalid'),
             (true, 'crash', 'an unknown cause is invalid'),
             (true, '', 'an empty cause is invalid')) AS c (mark, cause, label);
SELECT is(pg_temp.four('no-cause', true, 'crash', 'anon'), 'unauthorized', 'no session is unauthorized before the cause is looked at');
SELECT is(pg_temp.receipts('no-cause') || ' ' || pg_temp.head(), '0 3', 'none of them leaves a receipt or a revision');
SELECT is(pg_temp.four('r-4', true, 'offline'), 'reserved', 'a commit with the mark and a cause is accepted');
SELECT is(pg_temp.causes(), '2:-,3:-,4:offline', 'and the cause is stored beside the mark');
SELECT is(pg_temp.four('r-4', true, 'offline'), 'duplicate_pending', 'a retry with the same cause returns the receipt');
SELECT is(pg_temp.four('r-4', true, c.cause), 'idempotency_conflict', c.label)
FROM (VALUES ('unclean_close', 'a retry with another cause is an idempotency conflict'),
             (NULL, 'and so is one that states none')) AS c (cause, label);
SELECT is(pg_temp.four('r-4', true, NULL, 'ana', 'receipt_id'), NULL, 'and returns no receipt');
SELECT is(pg_temp.send('ana', 'pkg-a', 'r-4', pg_temp.seg(4, '7', '9'), 3, repeat('f', 64), repeat('d', 64), repeat('7', 64), true),
  'idempotency_conflict', 'a retry through the 12-argument acceptance states none and is one too');
SELECT is(pg_temp.caused('r-5', 5, '6', '7', 'd', 'e', true, NULL), 'reserved', 'the mark without a cause is accepted');
SELECT is(pg_temp.caused('r-5', 5, '6', '7', 'd', 'e', true, 'offline'), 'idempotency_conflict',
  'a retry that adds a cause is an idempotency conflict');
SELECT is(pg_temp.caused('r-5', 5, '6', '7', 'd', 'e', true, NULL), 'duplicate_pending', 'and the same retry returns the receipt');
SELECT is(pg_temp.caused('r-6', 6, '5', '6', 'e', 'f', true, 'unclean_close'), 'reserved', 'the other cause is accepted');
SELECT is(pg_temp.caused('r-7', 7, '4', '5', 'f', 'd', false, NULL), 'reserved', 'and a commit with neither');
SELECT is(pg_temp.causes(), '2:-,3:-,4:offline,5:-,6:unclean_close', 'each revision keeps its own statement');
SELECT matches(pg_temp.owner_reads($$ INSERT INTO evidence.steps_not_received
    SELECT receipt_id, evidence_package_id, institution_id, principal_id, document_id, revision, stated_by, created_at, 'crash'
      FROM evidence.steps_not_received LIMIT 1 RETURNING 'x' $$), '^23514:', 'the table holds no other cause');

SELECT * FROM finish();
ROLLBACK;
