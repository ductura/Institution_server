-- R-169: the UTC offset of the student's device in a replay record
-- (20261231050000). Acceptance: (1) app.read_replay_device_offsets answers
-- exactly the segments of the record up to its cut whose commit stated an
-- offset, with its minutes, and nothing for the others; (2) the order is that
-- of the sequence numbers whatever the offsets say; (3) the owner and the
-- teacher read the same rows, anyone else none, as for a missing document, and
-- the teacher's read is logged in audit.access_log as replay; (4) the
-- submission cuts the read, and a record whose head is not its last segment
-- has no rows; (5) the read adds no right on a table and the helper is not the
-- web role's. Every person, document, text and hash below is invented; the
-- documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- What a reader gets: "first letter of the segment hash:minutes:who stated it", in order, or "-".
CREATE FUNCTION pg_temp.stated(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || utc_offset_minutes || ':' || stated_by,
      ',' ORDER BY ordinality), '-')
      FROM app.read_replay_device_offsets(%L) WITH ORDINALITY $q$, p_document))
$$;
CREATE FUNCTION pg_temp.replay_log() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(format('%s|%s|%s|%s', l.document_id, o.name, r.name, l.reader_role)
                             ORDER BY l.document_id, r.name), '{}')
    FROM audit.access_log l
    JOIN ref o ON o.val = l.owner_id::text
    JOIN ref r ON r.val = l.reader_id::text
   WHERE l.surface = 'replay'
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters), with an offset or, for NULL, without.
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text,
                               p_predecessor text, p_offset integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, false, %L::integer)',
    'pkg-a', 'request-' || p_revision, p_revision - 1, pg_temp.sha(repeat(p_from, 64)), pg_temp.sha(repeat(p_to, 64)),
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END)::text,
    repeat(p_segment_hash, 64), 'synthetic://pkg-a/request-' || p_revision, repeat(p_to, 64), p_offset))
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.replay_device_offset_marks(text,text[])'::regprocedure),
  'ductus_evidence|t|s|t', 'the helper: evidence owner, SECURITY DEFINER, STABLE, empty search_path');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_replay_device_offsets(text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT is(pg_get_function_result('app.read_replay_device_offsets(text)'::regprocedure),
  'TABLE(segment_hash text, utc_offset_minutes integer, stated_by text)',
  'the read answers the segment, its offset and who stated it, nothing more');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.read_replay_device_offsets(text)',
                              'app.replay_device_offset_marks(text,text[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.read_replay_device_offsets(text)'),
            ('ductus_identity app.read_replay_device_offsets(text)'),
            ('ductus_identity app.replay_device_offset_marks(text,text[])'),
            ('ductus_evidence app.replay_device_offset_marks(text,text[])') $$,
  'the web role executes the read, never the helper; the owners besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.device_utc_offset', p) $$,
  'no runtime role reads or writes the table directly; the read adds no right');

-- 1. A record of no segment, then one whose commits state no offset.
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no offset of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(p_segment => 'segment-a-1', p_hash => repeat('b', 64)),
    0, repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'fixture: revision 1 of a client that knows no offset');
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no offset of an older record')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2. Revisions 2 and 4 state an offset, revision 3 does not; revision 4 comes
-- from a zone fourteen hours behind revision 2.
SELECT is(pg_temp.commit(2, 'd', 'e', 'c', 'b', 120), 'reserved', 'fixture: revision 2 two hours ahead of UTC');
SELECT is(pg_temp.commit(3, 'e', 'f', '7', 'c', NULL), 'reserved', 'fixture: revision 3 without an offset');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
SELECT is(pg_temp.commit(4, 'f', 'e', '8', '7', -720), 'reserved', 'fixture: revision 4 twelve hours behind UTC');

-- 3. The read: the owner and the teacher, nobody else.
SELECT is(pg_temp.stated(a.name), 'c:120:client,8:-720:client',
  a.name || ' reads each segment whose commit stated an offset, in order, and no other')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no offset of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.stated('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no offset');
SELECT is(pg_temp.stated(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.stated('anon', ''), 'ZD401: not authenticated', 'and learns nothing of an id either');
SELECT is(pg_temp.stated('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'],
  'the teacher''s read is logged in audit.access_log as replay; the owner''s and every refused read are not');
-- The helper answers only the caller's institution's segments of the document named.
SELECT is(pg_temp.ask_as('ductus_identity', c.actor, format($$ SELECT count(*)::text
    FROM app.replay_device_offset_marks(%L, ARRAY[repeat(%L, 64)]) $$, c.document, c.hash)), c.answer, c.label)
FROM (VALUES
  ('ana', 'doc-a', 'c', '1', 'the helper answers a segment with an offset'),
  ('ana', 'doc-a', '7', '0', 'a segment without an offset is no row'),
  ('ana', 'doc-b', 'c', '0', 'a hash of another document''s record is no row of this one'),
  ('tomo', 'doc-a', 'c', '0', 'an actor of another institution gets no row')
) AS c (actor, document, hash, answer, label);

-- A record whose head is not its last segment has no rows.
SAVEPOINT head;
SET LOCAL session_replication_role = replica;
UPDATE evidence.package SET head_segment_hash = repeat('9', 64) WHERE id = 'pkg-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.stated('ana'), '-', 'no offset of a record whose head is another segment');
ROLLBACK TO SAVEPOINT head;

-- 4. The submission of revision 3 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'),
  pg_temp.sha(repeat('f', 64)))), 'recorded', 'fixture: the submission of revision 3 is recorded');
SELECT is(pg_temp.stated(a.name), 'c:120:client', a.name || ' reads only the offsets up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

SELECT * FROM finish();
ROLLBACK;
