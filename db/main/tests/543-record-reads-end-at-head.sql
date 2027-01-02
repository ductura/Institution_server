-- OS-2 (3): the reads that accompany the replay and the process summary answer
-- only a record that ends at its head (20261229200000). Acceptance: (1) a
-- record whose head is its last segment gets its rows, without a submission
-- and up to one; (2) a record whose head is not its last segment gets no rows
-- from any of them; (3) owners, rights and settings are unchanged. Every
-- person, document, text and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

-- Each read as one text: the first letter of the segment hash and what the read says of it.
CREATE TEMP TABLE reads (fn text, says text, whole text, submitted text);
INSERT INTO reads VALUES
  ('app.read_replay_restores', $$revision || '<' || restored_from_revision$$, '7:3<1,8:4<2', '7:3<1'),
  ('app.read_process_summary_restores', $$revision || '<' || restored_from_revision$$, '7:3<1,8:4<2', '7:3<1'),
  ('app.read_replay_resolutions', 'conflict_base_revision', 'c:0', 'c:0'),
  ('app.read_replay_suggestions', $$revision || '<' || before_revision$$, 'c:2<1', 'c:2<1'),
  ('app.read_replay_sessions', 'right(session_id, 1)', 'b:a,c:b,7:a,8:a', 'b:a,c:b,7:a'),
  ('app.read_replay_sessions_with_arrivals', 'right(session_id, 1)', 'b:a,c:b,7:a,8:a', 'b:a,c:b,7:a');
CREATE FUNCTION pg_temp.rows_of(p_actor text, p_fn text, p_says text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || %s, ',' ORDER BY ordinality), '-')
          FROM %s('doc-a') WITH ORDINALITY $q$, p_says, p_fn))
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters).
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text, p_predecessor text,
                               p_session text DEFAULT 'capture-session-a', p_resolution jsonb DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, %L::jsonb)',
    'pkg-a', 'r-' || p_revision, p_revision - 1, pg_temp.h(p_from), pg_temp.h(p_to),
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64), p_session => p_session,
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END)::text,
    repeat(p_segment_hash, 64), 'synthetic://pkg-a/r-' || p_revision, repeat(p_to, 64), p_resolution::text))
$$;
CREATE FUNCTION pg_temp.restore(p_from bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_restore('doc-a', %L::bigint) $q$, p_from))
$$;

-- 0. Catalogue: what the migration rewrites stays what it was.
SELECT is((SELECT format('%s|%s|%s|%s', p.proowner::regrole, p.prosecdef, p.provolatile, 'search_path=""' = ANY (p.proconfig))
    FROM pg_proc p WHERE p.oid = (r.fn || '(text)')::regprocedure), 'ductus_identity|t|v|t',
  r.fn || ': identity owner, SECURITY DEFINER, VOLATILE, empty search_path')
FROM reads r WHERE r.fn <> 'app.read_replay_sessions_with_arrivals';
SELECT set_eq(
  format($$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, %L, 'EXECUTE') $$, r.fn || '(text)'),
  ARRAY['ductus_app', 'ductus_identity'], r.fn || ': the web role executes it; its owner besides')
FROM reads r WHERE r.fn <> 'app.read_replay_sessions_with_arrivals';
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- 1. A record of no segment has no head and no rows.
SELECT is(pg_temp.rows_of('ana', r.fn, r.says), '-', 'no segment, no row: ' || r.fn) FROM reads r;

-- 2. Revision 2 resolves a conflict and holds an accepted suggestion; 3 puts the text of 1 back and 4 that of 2.
SELECT is(pg_temp.commit(1, 'a', 'd', 'b', NULL), 'reserved', 'fixture: revision 1');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c', 'b', 'capture-session-b',
  '{"kind": "keep_local", "conflictBaseRevision": 0}'), 'reserved', 'fixture: revision 2, of another session');
SELECT is(pg_temp.commit(3, 'e', 'd', '7', 'c'), 'reserved', 'fixture: revision 3');
SELECT is(pg_temp.restore(1), 'recorded@3', 'fixture: revision 3 restores revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
SELECT is(pg_temp.commit(4, 'd', 'e', '8', '7'), 'reserved', 'fixture: revision 4');
SELECT is(pg_temp.restore(2), 'recorded@4', 'fixture: revision 4 restores revision 2');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-2'), 'signed', 'fixture: the receipt of revision 2 is signed');
INSERT INTO collaboration.suggestion
  (id, institution_id, assignment_id, owner_id, author_id, document_id, anchor, text, base_hash, state, decided_at)
VALUES ('00000000-0000-4000-8000-0000000000a1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'),
        pg_temp.id('vesna'), 'doc-a',
        '{"nodeId": "0f1e2d3c-4b5a-4968-8776-655443322110", "quote": "tri trga", "prefix": "ima ", "suffix": ".",
          "startHint": 20, "endHint": 28}', 'četiri trga', pg_temp.h('d'), 'accepted', now());
INSERT INTO collaboration.suggestion_application
  (suggestion_id, institution_id, document_id, base_hash, result_hash, node_id, range_start, range_end, revision, bound_at)
VALUES ('00000000-0000-4000-8000-0000000000a1', pg_temp.id('fak_a'), 'doc-a', pg_temp.h('d'), pg_temp.h('e'),
        '0f1e2d3c-4b5a-4968-8776-655443322110', 20, 31, 2, now());

-- 3. The owner sees the complete draft record; the teacher cannot read it.
SELECT is(pg_temp.rows_of('ana', r.fn, r.says), r.whole, 'Ana reads the whole record: ' || r.fn) FROM reads r;
SELECT is(pg_temp.rows_of('vesna', r.fn, r.says), '-', 'Vesna reads no private record: ' || r.fn) FROM reads r;

-- 4. The head of the package is another segment: no rows.
SAVEPOINT whole_record;
ALTER TABLE evidence.package DISABLE TRIGGER USER;
UPDATE evidence.package SET head_segment_hash = repeat('7', 64) WHERE id = 'pkg-a';
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$), 'unavailable',
  'fixture: the head is not the last segment, so the summary is unavailable');
SELECT is(pg_temp.rows_of(a.name, r.fn, r.says), '-', format('%s then reads no row: %s', a.name, r.fn))
FROM reads r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);
ROLLBACK TO SAVEPOINT whole_record;

-- 5. A submission ends the record at its revision.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded',
  'fixture: revision 3 is submitted');
SELECT is(pg_temp.rows_of(a.name, r.fn, r.says), r.submitted, format('%s reads up to the submission: %s', a.name, r.fn))
FROM reads r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);

-- A separately submitted head preserves the teacher's whole-record control.
SAVEPOINT submitted_head;
SELECT pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a','Dopravi uvod.',NULL) $$) AS head_returned \gset
SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 4) $$) AS head_requested \gset
SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 4), pg_temp.h('e'))) AS head_submitted \gset
SELECT jsonb_object_agg(r.fn, pg_temp.rows_of('vesna', r.fn, r.says)) AS head_replay FROM reads r \gset
ROLLBACK TO SAVEPOINT submitted_head;
SELECT is(:'head_returned'::text, 'returned', 'fixture: Vesna returns revision 3');
SELECT is(:'head_requested'::text, 'requested', 'fixture: Ana requests submission of the complete record');
SELECT is(:'head_submitted'::text, 'recorded', 'fixture: Ana submits revision 4 at the package head');
SELECT is(:'head_replay'::jsonb ->> r.fn, r.whole, 'Vesna reads the whole submitted record: ' || r.fn) FROM reads r;

-- 6. No receipt names the submitted revision: no rows.
ALTER TABLE evidence.receipt DISABLE TRIGGER evidence_receipt_immutable;
UPDATE evidence.receipt SET receipt_payload = jsonb_set(receipt_payload::jsonb, '{revision}', '9')::text
 WHERE evidence_package_id = 'pkg-a' AND client_request_id = 'r-3';
ALTER TABLE evidence.receipt ENABLE TRIGGER evidence_receipt_immutable;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$), 'unavailable',
  'fixture: the submitted record has no head, so the summary is unavailable');
SELECT is(pg_temp.rows_of(a.name, r.fn, r.says), '-', format('%s then reads no row: %s', a.name, r.fn))
FROM reads r CROSS JOIN (VALUES ('ana'), ('vesna')) AS a (name);

SELECT * FROM finish();
ROLLBACK;
