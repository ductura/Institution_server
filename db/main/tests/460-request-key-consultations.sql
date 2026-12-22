-- ARH-S9b: the shared request key (436-request-key.sql) on consultations (migration 20261227391000).
-- A repeated request answers the first outcome and writes nothing more, another content under the key
-- is ZD409, the limits do not refuse a repeat, and the relation is checked on a repeat too (C-23).
-- Two open connections are in tests/db/request-key-consultations-race.integration.test.ts.
-- All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004600' || lpad(n::text, 2, '0')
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
-- Keys and records are written as {name} placeholders of ref. The instant of a slot is a whole hour
-- some hours after now().
CREATE FUNCTION pg_temp.slot(p_actor text, p_key text, p_topic text DEFAULT 'Tema', p_hours integer DEFAULT 48, p_document text DEFAULT 'doc-a', p_preparation text DEFAULT 'NULL, NULL, NULL') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT institution.request_consultation_slot_with_key(%L, %s, %L::timestamptz, %L, %s)::text',
    p_document, p_key, date_trunc('hour', now()) + make_interval(hours => p_hours), p_topic, p_preparation))
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_key text, p_topic text DEFAULT 'Tema', p_held_at text DEFAULT 'NULL', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.create_consultation_record_with_key(%L, %s, ''2026-11-18'', 1, %L, ''Izmišljeni dogovor.'', %s)::text',
    p_document, p_key, p_topic, p_held_at))
$$;
CREATE FUNCTION pg_temp.addition(p_actor text, p_key text, p_body text DEFAULT 'Izmišljena dopuna.', p_record text DEFAULT '{r1}', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT addition_id || '' '' || addition_minute FROM collaboration.add_consultation_addition_with_key(%L, %s, %s, %L)',
    p_document, p_key, p_record, p_body))
$$;
CREATE FUNCTION pg_temp.task(p_actor text, p_key text, p_body text DEFAULT 'Izmišljeni zadatak.', p_detail text DEFAULT 'NULL, NULL', p_record text DEFAULT '{r1}', p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.add_consultation_task_with_key(%L, %s, %s, %L, %s)::text',
    p_document, p_key, p_record, p_body, p_detail))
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
      'collaboration.require_consultation_role(text, text)',
      'institution.request_consultation_slot_with_key(text, uuid, timestamptz, text, text, integer, integer)',
      'collaboration.create_consultation_record_with_key(text, uuid, date, bigint, text, text, timestamptz)',
      'collaboration.add_consultation_addition_with_key(text, uuid, uuid, text)',
      'collaboration.add_consultation_task_with_key(text, uuid, uuid, text, text, date)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.require_consultation_role(text, text)', 'ductus_identity', false, true, NULL, false),
            ('institution.request_consultation_slot_with_key(text, uuid, timestamptz, text, text, integer, integer)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.create_consultation_record_with_key(text, uuid, date, bigint, text, text, timestamptz)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.add_consultation_addition_with_key(text, uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.add_consultation_task_with_key(text, uuid, uuid, text, text, date)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the four actions are open to the web role alone and the helper to nobody');

-- 2. A slot, asked for by the student.
INSERT INTO ref SELECT 's1', pg_temp.slot('ana', '{key1}');
SELECT matches((SELECT val FROM ref WHERE name = 's1'), '^[0-9a-f-]{36}$', 'the student asks for a slot');
SELECT is(pg_temp.slot('ana', '{key1}'), (SELECT val FROM ref WHERE name = 's1'), 'a repeated request answers the first slot');
SET LOCAL TimeZone TO 'Asia/Tokyo';
SELECT is(pg_temp.slot('ana', '{key1}'), (SELECT val FROM ref WHERE name = 's1'), 'the time zone of the session is not content');
SET LOCAL TimeZone TO 'UTC';
SELECT is((SELECT count(*) FROM institution.consultation_slot WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.slot('ana', '{key1}', 'Druga tema'), 'ZD409: conflict', 'another topic under the key is refused');
SELECT is(pg_temp.slot('ana', '{key1}', 'Tema', 49), 'ZD409: conflict', 'so is another instant');
SELECT is(pg_temp.slot('ana', '{key1}', 'Tema', 48, 'doc-a', '''Priprema.'', 1, 2'), 'ZD409: conflict', 'and a preparation');
SELECT is(pg_temp.slot('ana', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.slot(who, '{key1}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('vesna', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.slot('ana', '{key1}', 'Tema', 48, 'doc-none'), 'ZD403: forbidden', 'an unknown work reads the same');
SELECT is(pg_temp.slot('ana', '{key2}', 'Tema', -1), 'ZD422: invalid input', 'a refused request');
SELECT matches(pg_temp.slot('ana', '{key2}', 'Tema', 50), '^[0-9a-f-]{36}$', 'leaves its key free');
SELECT unalike(pg_temp.slot('ana', '{key' || n || '}', 'Tema ' || n), 'ZD%', 'slot ' || n || ' is asked for')
  FROM generate_series(3, 20) n;
SELECT is(pg_temp.slot('ana', '{key21}', 'Tema 21'), 'ZD422: invalid input', 'the twenty-first open slot is refused');
SELECT is(pg_temp.slot('ana', '{key1}'), (SELECT val FROM ref WHERE name = 's1'), 'a repeat past the limit still answers');

-- 3. A record, written by the teacher.
INSERT INTO ref SELECT 'r1', pg_temp.record('vesna', '{key22}');
SELECT matches((SELECT val FROM ref WHERE name = 'r1'), '^[0-9a-f-]{36}$', 'the teacher writes a record');
SELECT is(pg_temp.record('vesna', '{key22}'), (SELECT val FROM ref WHERE name = 'r1'), 'a repeated record answers the first one');
SELECT is((SELECT count(*) FROM collaboration.consultation_record WHERE document_id = 'doc-a'), 1::bigint, 'and is written once');
SELECT is(pg_temp.record('vesna', '{key22}', 'Druga tema'), 'ZD409: conflict', 'another topic under the key is refused');
SELECT is(pg_temp.record('vesna', '{key22}', 'Tema', '''2026-11-18T10:05:00Z'''), 'ZD409: conflict', 'so is a time of the meeting');
SELECT is(pg_temp.record('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.record(who, '{key22}'), expected, who || ' learns nothing about a used key')
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('dora', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'),
               ('petra', 'ZD403: forbidden'), ('iva', 'ZD403: forbidden'),
               ('anon', 'ZD401: not authenticated'), ('expired', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.record('vesna', '{key23}', ''), 'ZD422: invalid input', 'a refused record');
INSERT INTO ref SELECT 'r2', pg_temp.record('vesna', '{key23}', 'Tema', '''2026-11-18T10:05:10Z''');
SELECT matches((SELECT val FROM ref WHERE name = 'r2'), '^[0-9a-f-]{36}$', 'leaves its key free');
SELECT is(pg_temp.record('vesna', '{key23}', 'Tema', '''2026-11-18T11:05:59+01'''), (SELECT val FROM ref WHERE name = 'r2'),
  'the record keeps the minute, so other seconds are the same record');

-- 4. An addition to a record.
INSERT INTO ref SELECT 'a1', pg_temp.addition('vesna', '{key24}');
SELECT matches((SELECT val FROM ref WHERE name = 'a1'), '^[0-9a-f-]{36} ', 'the teacher adds to a record');
SELECT is(pg_temp.addition('vesna', '{key24}'), (SELECT val FROM ref WHERE name = 'a1'), 'a repeated addition answers the first one, with its minute');
SELECT is((SELECT count(*) FROM collaboration.consultation_addition WHERE record_id = pg_temp.id('r1')), 1::bigint, 'and is written once');
SELECT is(pg_temp.addition('vesna', '{key24}', 'Druga dopuna.'), 'ZD409: conflict', 'another text under the key is refused');
SELECT is(pg_temp.addition('vesna', '{key24}', 'Izmišljena dopuna.', '{r2}'), 'ZD409: conflict', 'so is another record');
SELECT is(pg_temp.addition('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.addition(who, '{key24}'), 'ZD403: forbidden', who || ' may not add')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'petra', 'iva']) who;
SELECT is(pg_temp.addition('vesna', '{key25}', 'Izmišljena dopuna.', '{key1}'), 'ZD403: forbidden', 'an unknown record is refused');

-- 5. A task from a record: at most twenty, and a repeat is not one of them.
INSERT INTO ref SELECT 't1', pg_temp.task('vesna', '{key25}', 'Izmišljeni zadatak.', '''student_task'', ''2027-01-15''');
SELECT is(pg_temp.task('vesna', '{key25}', 'Izmišljeni zadatak.', '''student_task'', ''2027-01-15'''), (SELECT val FROM ref WHERE name = 't1'),
  'a repeated task answers the first one');
SELECT is((SELECT count(*) FROM collaboration.consultation_task WHERE record_id = pg_temp.id('r1')), 1::bigint, 'and is written once');
SELECT is(pg_temp.task('vesna', '{key25}'), 'ZD409: conflict', 'a task without the details is another content');
SELECT is(pg_temp.task('vesna', '{key25}', 'Drugi zadatak.', '''student_task'', ''2027-01-15'''), 'ZD409: conflict', 'so is another text');
SELECT is(pg_temp.task('vesna', 'NULL'), 'ZD422: invalid input', 'the variant with a key requires one');
SELECT is(pg_temp.task(who, '{key25}'), 'ZD403: forbidden', who || ' may not set a task')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'petra', 'iva']) who;
DO $$ BEGIN
  FOR n IN 2..20 LOOP
    PERFORM pg_temp.ask('vesna', format('SELECT collaboration.add_consultation_task_v2(''doc-a'', {r1}, ''Zadatak %s'', NULL, NULL)::text', n));
  END LOOP;
END $$;
SELECT is(pg_temp.task('vesna', '{key26}'), 'ZD422: invalid input', 'the twenty-first task is refused');
SELECT is(pg_temp.task('vesna', '{key25}', 'Izmišljeni zadatak.', '''student_task'', ''2027-01-15'''), (SELECT val FROM ref WHERE name = 't1'),
  'a repeat past the limit still answers');

-- 6. One key serves each action by itself, and only what was written keeps its key.
SELECT unalike(pg_temp.addition('vesna', '{key22}'), 'ZD%', 'a key used for a record is free for an addition');
SELECT is(pg_temp.keys(), 25::bigint, 'one key is kept for each thing written');

-- 7. Every field of the content counts: the same key with only that field changed is a conflict. Each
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
  ('slot', 'ana', 's1', 'SELECT institution.request_consultation_slot_with_key(%L, {key1}, %L, %L, %L, %L, %L)::text',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('starts', date_trunc('hour', now()) + interval '48 hours'),
     '["topic", "Tema"]'::jsonb, '["preparation", null]'::jsonb, '["changed", null]'::jsonb, '["resolved", null]'::jsonb)),
  ('record', 'vesna', 'r1', 'SELECT collaboration.create_consultation_record_with_key(%L, {key22}, %L, %L, %L, %L, %L)::text',
   '[["document", "doc-a"], ["heldOn", "2026-11-18"], ["revision", "1"], ["topic", "Tema"], ["agreement", "Izmišljeni dogovor."], ["heldAt", null]]'),
  ('addition', 'vesna', 'a1',
   'SELECT addition_id || '' '' || addition_minute FROM collaboration.add_consultation_addition_with_key(%L, {key24}, %L, %L)',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('record', pg_temp.id('r1')), '["body", "Izmišljena dopuna."]'::jsonb)),
  ('task', 'vesna', 't1', 'SELECT collaboration.add_consultation_task_with_key(%L, {key25}, %L, %L, %L, %L)::text',
   jsonb_build_array('["document", "doc-a"]'::jsonb, jsonb_build_array('record', pg_temp.id('r1')), '["body", "Izmišljeni zadatak."]'::jsonb,
     '["kind", "student_task"]'::jsonb, '["dueOn", "2027-01-15"]'::jsonb));
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, f.field, f.value), 'ZD409: conflict', format('%s: another %s under the key', c.what, f.field))
  FROM call c JOIN (VALUES
    ('slot', 'document', 'doc-e'), ('slot', 'starts', (date_trunc('hour', now()) + interval '49 hours')::text), ('slot', 'topic', 'Druga tema'),
    ('slot', 'preparation', 'Priprema.'), ('slot', 'changed', '1'), ('slot', 'resolved', '2'),
    ('record', 'document', 'doc-e'), ('record', 'heldOn', '2026-11-17'), ('record', 'revision', '0'), ('record', 'topic', 'Druga tema'),
    ('record', 'agreement', 'Drugi dogovor.'), ('record', 'heldAt', '2026-11-18T10:05:00Z'),
    ('addition', 'document', 'doc-e'), ('addition', 'record', pg_temp.id('r2')::text), ('addition', 'body', 'Druga dopuna.'),
    ('task', 'document', 'doc-e'), ('task', 'record', pg_temp.id('r2')::text), ('task', 'body', 'Drugi zadatak.'),
    ('task', 'kind', 'teacher_task'), ('task', 'dueOn', '2027-01-16')) f (what, field, value) USING (what);
SELECT is(pg_temp.with_field(c.actor, c.statement, c.base, NULL, NULL), r.val, c.what || ': the first content is still its repeat')
  FROM call c JOIN ref r ON r.name = c.first;

-- 8. Once the relation ends, a repeat is refused.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.record('vesna', '{key22}'), 'ZD403: forbidden', 'a record is not repeated to a former teacher');
SELECT is(pg_temp.addition('vesna', '{key24}'), 'ZD403: forbidden', 'nor an addition');
SELECT is(pg_temp.task('vesna', '{key25}', 'Izmišljeni zadatak.', '''student_task'', ''2027-01-15'''), 'ZD403: forbidden', 'nor a task');

SELECT * FROM finish();
ROLLBACK;
