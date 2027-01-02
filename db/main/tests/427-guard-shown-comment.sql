-- A teacher must still have the exact version when sending a new comment.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.guard(p_revision bigint, p_body text, p_submitted boolean DEFAULT false)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    $q$ SELECT collaboration.guard_shown_comment('doc-a', %L, %L, %L)::text $q$,
    p_revision, p_submitted, pg_temp.h(p_body)))
$$;
CREATE FUNCTION pg_temp.publish(p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM collaboration.publish_live_state(''doc-a'', %L, %L)',
    (SELECT write_token FROM collaboration.live_state WHERE document_id = 'doc-a'), repeat(p_body,64)))
$$;

SELECT is(pg_temp.guard(NULL, 'd'), 'ZD422: invalid input', 'guard requires a revision');
SELECT is(pg_temp.publish('d'), 'accepted', 'A is live');
SELECT is(pg_temp.guard(1, 'd'), 'ZD409: conflict', 'no saved revision');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64),
  repeat('b',64)), 'reserved', 'A saved at 1');
SELECT is(pg_temp.guard(1, 'd'), 'ZD409: conflict', 'matching saved and live A are private');
SELECT is(pg_temp.guard(1, 'd', true), 'ZD409: conflict', 'not yet submitted');
SELECT is(pg_temp.guard(1, 'e'), 'ZD409: conflict', 'wrong hash');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'request starts with A at 1');
SELECT is(pg_temp.publish('e'), 'accepted', 'B published');
SELECT is(pg_temp.guard(1, 'd'), 'ZD409: conflict', 'A no longer live');
SELECT is(pg_temp.guard(1, 'e'), 'ZD409: conflict', 'B not yet saved');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c',64), p_predecessor => repeat('b',64)),
    1, repeat('d',64), repeat('e',64), repeat('c',64)), 'reserved', 'B saved at 2');
SELECT is(pg_temp.publish('d'), 'accepted', 'A returns');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9',64), p_predecessor => repeat('c',64)),
    2, repeat('e',64), repeat('d',64), repeat('9',64)), 'reserved', 'A saved at 3');
SELECT is(pg_temp.guard(1, 'd'), 'ZD409: conflict', 'A at 1 is stale even with identical text');
SELECT is(pg_temp.guard(3, 'd'), 'ZD409: conflict', 'current A at 3 is private until a submission is recorded');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'the frozen submission is A at 1');
SELECT is(pg_temp.guard(3, 'd'), 'ZD409: conflict', 'live A at 3 is no longer the shown state');
SELECT is(pg_temp.guard(3, 'd', true), 'ZD409: conflict', 'a submission is a specific revision');
SELECT is(pg_temp.guard(1, 'd', true), 'true', 'active submission at 1');
SELECT is((SELECT count(*) FROM collaboration.comment_thread WHERE document_id = 'doc-a'), 0::bigint,
  'checking the pair never creates a thread');
SELECT * FROM finish();
ROLLBACK;
