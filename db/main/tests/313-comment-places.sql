-- SRV-ED-KOM-VISE-MJESTA (ED-CIJELI, D56; Ductus#2063): one comment in several
-- places (20261221520000). The teacher of the work adds further places (text
-- anchors) to a thread a teacher opened; list_comments gives them in order as
-- also on the opening comment. Personas of institution.inc and
-- evidence-acceptance.inc, all invented: Ana writes doc-a in Vesna's course K1,
-- Dora is another student of K1, Marko teaches K2, Tomo writes doc-b in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'),
  ('place1', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"drugo","prefix":"","suffix":"","startHint":2,"endHint":7}'),
  ('place2', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000004","quote":"treće","prefix":"a ","suffix":".","startHint":5,"endHint":10}');

-- A step as one line: 'ok' on success, or the error.
CREATE FUNCTION pg_temp.add(p_actor text, p_doc text, p_thread text, p_anchor text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT collaboration.add_comment_thread_place(%L, %L::uuid, %L::jsonb)::text',
    p_doc, p_thread, p_anchor)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
-- The quotes of the further places, as p_actor lists them on the opening comment.
CREATE FUNCTION pg_temp.listed(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(a->>'quote', ',' ORDER BY o), '-')
    FROM collaboration.list_comments('doc-a') l, jsonb_array_elements(l.also) WITH ORDINALITY AS e (a, o)
    WHERE l.thread_id = %L::uuid AND l.comment_position = 1 $q$, p_thread))
$$;
CREATE FUNCTION pg_temp.places(p_thread text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM collaboration.comment_thread_place WHERE thread_id = p_thread::uuid
$$;

-- 1. Catalogue: one definer RPC for the web role; the table has forced RLS and no web privilege.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.add_comment_thread_place(text,uuid,jsonb)'::regprocedure, 'collaboration.list_comments(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'adding a place and the list are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, 'collaboration.add_comment_thread_place(text,uuid,jsonb)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$,
  'only the web role executes add_comment_thread_place');
SELECT ok(NOT has_function_privilege('public', 'collaboration.add_comment_thread_place(text,uuid,jsonb)', 'EXECUTE'),
  'public does not execute it');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'comment_thread_place has forced row level security')
  FROM pg_class c WHERE c.oid = 'collaboration.comment_thread_place'::regclass;
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.comment_thread_place', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') $$,
  'no runtime role reaches the places table directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is(pg_get_function_result('collaboration.list_comments(text)'::regprocedure),
  'TABLE(thread_id uuid, comment_id uuid, comment_position integer, author_role text, is_own boolean, body text, anchor jsonb, state text, created_window timestamp with time zone, deleted_window timestamp with time zone, revision bigint, kind text, confirmed boolean, also jsonb)',
  'list_comments gives the further places as its last column, no person id and no exact time');
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(coalesce((SELECT string_agg(row_to_json(d)::text, '|' ORDER BY d.id) FROM evidence.document d), '')
    || coalesce((SELECT string_agg(row_to_json(r)::text, '|' ORDER BY r.document_id, r.revision) FROM evidence.document_revision r), ''))
$$;
INSERT INTO ref SELECT 'ev-before', pg_temp.evidence_print();

-- 2. Vesna's published thread with a place, a general one, a draft, and Ana's own thread.
INSERT INTO ref SELECT 'main', pg_temp.ask('vesna',
  format($$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Isti problem na više mjesta.', %L::jsonb, 'sugg') $$, pg_temp.v('anchor')));
INSERT INTO ref SELECT 'general', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Općenito o radu.', NULL, 'q') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-a') $$), '2', 'Vesna publishes both');
INSERT INTO ref SELECT 'draft', pg_temp.ask('vesna',
  format($$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Još neobjavljeno.', %L::jsonb, 'must') $$, pg_temp.v('anchor')));
INSERT INTO ref SELECT 'own', pg_temp.ask('ana',
  format($$ SELECT collaboration.create_comment('doc-a', 'Moje pitanje uz tekst.', %L::jsonb) $$, pg_temp.v('anchor')));

SELECT is(pg_temp.listed('ana', pg_temp.v('main')), '-', 'a new thread lists no further place');
SELECT is(pg_temp.ask('ana', format($q$ SELECT string_agg(DISTINCT also::text, ',') FROM collaboration.list_comments('doc-a') WHERE thread_id = %L::uuid $q$,
    pg_temp.v('main'))), '[]', 'and every comment of it an empty array');

-- 3. The wrong people.
SELECT is(pg_temp.add('ana', 'doc-a', pg_temp.v('main'), pg_temp.v('place1')), 'ZD403: forbidden', 'the student who owns the work cannot add a place');
SELECT is(pg_temp.add('ana', 'doc-a', pg_temp.v('own'), pg_temp.v('place1')), 'ZD403: forbidden', 'not even to her own thread');
SELECT is(pg_temp.add(a.name, 'doc-a', pg_temp.v('main'), pg_temp.v('place1')), 'ZD404: not found',
  a.name || ' reads Ana''s thread as missing')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.add('vesna', 'doc-a', gen_random_uuid()::text, pg_temp.v('place1')), 'ZD404: not found', 'a thread that is not there is missing');
SELECT is(pg_temp.add('vesna', 'doc-b', pg_temp.v('main'), pg_temp.v('place1')), 'ZD404: not found', 'a thread named with another document is missing');
SELECT is(pg_temp.add('ana', 'doc-a', pg_temp.v('draft'), pg_temp.v('place1')), 'ZD404: not found',
  'a draft thread is missing for the student, not forbidden');
SELECT matches(pg_temp.add('anon', 'doc-a', pg_temp.v('main'), pg_temp.v('place1')), '^ZD401', 'adding a place needs a session');
SELECT is(pg_temp.places(pg_temp.v('main')), 0::bigint, 'and none of it stored a place');

-- 4. The anchor rule, before the thread's state.
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'), a.anchor), 'ZD422: invalid input', 'refused: ' || a.why)
FROM (VALUES
  ('{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"","prefix":"","suffix":"","startHint":2,"endHint":7}', 'an empty quote'),
  ('{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"x","prefix":"","suffix":"","startHint":7,"endHint":2}', 'start after end'),
  ('{"nodeId":"nije-uuid","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}', 'a node id that is not one'),
  ('{"nodeId":"aaaaaaaa-0000-4000-8000-000000000003","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1,"extra":1}', 'a seventh field'),
  ('[]', 'not an object')) AS a (anchor, why);
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('general'), '"x"'), 'ZD422: invalid input', 'the anchor is checked before the state');

-- 5. Not a thread with places of a teacher, or not open.
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('general'), pg_temp.v('place1')), 'ZD409: conflict', 'a general comment has no place to add to');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('draft'), pg_temp.v('place1')), 'ZD409: conflict', 'a draft thread takes no further place');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('own'), pg_temp.v('place1')), 'ZD409: conflict', 'nor does a thread the student opened');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'), pg_temp.v('anchor')), 'ZD409: conflict', 'the thread''s own place is not added again');

-- 6. Two places, in order; both sides read them.
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'), pg_temp.v('place1')), 'ok', 'Vesna adds a second place');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'), pg_temp.v('place1')), 'ZD409: conflict', 'the same place twice is a conflict');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'), pg_temp.v('place2')), 'ok', 'and a third');
SELECT is(pg_temp.listed('ana', pg_temp.v('main')), 'drugo,treće', 'Ana reads both further places in order');
SELECT is(pg_temp.listed('vesna', pg_temp.v('main')), 'drugo,treće', 'and so does Vesna');
SELECT is(pg_temp.ask('ana', format($q$ SELECT l.also->1 = %L::jsonb FROM collaboration.list_comments('doc-a') l
    WHERE l.thread_id = %L::uuid AND l.comment_position = 1 $q$, pg_temp.v('place2'), pg_temp.v('main'))), 'true',
  'a place is listed as it was stored, all six fields');
SELECT is(pg_temp.ask('ana', format($q$ SELECT count(*) FROM collaboration.list_comments('doc-a') WHERE thread_id = %L::uuid $q$, pg_temp.v('main'))),
  '1', 'a place is not a comment: the thread still lists one comment');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM collaboration.list_comments('doc-a') $$), 'ZD403: forbidden',
  'a teacher of another course reads none of it');
SELECT is((SELECT concat_ws('|', p.position, p.created_by = pg_temp.id('vesna'), p.institution_id = pg_temp.id('fak_a'))
  FROM collaboration.comment_thread_place p WHERE p.thread_id = pg_temp.v('main')::uuid ORDER BY p.position DESC LIMIT 1),
  '2|t|t', 'the place records its teacher and institution, and its position');

-- 7. A reply carries no places; the reply's row lists an empty array.
SELECT is(pg_temp.ask('ana', format('SELECT collaboration.reply_comment(%L::uuid, %L) IS NOT NULL', pg_temp.v('main'), 'Popravit ću.')), 'true', 'Ana answers');
SELECT is(pg_temp.ask('ana', format($q$ SELECT also::text FROM collaboration.list_comments('doc-a') WHERE thread_id = %L::uuid AND comment_position = 2 $q$,
    pg_temp.v('main'))), '[]', 'the reply lists no places; they stay on the opening comment');

-- 8. A resolved thread takes no place; reopened, it does again.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', pg_temp.v('main'))), NULL, 'Vesna resolves the thread');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'),
    '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000005","quote":"četvrto","prefix":"","suffix":"","startHint":0,"endHint":7}'),
  'ZD409: conflict', 'a resolved thread takes no further place');
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reopen_thread(%L::uuid)::text', pg_temp.v('main'))), NULL, 'and reopens it');
SELECT is(pg_temp.listed('ana', pg_temp.v('main')), 'drugo,treće', 'the places stay through resolving and reopening');

-- 9. At most twenty further places.
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'),
    format('{"nodeId":"aaaaaaaa-0000-4000-8000-000000000006","quote":"x","prefix":"","suffix":"","startHint":%s,"endHint":%s}', n, n + 1)),
  'ok', 'place ' || n + 2)
FROM generate_series(1, 18) AS n;
SELECT is(pg_temp.places(pg_temp.v('main')), 20::bigint, 'twenty places are stored');
SELECT is(pg_temp.add('vesna', 'doc-a', pg_temp.v('main'),
    '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000007","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}'),
  'ZD409: conflict', 'a twenty-first is a conflict');
SELECT throws_ok(format($$ INSERT INTO collaboration.comment_thread_place (thread_id, institution_id, position, anchor, created_by)
    VALUES (%L, %L, 21, %L::jsonb, %L) $$, pg_temp.v('main'), pg_temp.id('fak_a'), pg_temp.v('anchor'), pg_temp.id('vesna')),
  '23514', NULL, 'the table itself holds no position above twenty');
SELECT throws_ok(format($$ INSERT INTO collaboration.comment_thread_place (thread_id, institution_id, position, anchor, created_by)
    VALUES (%L, %L, 1, '{}'::jsonb, %L) $$, pg_temp.v('general'), pg_temp.id('fak_a'), pg_temp.id('vesna')),
  '23514', NULL, 'nor an anchor that is not a text anchor');

-- 10. Nothing of it enters the evidence of the work (a comment is its own record, D-266).
SELECT is(pg_temp.evidence_print(), pg_temp.v('ev-before'), 'adding places writes no document, revision or hash');

SELECT * FROM finish();
ROLLBACK;
