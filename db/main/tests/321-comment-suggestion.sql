-- ED-D-PRIJEDLOG-SRV (ED-CIJELI): a comment that carries a text suggestion
-- (20261221710000). The teacher of the work opens a thread and suggests the
-- text for its quote in one call; the thread and the suggestion are linked and
-- list_comments_v2 gives the suggestion, also after the student decided it.
-- A refusal leaves neither. Personas of institution.inc and
-- evidence-acceptance.inc, all invented: Ana writes doc-a in Vesna's course K1
-- (fak-a), Dora is another student of K1, Marko teaches K2, Tomo writes doc-b
-- in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Revisions 1–9 precede the saved revision Ana will explicitly share.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), n, n - 1, pg_temp.id('ana'), pg_temp.h('a') FROM generate_series(1, 9) AS n;
UPDATE evidence.document SET current_revision = 9 WHERE id = 'doc-a';
RESET ROLE;

INSERT INTO ref VALUES
  ('body-a', '{"nodes":[{"id":"0f0e0d0c-0b0a-4000-8000-000000000001","type":"paragraph","children":[{"type":"text","text":"prvi odlomak teksta","marks":[]}]}],"schemaVersion":1}'),
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}');
SELECT is(split_part(pg_temp.ask('ana', $$ SELECT outcome FROM collaboration.publish_live_state('doc-a', NULL, {body-a}) $$), '|', 1),
  'accepted', 'fixture: Ana publishes her live state');
INSERT INTO ref SELECT 'hash-a', content_hash FROM collaboration.live_state WHERE document_id = 'doc-a';

CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 9, repeat('a', 64), pg_temp.v('body-a'),
  repeat('b', 64)), 'reserved', 'fixture: Ana saves revision 10');
-- A comment with a suggestion as one line: the thread id, or the error.
CREATE FUNCTION pg_temp.make(p_actor text, p_text text, p_revision bigint DEFAULT 10, p_hash text DEFAULT NULL,
  p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.create_suggestion_comment(%L, %L, %L::jsonb, %L::bigint, %L, %L)::text',
    p_doc, 'Izmišljeni komentar s prijedlogom.', pg_temp.v('anchor'), p_revision, p_text,
    coalesce(p_hash, pg_temp.v('hash-a'))))
$$;
CREATE FUNCTION pg_temp.make_shared(p_actor text, p_text text, p_hash text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.create_shared_suggestion_comment(%L, %L, %L::jsonb, 10, %L, %L, NULL)::text',
    'doc-a', 'Izmišljeni komentar s prijedlogom.', pg_temp.v('anchor'), p_text,
    coalesce(p_hash, pg_temp.v('hash-a'))))
$$;
-- What stands in the tables for doc-a: threads, comments, suggestions.
CREATE FUNCTION pg_temp.stored() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|',
    (SELECT count(*) FROM collaboration.comment_thread WHERE document_id = 'doc-a'),
    (SELECT count(*) FROM collaboration.comment c JOIN collaboration.comment_thread t ON t.id = c.thread_id
      WHERE t.document_id = 'doc-a'),
    (SELECT count(*) FROM collaboration.suggestion WHERE document_id = 'doc-a'))
$$;
-- The suggestion columns of the thread's rows, as p_actor lists them.
CREATE FUNCTION pg_temp.listed(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(concat_ws('|', comment_position,
      coalesce(suggestion_id::text = %L, false),
      coalesce(suggestion_text, '-'), coalesce(suggestion_state, '-')), ';' ORDER BY comment_position)
    FROM collaboration.list_comments_v2('doc-a') WHERE thread_id = %L::uuid $q$,
    -- The thread's suggestion is read here, before the actor's role: the web
    -- role has no privilege on the table and reads it only through the list.
    (SELECT s.id::text FROM collaboration.suggestion s WHERE s.thread_id = p_thread::uuid), p_thread))
$$;

-- 1. Catalogue: two definer RPCs for the web role only; the link column and its key.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_suggestion_comment(text,text,jsonb,bigint,text,text)'::regprocedure,
                      'collaboration.list_comments_v2(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'both functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT f || ' ' || r FROM unnest(ARRAY['collaboration.create_suggestion_comment(text,text,jsonb,bigint,text,text)',
      'collaboration.list_comments_v2(text)']) AS f,
      unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('collaboration.create_suggestion_comment(text,text,jsonb,bigint,text,text) ductus_app'),
            ('collaboration.list_comments_v2(text) ductus_app') $$,
  'only the web role executes them');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.list_comments_v2(text)'::regprocedure),
  'TABLE(thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean, body text, anchor jsonb, state text, created_window timestamp with time zone, deleted_window timestamp with time zone, revision bigint, kind text, confirmed boolean, also jsonb, suggestion_id uuid, suggestion_text text, suggestion_state text)',
  'list_comments_v2 adds the suggestion''s id, text and state, no person id and no exact time');
SELECT col_is_null('collaboration', 'suggestion', 'thread_id', 'a suggestion made on its own has no thread');
SELECT fk_ok('collaboration', 'suggestion', ARRAY['thread_id', 'institution_id'],
             'collaboration', 'comment_thread', ARRAY['id', 'institution_id'],
  'the link names the thread with its institution');
SELECT is((SELECT confdeltype FROM pg_constraint WHERE conname = 'suggestion_thread_fkey'), 'a'::"char",
  'the link neither cascades nor nulls (033)');
CREATE FUNCTION pg_temp.evidence_print() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(coalesce((SELECT string_agg(row_to_json(d)::text, '|' ORDER BY d.id) FROM evidence.document d), '')
    || coalesce((SELECT string_agg(row_to_json(r)::text, '|' ORDER BY r.document_id, r.revision) FROM evidence.document_revision r), ''))
$$;
INSERT INTO ref SELECT 'ev-before', pg_temp.evidence_print();

-- 2. Refusals write nothing: no thread is left without its suggestion.
SELECT is(pg_temp.stored(), '0|0|0', 'fixture: no thread, comment or suggestion yet');
SELECT is(pg_temp.make('ana', 'drugi odlomak', NULL), 'ZD403: forbidden', 'the student owner cannot suggest with a comment');
SELECT is(pg_temp.make(a.name, 'drugi odlomak'), 'ZD403: forbidden', a.name || ' has no relation to the work')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);
SELECT matches(pg_temp.make('anon', 'drugi odlomak'), '^ZD401', 'it needs a session');
SELECT is(pg_temp.make('vesna', 'drugi odlomak', 10, NULL, 'doc-b'), 'ZD403: forbidden', 'a work of another institution is refused');
SELECT is(pg_temp.make('vesna', 'prvi odlomak'), 'ZD422: invalid input', 'a text equal to the quote changes nothing');
SELECT is(pg_temp.make('vesna', E'a\u0007b'), 'ZD422: invalid input', 'a control character');
SELECT is(pg_temp.make('vesna', repeat('a', 2001)), 'ZD422: invalid input', 'a text above 2000 characters');
SELECT is(pg_temp.make('vesna', 'drugi odlomak', NULL), 'ZD422: invalid input', 'the teacher names a revision');
SELECT is(pg_temp.make('vesna', 'drugi odlomak'), 'ZD422: invalid input',
  'the ordinary path cannot use the private revision');
SELECT is(pg_temp.make_shared('vesna', 'drugi odlomak'), 'ZD409: conflict',
  'the named path cannot use an unshared revision');
SELECT is(pg_temp.stored(), '0|0|0', 'none of the refusals left a thread, a comment or a suggestion');

-- 3. Ana grants Vesna the saved revision. One thread, one comment, one linked suggestion.
SELECT is(pg_temp.ask('ana', $$ SELECT revision::text FROM collaboration.share_work_revision('doc-a', 10, {vesna}, gen_random_uuid()) $$),
  '10', 'Ana explicitly shares revision 10 with Vesna');
SELECT is(pg_temp.make_shared('marko', 'drugi odlomak'), 'ZD403: forbidden', 'another teacher cannot use her grant');
SELECT is(pg_temp.make_shared('vesna', 'prvi odlomak'), 'ZD422: invalid input',
  'a suggestion on the shared revision must change the quote');
SELECT is(pg_temp.make_shared('vesna', E'a\u0007b'), 'ZD422: invalid input',
  'a suggestion on the shared revision cannot contain a control character');
SELECT is(pg_temp.make_shared('vesna', repeat('a', 2001)), 'ZD422: invalid input',
  'a suggestion on the shared revision cannot exceed 2000 characters');
SELECT is(pg_temp.make_shared('vesna', 'drugi odlomak', repeat('0', 64)), 'ZD409: conflict',
  'a state that moved on is a conflict');
SELECT is(pg_temp.stored(), '0|0|0', 'the failed writes leave no partial discussion');
INSERT INTO ref SELECT 't1', pg_temp.make_shared('vesna', 'drugi odlomak');
SELECT ok(pg_temp.v('t1') ~ '^[0-9a-f-]{36}$', 'the teacher of the work comments with a suggestion');
SELECT is(pg_temp.stored(), '1|1|1', 'one thread, its opening comment and one suggestion');
SELECT is((SELECT concat_ws('|', s.anchor = t.anchor, s.text, s.state, s.base_hash = pg_temp.v('hash-a'),
      s.author_id = pg_temp.id('vesna'), s.institution_id = t.institution_id)
    FROM collaboration.suggestion s JOIN collaboration.comment_thread t ON t.id = s.thread_id
    WHERE t.id = pg_temp.v('t1')::uuid),
  't|drugi odlomak|pending|t|t|t', 'the suggestion has the thread''s anchor, the live hash and its teacher');
INSERT INTO ref SELECT 't2', pg_temp.make_shared('vesna', '');
SELECT ok(pg_temp.v('t2') ~ '^[0-9a-f-]{36}$', 'an empty text (removing the quote) is a suggestion too');

-- 4. The list: the suggestion on the opening comment, for both sides.
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), '1|t|drugi odlomak|pending', 'Ana reads the pending suggestion on the comment');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t1')), '1|t|drugi odlomak|pending', 'and so does Vesna');
SELECT is(pg_temp.listed('ana', pg_temp.v('t2')), '1|t||pending', 'an empty text is listed as empty');
SELECT is(pg_temp.ask('ana', format('SELECT collaboration.reply_comment(%L::uuid, %L) IS NOT NULL', pg_temp.v('t1'), 'Razmislit ću.')),
  'true', 'Ana answers the comment');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t1')), '1|t|drugi odlomak|pending;2|f|-|-', 'the reply carries no suggestion');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(concat_ws('|', l.thread_id, l.comment_id), ';' ORDER BY n)
    FROM collaboration.list_comments_v2('doc-a') WITH ORDINALITY AS l(thread_id, comment_id, p, ar, o, b, an, st, cw, dw, r, k, c, al, si, stx, sst, n) $$),
  pg_temp.ask('ana', $$ SELECT string_agg(concat_ws('|', l.thread_id, l.comment_id), ';' ORDER BY n)
    FROM collaboration.list_comments('doc-a') WITH ORDINALITY AS l(thread_id, comment_id, p, ar, o, b, an, st, cw, dw, r, k, c, al, n) $$),
  'list_comments_v2 lists the same comments in the same order as list_comments');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_comments_v2('doc-a') $$), 'ZD403: forbidden',
  a.name || ' cannot list them')
FROM (VALUES ('dora'), ('marko'), ('tomo')) AS a (name);

-- 5. Ana decides; the list keeps the suggestion with its state.
SELECT is(pg_temp.ask('ana', format('SELECT count(*) FROM collaboration.decide_suggestion(%L::uuid, %L)',
    (SELECT id FROM collaboration.suggestion WHERE thread_id = pg_temp.v('t1')::uuid), 'accept')), '1',
  'Ana accepts the suggestion of the first comment');
SELECT is(pg_temp.ask('ana', format('SELECT count(*) FROM collaboration.decide_suggestion(%L::uuid, %L)',
    (SELECT id FROM collaboration.suggestion WHERE thread_id = pg_temp.v('t2')::uuid), 'reject')), '1',
  'and rejects the second');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t1')), '1|t|drugi odlomak|accepted;2|f|-|-', 'the list shows it accepted');
SELECT is(pg_temp.listed('vesna', pg_temp.v('t2')), '1|t||rejected', 'and the other rejected');

-- 6. Deleting: Ana's own reply is marked deleted; the suggestion and its link stay.
SELECT is(pg_temp.ask('ana', format('SELECT ''ok'' FROM (SELECT collaboration.delete_comment(%L::uuid)) AS d',
    (SELECT id FROM collaboration.comment WHERE thread_id = pg_temp.v('t1')::uuid AND position = 2))), 'ok',
  'Ana deletes her reply');
SELECT is(pg_temp.listed('ana', pg_temp.v('t1')), '1|t|drugi odlomak|accepted;2|f|-|-', 'the suggestion stays on the opening comment');
-- The comment goes in the same statement, so only the suggestion's key holds the thread.
SELECT throws_like(format($$ WITH c AS (DELETE FROM collaboration.comment WHERE thread_id = %L::uuid)
    DELETE FROM collaboration.comment_thread WHERE id = %L::uuid $$, pg_temp.v('t2'), pg_temp.v('t2')),
  '%suggestion_thread_fkey%', 'a thread with a suggestion cannot be removed before it');
SELECT is(pg_temp.evidence_print(), pg_temp.v('ev-before'), 'comments with suggestions and their decisions write no document, revision or hash');
SELECT throws_ok(format($$ UPDATE collaboration.suggestion SET thread_id = %L::uuid
    WHERE thread_id = %L::uuid $$, pg_temp.v('t1'), pg_temp.v('t2')),
  '23505', NULL, 'one suggestion per thread');

-- 7. A submitted work takes no comment with a suggestion, and writes nothing.
INSERT INTO ref SELECT 'body-b', replace(pg_temp.v('body-a'), 'odlomak teksta', 'odlomak teksta za predaju');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
  pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
    p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
  10, pg_temp.v('body-a'), pg_temp.v('body-b'), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 11');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 11) $$), 'requested', 'fixture: Ana requests revision 11');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha(pg_temp.v('body-b')))), 'recorded',
  'fixture: the submission is recorded');
INSERT INTO ref SELECT 'before-submitted', pg_temp.stored();
SELECT is(pg_temp.make('vesna', 'četvrti odlomak', 11, pg_temp.sha(pg_temp.v('body-b'))),
  'ZD409: not allowed', 'a submitted work takes no suggestion');
SELECT is(pg_temp.make_shared('vesna', 'četvrti odlomak'), 'ZD409: not allowed',
  'the old named share cannot add suggestions during a submission');
SELECT is(pg_temp.stored(), pg_temp.v('before-submitted'), 'and keeps no thread of it');
INSERT INTO ref SELECT 'plain', pg_temp.ask('vesna',
  format('SELECT collaboration.create_revision_comment(%L, %L, %L::jsonb, 11)::text', 'doc-a', 'Bez prijedloga.', pg_temp.v('anchor')));
SELECT is(pg_temp.listed('ana', pg_temp.v('plain')), '1|f|-|-', 'a comment without a suggestion on a submitted revision lists none');

SELECT * FROM finish();
ROLLBACK;
