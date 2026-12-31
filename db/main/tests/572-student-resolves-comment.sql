-- OC-40 (20261231210000): the student who owns the work resolves a comment only
-- with a changed text or with an explanation; the teacher's own way stays.
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana
-- writes doc-a in Vesna's course K1, Dora is another student of K1, Marko
-- teaches K2, Tomo writes in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"primjer","prefix":"","suffix":"","startHint":0,"endHint":7}'),
  ('place', '{"nodeId":"aaaaaaaa-0000-4000-8000-000000000002","quote":"drugi","prefix":"","suffix":"","startHint":9,"endHint":14}');
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.own(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor, format(
    'SELECT concat_ws(''|'', document_id, explained, jsonb_array_length(anchors)) FROM collaboration.own_thread_to_resolve(%L::uuid)', p_thread)), '-')
$$;
CREATE FUNCTION pg_temp.resolve(p_actor text, p_thread text, p_changed boolean) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format(
    'SELECT collaboration.resolve_own_thread(%L::uuid, %L::boolean)::text', p_thread, p_changed)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.act(p_actor text, p_fn text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT collaboration.%I(%L::uuid)::text', p_fn, p_thread)), ''), 'ok')
$$;
CREATE FUNCTION pg_temp.reply(p_actor text, p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.reply_comment(%L::uuid, ''Ostavljam zbog citata.'')::text', p_thread))
$$;
CREATE FUNCTION pg_temp.state(p_thread text) RETURNS text LANGUAGE sql AS $$
  SELECT state FROM collaboration.comment_thread WHERE id = p_thread::uuid
$$;

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.own_thread_to_resolve(uuid)'::regprocedure,
        'collaboration.resolve_own_thread(uuid,boolean)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'both are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r,
       unnest(ARRAY['collaboration.own_thread_to_resolve(uuid)', 'collaboration.resolve_own_thread(uuid,boolean)',
         'collaboration.own_thread_explained(uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app:collaboration.own_thread_to_resolve(uuid)'), ('ductus_app:collaboration.resolve_own_thread(uuid,boolean)') $$,
  'only the web role executes them; the helper is executable by no runtime role');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- 2. Vesna's threads: a must one on the text, two general ones and a draft; Ana's question.
INSERT INTO ref SELECT 'must', pg_temp.ask('vesna',
  format($$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Ovdje nedostaje izvor.', %L::jsonb, 'must') $$, pg_temp.v('anchor')));
INSERT INTO ref SELECT n, pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Možda kraći naslov.', NULL, 'sugg') $$) FROM unnest(ARRAY['general', 'deleted']) AS n;
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.publish_comments('doc-a') $$), '3', 'Vesna publishes three');
INSERT INTO ref SELECT 'draft', pg_temp.ask('vesna',
  $$ SELECT collaboration.create_comment_draft_v2('doc-a', 'Još neobjavljeno.', NULL, 'must') $$);
INSERT INTO ref SELECT 'question', pg_temp.ask('ana', $$ SELECT collaboration.create_general_comment('doc-a', 'Moje pitanje.') $$);

-- 3. Who.
SELECT is(pg_temp.own('ana', pg_temp.v('must')), 'doc-a|f|1', 'the owner learns the work, no explanation yet and one place');
SELECT is(pg_temp.own('ana', pg_temp.v('general')), 'doc-a|f|0', 'a comment on the work has no place');
SELECT is(pg_temp.own('vesna', pg_temp.v('must')), '-', 'the teacher of the work gets no row');
SELECT is(pg_temp.resolve('vesna', pg_temp.v('must'), true), 'ZD403: forbidden', 'and does not take the student''s way');
SELECT is(pg_temp.own(a, pg_temp.v('must')) || ' ' || pg_temp.resolve(a, pg_temp.v('must'), true),
  'ZD403: forbidden ZD403: forbidden', a || ' is refused both')
FROM unnest(ARRAY['dora', 'marko', 'iva', 'boris', 'nina', 'petra', 'tomo', 'lea']) AS a;
SELECT is(pg_temp.resolve('ana', t, true), 'ZD403: forbidden', 'a thread that is a draft or not there is refused')
FROM unnest(ARRAY[pg_temp.v('draft'), gen_random_uuid()::text]) AS t;
SELECT matches(pg_temp.resolve('anon', pg_temp.v('must'), true), '^ZD401', 'it needs a session');
SELECT is(pg_temp.act('ana', 'resolve_thread', pg_temp.v('must')), 'ZD403: forbidden', 'resolve_thread stays the teacher''s');

-- 4. Neither a change nor an explanation.
SELECT is(pg_temp.resolve('ana', pg_temp.v('must'), c), 'ZD422: invalid input', 'an unchanged text without an explanation is refused')
FROM unnest(ARRAY[false, NULL]) AS c;
SELECT is(pg_temp.state(pg_temp.v('must')), 'open', 'and the thread stays open');

-- 5. An explanation: the teacher reads it, confirms, and after a reopening a new one is needed.
SELECT ok(pg_temp.reply('ana', pg_temp.v('must')) IS NOT NULL, 'Ana explains');
SELECT is(pg_temp.own('ana', pg_temp.v('must')), 'doc-a|t|1', 'the thread is explained');
SELECT is(pg_temp.resolve('ana', pg_temp.v('must'), false), 'ok', 'Ana resolves with the explanation');
SELECT is(pg_temp.resolve('ana', pg_temp.v('must'), true), 'ZD409: conflict', 'a resolved thread is not resolved again');
SELECT is(pg_temp.ask('vesna', format(
  $$ SELECT string_agg(body || '|' || state, ',') FROM collaboration.list_comments('doc-a')
      WHERE thread_id = %L::uuid AND author_role = 'student' $$, pg_temp.v('must'))),
  'Ostavljam zbog citata.|resolved', 'the teacher reads the explanation');
SELECT is(pg_temp.act('vesna', 'confirm_comment_thread', pg_temp.v('must')), 'ok', 'and confirms the resolution as before');
SELECT is(pg_temp.act('ana', 'reopen_thread', pg_temp.v('must')), 'ZD403: forbidden', 'the student does not reopen');
SELECT is(pg_temp.act('vesna', 'reopen_thread', pg_temp.v('must')), 'ok', 'the teacher does');
SELECT is(pg_temp.resolve('ana', pg_temp.v('must'), false), 'ZD422: invalid input', 'the old explanation does not count again');

-- 6. A changed text needs no explanation; the further places are listed after the first.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.add_comment_thread_place(''doc-a'', %L::uuid, %L::jsonb)::text',
  pg_temp.v('must'), pg_temp.v('place'))), '', 'Vesna adds a place');
SELECT is(pg_temp.ask('ana', format(
  $$ SELECT (anchors->0->>'quote') || ',' || (anchors->1->>'quote') FROM collaboration.own_thread_to_resolve(%L::uuid) $$, pg_temp.v('must'))),
  'primjer,drugi', 'both places in order');
SELECT is(pg_temp.resolve('ana', pg_temp.v('must'), true), 'ok', 'a changed text is enough');
SELECT is((SELECT concat_ws('|', state, confirmed_at IS NULL, confirmed_by IS NULL) FROM collaboration.comment_thread
  WHERE id = pg_temp.v('must')::uuid), 'resolved|t|t', 'and waits for a new confirmation');

-- 7. The last word decides: a later teacher's comment or a deleted reply is no explanation.
SELECT ok(pg_temp.reply('ana', pg_temp.v('general')) IS NOT NULL AND pg_temp.reply('vesna', pg_temp.v('general')) IS NOT NULL,
  'Ana replies and Vesna answers');
SELECT is(pg_temp.resolve('ana', pg_temp.v('general'), false), 'ZD422: invalid input', 'the teacher had the last word');
INSERT INTO ref SELECT 'reply', pg_temp.reply('ana', pg_temp.v('deleted'));
SELECT is(pg_temp.act('ana', 'delete_comment', pg_temp.v('reply')), 'ok', 'Ana deletes a reply');
SELECT is(pg_temp.resolve('ana', pg_temp.v('deleted'), false), 'ZD422: invalid input', 'a deleted explanation is none');

-- 8. The student's own question.
SELECT is(pg_temp.own('ana', pg_temp.v('question')), 'doc-a|t|0', 'an own question needs no explanation');
SELECT ok(pg_temp.reply('vesna', pg_temp.v('question')) IS NOT NULL, 'until the teacher answers');
SELECT is(pg_temp.resolve('ana', pg_temp.v('question'), false), 'ZD422: invalid input', 'then it does');

SELECT * FROM finish();
ROLLBACK;
