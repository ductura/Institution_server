-- SRV-PRIJEDLOG-DNEVNIK: the accepted teacher's suggestions of a record, as
-- events of the writing log (20261223750000). Acceptance: (1)
-- app.read_replay_suggestions answers, for a listed segment whose revision
-- holds a bound application of an accepted suggestion with exactly the
-- canonical hashes of that revision and of the one before, the segment, the
-- suggestion, the author's role (never the author), the anchor, the revision
-- and the revision before it ("before the suggestion"); (2) the owner and the
-- teacher read the same rows, anyone else none, as for a missing document,
-- and the teacher's read is logged in audit.access_log as replay; (3) an
-- unbound, pending, rejected or mismatched application is no event; a private
-- candidate whose exact receipt still awaits signature is no event either;
-- signing a different receipt cannot publish it, and historical signing
-- publishes the original candidate without a new binding; (4) the
-- submission cuts the read; (5) nothing is written: no right on a table
-- changes and the helper is not the web role's. Every person, document and
-- text below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

-- What a reader gets: "segment letter:suggestion:role:revision:before:quote", in order, or "-".
CREATE FUNCTION pg_temp.events(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(format('%%s:%%s:%%s:%%s:%%s:%%s',
      left(segment_hash, 1), right(suggestion_id::text, 2), author_role, revision, before_revision,
      anchor->>'quote'), ',' ORDER BY ordinality), '-') FROM app.read_replay_suggestions(%L) WITH ORDINALITY $q$,
    p_document))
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
-- A stored suggestion of Vesna on Ana's doc-a, in a given state, with its
-- application bound to a revision with the given hashes. The id ends in p_tag.
CREATE FUNCTION pg_temp.applied(p_tag text, p_state text, p_revision bigint, p_base text, p_result text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO collaboration.suggestion
    (id, institution_id, assignment_id, owner_id, author_id, document_id, anchor, text, base_hash, state, decided_at)
  VALUES (('00000000-0000-4000-8000-0000000000' || p_tag)::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'),
          pg_temp.id('ana'), pg_temp.id('vesna'), 'doc-a',
          jsonb_build_object('nodeId', '0f1e2d3c-4b5a-4968-8776-655443322110', 'quote', 'tri trga', 'prefix', 'ima ', 'suffix', '.',
                             'startHint', 20, 'endHint', 28),
          'četiri trga', p_base, p_state, CASE WHEN p_state <> 'pending' THEN now() END);
  INSERT INTO collaboration.suggestion_application
    (suggestion_id, institution_id, document_id, base_hash, result_hash, node_id, range_start, range_end,
     revision, bound_at)
  VALUES (('00000000-0000-4000-8000-0000000000' || p_tag)::uuid, pg_temp.id('fak_a'), 'doc-a', p_base, p_result,
          '0f1e2d3c-4b5a-4968-8776-655443322110', 20, 31, p_revision, CASE WHEN p_revision IS NOT NULL THEN now() END);
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.replay_segment_revisions(text,text[])'::regprocedure),
  'ductus_evidence|t|s|t', 'the helper: evidence owner, SECURITY DEFINER, STABLE, empty search_path');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_replay_suggestions(text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['app.read_replay_suggestions(text)', 'app.replay_segment_revisions(text,text[])']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app app.read_replay_suggestions(text)'), ('ductus_identity app.read_replay_suggestions(text)'),
            ('ductus_identity app.replay_segment_revisions(text,text[])'),
            ('ductus_evidence app.replay_segment_revisions(text,text[])') $$,
  'the web role executes the read, never the helper; the owners besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                         'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['collaboration.suggestion_application', 'collaboration.suggestion',
                              'evidence.segment', 'evidence.document_revision']) t
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, t, p)
        -- The web role's reads of the record stay as they were, under RLS.
        AND NOT (r = 'ductus_app' AND t LIKE 'evidence.%' AND p = 'SELECT') $$,
  'no runtime role reaches the applications, the suggestions or the record directly; the read adds no right');

-- 1. A record of no segment has no event.
SELECT is(pg_temp.events(a.name), '-', a.name || ' reads no event of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2. Three segments: revision 1 (a to d), 2 (d to e), 3 (e to f).
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64)), 'reserved', 'fixture: segment 1, revision 1');
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: segment 2, revision 2');
-- The submission of revision 2 is asked for before segment 3; it is recorded in 5.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested',
  'fixture: the submission of revision 2 is requested');
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-3',
    pg_temp.descriptor(p_segment => 'segment-a-3', p_sequence_from => 3, p_sequence_to => 3,
                       p_hash => repeat('9', 64), p_predecessor => repeat('c', 64)),
    2, repeat('e', 64), repeat('f', 64), repeat('9', 64)), 'reserved', 'fixture: segment 3, revision 3');

-- The helper does not publish any of the still-pending revisions.
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$ SELECT count(*)::text
    FROM app.replay_segment_revisions('doc-a', ARRAY[repeat('b', 64), repeat('c', 64), repeat('9', 64)]) $$),
  '0', 'the replay helper hides every pending receipt');
SELECT is(pg_temp.ask_as('ductus_identity', 'tomo', $$ SELECT count(*)::text
    FROM app.replay_segment_revisions('doc-a', ARRAY[repeat('b', 64)]) $$), '0',
  'the helper stays in the session''s institution: an actor of another institution gets no row');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT count(*)::text
    FROM app.replay_segment_revisions('doc-b', ARRAY[repeat('b', 64)]) $$), '0',
  'a hash of another document''s record is no row of this one');

-- 3. Applications: a1 accepted and bound to revision 2 with its exact hashes;
-- a3 accepted and bound to revision 3; b1 rejected on revision 1; c1 accepted
-- but unbound; d1 pending (never bindable, here forced) on no revision.
SELECT pg_temp.applied('a1', 'accepted', 2, pg_temp.h('d'), pg_temp.h('e'));
SELECT pg_temp.applied('a3', 'accepted', 3, pg_temp.h('e'), pg_temp.h('f'));
SELECT pg_temp.applied('b1', 'rejected', 1, pg_temp.h('a'), pg_temp.h('d'));
SELECT pg_temp.applied('c1', 'accepted', NULL, pg_temp.h('d'), pg_temp.h('e'));
SELECT pg_temp.applied('d1', 'pending', NULL, pg_temp.h('a'), pg_temp.h('d'));

SELECT is(pg_temp.events(a.name), '-', a.name || ' reads no event for private candidates with pending receipts')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-1'), 'signed', 'an earlier revision is signed');
SELECT is(pg_temp.events(a.name), '-', a.name || ' cannot substitute an earlier signed receipt')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.call('tomo', 'pkg-b', 'r-foreign',
  pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1', p_hash => repeat('d', 64)),
  0, repeat('c', 64), repeat('e', 64), repeat('d', 64)), 'reserved', 'a foreign work commits the same result as revision 2');
SELECT is(pg_temp.sign_suggestion_receipt('tomo', 'r-foreign', 'pkg-b', 'suggestion-key-b'), 'signed',
  'the foreign work signs its own receipt');
SELECT is(pg_temp.events(a.name), '-', a.name || ' cannot substitute a foreign signed receipt with the same result')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-3'), 'signed', 'the later package head is signed first');
SELECT is(pg_temp.events('ana'), '9:a3:teacher:3:2:tri trga', 'Ana reads the signed head but not the pending historical candidate');
SELECT is(pg_temp.events('vesna'), '-', 'a signed editor receipt does not publish private replay events to Vesna');

-- Exercise the same signed-result controls under a real submission. Restore
-- the original pending request for the publication-boundary controls below.
SAVEPOINT submitted_replay;
SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.sha(repeat('e', 64)))) AS replay_p1 \gset
SELECT pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a','Dopuni odlomak.',NULL) $$) AS replay_returned \gset
SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$) AS replay_p2_requested \gset
SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 3), pg_temp.sha(repeat('f', 64)))) AS replay_p2 \gset
SELECT pg_temp.events('vesna') AS replay_head \gset
SELECT pg_temp.sign_suggestion_receipt('ana', 'r-2') AS replay_historical_signed \gset
SELECT pg_temp.events('vesna') AS replay_both \gset
ROLLBACK TO SAVEPOINT submitted_replay;
SELECT is(:'replay_p1'::text, 'recorded', 'fixture: Ana submits revision 2');
SELECT is(:'replay_returned'::text, 'returned', 'fixture: Vesna returns revision 2');
SELECT is(:'replay_p2_requested'::text, 'requested', 'fixture: Ana requests submission of revision 3');
SELECT is(:'replay_p2'::text, 'recorded', 'fixture: Ana submits revision 3');
SELECT is(:'replay_head'::text, '9:a3:teacher:3:2:tri trga', 'Vesna reads the submitted signed head but not the pending historical candidate');
SELECT is(:'replay_historical_signed'::text, 'signed', 'fixture: the historical target signs after submission');
SELECT is(:'replay_both'::text, 'c:a1:teacher:2:1:tri trga,9:a3:teacher:3:2:tri trga',
  'Vesna reads each bound accepted suggestion in the submitted text at its own segment');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-2'), 'signed', 'the exact historical target is signed after its head advanced');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-2'), 'already_signed', 'repeated attachment leaves the exact receipt signed once');
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$
    SELECT string_agg(format('%s:%s:%s', left(x.segment_hash, 1), x.revision,
             (x.base_hash = b.content_hash AND x.result_hash = r.content_hash)::text), ',' ORDER BY x.revision)
      FROM app.replay_segment_revisions('doc-a', ARRAY[repeat('b', 64), repeat('c', 64), repeat('9', 64)]) x
      JOIN evidence.document_revision r ON r.document_id = 'doc-a' AND r.revision = x.revision
      JOIN evidence.document_revision b ON b.document_id = 'doc-a' AND b.revision = x.revision - 1 $$),
  'b:1:true,c:2:true,9:3:true', 'each signed row is its own committed revision and stored canonical hashes');
SELECT is(pg_temp.events('ana'), 'c:a1:teacher:2:1:tri trga,9:a3:teacher:3:2:tri trga',
  'Ana reads each bound accepted suggestion at its segment, with the revision before it');
SELECT is(pg_temp.events('vesna'), '-', 'both signed events remain private before submission');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') r
    WHERE to_jsonb(r) ?| ARRAY['author_id', 'owner_id', 'text'] $$), '0',
  'the event names no author, owner or suggested text');
SELECT is(pg_temp.events(a.name), '-', a.name || ' reads no event of doc-a, as for a missing document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.events('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no event');
SELECT is(pg_temp.events(a.name), 'ZD401: not authenticated', a.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired')) AS a (name);
SELECT is(pg_temp.events('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);
SELECT is(pg_temp.replay_log(), ARRAY['doc-a|ana|vesna|teacher'],
  'the teacher''s read is logged in audit.access_log as replay; the owner''s and every refused read are not');

-- 4. Hashes that are not exactly the revision's are no event.
UPDATE collaboration.suggestion_application SET result_hash = pg_temp.h('0')
 WHERE suggestion_id = '00000000-0000-4000-8000-0000000000a3';
SELECT is(pg_temp.events('ana'), 'c:a1:teacher:2:1:tri trga', 'a result hash other than the revision''s is no event');
UPDATE collaboration.suggestion_application SET result_hash = pg_temp.h('f'), base_hash = pg_temp.h('d')
 WHERE suggestion_id = '00000000-0000-4000-8000-0000000000a3';
SELECT is(pg_temp.events('ana'), 'c:a1:teacher:2:1:tri trga', 'a base hash other than the revision before is no event');
UPDATE collaboration.suggestion_application SET base_hash = pg_temp.h('e')
 WHERE suggestion_id = '00000000-0000-4000-8000-0000000000a3';
UPDATE collaboration.suggestion SET state = 'rejected'
 WHERE id = '00000000-0000-4000-8000-0000000000a3';
SELECT is(pg_temp.events('ana'), 'c:a1:teacher:2:1:tri trga', 'a suggestion no longer accepted is no event');
UPDATE collaboration.suggestion SET state = 'accepted'
 WHERE id = '00000000-0000-4000-8000-0000000000a3';
SELECT is(pg_temp.events('ana'), 'c:a1:teacher:2:1:tri trga,9:a3:teacher:3:2:tri trga', 'restored, both again');

-- 5. The submission of revision 2 cuts the read.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.sha(repeat('e', 64)))), 'recorded', 'fixture: the submission of revision 2 is recorded');
SELECT is(pg_temp.events(a.name), 'c:a1:teacher:2:1:tri trga',
  a.name || ' reads only the events up to the submitted revision')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

SELECT * FROM finish();
ROLLBACK;
