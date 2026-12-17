-- SRV-PREDANO-8 srv-predano-uzivo-nast1 (LAB-EDITOR c.7667436658 item 4, NAST-1;
-- 20261224010000): the teacher's confirmation of a consultation record and
-- the confirmed copy of the minutes for the download. Only a teacher of the
-- work confirms, lists the confirmations and reads the copy; the student who
-- owns the work, another teacher, a student of another work and another
-- institution read a missing record (C-23). The copy is the record as it was
-- at the confirmation and never changes. Every person, course and text below
-- is invented; the documents are those of 163.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- One document of Ana on Z1 (fak-a) and one of Tomo on Z3 (fak-b), with a
-- revision, a package and a segment each, as the evidence role writes them.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-a', pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 0, NULL, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 1, 0, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 2, 1, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 3, 2, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 4, 3, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 5, 4, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 6, 5, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 7, 6, pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes
) VALUES
  ('pkg-a', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-a', 'project-a', pg_temp.id('ana'), 'standard-v1', 2097152);
INSERT INTO evidence.segment (
  id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from, sequence_to,
  event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at
) VALUES
  ('segment-a', 'pkg-a', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'synthetic-session-a', 1, 1, 1,
   jsonb_build_object('segmentHash', repeat('b', 64), 'payloadBytes', 123), repeat('b', 64), 123,
   'synthetic://pkg-a/segment-a', now());
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege;
--    only the web role executes the three functions, as SECURITY DEFINER.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname = 'consultation_teacher_confirmation'
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('consultation_teacher_confirmation') $$,
  'the identity role owns the confirmation table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'consultation_teacher_confirmation' $$,
  $$ VALUES ('consultation_teacher_confirmation_owner', '{ductus_identity}', 'ALL') $$,
  'the table has only the owner policy');
SELECT is((SELECT count(*)::integer FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence'])
    AS r WHERE has_table_privilege(r, 'collaboration.consultation_teacher_confirmation', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')), 0,
  'no role but the identity role has a right on the confirmation table');
SELECT bag_eq($$ SELECT f::text FROM unnest(ARRAY['collaboration.confirm_consultation_record(text,uuid)',
      'collaboration.list_consultation_teacher_confirmations(text)',
      'collaboration.consultation_minutes(text,uuid)']) AS f
    WHERE has_function_privilege('ductus_app', f::regprocedure, 'EXECUTE')
      AND NOT has_function_privilege('ductus_worker', f::regprocedure, 'EXECUTE')
      AND NOT has_function_privilege('ductus_evidence', f::regprocedure, 'EXECUTE')
      AND NOT has_function_privilege('ductus_retention', f::regprocedure, 'EXECUTE')
      AND NOT has_function_privilege('public', f::regprocedure, 'EXECUTE') $$,
  $$ VALUES ('collaboration.confirm_consultation_record(text,uuid)'),
            ('collaboration.list_consultation_teacher_confirmations(text)'),
            ('collaboration.consultation_minutes(text,uuid)') $$,
  'only the web role executes the confirmation functions');
SELECT ok(bool_and(p.prosecdef AND 'search_path=""' = ANY(p.proconfig) AND p.proowner = 'ductus_identity'::regrole), 
  'the confirmation functions are SECURITY DEFINER functions of the identity role with an empty search_path')
FROM pg_proc p WHERE p.oid IN ('collaboration.confirm_consultation_record(text,uuid)'::regprocedure,
  'collaboration.list_consultation_teacher_confirmations(text)'::regprocedure,
  'collaboration.consultation_minutes(text,uuid)'::regprocedure);
SELECT ok(NOT has_function_privilege('ductus_app', 'collaboration.consultation_minute_text(timestamptz)', 'EXECUTE'),
  'the minute helper is not the web role''s');

-- Two records of Ana's work by Vesna, the teacher of Z1: r1 with two
-- additions and two tasks (one with a kind and a deadline), r2 bare.
INSERT INTO ref SELECT 'r1', pg_temp.ask('vesna', $$ SELECT collaboration.create_consultation_record('doc-a', '2026-11-18', 1, 'Struktura rada', 'Dodati zaključak do petka.') $$);
INSERT INTO ref SELECT 'r2', pg_temp.ask('vesna', $$ SELECT collaboration.create_consultation_record('doc-a', '2026-11-25', 2, 'Izvori', '') $$);
SELECT matches(val, '^[0-9a-f-]{36}$', 'the teacher records consultation ' || name) FROM ref WHERE name IN ('r1', 'r2');
SELECT matches(pg_temp.ask('vesna', $$ SELECT addition_id FROM collaboration.add_consultation_addition('doc-a', {r1}, 'Rok je pomaknut na ponedjeljak.') $$),
  '^[0-9a-f-]{36}$', 'a first addition');
SELECT matches(pg_temp.ask('vesna', $$ SELECT addition_id FROM collaboration.add_consultation_addition('doc-a', {r1}, 'Dopuna: popis izvora.') $$),
  '^[0-9a-f-]{36}$', 'a second addition');
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Napisati zaključak.', 'student_task', '2026-11-25') $$),
  '^[0-9a-f-]{36}$', 'a task with a kind and a deadline');
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task('doc-a', {r1}, 'Pročitati poglavlje 2.') $$),
  '^[0-9a-f-]{36}$', 'a task without either');

-- 2. Who may confirm: only a teacher of the work. Ana, who owns it, every
--    stranger and every session that is not signed in are refused.
SELECT is(pg_temp.ask(a.name, $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-a', {r1}) $$),
  'ZD403: forbidden', a.name || ' cannot confirm a record of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT matches(pg_temp.ask(t.name, $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-a', {r1}) $$), '^ZD401',
  'a confirmation with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-a', gen_random_uuid()) $$),
  'ZD403: forbidden', 'an unknown record reads as a forbidden one');
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-b', {r1}) $$),
  'ZD403: forbidden', 'a record is not reachable through a work of another institution');
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-nema', {r1}) $$),
  'ZD403: forbidden', 'a record is not reachable through a missing work');
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record(NULL, {r1}) $$),
  'ZD403: forbidden', 'no work reads as a forbidden one');
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-a', NULL) $$),
  'ZD403: forbidden', 'no record reads as a forbidden one');
SELECT is((SELECT count(*)::integer FROM collaboration.consultation_teacher_confirmation), 0, 'nothing refused was written');

-- 3. Vesna confirms r1 once: a whole minute and the size of the copy.
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s|%s', extract(second FROM confirmed_minute) = 0, addition_count, task_count)
    FROM collaboration.confirm_consultation_record('doc-a', {r1}) $$),
  't|2|2', 'the teacher confirms the record: a whole minute, two additions and two tasks in the copy');
SELECT is(pg_temp.ask('vesna', $$ SELECT confirmed_minute FROM collaboration.confirm_consultation_record('doc-a', {r1}) $$),
  'ZD409: already confirmed', 'a confirmed record cannot be confirmed again');
SELECT row_eq($$ SELECT institution_id, author_id FROM collaboration.consultation_teacher_confirmation WHERE record_id = pg_temp.id('r1') $$,
  ROW(pg_temp.id('fak_a'), pg_temp.id('vesna')), 'the confirmation takes its author from the session and its institution from the record');

-- 4. The copy: the record as it was, never a name or an author id.
SELECT is(pg_temp.ask('vesna', $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  (SELECT jsonb_build_object(
     'heldOn', '2026-11-18', 'heldAt', NULL, 'revision', 1, 'topic', 'Struktura rada',
     'agreement', 'Dodati zaključak do petka.',
     'additions', (SELECT jsonb_agg(jsonb_build_object('text', a.body,
                     'createdAt', to_char(date_trunc('minute', a.created_at, 'UTC') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI":00.000Z"'))
                     ORDER BY a.created_at, a.id)
                     FROM collaboration.consultation_addition a WHERE a.record_id = pg_temp.id('r1')),
     'tasks', jsonb_build_array(
       jsonb_build_object('text', 'Napisati zaključak.', 'kind', 'student_task', 'dueOn', '2026-11-25'),
       jsonb_build_object('text', 'Pročitati poglavlje 2.', 'kind', NULL, 'dueOn', NULL)))::text),
  'the copy holds day, revision, topic, agreement, the additions in order and the tasks with kind and deadline');
SELECT is(pg_temp.ask('vesna', $$ SELECT jsonb_path_query_array(minutes, '$.additions[*].text')::text FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  '["Rok je pomaknut na ponedjeljak.", "Dopuna: popis izvora."]', 'the additions keep the order they were made in');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s|%s', answer_state IS NULL, answer_objection IS NULL, answered_minute IS NULL)
    FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  't|t|t', 'before the student answers, the copy has no answer');
SELECT is(pg_temp.ask('vesna', $$ SELECT (minutes ?| ARRAY['author', 'authorId', 'createdBy', 'teacher', 'student', 'name'])::text
    FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  'false', 'the copy names nobody');

-- 5. Made after the confirmation: in the record, never in the copy.
SELECT matches(pg_temp.ask('vesna', $$ SELECT addition_id FROM collaboration.add_consultation_addition('doc-a', {r1}, 'Kasnija dopuna.') $$),
  '^[0-9a-f-]{36}$', 'the teacher still adds to the confirmed record');
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Kasniji zadatak.', 'teacher_task', NULL) $$),
  '^[0-9a-f-]{36}$', 'and makes a task on it');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s', jsonb_array_length(minutes -> 'additions'), jsonb_array_length(minutes -> 'tasks'))
    FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  '2|2', 'the copy still holds what was confirmed');
SELECT is(pg_temp.ask('vesna', $$ SELECT (minutes::text LIKE '%Kasnij%')::text FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  'false', 'a later addition or task never enters the copy');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.list_consultation_records('doc-a') WHERE record_id = {r1} $$),
  '3', 'the shared record itself shows the later addition as before');

-- 6. The student's answer appears in the copy as it is given.
SELECT matches(pg_temp.ask('ana', $$ SELECT answered_minute FROM collaboration.answer_consultation_record('doc-a', {r1}, 'objected', 'Rok je bio ponedjeljak.') $$),
  '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00\+00$', 'Ana objects to the confirmed record');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s|%s', answer_state, answer_objection, extract(second FROM answered_minute) = 0)
    FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  'objected|Rok je bio ponedjeljak.|t', 'the copy carries the student''s answer');

-- 7. Reading: only a teacher of the work; r2 is not confirmed and has no copy.
SELECT is(pg_temp.ask('vesna', $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-a', {r2}) $$),
  'ZD403: forbidden', 'a record that is not confirmed has no copy (the answer for a missing one)');
SELECT is(pg_temp.ask(a.name, $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  'ZD403: forbidden', a.name || ' reads no copy of a record of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-b', {r1}) $$),
  'ZD403: forbidden', 'the copy is not reachable through another work');
SELECT is(pg_temp.ask('vesna', $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-a', NULL) $$),
  'ZD403: forbidden', 'no record has no copy');
SELECT matches(pg_temp.ask('anon', $$ SELECT minutes::text FROM collaboration.consultation_minutes('doc-a', {r1}) $$), '^ZD401',
  'the copy without a session is not signed in');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(format('%s|%s|%s|%s', record_id, extract(second FROM confirmed_minute) = 0, addition_count, task_count), ';')
    FROM collaboration.list_consultation_teacher_confirmations('doc-a') $$),
  (SELECT val FROM ref WHERE name = 'r1') || '|t|2|2', 'the teacher lists the one confirmed record');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_consultation_teacher_confirmations('doc-a') $$),
  'ZD403: forbidden', a.name || ' lists no confirmation of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_consultation_teacher_confirmations('doc-b') $$),
  'ZD403: forbidden', 'a teacher lists nothing of another institution''s work');
SELECT matches(pg_temp.ask('expired', $$ SELECT count(*) FROM collaboration.list_consultation_teacher_confirmations('doc-a') $$), '^ZD401',
  'the list without a live session is not signed in');

-- 8. The confirmation is only added: not even a direct statement changes or
--    removes it, and the table refuses what the function would.
SELECT throws_ok($$ UPDATE collaboration.consultation_teacher_confirmation SET minutes = '{}'::jsonb $$,
  'ZD403', NULL, 'a confirmation is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.consultation_teacher_confirmation $$,
  'ZD403', NULL, 'a confirmation is never removed');
SELECT throws_ok($$ TRUNCATE collaboration.consultation_teacher_confirmation $$,
  'ZD403', NULL, 'the confirmations are never truncated');
SELECT throws_ok($$ INSERT INTO collaboration.consultation_teacher_confirmation (record_id, institution_id, minutes, author_id)
    VALUES (pg_temp.id('r2'), pg_temp.id('fak_b'), '{}'::jsonb, pg_temp.id('vesna')) $$,
  '23503', NULL, 'a confirmation cannot name another institution than its record');
SELECT throws_ok($$ INSERT INTO collaboration.consultation_teacher_confirmation (record_id, institution_id, minutes, author_id)
    VALUES (pg_temp.id('r2'), pg_temp.id('fak_a'), '[]'::jsonb, pg_temp.id('vesna')) $$,
  '23514', NULL, 'the copy is an object');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s', jsonb_array_length(minutes -> 'additions'), jsonb_array_length(minutes -> 'tasks'))
    FROM collaboration.consultation_minutes('doc-a', {r1}) $$),
  '2|2', 'the copy is unchanged after every refused change');

SELECT * FROM finish();
ROLLBACK;
