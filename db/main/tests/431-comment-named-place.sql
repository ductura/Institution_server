-- ED-OGL-18-MJESTO-SRV (20261227280000): a teacher's comment on the title of
-- the work or on one whole node of its text. The thread keeps a null anchor
-- and lists its place on the opening comment. Personas of institution.inc and
-- evidence-acceptance.inc, all invented: Ana writes doc-a in Vesna's course K1,
-- Dora is another student of K1, Marko teaches K2, Tomo writes doc-b in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
-- A new thread on p_place as p_actor: its id, or the error.
CREATE FUNCTION pg_temp.placed(p_actor text, p_place text, p_kind text DEFAULT NULL, p_revision bigint DEFAULT 1,
                               p_doc text DEFAULT 'doc-a', p_body text DEFAULT 'Izmišljeni komentar.') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.create_placed_comment(%L, %L, %L::jsonb, %L::bigint, %L)::text',
    p_doc, p_body, p_place, p_revision, p_kind))
$$;
CREATE FUNCTION pg_temp.threads() RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM collaboration.comment_thread $$;
CREATE FUNCTION pg_temp.listed(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(concat_ws('|', l.comment_position, coalesce(l.kind, '-'),
      l.revision, l.anchor IS NULL, coalesce(l.place::text, '-')), ';' ORDER BY l.comment_position)
    FROM collaboration.list_comments_v3('doc-a') l WHERE l.thread_id = %L::uuid $q$, p_thread))
$$;
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(coalesce((SELECT string_agg(row_to_json(d)::text, '|' ORDER BY d.id) FROM evidence.document d), '')
    || coalesce((SELECT string_agg(row_to_json(r)::text, '|' ORDER BY r.document_id, r.revision) FROM evidence.document_revision r), ''))
$$;
INSERT INTO ref VALUES
  ('node', '{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"Ovo je izmišljeni odlomak."}'),
  ('empty', '{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":""}'),
  ('titled', '{"type":"title","quote":"Izmišljeni naslov rada"}');

-- 1. Catalogue: definer RPCs of the identity role for the web role alone; the shape check is nobody's.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_placed_comment(text,text,jsonb,bigint,text)'::regprocedure,
                      'collaboration.list_comments_v3(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the write and the list are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                                            'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_placed_comment(text,text,jsonb,bigint,text)',
                              'collaboration.list_comments_v3(text)', 'collaboration.is_comment_place(jsonb)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_placed_comment(text,text,jsonb,bigint,text)'),
            ('ductus_app collaboration.list_comments_v3(text)') $$,
  'only the web role executes the two RPCs, and no runtime role the shape check');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.list_comments_v3(text)'::regprocedure),
  replace(pg_get_function_result('collaboration.list_comments_v2(text)'::regprocedure), 'suggestion_state text)', 'suggestion_state text, place jsonb)'),
  'list_comments_v3 is list_comments_v2 with the place as its last column');
INSERT INTO ref SELECT 'ev-revision-0', pg_temp.evidence_print();
INSERT INTO ref SELECT 'snapshot', jsonb_build_object('schemaVersion', 1, 'nodes', jsonb_build_array(
  jsonb_build_object('type', 'paragraph', 'id', 'aaaaaaaa-0000-4000-8000-000000000002',
    'children', jsonb_build_array(jsonb_build_object('type', 'text', 'marks', '[]'::jsonb,
      'text', 'Ovo je izmišljeni odlomak.'))),
  jsonb_build_object('type', 'paragraph', 'id', 'aaaaaaaa-0000-4000-8000-000000000003',
    'children', '[]'::jsonb)))::text;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), pg_temp.v('snapshot'),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
INSERT INTO ref SELECT 'ev-before', pg_temp.evidence_print();
SELECT isnt(pg_temp.v('ev-before'), pg_temp.v('ev-revision-0'), 'fixture: the print of the evidence sees a new revision');

-- 2. The wrong people, on every kind of place; nothing is written.
INSERT INTO ref SELECT 'before', pg_temp.threads()::text;
SELECT is(pg_temp.placed(a.name, pg_temp.v(p.name)), 'ZD403: forbidden', format('%s writes no comment on a %s', a.name, p.name))
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name),
     (VALUES ('node'), ('titled')) AS p (name);
SELECT is(pg_temp.placed('ana', '"x"'), 'ZD403: forbidden', 'the relation is decided before the place');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), p_doc => 'doc-b'), 'ZD403: forbidden', 'nor does Vesna on a work of another institution');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), p_doc => 'doc-nema'), 'ZD403: forbidden', 'a work that is not there answers the same');
SELECT matches(pg_temp.placed('anon', pg_temp.v('node')), '^ZD401', 'a comment needs a session');

-- 3. The shape of a place, the body, the revision and the kind.
SELECT is(pg_temp.placed('vesna', p.place), 'ZD422: invalid input', 'refused: ' || p.why)
FROM (VALUES
  (NULL, 'no place'), ('null', 'a JSON null'), ('[]', 'not an object'), ('{}', 'no key'),
  ('{"type":"work","quote":"x"}', 'an unknown type'), ('{"type":1,"quote":"x"}', 'a type that is not text'),
  ('{"type":"title"}', 'a title without a quote'), ('{"type":"title","quote":""}', 'an empty title'),
  ('{"type":"title","quote":null}', 'a title that is null'),
  ('{"type":"title","quote":"x","nodeId":"aaaaaaaa-0000-4000-8000-000000000002"}', 'a title with a node'),
  ('{"type":"node","quote":"x"}', 'a node without an id'), ('{"type":"node","nodeId":"nije-uuid","quote":"x"}', 'a node id that is not one'),
  ('{"type":"node","nodeId":null,"quote":"x"}', 'a node id that is null'),
  ('{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000002"}', 'a node without a quote'),
  ('{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"x","startHint":0}', 'a fourth key'),
  ('{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"a\u0007b"}', 'a control character'),
  ('{"type":"node","nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"a\u202eb"}', 'a bidi control'),
  (jsonb_build_object('type', 'node', 'nodeId', 'aaaaaaaa-0000-4000-8000-000000000002', 'quote', repeat('č', 501))::text, '501 characters')
) AS p (place, why);
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), p_body => '  '), 'ZD422: invalid input', 'a blank body is refused');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), p_revision => NULL), 'ZD422: invalid input', 'a teacher names a revision');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), p_revision => 2), 'ZD422: invalid input', 'which exists');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node'), 'pitanje'), 'ZD422: invalid input', 'an unknown kind is refused');
SELECT is(pg_temp.threads()::text, pg_temp.v('before'), 'none of it stored a thread');

-- 4. The title: the assignment's until the student names the work, then the student's alone.
INSERT INTO ref SELECT 'assignment-title', v.title FROM institution.assignment a
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
  JOIN collaboration.document_scope('doc-a') s ON s.assignment_id = a.id;
INSERT INTO ref SELECT 'by-assignment', jsonb_build_object('type', 'title', 'quote', pg_temp.v('assignment-title'))::text;
SELECT is(pg_temp.placed('vesna', pg_temp.v('by-assignment')), 'ZD422: invalid input',
  'an accurate title is not a license to comment on a private revision');
SELECT is(pg_temp.placed('vesna', pg_temp.v('node')), 'ZD422: invalid input',
  'the teacher cannot place a node comment before the revision is submitted');
SELECT is(pg_temp.threads()::text, pg_temp.v('before'), 'the private work has no new thread');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$),
  'requested', 'fixture: Ana requests revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha(pg_temp.v('snapshot')))),
  'recorded', 'fixture: revision 1 is recorded');
SELECT is(pg_temp.placed('vesna', pg_temp.v('titled')), 'ZD409: conflict', 'a title the work does not have is a conflict');
INSERT INTO ref SELECT 'title-1', pg_temp.placed('vesna', pg_temp.v('by-assignment'));
SELECT is(pg_temp.listed('ana', pg_temp.v('title-1')), '1|-|1|t|' || pg_temp.v('by-assignment')::jsonb::text,
  'without a title of its own the work takes a comment on the assignment''s');
INSERT INTO institution.work_profile (institution_id, assignment_id, student_id, title)
  SELECT s.institution_id, s.assignment_id, s.principal_id, 'Izmišljeni naslov rada' FROM collaboration.document_scope('doc-a') s;
SELECT is(pg_temp.placed('vesna', pg_temp.v('by-assignment')), 'ZD409: conflict', 'once the student named it, the assignment''s title is not the work''s');
INSERT INTO ref SELECT 'title-2', pg_temp.placed('vesna', pg_temp.v('titled'), 'q');
SELECT is(pg_temp.listed('ana', pg_temp.v('title-2')), '1|q|1|t|' || pg_temp.v('titled')::jsonb::text, 'the student''s title takes one, with its kind');
UPDATE institution.work_profile SET title = 'Drugi izmišljeni naslov' WHERE title = 'Izmišljeni naslov rada';
SELECT is(pg_temp.listed('vesna', pg_temp.v('title-2')), '1|q|1|t|' || pg_temp.v('titled')::jsonb::text,
  'a later title does not change what the comment quoted');

-- 5. A node, with text and without; the longest quote.
INSERT INTO ref SELECT 'thread', pg_temp.placed('vesna', pg_temp.v('node'), 'must');
SELECT is(pg_temp.listed(a.name, pg_temp.v('thread')), '1|must|1|t|' || pg_temp.v('node')::jsonb::text, a.name || ' reads the node of the comment')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT matches(pg_temp.placed('vesna', pg_temp.v('empty')), '^[0-9a-f-]{36}$', 'a node without text takes a comment with an empty quote');
SELECT matches(pg_temp.placed('vesna', jsonb_build_object('type', 'node', 'nodeId', 'aaaaaaaa-0000-4000-8000-000000000002', 'quote', repeat('č', 500))::text),
  '^[0-9a-f-]{36}$', '500 characters are the longest quote');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.list_comments_v3('doc-a') $$), 'ZD403: forbidden',
  'a teacher of another course reads none of it');
SELECT is((SELECT concat_ws('|', t.state, t.created_by = pg_temp.id('vesna'), t.institution_id = pg_temp.id('fak_a'))
  FROM collaboration.comment_thread t WHERE t.id = pg_temp.v('thread')::uuid), 'open|t|t', 'the thread is Vesna''s and waits on the student');

-- 6. An ordinary thread otherwise: it is answered, resolved and reopened, and only its opening comment has the place.
SELECT is(pg_temp.ask('ana', format('SELECT collaboration.reply_comment(%L::uuid, %L) IS NOT NULL', pg_temp.v('thread'), 'Popravit ću.')), 'true', 'Ana answers');
SELECT is(pg_temp.listed('vesna', pg_temp.v('thread')), '1|must|1|t|' || pg_temp.v('node')::jsonb::text || ';2|-|1|t|-', 'the reply has no place');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', pg_temp.v('thread'))), NULL, 'Vesna resolves it');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reopen_thread(%L::uuid)::text', pg_temp.v('thread'))), NULL, 'and reopens it');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT collaboration.add_comment_thread_place('doc-a', %L::uuid,
    '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"drugo","prefix":"","suffix":"","startHint":2,"endHint":7}')::text $q$, pg_temp.v('thread'))),
  'ZD409: conflict', 'it takes no further marked place, as a general comment');

-- 7. The other threads: v3 lists them as v2 does, with a null place.
INSERT INTO ref SELECT 'anchored', pg_temp.ask('vesna', $$ SELECT collaboration.create_revision_comment('doc-a', 'Uz označeni tekst.',
  '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"Ovo","prefix":"","suffix":"","startHint":0,"endHint":3}', 1) $$);
INSERT INTO ref SELECT 'general', pg_temp.ask('vesna', $$ SELECT collaboration.create_revision_comment('doc-a', 'Općenito.', NULL, 1) $$);
SELECT is(pg_temp.listed('ana', pg_temp.v('anchored')), '1|-|1|f|-', 'a thread on a marked text has an anchor and no place');
SELECT is(pg_temp.listed('ana', pg_temp.v('general')), '1|-|1|t|-', 'a general comment has neither');
SELECT is(
  pg_temp.ask('ana', $$ SELECT md5(string_agg((to_jsonb(l) - 'place')::text, '|' ORDER BY l.ordinality))
    FROM collaboration.list_comments_v3('doc-a') WITH ORDINALITY AS l $$),
  pg_temp.ask('ana', $$ SELECT md5(string_agg(to_jsonb(l)::text, '|' ORDER BY l.ordinality))
    FROM collaboration.list_comments_v2('doc-a') WITH ORDINALITY AS l $$),
  'list_comments_v3 lists the same comments in the same order as list_comments_v2');

-- 8. The table itself: never an anchor and a place, never a place of another shape.
SELECT throws_ok(format($$ UPDATE collaboration.comment_thread SET place = %L::jsonb WHERE id = %L $$, pg_temp.v('node'), pg_temp.v('anchored')),
  '23514', NULL, 'a thread with an anchor takes no place');
SELECT throws_ok(format($$ UPDATE collaboration.comment_thread SET place = '{"type":"node"}' WHERE id = %L $$, pg_temp.v('general')),
  '23514', NULL, 'nor any thread a place that is not one');

-- 9. Nothing of it enters the evidence of the work (a comment is its own record, D-266).
SELECT is(pg_temp.evidence_print(), pg_temp.v('ev-before'), 'a comment on a place writes no document, revision or hash');

SELECT * FROM finish();
ROLLBACK;
