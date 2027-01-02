-- SRV-VRACANJE-VERZIJE-DNEVNIK: the restores of a replay record (20261223810000).
-- Acceptance: (1) app.read_replay_restores answers, for every segment of the
-- record up to its cut whose revision evidence.revision_restore records as a
-- restore, that revision and the revision restored from, and nothing for a
-- segment that restored nothing; (2) the owner and the teacher read the same
-- rows, anyone else none, as for a missing document, and the teacher's read is
-- logged in audit.access_log as replay; (3) the submission cuts the read; (4)
-- nothing is written to the record: no right on a table changes and the helper
-- is not the web role's. Every person, document, text and hash below is
-- invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- What a reader gets: "first letter of the segment hash:revision<restored from", in order, or "-".
CREATE FUNCTION pg_temp.restores(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || revision
      || '<' || restored_from_revision, ',' ORDER BY ordinality), '-')
      FROM app.read_replay_restores(%L) WITH ORDINALITY $q$, p_document))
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
-- Ana commits revision p_revision from text p_from to text p_to (letters).
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text,
                               p_predecessor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END),
    p_revision - 1, repeat(p_from, 64), repeat(p_to, 64), repeat(p_segment_hash, 64))
$$;
CREATE FUNCTION pg_temp.record_restore(p_from bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    $q$ SELECT string_agg(outcome || coalesce('@' || revision, ''), ',')
          FROM app.record_revision_restore('doc-a', %L::bigint) $q$, p_from))
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.replay_restore_marks(text,text[])'::regprocedure),
  'ductus_evidence|t|s|t', 'the helper: evidence owner, SECURITY DEFINER, STABLE, empty search_path');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_replay_restores(text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.read_replay_restores(text)', 'app.replay_restore_marks(text,text[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.read_replay_restores(text)'), ('ductus_identity app.read_replay_restores(text)'),
            ('ductus_identity app.replay_restore_marks(text,text[])'),
            ('ductus_evidence app.replay_restore_marks(text,text[])') $$,
  'the web role executes the read, never the helper; the owners besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['evidence.segment', 'evidence.revision_restore']) t
      CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role writes evidence.segment or evidence.revision_restore directly; the read adds no right');

-- 1. A record of no segment has no restore.
SELECT is(pg_temp.restores(a.name), '-', a.name || ' reads no restore of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2. Revision 1 types text d, revision 2 text e, revision 3 puts text d back.
SELECT is(pg_temp.commit(1, 'a', 'd', 'b', NULL), 'reserved', 'fixture: revision 1 (text d)');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c', 'b'), 'reserved', 'fixture: revision 2 (text e)');
-- The submission of revision 3 is asked for before revision 4; it is recorded in 5.
SELECT is(pg_temp.commit(3, 'e', 'd', '7', 'c'), 'reserved', 'fixture: revision 3 puts text d back');
SELECT is(pg_temp.restores(a.name), '-', a.name || ' reads no restore before the owner records one')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.record_restore(1), 'recorded@3', 'fixture: Ana records revision 3 as the restore of revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
-- Revision 4 types text e again and is recorded as the restore of revision 2.
SELECT is(pg_temp.commit(4, 'd', 'e', '8', '7'), 'reserved', 'fixture: revision 4 puts text e back');
SELECT is(pg_temp.record_restore(2), 'recorded@4', 'fixture: Ana records revision 4 as the restore of revision 2');

-- 3. The read: the owner and the teacher, nobody else.
SELECT is(pg_temp.restores('ana'), '7:3<1,8:4<2', 'the owner reads both restores with their exact segments');
SELECT is(pg_temp.restores('vesna'), '-', 'a pending request gives the teacher no restores');
SELECT is(pg_temp.restores(a.name), '-', a.name || ' reads no restore of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.restores('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no restore');
SELECT is(pg_temp.restores(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.restores('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'],
  'the eligible teacher opening is audited even though private evidence is withheld');
-- The helper answers only the caller's institution's segments of the document named.
SELECT is(pg_temp.ask_as('ductus_identity', 'tomo', $$ SELECT count(*)::text
    FROM app.replay_restore_marks('doc-a', ARRAY[repeat('7', 64)]) $$), '0',
  'the helper stays in the session''s institution: an actor of another institution gets no row');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT count(*)::text
    FROM app.replay_restore_marks('doc-b', ARRAY[repeat('7', 64)]) $$), '0',
  'a hash of another document''s record is no row of this one');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT count(*)::text
    FROM app.replay_restore_marks('doc-a', ARRAY[repeat('b', 64), repeat('c', 64)]) $$), '0',
  'a segment whose revision restored nothing is no row');

-- 4. The submission of revision 3 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.sha(repeat('d', 64)))), 'recorded', 'fixture: the submission of revision 3 is recorded');
SELECT is(pg_temp.restores(a.name), '7:3<1',
  a.name || ' reads only the restores up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'],
  'the teacher''s submitted read reuses the replay audit window, without adding an owner or outsider row');

SELECT * FROM finish();
ROLLBACK;
