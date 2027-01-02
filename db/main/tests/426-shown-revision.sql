-- Synthetic A -> B -> A, interrupted publication and a frozen submission.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.bound(p_actor text, p_body text, p_submitted boolean DEFAULT false)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(CASE WHEN outcome <> 'found' THEN outcome
                               WHEN shown THEN kind || ':' || revision ELSE '-' END, ',' ORDER BY n)
          FROM app.read_shown_versions('doc-a', %L, %L) WITH ORDINALITY
            AS v (outcome, kind, revision, saved_minute, after_deadline, restored_from_revision, shown, n) $q$,
    p_submitted, pg_temp.h(p_body)))
$$;
CREATE FUNCTION pg_temp.publish(p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM collaboration.publish_live_state(''doc-a'', %L, %L)',
    (SELECT write_token FROM collaboration.live_state WHERE document_id = 'doc-a'), repeat(p_body,64)))
$$;

SELECT is(pg_temp.bound('ana', 'a'), 'empty', 'revision zero has no visible point');
SELECT is((SELECT count(*) FROM audit.access_log WHERE document_id = 'doc-a'), 0::bigint,
  'reading own versions writes no access row');
SELECT is(pg_temp.publish('d'), 'accepted', 'A is live before it is saved');
SELECT is(pg_temp.bound('vesna', 'd'), 'empty', 'a live-only draft has no saved revision');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64),
  repeat('b',64)), 'reserved', 'A committed at revision 1');
SELECT is(pg_temp.bound('vesna', 'd'), 'empty', 'even an exact hash cannot confirm a private checkpoint');
SELECT is(pg_temp.bound('ana', 'd'), 'checkpoint:1', 'author sees matching point 1');
SELECT is(pg_temp.bound('ana', 'd', true), '-', 'a live draft is no submission');
SELECT is(pg_temp.bound(a.name, 'd'), 'not_found', a.name || ' cannot confirm a hash')
FROM (VALUES ('dora'), ('marko'), ('tomo'), ('petra')) AS a(name);
SELECT is(pg_temp.bound('anon', 'd'), 'ZD401: not authenticated', 'no anonymous read');
SELECT is((SELECT array_agg(format('%s|%s|%s|%s', o.name, r.name, l.reader_role, l.surface))
             FROM audit.access_log l
             JOIN ref o ON o.val = l.owner_id::text
             JOIN ref r ON r.val = l.reader_id::text
            WHERE l.document_id = 'doc-a'), ARRAY['ana|vesna|teacher|replay'],
  'only the teacher reads are logged, once per interval, as replay');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'request freezes revision 1 only when recorded');
SELECT is(pg_temp.publish('e'), 'accepted', 'B published');
SELECT is(pg_temp.bound('ana', 'd'), '-', 'matching checkpoint alone cannot bind a stale view');
SELECT is(pg_temp.bound('vesna', 'd'), 'empty', 'no private checkpoint is confirmed while submission is pending');
SELECT is(pg_temp.bound('ana', 'e'), '-', 'matching live view alone cannot bind a pending save');
SELECT is(pg_temp.bound('vesna', 'e'), 'empty', 'no private checkpoint is confirmed while submission is pending');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c',64), p_predecessor => repeat('b',64)),
    1, repeat('d',64), repeat('e',64), repeat('c',64)), 'reserved', 'B committed');
SELECT is(pg_temp.bound('ana', 'e'), 'checkpoint:2,-', 'B confirmed');
SELECT is(pg_temp.bound('vesna', 'e'), 'empty', 'no private checkpoint is confirmed while submission is pending');
SELECT is(pg_temp.publish('d'), 'accepted', 'A returns');
SELECT is(pg_temp.bound('ana', 'd'), '-,-', 'never bind historical A while B remains the head');
SELECT is(pg_temp.bound('vesna', 'd'), 'empty', 'no private checkpoint is confirmed while submission is pending');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9',64), p_predecessor => repeat('c',64)),
    2, repeat('e',64), repeat('d',64), repeat('9',64)), 'reserved', 'new A committed');
SELECT is(pg_temp.bound('ana', 'd'), 'checkpoint:3,-,-', 'A binds current 3 only, not 1 or 2');
SELECT is(pg_temp.bound('vesna', 'd'), 'empty', 'no private checkpoint is confirmed while submission is pending');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'the submission is revision 1');
SELECT is(pg_temp.bound('vesna', 'd'), '-,-', 'the same bytes cannot turn a submission into a live checkpoint');
SELECT is(pg_temp.bound('vesna', 'd', true), 'submission:1,-', 'frozen version only, no later checkpoints');
SELECT is(pg_temp.bound('vesna', 'e', true), '-,-', 'a different hash confirms nothing');
SELECT ok(NOT has_function_privilege('ductus_app','app.shown_checkpoint_matches(text,bigint,boolean,text)','EXECUTE'),
  'web role cannot run the internal predicate');
SELECT * FROM finish();
ROLLBACK;
