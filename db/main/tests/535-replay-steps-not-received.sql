-- OPORAVAK-SLANJA (2a-3): the client's statement of a segment in a replay
-- record (20261229160000). Acceptance: (1) app.read_replay_steps_not_received
-- answers exactly the segments of the record up to its cut whose commit
-- carried the statement, and nothing for the others; (2) the owner and the
-- teacher read the same rows, anyone else none, as for a missing document, and
-- the teacher's read is logged in audit.access_log as replay; (3) the
-- submission cuts the read; (4) the read adds no right on a table and the
-- helper is not the web role's. Every person, document, text and hash below is
-- invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- What a reader gets: "first letter of the segment hash:who stated it", in order, or "-".
CREATE FUNCTION pg_temp.stated(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || stated_by,
      ',' ORDER BY ordinality), '-')
      FROM app.read_replay_steps_not_received(%L) WITH ORDINALITY $q$, p_document))
$$;
CREATE FUNCTION pg_temp.replay_log() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(format('%s|%s|%s|%s', l.document_id, o.name, r.name, l.reader_role)
                             ORDER BY l.document_id, r.name), '{}')
    FROM audit.access_log l
    JOIN ref o ON o.val = l.owner_id::text
    JOIN ref r ON r.val = l.reader_id::text
   WHERE l.surface = 'replay'
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters), with or without the statement.
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text,
                               p_predecessor text, p_mark boolean, p_cause text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, %L::boolean, %L::text)',
    'pkg-a', 'request-' || p_revision, p_revision - 1, pg_temp.sha(repeat(p_from, 64)), pg_temp.sha(repeat(p_to, 64)),
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END)::text,
    repeat(p_segment_hash, 64), 'synthetic://pkg-a/request-' || p_revision, repeat(p_to, 64), p_mark, p_cause))
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.replay_steps_not_received_marks(text,text[])'::regprocedure),
  'ductus_evidence|t|s|t', 'the helper: evidence owner, SECURITY DEFINER, STABLE, empty search_path');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_replay_steps_not_received(text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT is(pg_get_function_result('app.read_replay_steps_not_received(text)'::regprocedure),
  'TABLE(segment_hash text, stated_by text, interruption_cause text)',
  'the read answers the segment, who stated it and the cause they stated, nothing more');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.read_replay_steps_not_received(text)',
                              'app.replay_steps_not_received_marks(text,text[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.read_replay_steps_not_received(text)'),
            ('ductus_identity app.read_replay_steps_not_received(text)'),
            ('ductus_identity app.replay_steps_not_received_marks(text,text[])'),
            ('ductus_evidence app.replay_steps_not_received_marks(text,text[])') $$,
  'the web role executes the read, never the helper; the owners besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.steps_not_received', p) $$,
  'no runtime role reads or writes the table directly; the read adds no right');

-- 1. A record of no segment, then one whose commits carry no statement.
SAVEPOINT empty_record;
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no statement of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
ROLLBACK TO SAVEPOINT empty_record;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(p_segment => 'segment-a-1', p_hash => repeat('b', 64)),
    0, repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'fixture: revision 1 of a client that knows no statement');
SAVEPOINT old_record;
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no statement of an older record')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
ROLLBACK TO SAVEPOINT old_record;

-- 2. Revisions 2 and 4 carry the statement, revision 3 does not.
SELECT is(pg_temp.commit(2, 'd', 'e', 'c', 'b', true), 'reserved', 'fixture: revision 2 with the statement');
SELECT is(pg_temp.commit(3, 'e', 'f', '7', 'c', false), 'reserved', 'fixture: revision 3 without it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
SELECT is(pg_temp.commit(4, 'f', 'e', '8', '7', true, 'offline'), 'reserved',
  'fixture: revision 4 with the statement and its cause (R-143)');

-- 3. The read: the owner and the teacher, nobody else.
SELECT is(pg_temp.stated('ana'), 'c:client,8:client',
  'the owner reads each segment whose commit carried the statement, in order, and no other');
SAVEPOINT private_steps;
SELECT is(pg_temp.stated('vesna'), '-', 'the teacher sees no statement before the submission is recorded');
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'], 'the empty authorized visit is logged');
ROLLBACK TO SAVEPOINT private_steps;
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no statement of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.stated('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no statement');
SELECT is(pg_temp.stated(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.stated('anon', ''), 'ZD401: not authenticated', 'and learns nothing of an id either');
SELECT is(pg_temp.stated('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);
SELECT is(pg_temp.replay_log(), ARRAY[]::text[], 'the owner and the refused reads do not log a replay');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(left(segment_hash, 1) || ':' || coalesce(interruption_cause, '-'), ',')
    FROM app.read_replay_steps_not_received('doc-a') $$), 'c:-,8:offline', 'the owner reads the cause where the client stated one, NULL elsewhere (R-143)');
-- The helper answers only the caller's institution's segments of the document named.
SELECT is(pg_temp.ask_as('ductus_identity', c.actor, format($$ SELECT count(*)::text
    FROM app.replay_steps_not_received_marks(%L, ARRAY[repeat(%L, 64)]) $$, c.document, c.hash)), c.answer, c.label)
FROM (VALUES
  ('ana', 'doc-a', 'c', '1', 'the helper answers a segment with the statement'),
  ('ana', 'doc-a', '7', '0', 'a segment without the statement is no row'),
  ('ana', 'doc-b', 'c', '0', 'a hash of another document''s record is no row of this one'),
  ('tomo', 'doc-a', 'c', '0', 'an actor of another institution gets no row')
) AS c (actor, document, hash, answer, label);

-- 4. The submission of revision 3 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'),
  pg_temp.sha(repeat('f', 64)))), 'recorded', 'fixture: the submission of revision 3 is recorded');
SELECT is(pg_temp.stated(a.name), 'c:client', a.name || ' reads only the statements up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(left(segment_hash, 1) || ':' || coalesce(interruption_cause, '-'), ',')
    FROM app.read_replay_steps_not_received('doc-a') $$), 'c:-', 'the teacher sees only the submitted interruption information');
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'],
  'the teacher''s reads of the submission log one replay opening');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Dopuni uvod.', NULL) $$),
  'returned', 'fixture: the submission of revision 3 is returned');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 4) $$), 'requested',
  'fixture: the submission of revision 4 is requested');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 4),
  pg_temp.sha(repeat('e', 64)))), 'recorded', 'fixture: the submission of revision 4 is recorded');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(left(segment_hash, 1) || ':' || coalesce(interruption_cause, '-'), ',' ORDER BY ordinality)
    FROM app.read_replay_steps_not_received('doc-a') WITH ORDINALITY $$),
  'c:-,8:offline', 'the teacher sees the stated interruption cause once revision 4 is submitted');

SELECT * FROM finish();
ROLLBACK;
