-- NF-STUDENT-OBJASNJENJE (student-objasnjava-proces; 20261221960000): the
-- student who owns a work adds context to any event of its timeline or any
-- checkpoint; an explanation is only added, and a later one replaces an
-- earlier one only by naming it, so the trail stays. The owner and the
-- readers of the work read the whole trail; a reader who is not the owner,
-- another student of the course, another institution, a work that does not
-- exist and an id that cannot be one all get ZD403, and a refusal writes
-- nothing. Every person, course and text below is invented
-- (fixtures/institution.inc); the documents are written as the evidence role
-- writes them (as 187).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(82);

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
  ('project-t', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), repeat('d', 64)),
  ('doc-t', pg_temp.id('fak_b'), 'project-t', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), repeat('d', 64)),
  ('doc-t', pg_temp.id('fak_b'), 0, NULL, pg_temp.id('tomo'), repeat('c', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- The id of the added explanation, else the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.add_id(p_actor text, p_work text, p_event text, p_context text, p_text text,
                               p_supersedes text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT id::text FROM app.add_work_event_explanation(%L, %L, %L, %L, %L::uuid)',
      p_work, p_event, p_context, p_text, p_supersedes)) AS r) x
$$;
-- 'ok' for an added explanation, else the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.add(p_actor text, p_work text, p_event text, p_context text, p_text text,
                            p_supersedes text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE r END
    FROM (SELECT pg_temp.add_id(p_actor, p_work, p_event, p_context, p_text, p_supersedes) AS r) x
$$;
-- The explanations by event, context and text (one transaction has one now()), or the SQLSTATE.
CREATE FUNCTION pg_temp.records(p_actor text, p_work text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT coalesce(string_agg(event_id || '':'' || context || '':'' || coalesce(text, ''-'') '
      '|| CASE WHEN supersedes IS NULL THEN '''' ELSE '':r'' END, ''|'' ORDER BY event_id, context, text), ''-'') '
      'FROM app.work_event_explanations(%L)', p_work)) AS r) x
$$;

-- 1. Catalogue: the table, its owner and triggers; the functions, their owners and who executes them.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'event_explanation has forced RLS, the evidence owner and no privilege for another role')
  FROM pg_class c WHERE c.oid = 'evidence.event_explanation'::regclass;
SELECT is(
  (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) FROM pg_trigger t
    WHERE t.tgrelid = 'evidence.event_explanation'::regclass AND NOT t.tgisinternal),
  'event_explanation_append_only:O,event_explanation_no_truncate:O',
  'the table refuses update, delete and truncate'
);
SELECT is(
  (SELECT string_agg(p.proname || ':' || pg_get_userbyid(p.proowner) || ':' || p.prosecdef::text
                     || ':' || coalesce('search_path=""' = ANY (p.proconfig), false)::text, ',' ORDER BY p.proname)
     FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace
      AND p.proname IN ('add_work_event_explanation', 'work_event_explanations',
                        'event_explanation_append', 'event_explanations_of')),
  'add_work_event_explanation:ductus_identity:true:true,event_explanation_append:ductus_evidence:true:true,'
  'event_explanations_of:ductus_evidence:true:true,work_event_explanations:ductus_identity:true:true',
  'the RPCs belong to the identity role, the writer and the reader to the evidence role; all definers with an empty search_path'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.event_explanation_append(uuid,uuid,text,text,text,uuid)',
                             'app.event_explanations_of(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only their owner and the identity role execute the writer and the reader'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.add_work_event_explanation(text,text,text,text,uuid)',
                             'app.work_event_explanations(text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only ductus_app and the owner execute the two RPCs'
);
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.event_explanation $$), '42501: permission denied for table event_explanation',
  'the web role cannot read the table');
SELECT is(substr(pg_temp.ask('ana', format(
    $$ SELECT 'ok' FROM app.event_explanation_append(%L, %L, 'pastes/0', 'dictated', NULL, NULL) $$,
    pg_temp.id('z1'), pg_temp.id('ana'))), 1, 5), '42501', 'the web role cannot call the writer');

-- 2. Who adds: the owner of the work only.
SELECT is(pg_temp.add(c.actor, c.work, 'pastes/0', 'own_notes', 'Iz bilježaka: ' || c.actor), c.outcome,
  format('%s explains an event of %s: %s', c.actor, c.work, c.outcome))
FROM (VALUES
  ('ana', 'doc-a', 'ok'), ('dora', 'doc-d', 'ok'), ('tomo', 'doc-t', 'ok'),
  ('dora', 'doc-a', 'ZD403'), ('ana', 'doc-d', 'ZD403'), ('vesna', 'doc-a', 'ZD403'), ('marko', 'doc-a', 'ZD403'),
  ('nina', 'doc-a', 'ZD403'), ('tomo', 'doc-a', 'ZD403'), ('petra', 'doc-t', 'ZD403'), ('ana', 'doc-t', 'ZD403'),
  ('ana', 'no-such-work', 'ZD403'), ('ana', '', 'ZD403'), ('ana', ' doc-a', 'ZD403'),
  ('anon', 'doc-a', 'ZD401'), ('expired', 'doc-a', 'ZD401'), ('closed', 'doc-a', 'ZD401')
) AS c (actor, work, outcome);
SELECT is((SELECT count(*) FROM evidence.event_explanation), 3::bigint, 'three explanations, one per accepted call');
SELECT results_eq(
  $$ SELECT p.name, e.assignment_id, e.institution_id FROM evidence.event_explanation e JOIN person p ON p.id = e.student_id
      ORDER BY p.name $$,
  $$ VALUES ('ana', pg_temp.id('z1'), pg_temp.id('fak_a')), ('dora', pg_temp.id('z1'), pg_temp.id('fak_a')),
            ('tomo', pg_temp.id('z3'), pg_temp.id('fak_b')) $$,
  'each explanation carries the owner and the assignment of the work'
);

-- 3. The input is checked before the work: a refusal of it says nothing of the work.
SELECT is(pg_temp.add('ana', 'doc-a', t.e, t.c, t.v), t.outcome, t.label)
FROM (VALUES
  ('imports/1', 'dictated', NULL, 'ok', 'a context without a text'),
  ('jumps/2', 'own_earlier_text', 'Iz mog ranijeg nacrta', 'ok', 'a context with a text'),
  ('sessions/0', 'moved_within_work', NULL, 'ok', 'text moved within the work'),
  ('gaps/0', 'other', 'Pisao sam rukom pa prepisao', 'ok', 'other with a text'),
  ('gaps/1', 'other', NULL, 'ZD422', 'other without a text'),
  ('pastes/1', 'own_notes', '', 'ZD422', 'an empty text'),
  ('pastes/1', 'own_notes', '   ', 'ZD422', 'a text of blanks'),
  ('pastes/1', 'own_notes', repeat('a', 1001), 'ZD422', '1001 characters'),
  ('pastes/1', 'own_notes', repeat('ž', 1000), 'ok', '1000 characters of two bytes'),
  ('pastes/2', 'verdict', 'Opis', 'ZD422', 'an unknown context'),
  ('pastes/2', NULL, 'Opis', 'ZD422', 'no context'),
  ('Pastes/2', 'dictated', NULL, 'ZD422', 'an event id in upper case'),
  ('', 'dictated', NULL, 'ZD422', 'an empty event id'),
  ('pastes/2', 'own_notes', 'a' || chr(7), 'ZD422', 'a control character'),
  ('pastes/2', 'own_notes', 'a' || chr(8238) || 'b', 'ZD422', 'a bidirectional override'),
  ('pastes/2', 'own_notes', 'e' || chr(769), 'ZD422', 'a text not in NFC'),
  ('pastes/3', 'own_notes', E'Dva\nretka\tsa tabom', 'ok', 'newline and tab are text')
) AS t (e, c, v, outcome, label);
SELECT is(pg_temp.add('dora', 'doc-a', 'pastes/0', 'other', NULL), 'ZD422', 'bad input of a work that is not hers is ZD422 as of her own');
SELECT is(pg_temp.add('ana', 'no-such-work', 'pastes/0', 'other', NULL), 'ZD422', 'bad input of a work that does not exist is ZD422');

-- 4. The trail: a second first explanation is ZD409; a replacement names the newest.
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/0', 'dictated', NULL), 'ZD409', 'a second first explanation of an event is ZD409');
INSERT INTO ref VALUES ('x1', (SELECT e.id::text FROM evidence.event_explanation e
  WHERE e.student_id = pg_temp.id('ana') AND e.event_id = 'pastes/0'));
INSERT INTO ref VALUES ('x2', pg_temp.add_id('ana', 'doc-a', 'pastes/0', 'dictated', 'Diktirao sam', (SELECT val FROM ref WHERE name = 'x1')));
SELECT ok((SELECT val FROM ref WHERE name = 'x2') ~ '^[0-9a-f-]{36}$', 'Ana replaces her explanation by naming it');
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/0', 'own_notes', 'Ipak bilješke', (SELECT val FROM ref WHERE name = 'x1')), 'ZD409',
  'a replacement of a replaced explanation is ZD409: the trail stays linear');
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/1', 'own_notes', 'Drugi događaj', (SELECT val FROM ref WHERE name = 'x2')), 'ZD409',
  'a replacement that names an explanation of another event is ZD409');
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/0', 'own_notes', 'Nepoznato', '00000000-0000-4000-8000-000000000000'), 'ZD409',
  'a replacement that names no explanation is ZD409');
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/0', 'own_notes', 'Dorino',
    (SELECT e.id::text FROM evidence.event_explanation e WHERE e.student_id = pg_temp.id('dora'))), 'ZD409',
  'a replacement that names an explanation of another student''s work is ZD409, as one that does not exist');
SELECT is(pg_temp.add('dora', 'doc-a', 'pastes/0', 'own_notes', 'Tuđe', (SELECT val FROM ref WHERE name = 'x2')), 'ZD403',
  'a replacement on another''s work is ZD403');
SELECT is(pg_temp.add('ana', 'doc-a', 'pastes/0', 'own_notes', 'Ipak iz bilježaka', (SELECT val FROM ref WHERE name = 'x2')), 'ok',
  'a replacement of the newest is accepted');
SELECT is((SELECT count(*) FROM evidence.event_explanation WHERE student_id = pg_temp.id('ana') AND event_id = 'pastes/0'),
  3::bigint, 'the replaced explanations stay: three on the event');
SELECT is((SELECT count(*) FROM evidence.event_explanation e WHERE e.student_id = pg_temp.id('ana') AND e.event_id = 'pastes/0'
    AND NOT EXISTS (SELECT 1 FROM evidence.event_explanation n WHERE n.supersedes = e.id)), 1::bigint,
  'one explanation of the event is the newest');
SELECT ok(NOT EXISTS (SELECT 1 FROM evidence.event_explanation n JOIN evidence.event_explanation e ON e.id = n.supersedes
    WHERE n.created_at <= e.created_at),
  'a replacement is later than what it replaces, also within one transaction');

-- 5. Append-only and the database's own guards, also for the owner of the table.
INSERT INTO ref VALUES ('x3', (SELECT e.id::text FROM evidence.event_explanation e
  WHERE e.student_id = pg_temp.id('ana') AND e.event_id = 'jumps/2'));
SELECT is(substr(pg_temp.ask_as('ductus_evidence', 'anon', c.s), 1, 5), c.outcome, c.label)
FROM (VALUES
  ($$UPDATE evidence.event_explanation SET text = 'Promijenjeno' RETURNING 1$$, 'ZD403', 'no update, for the owner too'),
  ($$DELETE FROM evidence.event_explanation RETURNING 1$$, 'ZD403', 'no delete, for the owner too'),
  ('TRUNCATE evidence.event_explanation', 'ZD403', 'no truncate, for the owner too'),
  ($$INSERT INTO evidence.event_explanation (institution_id, assignment_id, student_id, event_id, context)
     VALUES ({fak_a}, {z1}, {ana}, 'pastes/0', 'dictated') RETURNING 1$$, '23505',
   'a second first explanation of an event is refused by the table'),
  ($$INSERT INTO evidence.event_explanation (institution_id, assignment_id, student_id, event_id, context, supersedes)
     VALUES ({fak_a}, {z1}, {ana}, 'pastes/0', 'dictated', {x1}) RETURNING 1$$, '23505',
   'a second successor of one explanation is refused by the table'),
  ($$INSERT INTO evidence.event_explanation (institution_id, assignment_id, student_id, event_id, context, supersedes)
     VALUES ({fak_a}, {z1}, {ana}, 'pastes/9', 'dictated', {x3}) RETURNING 1$$, '23503',
   'a successor on another event is refused by the table')
) AS c (s, outcome, label);

-- Readers: Marko teaches Ana's seminar group, Nina collaborates on the course (as 187).
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$), 'ok', 'fixture: Marko teaches G1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({g1}, {ana}) $$), 'ok', 'fixture: Ana joins G1');
INSERT INTO identity.teacher_eligibility (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT is(pg_temp.ask('iva', $$ SELECT 'ok' FROM institution.confirm_teacher_role({nina}) $$), 'ok', 'fixture: Iva confirms Nina');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'teacher');

-- 6. Who reads: the owner and the readers of the work, the whole trail; nobody else.
SELECT is(pg_temp.records('ana', 'doc-a'),
  'gaps/0:other:Pisao sam rukom pa prepisao|imports/1:dictated:-|jumps/2:own_earlier_text:Iz mog ranijeg nacrta|'
  'pastes/0:dictated:Diktirao sam:r|pastes/0:own_notes:Ipak iz bilježaka:r|pastes/0:own_notes:Iz bilježaka: ana|'
  'pastes/1:own_notes:' || repeat('ž', 1000) || '|pastes/3:own_notes:' || E'Dva\nretka\tsa tabom' || '|'
  'sessions/0:moved_within_work:-',
  'Ana reads the whole trail of her work');
SELECT is(pg_temp.records(c.actor, 'doc-a'), (SELECT pg_temp.records('ana', 'doc-a')), c.actor || ' reads the trail of Ana''s work')
FROM (VALUES ('vesna'), ('marko'), ('nina')) AS c (actor);
SELECT is(pg_temp.records(c.actor, c.work), c.outcome, format('%s reads the explanations of %s: %s', c.actor, c.work, c.outcome))
FROM (VALUES
  ('dora', 'doc-a', 'ZD403'), ('marko', 'doc-d', 'ZD403'), ('tomo', 'doc-a', 'ZD403'), ('iva', 'doc-a', 'ZD403'),
  ('vesna', 'doc-t', 'ZD403'), ('ana', 'doc-t', 'ZD403'), ('ana', 'no-such-work', 'ZD403'), ('ana', '', 'ZD403'),
  ('petra', 'doc-t', 'pastes/0:own_notes:Iz bilježaka: tomo'), ('anon', 'doc-a', 'ZD401'), ('expired', 'doc-a', 'ZD401')
) AS c (actor, work, outcome);

-- 7. A refusal wrote nothing, and a read writes nothing.
SELECT is((SELECT count(*) FROM evidence.event_explanation), 11::bigint, 'eleven explanations in all: the refusals and the reads wrote none');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'reading the explanations writes no row of the access log');

SELECT * FROM finish();
ROLLBACK;
