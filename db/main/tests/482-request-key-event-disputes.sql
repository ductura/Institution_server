-- ARH-S9b: the shared request key (436-request-key.sql) on an amendment or a dispute of an event of a
-- work (migration 20261227392850). A repeated request answers the first record and writes nothing more,
-- other content under the key is ZD409, and only the author of the work gets the answer, on a repeat
-- too (C-23). All data here is invented; the documents are written as in 187.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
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
      'app.require_event_dispute_author(text)',
      'app.add_work_event_dispute_with_key(text, uuid, text, text, text)'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('app.require_event_dispute_author(text)', 'ductus_identity', false, true, NULL, false),
            ('app.add_work_event_dispute_with_key(text, uuid, text, text, text)', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'the action is open to the web role alone and the helper to nobody');

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004382' || lpad(n::text, 2, '0')
  FROM generate_series(1, 20) n;
-- The second assignment is there for a second work of the same student.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('z1b', '00000000-0000-4000-8000-0000000004b1');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
  SELECT pg_temp.id('z1b'), course_id, institution_id, current_version, created_by
    FROM institution.assignment WHERE id = pg_temp.id('z1');
INSERT INTO institution.assignment_version
  SELECT (jsonb_populate_record(v, jsonb_build_object('assignment_id', pg_temp.id('z1b')))).*
    FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('z1') ORDER BY v.version_no;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_a'), pg_temp.id('z1b'), pg_temp.id('ana')),
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_a'), 'project-b', pg_temp.id('ana'), repeat('b', 64)),
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), repeat('d', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('b', 64)),
  ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), repeat('d', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

CREATE FUNCTION pg_temp.add(p_actor text, p_key text, p_text text, p_kind text DEFAULT 'dispute',
                            p_event text DEFAULT 'pastes/0', p_work text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('' '', id, kind, event_id, text) FROM app.add_work_event_dispute_with_key(%L, %s, %L, %L, %L)',
    p_work, p_key, p_kind, p_event, p_text))
$$;
CREATE FUNCTION pg_temp.records(p_actor text, p_work text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT count(*)::text FROM app.work_event_disputes(%L)', p_work))
$$;

-- 1. Once per key.
CREATE TEMP TABLE first_answer AS SELECT pg_temp.add('ana', '{key1}', 'Ovo nije točno.') AS answer;
SELECT matches((SELECT answer FROM first_answer), '^[0-9a-f-]{36} dispute pastes/0 Ovo nije točno\.$', 'the author disputes an event');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.'), (SELECT answer FROM first_answer), 'the same request answers the same record');
SELECT is(pg_temp.records('ana'), '1', 'one record exists');
SELECT is(pg_temp.add('ana', '{key1}', 'Drugo.'), 'ZD409: conflict', 'another text is a conflict');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.', 'amendment'), 'ZD409: conflict', 'another kind is a conflict');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.', 'dispute', 'pastes/1'), 'ZD409: conflict', 'another event is a conflict');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.', 'dispute', 'pastes/0', 'doc-b'), 'ZD409: conflict', 'another work of the student is a conflict');
SELECT is(pg_temp.add('ana', 'NULL', 'Ovo nije točno.'), 'ZD422: invalid input', 'no key is invalid');
SELECT is(pg_temp.add('ana', '{key2}', ' '), 'ZD422: invalid input', 'an empty text is invalid');
SELECT is(pg_temp.records('ana'), '1', 'a refusal writes nothing');
SELECT isnt(pg_temp.add('ana', '{key2}', 'Ovo nije točno.'), (SELECT answer FROM first_answer), 'a refused key is free, and the same text under it is a new record');
SELECT is(pg_temp.records('ana'), '2', 'two records exist');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.'), (SELECT answer FROM first_answer), 'a repeat answers its own record, not the last one');

-- 2. Access (C-23).
SELECT is(pg_temp.add(actor, '{key1}', 'Ovo nije točno.'), 'ZD403: forbidden', actor || ' does not reach the work')
  FROM unnest(ARRAY['dora', 'vesna', 'marko', 'iva', 'nina', 'boris', 'petra', 'tomo', 'lea']) actor;
SELECT is(pg_temp.add(actor, '{key1}', 'Ovo nije točno.'), 'ZD401: not authenticated', actor || ' has no session')
  FROM unnest(ARRAY['anon', 'closed', 'expired']) actor;
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.', 'dispute', 'pastes/0', work), 'ZD403: forbidden', format('a used key does not open %L', work))
  FROM unnest(ARRAY['doc-d', 'doc-none', '', ' doc-a']) work;
SELECT isnt(pg_temp.add('dora', '{key1}', 'Ovo nije točno.', 'dispute', 'pastes/0', 'doc-d'), (SELECT answer FROM first_answer), 'the key of another person is free');
SELECT is(pg_temp.records('dora', 'doc-d'), '1', 'and writes to the own work only');

UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.add('ana', '{key1}', 'Ovo nije točno.'), 'ZD403: forbidden', 'who left the course gets no repeat');

SELECT * FROM finish();
ROLLBACK;
