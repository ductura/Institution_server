-- ARH-S9b: the shared request key (436-request-key.sql) on a new studio entry and on the opening of an
-- assessment round (migration 20261227392750). A repeated request writes nothing more, other content
-- under the key is ZD409, the limit of a lane does not refuse a repeat, only the creating commands take
-- a key, and access is checked on a repeat too (C-23). All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.keyed_studio_command(text, integer, text)',
      'collaboration.require_studio_exchange_author(text, text)',
      'collaboration.require_studio_assessment_teacher(text)',
      'collaboration.write_studio_exchange_with_key(text, text, text, uuid)',
      'collaboration.write_studio_assessment_with_key(text, text, uuid)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.keyed_studio_command(text, integer, text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.require_studio_exchange_author(text, text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.require_studio_assessment_teacher(text)', 'ductus_identity', false, true, NULL, false),
            ('collaboration.write_studio_exchange_with_key(text, text, text, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.write_studio_assessment_with_key(text, text, uuid)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the two actions are open to the web role alone and the helpers to nobody');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004381' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;

-- The work of another student of the same teacher.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('d'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

CREATE FUNCTION pg_temp.entries(p_lane text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM collaboration.studio_exchange WHERE lane = p_lane;
  RESET ROLE;
  RETURN v_count;
END $$;
CREATE FUNCTION pg_temp.rounds() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  SET LOCAL ROLE ductus_identity;
  SELECT count(*) INTO v_count FROM collaboration.studio_assessment;
  RESET ROLE;
  RETURN v_count;
END $$;
-- Keys are written as {name} placeholders of ref.
CREATE FUNCTION pg_temp.audio(p_quote text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('op', 'create', 'lane', 'audio', 'nodeId', 'a', 'quote', p_quote, 'note', '',
    'audio', 'data:audio/wav;base64,UklGRgQAAABXQVZF')
$$;
CREATE FUNCTION pg_temp.diary(p_lane text, p_text text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('op', 'create', 'lane', p_lane, 'period', 'Listopad', 'skill', 'Izvori', 'text', p_text)
$$;
CREATE FUNCTION pg_temp.enter(p_actor text, p_key text, p_command jsonb, p_lane text DEFAULT NULL, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.write_studio_exchange_with_key(%L, %L, %L, %s)::text',
    p_document, coalesce(p_lane, p_command->>'lane'), p_command::text, p_key))
$$;
CREATE FUNCTION pg_temp.round(p_actor text, p_key text, p_topic text, p_kind text DEFAULT 'rubric', p_op text DEFAULT 'open', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.write_studio_assessment_with_key(%L, %L, %s)::text',
    p_document, jsonb_build_object('op', p_op, 'kind', p_kind, 'nodeId', 'p1', 'topic', p_topic)::text, p_key))
$$;

-- 1. An entry of the teacher: once per key, also past the limit of the lane.
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.')), '', 'the teacher adds a recording');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.')), '', 'the same request answers the same');
SELECT is(pg_temp.entries('audio'), 1::bigint, 'one recording exists');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Druga.')), 'ZD409: conflict', 'another quote is a conflict');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.'), 'mentors'), 'ZD409: conflict', 'another lane is a conflict');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.'), NULL, 'doc-d'), 'ZD409: conflict', 'another work of the teacher is a conflict');
SELECT is(pg_temp.enter('vesna', 'NULL', pg_temp.audio('Prva.')), 'ZD422: invalid input', 'no key is invalid');
SELECT is(pg_temp.enter('vesna', '{key2}', pg_temp.audio('Prva.')), '', 'the same recording under another key is a new one');
SELECT is(pg_temp.enter('vesna', '{key' || n || '}', pg_temp.audio('Prva.')), '', 'recording ' || n)
  FROM generate_series(3, 5) n;
SELECT is(pg_temp.enter('vesna', '{key6}', pg_temp.audio('Prva.')), 'ZD409: conflict', 'the lane is full');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.')), '', 'a repeat passes a full lane');
SELECT is(pg_temp.entries('audio'), 5::bigint, 'five recordings exist');

-- 2. Entries of the student.
SELECT is(pg_temp.enter('ana', '{key1}', pg_temp.diary(lane, 'Napredujem.')), answer, title)
  FROM (VALUES (1, 'portfolio', '', 'the key of another person is free: the student adds to the portfolio'),
               (2, 'portfolio', '', 'the same request answers the same'),
               (3, 'private', 'ZD409: conflict', 'the private lane under the same key is a conflict')) v (n, lane, answer, title)
 ORDER BY n;
SELECT is(pg_temp.enter('ana', '{key2}', pg_temp.diary('private', 'Za mene.')), '', 'the student adds a private entry');
SELECT is(pg_temp.enter('ana', '{key2}', pg_temp.diary('private', 'Za mene.')), '', 'the same private entry answers the same');
SELECT is(pg_temp.enter('ana', '{key2}', pg_temp.diary('private', 'Drugo.')), 'ZD409: conflict', 'another text is a conflict');
SELECT is(pg_temp.entries('portfolio') || ' ' || pg_temp.entries('private'), '1 1', 'one entry in each lane');

-- 3. Only the creating commands take a key.
SELECT is(pg_temp.enter('vesna', '{key7}', '{"op":"revoke","lane":"audio","id":"00000000-0000-4000-8000-000000000001","revision":1}'),
  'ZD422: invalid input', 'a revocation takes no key');
SELECT is(pg_temp.enter('vesna', '{key7}', '[]'::jsonb, 'audio'), 'ZD422: invalid input', 'an array is no command');
SELECT is(pg_temp.round('vesna', '{key7}', 'Jasnoća', 'rubric', 'answer'), 'ZD422: invalid input', 'an answer takes no key');

-- 4. A round of the teacher.
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća'), '', 'a key belongs to one action: the teacher opens a round');
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća'), '', 'the same request answers the same');
SELECT is(pg_temp.rounds(), 1::bigint, 'one round exists');
SELECT is(pg_temp.round('vesna', '{key1}', 'Izvori'), 'ZD409: conflict', 'another topic is a conflict');
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća', 'method'), 'ZD409: conflict', 'another kind is a conflict');
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća', 'rubric', 'open', 'doc-d'), 'ZD409: conflict', 'another work of the teacher is a conflict');
SELECT is(pg_temp.round('vesna', 'NULL', 'Jasnoća'), 'ZD422: invalid input', 'no key is invalid');
SELECT is(pg_temp.rounds(), 1::bigint, 'a refusal writes no round');

-- 5. Access (C-23).
SELECT is(pg_temp.enter(actor, '{key8}', pg_temp.audio('Prva.')), 'ZD403: forbidden', actor || ' adds no recording')
  FROM unnest(ARRAY['ana', 'dora', 'iva', 'nina', 'boris', 'petra', 'tomo', 'lea']) actor;
SELECT is(pg_temp.enter('vesna', '{key8}', pg_temp.diary('portfolio', 'Tuđe.')), 'ZD403: forbidden', 'the teacher adds nothing to the portfolio');
SELECT is(pg_temp.round(actor, '{key8}', 'Jasnoća'), 'ZD403: forbidden', actor || ' opens no round')
  FROM unnest(ARRAY['ana', 'dora', 'iva', 'nina', 'boris', 'petra', 'tomo', 'lea']) actor;
SELECT is(pg_temp.enter(actor, '{key1}', pg_temp.audio('Prva.')), 'ZD401: not authenticated', actor || ' has no session for a recording')
  FROM unnest(ARRAY['anon', 'closed', 'expired']) actor;
SELECT is(pg_temp.round(actor, '{key1}', 'Jasnoća'), 'ZD401: not authenticated', actor || ' has no session for a round')
  FROM unnest(ARRAY['anon', 'closed', 'expired']) actor;
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.'), NULL, 'doc-none'), 'ZD403: forbidden', 'a used key opens no other work');
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća', 'rubric', 'open', 'doc-none'), 'ZD403: forbidden', 'nor a round in it');

UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('vesna') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.enter('vesna', '{key1}', pg_temp.audio('Prva.')), 'ZD403: forbidden', 'who left the course gets no repeat of a recording');
SELECT is(pg_temp.round('vesna', '{key1}', 'Jasnoća'), 'ZD403: forbidden', 'nor of a round');
SELECT is(pg_temp.entries('audio') || ' ' || pg_temp.rounds(), '5 1', 'nothing more was written');

SELECT * FROM finish();
ROLLBACK;
