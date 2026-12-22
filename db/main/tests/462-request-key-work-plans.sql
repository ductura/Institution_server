-- ARH-S9b: the shared request key (436-request-key.sql) on a voice comment and on both kinds of
-- revision plan (migration 20261227392100). A repeated request answers the first outcome and writes
-- nothing more, another content under the key is ZD409, and the relation is checked on a repeat too.
-- Two open connections are in tests/db/request-key-work-comments-race.integration.test.ts.
-- All data here is invented; a recording is a signature with filler bytes.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004620' || lpad(n::text, 2, '0')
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
INSERT INTO ref VALUES
  ('plan', '[{"text": "Dopuniti uvod."}, {"text": "Ujednačiti navode."}]'),
  ('marked', '[{"text": "Dopuniti uvod.", "label": "content", "priority": "required"}, {"text": "Ujednačiti navode.", "label": "sources", "priority": "optional"}]'),
  ('sound', '\x1a45dfa3' || repeat('ab', 16)), ('sound2', '\x1a45dfa3' || repeat('cd', 16));


CREATE FUNCTION pg_temp.voice(p_actor text, p_key text, p_ms integer DEFAULT 1000, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT voice_comment_id || '' '' || created_at FROM collaboration.create_voice_comment_with_key(%L, %s, {anchor}::jsonb, {sound}::bytea, ''audio/webm'', %s)',
    p_document, p_key, p_ms))
$$;
-- The whole answer: the plan, its minute and every item in order.
CREATE FUNCTION pg_temp.plan(p_actor text, p_kind text, p_key text, p_revision integer DEFAULT 1, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT string_agg(concat_ws('' '', plan_id, plan_minute, item_id, item_position), '','' ORDER BY item_position) FROM collaboration.%I(%L, %s, %s, {%s}::jsonb)',
    CASE p_kind WHEN 'plan' THEN 'create_revision_plan_with_key' ELSE 'create_marked_revision_plan_with_key' END,
    p_document, p_key, p_revision, p_kind))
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
      'collaboration.own_revision_plan(text, uuid, uuid)',
      'collaboration.create_voice_comment_with_key(text, uuid, jsonb, bytea, text, integer)',
      'collaboration.create_revision_plan_with_key(text, uuid, bigint, jsonb)',
      'collaboration.create_marked_revision_plan_with_key(text, uuid, bigint, jsonb)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.own_revision_plan(text, uuid, uuid)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.create_voice_comment_with_key(text, uuid, jsonb, bytea, text, integer)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.create_revision_plan_with_key(text, uuid, bigint, jsonb)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.create_marked_revision_plan_with_key(text, uuid, bigint, jsonb)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the actions are open to the web role alone and the helper to nobody');

-- 2. A voice comment.
INSERT INTO ref SELECT 'v1', pg_temp.voice('vesna', '{key1}');
SELECT matches((SELECT val FROM ref WHERE name = 'v1'), '^[0-9a-f-]{36} ', 'the teacher records a comment');
SELECT is(pg_temp.voice('vesna', '{key1}'), (SELECT val FROM ref WHERE name = 'v1'), 'a repeated request answers the first');
SELECT is((SELECT count(*) FROM collaboration.voice_comment WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.voice('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.voice('vesna', '{key2}', 0), 'ZD422: invalid input', 'a refused request');
SELECT matches(pg_temp.voice('vesna', '{key2}'), '^[0-9a-f-]{36} ', 'leaves its key free');
SELECT is(pg_temp.voice(who, '{key1}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.voice('vesna', '{key1}', 1000, 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');

-- 3. Both kinds of plan.
INSERT INTO ref SELECT kind || '1', pg_temp.plan('vesna', kind, '{key3}') FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT matches((SELECT val FROM ref WHERE name = kind || '1'), '^[0-9a-f-]{36} [^,]+ 1,[0-9a-f-]{36} [^,]+ 2$', kind || ': the teacher confirms it with two items')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT is(pg_temp.plan('vesna', kind, '{key3}'), (SELECT val FROM ref WHERE name = kind || '1'), kind || ': a repeat answers the first plan and its items')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT is((SELECT count(*) FROM collaboration.revision_plan WHERE document_id = 'doc-a'), 2::bigint, 'each is written once, and the key serves each action by itself');
SELECT is((SELECT count(*) FROM collaboration.revision_plan_item i JOIN collaboration.revision_plan p ON p.id = i.plan_id WHERE p.document_id = 'doc-a'),
  4::bigint, 'with its items');
SELECT is(pg_temp.plan('vesna', kind, 'NULL'), 'ZD422: invalid input', kind || ': the variant with a key requires one')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT is(pg_temp.plan('vesna', kind, '{key4}', 9), 'ZD422: invalid input', kind || ': a refused request')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT unalike(pg_temp.plan('vesna', kind, '{key4}'), 'ZD%', kind || ': leaves its key free')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT is(pg_temp.plan(who, kind, '{key3}'), expected, format('%s: %s learns nothing about a used key', kind, who))
  FROM (VALUES ('plan'), ('marked')) AS k(kind) CROSS JOIN (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.plan('vesna', kind, '{key3}', 1, 'doc-none'), 'ZD403: forbidden', kind || ': an unknown work reads the same')
  FROM (VALUES ('plan'), ('marked')) AS k(kind);
SELECT is(pg_temp.keys(), 6::bigint, 'one key is kept for each thing written');

-- 4. Every field of the content counts: the same key with only that field changed is a conflict. Each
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
CREATE TEMP TABLE call (what text, actor text, first text, statement text, base jsonb);
INSERT INTO call VALUES
  ('voice', 'vesna', 'v1', 'SELECT voice_comment_id || '' '' || created_at FROM collaboration.create_voice_comment_with_key(%L, {key1}, %L, %L, %L, %L)',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('anchor', (SELECT val FROM ref WHERE name = 'anchor')),
     jsonb_build_array('audio', (SELECT val FROM ref WHERE name = 'sound')), '["mediaType", "audio/webm"]'::jsonb, '["durationMs", "1000"]'::jsonb));
INSERT INTO call SELECT kind, 'vesna', kind || '1',
    'SELECT string_agg(concat_ws('' '', plan_id, plan_minute, item_id, item_position), '','' ORDER BY item_position) FROM collaboration.' || f || '(%L, {key3}, %L, %L)',
    jsonb_build_array('["document", "doc-a"]'::jsonb, '["revision", "1"]'::jsonb, jsonb_build_array('items', (SELECT val FROM ref WHERE name = kind)))
  FROM (VALUES ('plan', 'create_revision_plan_with_key'), ('marked', 'create_marked_revision_plan_with_key')) AS k(kind, f);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('voice', 'document', 'doc-e'), ('voice', 'anchor', (SELECT val FROM ref WHERE name = 'anchor2')),
    ('voice', 'audio', (SELECT val FROM ref WHERE name = 'sound2')), ('voice', 'mediaType', 'audio/mp4'), ('voice', 'durationMs', '1001'),
    ('plan', 'document', 'doc-e'), ('plan', 'revision', '0'), ('plan', 'items', '[{"text": "Drugi plan."}]'),
    ('marked', 'document', 'doc-e'), ('marked', 'revision', '0'),
    ('marked', 'items', '[{"text": "Dopuniti uvod.", "label": "sources", "priority": "required"}]')) f (what, field, value) USING (what);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, NULL, NULL), r.val, c.what || ': the first content is still its repeat')
  FROM call c JOIN ref r ON r.name = c.first;

-- 5. Once the relation ends, a repeat is refused.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.voice('vesna', '{key1}'), 'ZD403: forbidden', 'a voice comment is not repeated to a former teacher');
SELECT is(pg_temp.plan('vesna', kind, '{key3}'), 'ZD403: forbidden', kind || ': nor a plan') FROM (VALUES ('plan'), ('marked')) AS k(kind);

SELECT * FROM finish();
ROLLBACK;
