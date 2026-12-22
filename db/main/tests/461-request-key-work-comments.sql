-- ARH-S9b: the shared request key (436-request-key.sql) on comments, replies, suggestions and revision
-- requests (migration 20261227392000). A repeated request answers the first outcome and writes nothing
-- more, another content under the key is ZD409, and the relation is checked on a repeat too (C-23).
-- Two open connections are in tests/db/request-key-work-comments-race.integration.test.ts.
-- All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004610' || lpad(n::text, 2, '0')
  FROM generate_series(1, 40) n;
-- A record names a revision of the work; the fixture has only the first one.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('b'));
RESET ROLE;

CREATE FUNCTION pg_temp.keys() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM institution.request_key;
  RESET ROLE;
  RETURN v_count;
END $$;
INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('anchor2', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":"drugi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":13}');
INSERT INTO ref VALUES ('body-a', '{"nodes":[],"schemaVersion":1,"synthetic":"izmisljeni tekst A"}');
SELECT is(split_part(pg_temp.ask('ana', $$ SELECT outcome FROM collaboration.publish_live_state('doc-a', NULL, {body-a}) $$), '|', 1),
  'accepted', 'fixture: the text the teacher sees');
INSERT INTO ref SELECT 'hash-a', content_hash FROM collaboration.live_state WHERE document_id = 'doc-a';

-- A comment and a suggestion: the key first, then the function without the key, then the outcome.
CREATE FUNCTION pg_temp.take(p_actor text, p_action text, p_key text, p_content text DEFAULT '{"body":"Prvi"}', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(outcome_id::text, ''new'') || '' '' || coalesce(base_hash, ''-'') FROM collaboration.take_work_request_key(%L, %L, %s, %L::jsonb)',
    p_action, p_document, p_key, p_content))
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_action text, p_key text, p_outcome text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.record_work_request_key(%L, %L, %s, %L)::text', p_action, p_document, p_key, p_outcome))
$$;
CREATE FUNCTION pg_temp.comment(p_actor text, p_body text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.create_comment(''doc-a'', %L, {anchor}::jsonb)::text', p_body))
$$;
CREATE FUNCTION pg_temp.suggest(p_actor text, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.create_suggestion(''doc-a'', {anchor}::jsonb, %L, {hash-a})::text', p_text))
$$;
CREATE FUNCTION pg_temp.reply(p_actor text, p_key text, p_body text DEFAULT 'Izmišljeni odgovor.', p_thread text DEFAULT '{t1}') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.reply_comment_with_key(%s, %s, %L)::text', p_thread, p_key, p_body))
$$;
CREATE FUNCTION pg_temp.request(p_actor text, p_key text, p_instruction text DEFAULT 'Dopunite uvod.', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT request_id || '' '' || row_seq || '' '' || version || '' '' || state FROM collaboration.create_revision_request_with_key(%L, %s, {anchor}::jsonb, %L, 0, ''2027-01-15T10:00:00Z'')',
    p_document, p_key, p_instruction))
$$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.work_request_relation(text, text)',
      'collaboration.take_work_request_key(text, text, uuid, jsonb)',
      'collaboration.record_work_request_key(text, text, uuid, uuid)',
      'collaboration.reply_comment_with_key(uuid, uuid, text)',
      'collaboration.create_revision_request_with_key(text, uuid, jsonb, text, bigint, timestamptz)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.work_request_relation(text, text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.take_work_request_key(text, text, uuid, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.record_work_request_key(text, text, uuid, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.reply_comment_with_key(uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.create_revision_request_with_key(text, uuid, jsonb, text, bigint, timestamptz)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the actions are open to the web role alone and the helper to nobody');

-- 2. A comment beside the text, by the student and by the teacher.
SELECT is(pg_temp.take('ana', 'collaboration.comments.create', '{key1}'), 'new -', 'the first request finds no outcome');
SELECT is(pg_temp.take('ana', 'collaboration.comments.create', '{key1}'), 'ZD409: conflict', 'a key without its outcome is not a repeat');
INSERT INTO ref SELECT 't1', pg_temp.comment('ana', 'Prvi');
INSERT INTO ref SELECT 't2', pg_temp.comment('vesna', 'Drugi');
SELECT is(pg_temp.record('ana', 'collaboration.comments.create', '{key1}', pg_temp.id('t2')::text), 'ZD403: forbidden', 'the comment of another is not her outcome');
SELECT is(pg_temp.record('ana', 'collaboration.comments.create', '{key1}', '00000000-0000-4000-8000-00000000dead'), 'ZD403: forbidden', 'nor is one that does not exist');
SELECT is(pg_temp.record('ana', 'collaboration.comments.create', '{key1}', pg_temp.id('t1')::text), '', 'her own comment is');
SELECT is(pg_temp.record('ana', 'collaboration.comments.create', '{key1}', pg_temp.id('t1')::text), 'ZD409: conflict', 'an outcome is recorded once');
SELECT is(pg_temp.take('ana', 'collaboration.comments.create', '{key1}'), pg_temp.id('t1') || ' -', 'a repeated request answers the first comment');
SELECT is(pg_temp.take('vesna', 'collaboration.comments.create', '{key1}'), 'new -', 'a key belongs to its caller');
SELECT is(pg_temp.take('ana', 'collaboration.comments.create', 'NULL'), 'ZD422: invalid input', 'the key is required');
SELECT is(pg_temp.take('ana', 'collaboration.comments.create', '{key2}', NULL), 'ZD422: invalid input', 'so is the content');
SELECT is(pg_temp.take('ana', action, '{key2}'), 'ZD422: invalid input', format('%s is not an action of these functions', coalesce(action, 'null')))
  FROM (VALUES ('work.messages.post'), (NULL)) AS t(action);

-- 3. Who may: a placed comment and a suggestion are the teacher's, and a suggestion tells a work
-- without a relation from a wrong role as its function does.
SELECT is(pg_temp.take(who, action, '{key3}'), expected, format('%s: %s', action, who))
  FROM (VALUES ('collaboration.comments.create', 'ZD403: forbidden'), ('collaboration.placed-comment', 'ZD403: forbidden'),
               ('collaboration.suggestions', 'ZD404: not found')) AS a(action, expected)
  CROSS JOIN (VALUES ('dora'), ('boris'), ('petra'), ('tomo'), ('iva')) AS w(who);
SELECT is(pg_temp.take(who, action, '{key3}'), 'ZD401: not authenticated', format('%s: %s', action, who))
  FROM (VALUES ('collaboration.comments.create'), ('collaboration.placed-comment'), ('collaboration.suggestions')) AS a(action)
  CROSS JOIN (VALUES ('anon'), ('expired')) AS w(who);
SELECT is(pg_temp.take('ana', action, '{key3}'), 'ZD403: forbidden', action || ' is not the student''s')
  FROM (VALUES ('collaboration.placed-comment'), ('collaboration.suggestions')) AS a(action);
SELECT is(pg_temp.record('ana', 'collaboration.placed-comment', '{key1}', pg_temp.id('t1')::text), 'ZD403: forbidden', 'nor may she record one');
SELECT is(pg_temp.take('vesna', 'collaboration.suggestions', '{key3}', '{"body":"Prvi"}', 'doc-none'), 'ZD404: not found', 'an unknown work reads the same');

-- 4. A placed comment and a suggestion. The suggestion answers the text it was made on.
SELECT is(pg_temp.take('vesna', 'collaboration.placed-comment', '{key4}'), 'new -', 'a placed comment');
SELECT is(pg_temp.record('vesna', 'collaboration.placed-comment', '{key4}', pg_temp.id('t2')::text), '', 'is recorded');
SELECT is(pg_temp.take('vesna', 'collaboration.placed-comment', '{key4}'), pg_temp.id('t2') || ' -', 'and answered again');
SELECT is(pg_temp.take('vesna', 'collaboration.suggestions', '{key5}'), 'new -', 'a suggestion');
INSERT INTO ref SELECT 's1', pg_temp.suggest('vesna', 'Izmišljeni prijedlog.');
SELECT is(pg_temp.record('vesna', 'collaboration.suggestions', '{key5}', pg_temp.id('t2')::text), 'ZD403: forbidden', 'a comment is not the outcome of a suggestion');
SELECT is(pg_temp.record('vesna', 'collaboration.suggestions', '{key5}', pg_temp.id('s1')::text), '', 'is recorded');
SELECT is(pg_temp.take('vesna', 'collaboration.suggestions', '{key5}'), pg_temp.id('s1') || ' ' || (SELECT val FROM ref WHERE name = 'hash-a'),
  'and answered again with the text it was made on');

-- 5. A reply, answered also after the thread was resolved.
INSERT INTO ref SELECT 'c1', pg_temp.reply('vesna', '{key6}');
SELECT matches((SELECT val FROM ref WHERE name = 'c1'), '^[0-9a-f-]{36}$', 'the teacher replies');
SELECT is(pg_temp.reply('vesna', '{key6}'), (SELECT val FROM ref WHERE name = 'c1'), 'a repeated reply answers the first');
SELECT is((SELECT count(*) FROM collaboration.comment WHERE thread_id = pg_temp.id('t1')), 2::bigint, 'and is written once');
SELECT is(pg_temp.reply('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.reply('vesna', '{key7}', ' '), 'ZD422: invalid input', 'a refused reply');
SELECT matches(pg_temp.reply('vesna', '{key7}', 'Drugi odgovor.'), '^[0-9a-f-]{36}$', 'leaves its key free');
SELECT is(pg_temp.reply(who, '{key6}'), pg_temp.ask(who, 'SELECT collaboration.reply_comment({t1}, ''Izmišljeni odgovor.'')::text'),
  who || ' is refused as without a key') FROM (VALUES ('dora'), ('boris'), ('petra'), ('tomo'), ('iva'), ('anon'), ('expired')) AS t(who);
SELECT alike(pg_temp.reply(who, '{key6}'), 'ZD40%', who || ' learns nothing about a used key')
  FROM (VALUES ('dora'), ('boris'), ('petra'), ('tomo'), ('iva'), ('anon'), ('expired')) AS t(who);
SELECT is(pg_temp.ask('vesna', 'SELECT ''done'' FROM collaboration.resolve_thread({t1})'), 'done', 'fixture: the thread is resolved');
SELECT is(pg_temp.reply('vesna', '{key6}'), (SELECT val FROM ref WHERE name = 'c1'), 'a repeat past the resolution still answers');
SELECT alike(pg_temp.reply('vesna', '{key8}', 'Novi odgovor.'), 'ZD%', 'a new reply is refused there');

-- 6. A revision request.
INSERT INTO ref SELECT 'r1', pg_temp.request('vesna', '{key9}');
SELECT matches((SELECT val FROM ref WHERE name = 'r1'), '^[0-9a-f-]{36} [0-9]+ [0-9]+ open$', 'the teacher asks for a revision');
SELECT is(pg_temp.request('vesna', '{key9}'), (SELECT val FROM ref WHERE name = 'r1'), 'a repeated request answers the first');
SET LOCAL TimeZone TO 'Asia/Tokyo';
SELECT is(pg_temp.request('vesna', '{key9}'), (SELECT val FROM ref WHERE name = 'r1'), 'the time zone of the session is not content');
SET LOCAL TimeZone TO 'UTC';
SELECT is((SELECT count(*) FROM collaboration.revision_request WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.request('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.request('vesna', '{key10}', ' '), 'ZD422: invalid input', 'a refused request');
SELECT matches(pg_temp.request('vesna', '{key10}', 'Drugi zahtjev.'), '^[0-9a-f-]{36} ', 'leaves its key free');
SELECT is(pg_temp.request(who, '{key9}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.request('vesna', '{key9}', 'Dopunite uvod.', 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');

-- 7. One key serves each action by itself.
SELECT unalike(pg_temp.request('vesna', '{key6}', 'Treći zahtjev.'), 'ZD%', 'a key used for a reply is free for a revision request');
SELECT is(pg_temp.keys(), 9::bigint, 'one key is kept for each thing written, and one for the request in section 2 without an outcome');

-- 8. Every field of the content counts: the same key with only that field changed is a conflict. Each
-- changed value is one the caller has the relation to, so the refusal is the key's.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('z9', gen_random_uuid()::text);
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id('z9'), course_id, institution_id, 1, created_by FROM institution.assignment WHERE id = pg_temp.id('z1');
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id('z9'), 1, 'Drugi izmišljeni zadatak', instructions, work_type, opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
  FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 1;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-e', pg_temp.id('fak_a'), pg_temp.id('z9'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-e', pg_temp.id('fak_a'), 'project-e', pg_temp.id('ana'), pg_temp.h('e'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-e', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('e'));
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION pg_temp.with_field(p_actor text, p_call text, p_base jsonb, p_field text, p_value text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(p_call, VARIADIC ARRAY(
    SELECT CASE WHEN b.value->>0 = p_field THEN p_value ELSE b.value->>1 END
      FROM jsonb_array_elements(p_base) WITH ORDINALITY AS b (value, n) ORDER BY b.n)))
$$;
CREATE TEMP TABLE call (what text, actor text, statement text, base jsonb);
INSERT INTO call VALUES
  ('comment', 'ana', 'SELECT collaboration.take_work_request_key(%L, %L, {key1}, %L)::text',
   '[["action", "collaboration.comments.create"], ["document", "doc-a"], ["content", "{\"body\":\"Prvi\"}"]]'),
  ('placed', 'vesna', 'SELECT collaboration.take_work_request_key(%L, %L, {key4}, %L)::text',
   '[["action", "collaboration.placed-comment"], ["document", "doc-a"], ["content", "{\"body\":\"Prvi\"}"]]'),
  ('suggestion', 'vesna', 'SELECT collaboration.take_work_request_key(%L, %L, {key5}, %L)::text',
   '[["action", "collaboration.suggestions"], ["document", "doc-a"], ["content", "{\"body\":\"Prvi\"}"]]'),
  ('reply', 'vesna', 'SELECT collaboration.reply_comment_with_key(%L, {key6}, %L)::text',
   jsonb_build_array(jsonb_build_array('thread', pg_temp.id('t1')), '["body", "Izmišljeni odgovor."]'::jsonb)),
  ('request', 'vesna', 'SELECT request_id::text FROM collaboration.create_revision_request_with_key(%L, {key9}, %L, %L, %L, %L)',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('anchor', (SELECT val FROM ref WHERE name = 'anchor')),
     '["instruction", "Dopunite uvod."]'::jsonb, '["revision", "0"]'::jsonb, '["dueAt", "2027-01-15T10:00:00Z"]'::jsonb));
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('comment', 'document', 'doc-e'), ('comment', 'content', '{"body":"Drugi"}'),
    ('placed', 'document', 'doc-e'), ('placed', 'content', '{"body":"Drugi"}'),
    ('suggestion', 'document', 'doc-e'), ('suggestion', 'content', '{"body":"Drugi"}'),
    ('reply', 'thread', pg_temp.id('t2')::text), ('reply', 'body', 'Drugi odgovor.'),
    ('request', 'document', 'doc-e'), ('request', 'anchor', (SELECT val FROM ref WHERE name = 'anchor2')),
    ('request', 'instruction', 'Drugi zahtjev.'), ('request', 'revision', '1'), ('request', 'dueAt', '2027-01-15T10:01:00Z')) f (what, field, value) USING (what);
SELECT unalike(pg_temp.with_field(c.actor, c.statement, c.base, NULL, NULL), 'ZD%', c.what || ': the first content is still its repeat') FROM call c;

-- 9. Once the relation ends, a repeat is refused.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.take('vesna', 'collaboration.placed-comment', '{key4}'), 'ZD403: forbidden', 'a placed comment is not repeated to a former teacher');
SELECT is(pg_temp.take('vesna', 'collaboration.suggestions', '{key5}'), 'ZD404: not found', 'nor a suggestion');
SELECT alike(pg_temp.reply('vesna', '{key6}'), 'ZD40%', 'nor a reply');
SELECT is(pg_temp.request('vesna', '{key9}'), 'ZD403: forbidden', 'nor a revision request');

SELECT * FROM finish();
ROLLBACK;
