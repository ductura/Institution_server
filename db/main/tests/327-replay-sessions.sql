-- REPRO-SESIJE-SRV: the writing sessions of a record (20261221800000).
-- Acceptance: (1) app.read_replay_sessions answers, for every segment of the
-- record up to its cut, the session the client named and the whole UTC minute
-- the server accepted it in, in chain order; (2) the owner and the teacher
-- read the same rows, anyone else none, as for a missing document, and the
-- teacher's read is logged in audit.access_log as replay; (3) the submission
-- cuts the read; (4) nothing is written to the record: no right on a table
-- changes and the helper is not the web role's. Every person, document and
-- text below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- What a reader gets: "first letter of the segment hash:session", in order, or "-".
CREATE FUNCTION pg_temp.sessions(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || session_id,
      ',' ORDER BY ordinality), '-') FROM app.read_replay_sessions(%L) WITH ORDINALITY $q$, p_document))
$$;
CREATE FUNCTION pg_temp.replay_log() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(format('%s|%s|%s|%s', l.document_id, o.name, r.name, l.reader_role)
                             ORDER BY l.document_id, r.name), '{}')
    FROM audit.access_log l
    JOIN ref o ON o.val = l.owner_id::text
    JOIN ref r ON r.val = l.reader_id::text
   WHERE l.surface = 'replay'
$$;
CREATE FUNCTION pg_temp.req() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.replay_segment_sessions(text,text[])'::regprocedure),
  'ductus_evidence|t|s|t', 'the helper: evidence owner, SECURITY DEFINER, STABLE, empty search_path');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_replay_sessions(text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.read_replay_sessions(text)', 'app.replay_segment_sessions(text,text[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.read_replay_sessions(text)'), ('ductus_identity app.read_replay_sessions(text)'),
            ('ductus_identity app.replay_segment_sessions(text,text[])'),
            ('ductus_evidence app.replay_segment_sessions(text,text[])') $$,
  'the web role executes the read, never the helper; the owners besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.segment', p) $$,
  'no runtime role writes evidence.segment directly; the read adds no right');

-- 1. A record of no segment has no session. Discard its opening so it cannot
-- satisfy the log assertions for either reader below.
SAVEPOINT empty_record;
SELECT is(pg_temp.sessions(a.name), '-', a.name || ' reads no session of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

ROLLBACK TO SAVEPOINT empty_record;

-- 2. Three segments: the first opening (session a), a second (b), the first again (a).
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64)), 'reserved', 'fixture: segment 1 of session a');
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64), p_session => 'capture-session-b'),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: segment 2 of session b');
-- The submission of revision 2 is asked for before segment 3; it is recorded in 4.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested',
  'fixture: the submission of revision 2 is requested');
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('f', 64), repeat('9', 64)), 'reserved', 'fixture: segment 3 of session a');

-- R-132: exercise the arrivals reader before any other replay can log this opening.
SAVEPOINT arrivals;
CREATE FUNCTION pg_temp.arrivals(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT count(received_offline)::text
    FROM app.read_replay_sessions_with_arrivals('doc-a') $q$)
$$;
SELECT is(pg_temp.arrivals('ana'), '3', 'the owner sees the three arrival flags');
SELECT is(pg_temp.arrivals('dora'), '0', 'a classmate sees no arrival flags');
SELECT is(pg_temp.replay_log(), ARRAY[]::text[], 'neither the owner nor the refused reads log a replay');
SELECT is(pg_temp.arrivals('vesna'), '0', 'the teacher sees no arrival flags before the submission is recorded');
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'], 'the empty authorized arrival visit is logged');
-- The three fixture segments were recorded long before they were accepted; this one within the
-- minute. The flags must tell them apart, so an answer that is the same for every segment fails.
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-4',
    pg_temp.descriptor(p_segment => 'segment-a-4', p_sequence_from => 4, p_sequence_to => 4,
                       p_hash => repeat('7', 64), p_predecessor => repeat('9', 64))
      || jsonb_build_object('observedStartedAt', m.minute, 'observedEndedAt', m.minute),
    3, repeat('f', 64), repeat('8', 64), repeat('7', 64)), 'reserved', 'fixture: segment 4, accepted as it was recorded')
FROM (SELECT to_char(date_trunc('minute', now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')) AS m (minute);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(left(segment_hash, 1) || '=' || received_offline::text, ',' ORDER BY ordinality)
    FROM app.read_replay_sessions_with_arrivals('doc-a') WITH ORDINALITY $$),
  'b=true,c=true,9=true,7=false', 'the owner reads each segment''s own flag: late for the first three, not for the fourth');
SELECT is(pg_temp.arrivals('vesna'), '0', 'the teacher sees neither late nor timely private arrivals');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.sha(repeat('e', 64)))), 'recorded', 'arrivals fixture: the earlier submission is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Dopuni uvod.', NULL) $$),
  'returned', 'arrivals fixture: the earlier submission is returned');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 4) $$), 'requested',
  'arrivals fixture: revision 4 is requested');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 4),
  pg_temp.sha(repeat('8', 64)))), 'recorded', 'arrivals fixture: revision 4 is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(left(segment_hash, 1) || '=' || received_offline::text, ',' ORDER BY ordinality)
    FROM app.read_replay_sessions_with_arrivals('doc-a') WITH ORDINALITY $$),
  'b=true,c=true,9=true,7=false', 'the teacher sees both late and timely flags once revision 4 is submitted');
ROLLBACK TO SAVEPOINT arrivals;

-- 3. The read: the owner and the teacher, nobody else.
SELECT is(pg_temp.sessions('ana'), 'b:capture-session-a,c:capture-session-b,9:capture-session-a',
  'the owner reads every segment with its session, in chain order');
SAVEPOINT private_sessions;
SELECT is(pg_temp.sessions('vesna'), '-', 'the teacher sees no sessions of the private draft');
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'], 'the authorized session visit is logged without showing data');
ROLLBACK TO SAVEPOINT private_sessions;
-- The commit reads clock_timestamp() and now() is the start of this transaction, so the test
-- may cross a full minute: the minute lies from that of now() to that of the read. The next
-- test holds it to the stored minute of its own segment.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(DISTINCT (
      s.accepted_at ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$'
      AND s.accepted_at::timestamptz BETWEEN pg_catalog.date_trunc('minute', pg_catalog.now())
                                         AND pg_catalog.clock_timestamp())::text, ',')
    FROM app.read_replay_sessions('doc-a') s $$),
  'true', 'the owner reads the whole UTC minute the server accepted each segment in, as a receipt''s acceptedAt');
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$
    SELECT string_agg((s.session_id = x.session_id AND x.accepted_at = pg_catalog.to_char(
             s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"'))::text, ',' ORDER BY s.sequence_from)
      FROM evidence.segment s
      JOIN app.replay_segment_sessions('doc-a', ARRAY[repeat('b', 64), repeat('c', 64), repeat('9', 64)]) x
        ON x.segment_hash = s.segment_hash
     WHERE s.document_id = 'doc-a' $$),
  'true,true,true', 'each row is the stored session and acceptance minute of its segment');
SELECT is(pg_temp.sessions(a.name), '-', a.name || ' reads no session of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.sessions('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no session');
SELECT is(pg_temp.sessions(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.sessions('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);
SELECT is(pg_temp.replay_log(), ARRAY[]::text[], 'the owner and the refused reads do not log a replay');
-- The helper answers only the caller's institution's segments of the document named.
SELECT is(pg_temp.ask_as('ductus_identity', 'tomo', $$ SELECT count(*)::text
    FROM app.replay_segment_sessions('doc-a', ARRAY[repeat('b', 64)]) $$), '0',
  'the helper stays in the session''s institution: an actor of another institution gets no row');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT count(*)::text
    FROM app.replay_segment_sessions('doc-b', ARRAY[repeat('b', 64)]) $$), '0',
  'a hash of another document''s record is no row of this one');

-- 4. The submission of revision 2 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.sha(repeat('e', 64)))), 'recorded', 'fixture: the submission of revision 2 is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(received_offline)::text
  FROM app.read_replay_sessions_with_arrivals('doc-a') $$),
  '2', 'the teacher sees the submitted arrival flags only');
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'], 'the arrivals read logs one teacher opening');
SELECT is(pg_temp.sessions(a.name), 'b:capture-session-a,c:capture-session-b',
  a.name || ' reads only the sessions up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'], 'another opening in the same interval is deduplicated');

-- R-132: same cut and viewers. The helper is private to the two owner roles.
SELECT ok(NOT has_function_privilege('ductus_app', 'app.replay_arrival_flags(text,text[])', 'EXECUTE'),
  'the web role cannot query arrival flags directly');
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(left(segment_hash, 1), ',' ORDER BY ordinality)
  FROM app.read_replay_sessions_with_arrivals('doc-a') WITH ORDINALITY
  WHERE received_offline IS NOT NULL AND accepted_at ~ ':00[.]000Z$' $$),
  'b,c', a.name || ' reads arrival flags only through the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*)::text FROM app.read_replay_sessions_with_arrivals('doc-a') $$),
  '0', a.name || ' sees no arrivals')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM app.read_replay_sessions_with_arrivals('doc-a') $$),
  'ZD401: not authenticated', 'no arrivals without a session');

SELECT * FROM finish();
ROLLBACK;
