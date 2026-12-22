-- ARH-S9b: the shared request key (436-request-key.sql) on the actions that leave a second entry in
-- the record of a student's work (migrations 20261227393000, 20261227394000) and the imports of a
-- file, where the id the web process derives from the key plays the same part (20261227395000).
-- A repeated request answers the first outcome and writes nothing more, another content under the key
-- is refused, and access is checked on a repeat too (C-23). Two open connections are in
-- tests/db/request-key-evidence-race.integration.test.ts. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004380' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;
INSERT INTO ref VALUES
  ('src_a', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), ('src_b', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab'),
  ('conv', '00000000-0000-4000-8000-000000438a01'), ('req', '00000000-0000-4000-8000-000000438a02'),
  ('said', '00000000-0000-4000-8000-000000438a03'), ('answer', '00000000-0000-4000-8000-000000438a04'),
  ('mile', '00000000-0000-4000-8000-000000438a05'), ('mile2', '00000000-0000-4000-8000-000000438a06'),
  ('h_c1', encode(sha256(convert_to('demo-c1', 'UTF8')), 'hex')),
  ('h_t1', encode(sha256(convert_to('demo-t1', 'UTF8')), 'hex')),
  ('h_none', encode(sha256(convert_to('demo-none', 'UTF8')), 'hex'));

CREATE FUNCTION pg_temp.count_of(p_table text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_count bigint;
BEGIN
  EXECUTE 'SELECT count(*) FROM ' || p_table INTO v_count;
  RETURN v_count;
END $$;

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'app.add_submission_note_with_key(uuid, uuid, text)',
      'institution.add_source_proof_with_key(uuid, uuid, uuid, text, text, bytea)',
      'app.work_origin_record_with_key(text, uuid, text, integer)',
      'app.input_rhythm_record_with_key(text, uuid, integer[])',
      'assistant.create_ai_transfer_with_key(text, uuid, uuid, text)',
      'app.add_work_milestone_with_key(text, uuid, text, timestamptz, text)',
      'app.addin_record_add_with_key(text, uuid, text, text, text, integer)',
      'collaboration.prepare_import_once(text, uuid, text, text, text)',
      'collaboration.prepare_milestone_version_once(text, uuid, uuid, text, integer, text, text)',
      'collaboration.prepare_cloud_milestone_version_once(text, uuid, uuid, text, integer, text, text, text, timestamptz, uuid)',
      'institution.require_source_proof_author(uuid, uuid)',
      'institution.addin_record_key_id(uuid, uuid)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('app.add_submission_note_with_key(uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.add_source_proof_with_key(uuid, uuid, uuid, text, text, bytea)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.work_origin_record_with_key(text, uuid, text, integer)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.input_rhythm_record_with_key(text, uuid, integer[])', 'ductus_identity', true, true, 'ductus_app', false),
            ('assistant.create_ai_transfer_with_key(text, uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.add_work_milestone_with_key(text, uuid, text, timestamptz, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('app.addin_record_add_with_key(text, uuid, text, text, text, integer)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.prepare_import_once(text, uuid, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.prepare_milestone_version_once(text, uuid, uuid, text, integer, text, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.prepare_cloud_milestone_version_once(text, uuid, uuid, text, integer, text, text, text, timestamptz, uuid)', 'ductus_identity', true, true, 'ductus_app', false),
            ('institution.require_source_proof_author(uuid, uuid)', 'ductus_identity', false, true, NULL, false),
            ('institution.addin_record_key_id(uuid, uuid)', 'ductus_identity', false, true, NULL, false) $$,
  'the actions are open to the web role alone and the helpers to nobody');

-- 2. What the actions stand on: a source, an answer of the assistant and a mentored work.
SELECT isnt(pg_temp.ask('ana', $q$ SELECT institution.save_work_source({z1}, jsonb_build_object(
  'id', {src_a}, 'type', 'book', 'year', 2024, 'title', 'Kućno kompostiranje', 'place', 'Zagreb',
  'publisher', 'Izmišljena naklada', 'authors',
  '[{"kind": "person", "family": "Izmišljenić", "given": "Mara"}]'::jsonb))::text $q$), NULL, 'the work has a source');
SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id)
VALUES (pg_temp.id('conv'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'));
INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version, conversation_id,
  idempotency_key, request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version, state)
VALUES (pg_temp.id('req'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 2, pg_temp.id('conv'),
  '00000000-0000-4000-8000-000000438a09', pg_temp.sha('r1'), 1, 'proofreading', 'provider-test-a', 'model-test-1', 'test-1', 'reserved');
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
VALUES (pg_temp.id('said'), pg_temp.id('conv'), pg_temp.id('fak_a'), 1, pg_temp.id('req'), 'student_paragraph',
  'Izmišljeni odlomak.', pg_temp.sha('Izmišljeni odlomak.'));
UPDATE assistant.request SET state = 'sent', sent_at = now() WHERE id = pg_temp.id('req');
UPDATE assistant.request SET state = 'completed', finished_at = now() WHERE id = pg_temp.id('req');
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
VALUES (pg_temp.id('answer'), pg_temp.id('conv'), pg_temp.id('fak_a'), 2, pg_temp.id('req'), 'provider_response',
  'Prva rečenica. Druga rečenica.', pg_temp.sha('Prva rečenica. Druga rečenica.'));
RESET ROLE;
SELECT matches(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({zm1})'), '^opened', 'Ana opens her mentored work');
INSERT INTO ref SELECT 'mdoc', d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
 WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1');

-- 3. The six actions with the shared key. <key> and <what> stand for the key and the content.
CREATE TEMP TABLE act (n int, name text, who text, call text, what text, other text, broken text, stored text);
INSERT INTO act VALUES
  (1, 'a note at the hand-in', 'ana', 'SELECT t::text FROM app.add_submission_note_with_key({z1}, <key>, <what>) t',
    '''Prva napomena''', '''Druga napomena''', '''''', 'evidence.submission_note'),
  (2, 'a proof of a source', 'ana',
    'SELECT t::text FROM institution.add_source_proof_with_key({z1}, <key>, {src_a}, <what>, ''Bilješka'', decode(''ffd8ffe000ffd9'', ''hex'')) t',
    '''12''', '''13''', 'repeat(''1'', 5000)', 'institution.source_proof'),
  (3, 'an entry on the origin of text', 'ana', 'SELECT app.work_origin_record_with_key(''doc-a'', <key>, ''typed'', <what>)::text',
    '600', '601', '0', 'evidence.origin_change'),
  (4, 'a burst of typing', 'ana', 'SELECT recorded::text FROM app.input_rhythm_record_with_key(''doc-a'', <key>, <what>)',
    'ARRAY[120, 80]', 'ARRAY[80, 120]', 'ARRAY[-1]', 'evidence.input_rhythm'),
  (5, 'a transfer from the assistant', 'ana', 'SELECT t::text FROM assistant.create_ai_transfer_with_key(''doc-a'', <key>, {answer}, <what>) t',
    '''Prva rečenica.''', '''Druga rečenica.''', '''''', 'assistant.ai_transfer'),
  (6, 'a milestone of the plan', 'marko',
    'SELECT string_agg(t::text, '';'' ORDER BY t."position") FROM app.add_work_milestone_with_key({mdoc}, <key>, <what>, ''2027-03-01T12:00:00Z'', ''topic_text'') t',
    '''Prva dionica''', '''Druga dionica''', '''''', 'institution.work_milestone');
CREATE FUNCTION pg_temp.go(p_n int, p_who text, p_key text, p_what text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, replace(replace(call, '<key>', p_key), '<what>', p_what)) FROM act WHERE n = p_n
$$;
CREATE TEMP TABLE got AS SELECT n, pg_temp.count_of(stored) AS before, NULL::text AS first FROM act;
UPDATE got SET first = pg_temp.go(act.n, who, '{key1}', what) FROM act WHERE act.n = got.n;
SELECT ok(first IS NOT NULL AND first !~ '^[0-9A-Z]{5}: ', name || ' is written: ' || coalesce(left(first, 40), 'NULL')) FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key1}', what), first, name || ', repeated, answers the first one') FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.count_of(stored), before + 1, name || ' is written once') FROM act JOIN got USING (n) ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key1}', other), 'ZD409: conflict', name || ': other content under the key is refused') FROM act ORDER BY n;
SELECT is(pg_temp.go(n, who, 'NULL', what), 'ZD422: invalid input', name || ': the variant with a key requires one') FROM act ORDER BY n;
SELECT is(pg_temp.go(n, who, '{key2}', broken), 'ZD422: invalid input', name || ' that is refused') FROM act ORDER BY n;
SELECT ok(pg_temp.go(n, who, '{key2}', other) !~ '^[0-9A-Z]{5}: ', name || ' leaves its key free') FROM act ORDER BY n;
SELECT is(pg_temp.count_of(stored), before + 2, name || ' under another key is a second one') FROM act JOIN got USING (n) ORDER BY n;

-- Who may not do the action learns nothing about a used key: the refusal is the one the function
-- without a key gives, whether the key was used or not.
SELECT is(pg_temp.go(act.n, w.who, '{key1}', what), w.expected, name || ' under a used key: ' || w.who || ' is refused')
  FROM act JOIN (VALUES
    (1, 'boris', 'ZD403: forbidden'), (1, 'vesna', 'ZD403: forbidden'), (1, 'tomo', 'ZD403: forbidden'),
    (2, 'boris', 'ZD403: forbidden'), (2, 'vesna', 'ZD403: forbidden'), (2, 'tomo', 'ZD403: forbidden'),
    (3, 'boris', 'ZD403: forbidden'), (3, 'vesna', 'ZD403: forbidden'), (3, 'tomo', 'ZD403: forbidden'),
    (4, 'boris', 'ZD403: forbidden'), (4, 'vesna', 'ZD403: forbidden'), (4, 'tomo', 'ZD403: forbidden'),
    (5, 'boris', 'ZD403: forbidden'), (5, 'vesna', 'ZD403: forbidden'), (5, 'tomo', 'ZD403: forbidden'),
    (6, 'ana', 'ZD403: forbidden'), (6, 'vesna', 'ZD404: not found'), (6, 'tomo', 'ZD404: not found'),
    (1, 'anon', 'ZD401: not authenticated'), (2, 'anon', 'ZD401: not authenticated'), (3, 'anon', 'ZD401: not authenticated'),
    (4, 'anon', 'ZD401: not authenticated'), (5, 'anon', 'ZD401: not authenticated'), (6, 'anon', 'ZD401: not authenticated'),
    (1, 'expired', 'ZD401: not authenticated'), (2, 'expired', 'ZD401: not authenticated'), (3, 'expired', 'ZD401: not authenticated'),
    (4, 'expired', 'ZD401: not authenticated'), (5, 'expired', 'ZD401: not authenticated'), (6, 'expired', 'ZD401: not authenticated')
  ) AS w(n, who, expected) USING (n) ORDER BY act.n, w.who;
SELECT is(pg_temp.go(act.n, w.who, '{key9}', what), pg_temp.go(act.n, w.who, '{key1}', what), name || ': ' || w.who || ' cannot tell a used key from a free one')
  FROM act CROSS JOIN (VALUES ('boris'), ('vesna'), ('tomo'), ('anon')) AS w(who) ORDER BY act.n, w.who;

-- 4. The Word link: the key belongs to the link and lives in the row.
SELECT ok(pg_temp.ask('ana', 'SELECT t::text FROM app.addin_link_create({z1}, {h_c1}) t') !~ '^[0-9A-Z]{5}: ', 'Ana makes a code');
SELECT ok(pg_temp.ask('anon', 'SELECT t::text FROM app.addin_pair({h_c1}, {h_t1}, ''addin_word'') t') !~ '^[0-9A-Z]{5}: ', 'Word is linked');
CREATE FUNCTION pg_temp.word(p_key text, p_rest text, p_token text DEFAULT '{h_t1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format('SELECT t::text FROM app.addin_record_add_with_key(%s, %s, %s) t', p_token, p_key, p_rest))
$$;
INSERT INTO ref SELECT 'snap', pg_temp.word('{key1}', $$'snapshot', 'interval', 'Izmišljeni tekst.', NULL$$);
SELECT matches(val, '^\([0-9a-f-]{36},', 'a snapshot is recorded') FROM ref WHERE name = 'snap';
SELECT is(pg_temp.word('{key1}', $$'snapshot', 'interval', 'Izmišljeni tekst.', NULL$$), (SELECT val FROM ref WHERE name = 'snap'),
  'a repeat inside the ten seconds answers the first snapshot');
SELECT is(pg_temp.word('{key1}', $$'snapshot', 'interval', 'Drugi tekst.', NULL$$), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.word('{key1}', $$'paste', NULL, NULL, 12$$), 'ZD409: conflict', 'so is another kind');
SELECT matches(pg_temp.word('{key2}', $$'snapshot', 'interval', 'Izmišljeni tekst.', NULL$$), '^ZD429', 'a new snapshot still waits ten seconds');
SELECT is(pg_temp.word('{key1}', $$'snapshot', 'interval', 'Izmišljeni tekst.', NULL$$, '{h_none}'), 'ZD401: not authenticated', 'an unknown token learns nothing');
INSERT INTO ref SELECT 'paste', pg_temp.word('{key3}', $$'paste', NULL, NULL, 12$$);
SELECT is(pg_temp.word('{key3}', $$'paste', NULL, NULL, 12$$), (SELECT val FROM ref WHERE name = 'paste'), 'a repeated paste answers the first one');
SELECT isnt(pg_temp.word('NULL', $$'paste', NULL, NULL, 12$$), (SELECT val FROM ref WHERE name = 'paste'), 'without a key every paste is a new one');
SELECT is(pg_temp.word('{key1}', $$'snapshot', 'save', 'Izmišljeni tekst.', NULL$$), 'ZD409: conflict', 'another trigger under the key is refused');
SELECT is(pg_temp.word('{key3}', $$'paste', NULL, NULL, 13$$), 'ZD409: conflict', 'another length of a paste under the key is refused');
SELECT is(pg_temp.count_of('institution.addin_record'), 3::bigint, 'one snapshot and two pastes');

-- 5. Imports: the id is the memory of the request.
CREATE FUNCTION pg_temp.manifest(p_id text, p_length int) RETURNS text LANGUAGE sql AS $$
  SELECT '{"contentSha256":"' || repeat('2', 64) || '","documentId":"doc-a","fileFormat":"docx","importId":"' || pg_temp.id(p_id)
    || '","importKind":"file-upload","manifestSchema":"ductus-import-manifest-v1","rawByteLength":' || p_length
    || ',"rawSha256":"' || repeat('1', 64) || '","traces":[]}'
$$;
CREATE FUNCTION pg_temp.import(p_who text, p_id text, p_length int DEFAULT 48213, p_name text DEFAULT 'rad.docx') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT t::text FROM collaboration.prepare_import_once(''doc-a'', {%s}, %L, %L, %L) t',
    p_id, pg_temp.manifest(p_id, p_length), pg_temp.sha(pg_temp.manifest(p_id, p_length)), p_name))
$$;
INSERT INTO ref SELECT 'imp', pg_temp.import('ana', 'key1');
SELECT matches(val, '^\(prepared,', 'an import is prepared') FROM ref WHERE name = 'imp';
SELECT is(pg_temp.import('ana', 'key1'), (SELECT val FROM ref WHERE name = 'imp'), 'a repeated import answers the first one');
SELECT is(pg_temp.count_of('collaboration.import_event'), 1::bigint, 'and is written once');
SELECT is(pg_temp.import('ana', 'key1', 48214), 'ZD409: conflict', 'another file under the id is refused');
SELECT is(pg_temp.import('ana', 'key1', 48213, 'drugi.docx'), 'ZD409: conflict', 'so is another file name');
SELECT is(pg_temp.import(who, 'key1'), expected, 'a used import id: ' || who || ' is refused')
  FROM (VALUES ('boris', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS t(who, expected);

SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES (pg_temp.id('mile'), pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt'),
       (pg_temp.id('mile2'), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'Druga dionica');
RESET ROLE;
CREATE FUNCTION pg_temp.body(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.version(p_who text, p_id text, p_text text, p_mile text DEFAULT 'mile') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT concat_ws('' '', outcome, prepared_at, replayed) FROM collaboration.prepare_milestone_version_once(''doc-a'', {%s}, {%s}, ''docx'', 4821, %L, %L)',
    p_mile, p_id, pg_temp.body(p_text), pg_temp.sha(pg_temp.body(p_text))))
$$;
CREATE FUNCTION pg_temp.cloud(p_who text, p_id text, p_text text, p_next text, p_saved text DEFAULT '2026-11-20T21:03:00Z') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT concat_ws('' '', outcome, prepared_at, replayed) FROM collaboration.prepare_cloud_milestone_version_once(''doc-a'', {mile}, {%s}, ''docx'', 4821, %L, %L, ''google'', %L, %s)',
    p_id, pg_temp.body(p_text), pg_temp.sha(pg_temp.body(p_text)), p_saved, p_next))
$$;
CREATE TEMP TABLE versions AS SELECT pg_temp.version('ana', 'key5', 'Prva') AS file, pg_temp.cloud('ana', 'key6', 'Prva', 'NULL') AS cloud;
SELECT matches(file, '^prepared .* f$', 'a version of a milestone is prepared') FROM versions;
SELECT is(pg_temp.version('ana', 'key5', 'Prva'), regexp_replace(file, 'f$', 't'), 'a repeat answers it and says so') FROM versions;
SELECT is(pg_temp.version('ana', 'key5', 'Druga'), 'ZD409: conflict', 'another text under the id is refused');
SELECT is(pg_temp.version('ana', 'key5', 'Prva', 'mile2'), 'ZD409: conflict', 'so is another milestone');
SELECT matches(cloud, '^prepared .* f$', 'a version from the cloud is prepared') FROM versions;
SELECT is(pg_temp.cloud('ana', 'key6', 'Prva', 'NULL'), regexp_replace(cloud, 'f$', 't'), 'a repeat answers it and says so') FROM versions;
SELECT is(pg_temp.cloud('ana', 'key6', 'Prva', 'NULL', '2026-11-20T21:04:00Z'), 'ZD409: conflict', 'another time of saving under the id is refused');
SELECT is(pg_temp.cloud('ana', 'key6', 'Prva', '{key5}'), 'ZD409: conflict', 'a shorter list than the first one is refused');
-- The rest of what a version is made of: each alone makes it another request.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.prepare_milestone_version_once(''doc-a'', {mile}, {key5}, %L, %s, %L, %L)',
    format, length, pg_temp.body('Prva'), pg_temp.sha(pg_temp.body('Prva')))), 'ZD409: conflict', 'another ' || what || ' under the id is refused')
  FROM (VALUES ('file format', 'odt', 4821), ('file length', 'docx', 4822)) AS t(what, format, length);
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.prepare_cloud_milestone_version_once(''doc-a'', {%s}, {key6}, %L, %s, %L, %L, %L, ''2026-11-20T21:03:00Z'', NULL)',
    mile, format, length, pg_temp.body(body), pg_temp.sha(pg_temp.body(body)), provider)), 'ZD409: conflict', 'another ' || what || ' under the id of a cloud version is refused')
  FROM (VALUES ('milestone', 'mile2', 'docx', 4821, 'Prva', 'google'), ('file format', 'mile', 'odt', 4821, 'Prva', 'google'),
               ('file length', 'mile', 'docx', 4822, 'Prva', 'google'), ('text', 'mile', 'docx', 4821, 'Druga', 'google'),
               ('service', 'mile', 'docx', 4821, 'Prva', 'microsoft')) AS t(what, mile, format, length, body, provider);
SELECT is(pg_temp.version(who, 'key5', 'Prva'), expected, 'a used version id: ' || who || ' is refused')
  FROM (VALUES ('boris', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS t(who, expected);

-- 6. Every field of the content counts: the same key with only that field changed is a conflict. Each
-- changed value is one the caller has the relation to, so the refusal is the key's.
SELECT isnt(pg_temp.ask('ana', $q$ SELECT institution.save_work_source({z1}, jsonb_build_object(
  'id', {src_b}, 'type', 'book', 'year', 2023, 'title', 'Drugi priručnik', 'place', 'Zagreb',
  'publisher', 'Izmišljena naklada', 'authors',
  '[{"kind": "person", "family": "Izmišljenić", "given": "Mara"}]'::jsonb))::text $q$), NULL, 'the work has a second source');
SELECT isnt(pg_temp.ask('ana', $q$ SELECT institution.save_work_source({zm1}, jsonb_build_object(
  'id', {src_a}, 'type', 'book', 'year', 2024, 'title', 'Kućno kompostiranje', 'place', 'Zagreb',
  'publisher', 'Izmišljena naklada', 'authors',
  '[{"kind": "person", "family": "Izmišljenić", "given": "Mara"}]'::jsonb))::text $q$), NULL, 'and the mentored work the first one');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at)
VALUES (pg_temp.id('ms4'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('dora'), 'master_thesis', now() - interval '5 days');
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('zm4'), pg_temp.id('ms4'), pg_temp.id('fak_a'), 1, pg_temp.id('marko'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('zm4'), 1, 'ZM4', 'Upute za izmišljeni mentorski rad.', 'master_thesis', now(), now() + interval '365 days',
  'partially_allowed', '{proofreading}', 'extended', false, pg_temp.id('marko'));
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('zm4'), 1, pg_temp.id('dora'), pg_temp.id('fak_a'));
SELECT matches(pg_temp.ask('dora', 'SELECT outcome FROM app.open_student_work({zm4})'), '^opened', 'Marko mentors a second work');
SET CONSTRAINTS ALL IMMEDIATE;
INSERT INTO ref SELECT 'mdoc2', d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
 WHERE p.assignment_id = pg_temp.id('zm4');

CREATE FUNCTION pg_temp.with_field(p_actor text, p_call text, p_base jsonb, p_field text, p_value text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(p_call, VARIADIC ARRAY(
    SELECT CASE WHEN b.value->>0 = p_field THEN p_value ELSE b.value->>1 END
      FROM jsonb_array_elements(p_base) WITH ORDINALITY AS b (value, n) ORDER BY b.n)))
$$;
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text LANGUAGE sql AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE TEMP TABLE call (what text, actor text, statement text, base jsonb);
INSERT INTO call VALUES
  ('note', 'ana', 'SELECT t::text FROM app.add_submission_note_with_key(%L, {key20}, %L) t',
   jsonb_build_array(jsonb_build_array('assignment', pg_temp.val('z1')), '["text", "Tekst."]'::jsonb)),
  ('proof', 'ana', 'SELECT t::text FROM institution.add_source_proof_with_key(%L, {key20}, %L, %L, %L, decode(%L, ''hex'')) t',
   jsonb_build_array(jsonb_build_array('assignment', pg_temp.val('z1')), jsonb_build_array('source', pg_temp.val('src_a')),
     '["page", "12"]'::jsonb, '["note", "Bilješka"]'::jsonb, '["image", "ffd8ffe000ffd9"]'::jsonb)),
  ('origin', 'ana', 'SELECT app.work_origin_record_with_key(%L, {key20}, %L, %L)::text',
   '[["document", "doc-a"], ["kind", "typed"], ["characters", "600"]]'),
  ('rhythm', 'ana', 'SELECT recorded::text FROM app.input_rhythm_record_with_key(%L, {key20}, %L)',
   '[["document", "doc-a"], ["gaps", "{120,80}"]]'),
  ('transfer', 'ana', 'SELECT t::text FROM assistant.create_ai_transfer_with_key(%L, {key20}, %L, %L) t',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('response', pg_temp.val('answer')), '["text", "Prva rečenica."]'::jsonb)),
  ('milestone', 'marko', 'SELECT string_agg(t::text, '';'' ORDER BY t."position") FROM app.add_work_milestone_with_key(%L, {key20}, %L, %L, %L) t',
   jsonb_build_array(jsonb_build_array('document', pg_temp.val('mdoc')), '["title", "Treća dionica"]'::jsonb,
     '["due", "2027-03-01T12:00:00Z"]'::jsonb, '["submits", "topic_text"]'::jsonb));
CREATE TEMP TABLE written AS SELECT what, pg_temp.with_field(actor, statement, base, NULL, NULL) AS answer FROM call;
SELECT ok(answer !~ '^[0-9A-Z]{5}: ', what || ': the first request writes') FROM written;
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('note', 'assignment', pg_temp.val('zm1')), ('note', 'text', 'Drugi tekst.'),
    ('proof', 'assignment', pg_temp.val('zm1')), ('proof', 'source', pg_temp.val('src_b')), ('proof', 'page', '13'),
    ('proof', 'note', 'Druga bilješka'), ('proof', 'note', NULL), ('proof', 'image', 'ffd8ffe001ffd9'),
    ('origin', 'document', pg_temp.val('mdoc')), ('origin', 'kind', 'pasted'), ('origin', 'characters', '601'),
    ('rhythm', 'document', pg_temp.val('mdoc')), ('rhythm', 'gaps', '{80,120}'),
    ('transfer', 'document', pg_temp.val('mdoc')), ('transfer', 'response', pg_temp.val('said')), ('transfer', 'text', 'Druga rečenica.'),
    ('milestone', 'document', pg_temp.val('mdoc2')), ('milestone', 'title', 'Četvrta dionica'),
    ('milestone', 'due', '2027-03-02T12:00:00Z'), ('milestone', 'due', NULL), ('milestone', 'submits', 'full_text')
  ) f (what, field, value) USING (what);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, NULL, NULL), w.answer, c.what || ': the first content is still its repeat')
  FROM call c JOIN written w USING (what);
SELECT is(pg_temp.ask('ana', replace('SELECT concat_ws('' '', recorded, replayed) FROM app.input_rhythm_record_with_key(''doc-a'', {key19}, ARRAY[90, 70])', '{key19}', key)),
  expected, 'the rhythm says whether this call wrote it: ' || expected)
  FROM (VALUES (1, '{key19}', 't f'), (2, '{key19}', 't t')) AS t(n, key, expected) ORDER BY n;

-- 7. When the relation ends, so does the right to a repeat.
UPDATE institution.mentorship SET ended_at = clock_timestamp() WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.go(6, 'marko', '{key1}', what), 'ZD404: not found', 'a former mentor learns nothing about the key') FROM act WHERE n = 6;

SELECT * FROM finish();
ROLLBACK;
