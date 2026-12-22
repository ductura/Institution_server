-- ARH-S8c (20261227300000): while the name is hidden, a work has a label per assignment that
-- stands for its id. The table and the functions only. Personas of institution.inc, all invented:
-- Vesna teaches K1 (Z1) and Marko K2 (Z2); Ana and Dora are students in K1; Marko mentors Ana
-- (ZM1); Lea, Petra and Tomo are of fak-b. doc-a is Ana's work in Z1.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Grants: the application calls the two functions; nobody reads or writes a label.
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'the app role calls ' || f)
  FROM (VALUES ('collaboration.anonymous_work_shown_ids(uuid,text[])'),
               ('collaboration.anonymous_work_of_label(uuid)')) AS t(f);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('collaboration.anonymous_work_shown_ids(uuid,text[])'),
               ('collaboration.anonymous_work_of_label(uuid)')) AS t(f)
  CROSS JOIN (VALUES ('ductus_worker'), ('ductus_auth'), ('public')) AS u(r);
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('collaboration.works_of_assignment(uuid,uuid)'),
               ('collaboration.anonymous_work_label_check()'),
               ('collaboration.anonymous_grading_add_work_labels()'),
               ('collaboration.anonymous_work_label_new_work()')) AS t(f)
  CROSS JOIN (VALUES ('ductus_app'), ('ductus_worker'), ('ductus_auth'), ('public')) AS u(r);
SELECT ok(NOT has_table_privilege(r, 'collaboration.anonymous_work_label', p), r || ' has no ' || p)
  FROM (VALUES ('ductus_app'), ('ductus_auth'), ('ductus_worker'), ('ductus_evidence'), ('public')) AS u(r)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS v(p);
SELECT is((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
            WHERE oid = 'collaboration.anonymous_work_label'::regclass), true, 'the labels have forced RLS');
SELECT is(pg_temp.ask('vesna', $$ SELECT label::text FROM collaboration.anonymous_work_label $$),
  '42501: permission denied for table anonymous_work_label', 'a teacher''s session cannot read the labels');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'collaboration', 'USAGE, CREATE'),
  'the evidence owner has no standing right in the schema');

CREATE FUNCTION pg_temp.begin_work(p_student text, p_assignment text, p_document text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_institution uuid := (SELECT a.institution_id FROM institution.assignment a WHERE a.id = pg_temp.id(p_assignment));
  v_student uuid := pg_temp.id(p_student);
  v_assignment uuid := pg_temp.id(p_assignment);
  v_hash text := pg_temp.h('a');
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || p_document, v_institution, v_assignment, v_student);
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (p_document, v_institution, 'project-' || p_document, v_student, v_hash);
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (p_document, v_institution, 0, v_student, v_hash);
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.shown(p_actor text, p_assignment text, p_document text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT shown_id FROM collaboration.anonymous_work_shown_ids(%L::uuid, ARRAY[%L])',
    pg_temp.id(p_assignment), p_document))
$$;
CREATE FUNCTION pg_temp.work(p_actor text, p_label text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(pg_temp.ask(p_actor,
    format('SELECT collaboration.anonymous_work_of_label(%L::uuid)', p_label)), 'none')
$$;
CREATE FUNCTION pg_temp.set(p_actor text, p_assignment text, p_on boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT collaboration.set_anonymous_grading(%L::uuid, %L)::text',
    pg_temp.id(p_assignment), p_on))
$$;
CREATE FUNCTION pg_temp.shared_lock(p_assignment text) RETURNS boolean
LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l, hashtextextended('anonymous_grading:' || pg_temp.id(p_assignment)::text, 0) AS k
     WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.mode = 'ShareLock' AND l.objsubid = 1
       AND l.classid::bigint = (k >> 32) & 4294967295 AND l.objid::bigint = k & 4294967295)
$$;
CREATE TEMP TABLE label (name text PRIMARY KEY, val text);

-- 2. Off: the id is itself and no label exists. A work that begins takes the shared lock of its
-- assignment, the one that turning anonymous grading on takes exclusively.
SELECT is(pg_temp.shown('vesna', 'z1', 'doc-a'), 'doc-a', 'a work is shown by id while off');
SELECT is((SELECT count(*) FROM collaboration.anonymous_work_label), 0::bigint, 'and there is no label');
SELECT ok(NOT pg_temp.shared_lock('z2'), 'no lock on Z2 yet');
SELECT pg_temp.begin_work('ana', 'z2', 'doc-z2');
SELECT ok(pg_temp.shared_lock('z2'), 'a new work holds the shared lock of its assignment');
SELECT is((SELECT count(*) FROM collaboration.anonymous_work_label), 0::bigint, 'and gets no label while off');
SELECT is(pg_temp.ask('anon', format('SELECT 1 FROM collaboration.anonymous_work_shown_ids(%L::uuid, %L)',
  pg_temp.id('z1'), '{}')), 'ZD401: not authenticated', 'a label needs a session');
SELECT is(pg_temp.work('anon', '00000000-0000-4000-8000-00000000dead'), 'ZD401: not authenticated', 'and so does the way back');
SELECT is(pg_temp.work('vesna', '00000000-0000-4000-8000-00000000dead'), 'none', 'an unknown label finds nothing');

-- 3. Turned on after a work has begun: that work gets a label, and so does one that begins later.
-- A label comes from no stored value: turning on is undone and repeated with the same event id, in
-- the same transaction time, and the same work gets another label.
SAVEPOINT first_try;
SELECT pg_temp.set('vesna', 'z1', true) AS first_set \gset
SELECT label AS first_label, event_id AS first_event FROM collaboration.anonymous_work_label WHERE document_id = 'doc-a' \gset
ROLLBACK TO SAVEPOINT first_try;
SELECT setval(pg_get_serial_sequence('collaboration.anonymous_grading_event', 'id'), :first_event, false) AS reset_event \gset
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'Vesna turns Z1 on');
SELECT is((SELECT string_agg(document_id, ',') FROM collaboration.anonymous_work_label), 'doc-a', 'the work that exists has a label');
SELECT is((SELECT event_id::text FROM collaboration.anonymous_work_label), :'first_event', 'the repeated event has the same id');
SELECT isnt((SELECT label::text FROM collaboration.anonymous_work_label), :'first_label', 'and gives the same work another label');
SELECT pg_temp.begin_work('dora', 'z1', 'doc-dora');
INSERT INTO label SELECT 'z1-' || d, pg_temp.shown('vesna', 'z1', d) FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d);
SELECT matches(val, '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', name || ' has the form of a uuid')
  FROM label;
SELECT is((SELECT count(DISTINCT val) FROM label), 2::bigint, 'two works have two labels');
SELECT is(pg_temp.shown('vesna', 'z1', d), (SELECT val FROM label WHERE name = 'z1-' || d), 'the label of ' || d || ' is stable')
  FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d);
SELECT is(pg_temp.work('vesna', (SELECT val FROM label WHERE name = 'z1-' || d)), d, 'and finds ' || d)
  FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d);
SELECT is(pg_temp.ask('vesna', format(
  'SELECT count(*)::text || %L || count(shown_id)::text FROM collaboration.anonymous_work_shown_ids(%L::uuid, %L)',
  '|', pg_temp.id('z1'), '{doc-a,doc-a,NULL,doc-dora}')), '2|2', 'one row per distinct work');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM collaboration.anonymous_work_shown_ids(%L::uuid, NULL)',
  pg_temp.id('z1'))), '0', 'no works, no rows');
SELECT is(pg_temp.shown('vesna', 'z1', d), 'ZD500: anonymous work label missing', d || ' is no work of Z1: an error, never the id')
  FROM (VALUES ('doc-z2'), ('doc-b'), ('doc-unknown')) AS t(d);
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM collaboration.anonymous_work_shown_ids(%L::uuid, %L)',
  pg_temp.id('z1'), works)), 'ZD500: anonymous work label missing', 'one work without a label fails the whole list ' || works)
  FROM (VALUES ('{doc-a,doc-z2}'), ('{doc-z2,doc-a}'), ('{doc-a,doc-dora,doc-unknown}')) AS t(works);

-- 4. Off and on again: new labels, and one from before finds nothing, neither while off nor
-- afterwards. Turning on what is already on changes nothing.
INSERT INTO label SELECT 'first-' || d, val FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d) JOIN label ON name = 'z1-' || d;
SELECT is(pg_temp.set('vesna', 'z1', true), 'false', 'Z1 is already on');
SELECT is((SELECT count(*) FROM collaboration.anonymous_work_label), 2::bigint, 'and no label is added');
SELECT is(pg_temp.set('vesna', 'z1', false), 'true', 'Vesna turns Z1 off');
SELECT is(pg_temp.shown('vesna', 'z1', 'doc-a'), 'doc-a', 'off shows the id');
SELECT is(pg_temp.work('vesna', val), 'none', 'off, ' || name || ' finds nothing') FROM label WHERE name LIKE 'first-%';
SELECT pg_temp.begin_work('boris', 'z1', 'doc-boris');
SELECT is((SELECT count(*) FROM collaboration.anonymous_work_label), 2::bigint, 'a work begun while off has no label');
SELECT is(pg_temp.set('vesna', 'z1', true), 'true', 'and on again');
SELECT is((SELECT string_agg(l.document_id, ',' ORDER BY l.document_id) FROM collaboration.anonymous_work_label l
            WHERE l.event_id = (SELECT max(id) FROM collaboration.anonymous_grading_event)),
  'doc-a,doc-boris,doc-dora', 'every work has a new label');
UPDATE label SET val = pg_temp.shown('vesna', 'z1', substr(name, 4)) WHERE name LIKE 'z1-%';
SELECT is((SELECT count(DISTINCT val) FROM label), 4::bigint, 'and every label is another one');
SELECT is(pg_temp.work('vesna', (SELECT val FROM label WHERE name = 'z1-' || d)), d, 'the new label finds ' || d)
  FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d);
SELECT is(pg_temp.work('vesna', val), 'none', name || ' finds nothing') FROM label WHERE name LIKE 'first-%';

-- 5. Relations (C-23): a group teacher of the course is masked; anyone else gets no label and
-- cannot resolve one.
SELECT is(pg_temp.work('marko', (SELECT val FROM label WHERE name = 'z1-doc-a')), 'none', 'a teacher of another course finds nothing');
INSERT INTO ref VALUES ('g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa 1') $$));
SELECT is(
  (SELECT string_agg(pg_temp.ask('vesna', c), ' ' ORDER BY n) FROM unnest(ARRAY[
     $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$,
     $$ SELECT 'ok' FROM institution.assign_group_teacher({g1}, {marko}) $$]) WITH ORDINALITY AS t (c, n)),
  'ok ok', 'Marko teaches a seminar group of K1');
SELECT is(pg_temp.shown('marko', 'z1', 'doc-a'), (SELECT val FROM label WHERE name = 'z1-doc-a'), 'the group teacher is shown the same label');
SELECT is(pg_temp.work('marko', (SELECT val FROM label WHERE name = 'z1-doc-a')), 'doc-a', 'and it finds the work');
SELECT is(pg_temp.shown(a, 'z1', 'doc-a'), 'doc-a', a || ' gets no label of Z1')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.work(a, (SELECT val FROM label WHERE name = 'z1-doc-a')), 'none', a || ' cannot resolve a label of Z1')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('lea'), ('petra'), ('tomo')) AS t(a);

-- 6. A student who left the course: the work keeps its label, and turning Z1 off and on again
-- still gives it one.
UPDATE institution.course_member SET member_to = greatest(now(), member_from + interval '1 second')
 WHERE user_id = pg_temp.id('dora') AND role = 'student' AND member_to IS NULL
   AND course_id = (SELECT course_id FROM institution.assignment WHERE id = pg_temp.id('z1'));
SELECT is(pg_temp.work('vesna', (SELECT val FROM label WHERE name = 'z1-doc-dora')), 'doc-dora', 'the label of a closed membership');
SELECT is(pg_temp.set('vesna', 'z1', false) || pg_temp.set('vesna', 'z1', true), 'truetrue', 'off and on once more');
INSERT INTO label SELECT 'last-' || d, pg_temp.shown('vesna', 'z1', d) FROM (VALUES ('doc-a'), ('doc-dora')) AS t(d);
SELECT is(pg_temp.work('vesna', val), 'doc-dora', 'the work of a closed membership has a new label')
  FROM label WHERE name = 'last-doc-dora';

-- 7. A row that the triggers would never write is refused, and a value is a label or an id of a
-- work, never both.
CREATE FUNCTION pg_temp.add(p_label uuid, p_event bigint, p_assignment text, p_document text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO collaboration.anonymous_work_label (label, event_id, assignment_id, institution_id, document_id)
  SELECT p_label, p_event, a.id, a.institution_id, p_document FROM institution.assignment a WHERE a.id = pg_temp.id(p_assignment);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ': ' || SQLERRM;
END
$$;
SELECT is(pg_temp.set('marko', 'z2', true), 'true', 'Marko turns Z2 on');
INSERT INTO ref SELECT 'z2_event', max(id)::text FROM collaboration.anonymous_grading_event;
SELECT is(pg_temp.add(gen_random_uuid(), e, a, d), 'ZD500: work label of another assignment', what)
  FROM (SELECT val::bigint AS z2 FROM ref WHERE name = 'z2_event') r,
       LATERAL (VALUES (z2, 'z1', 'doc-a', 'an event of another assignment'),
                       (z2, 'z2', 'doc-a', 'a work of another assignment'),
                       (z2, 'z2', 'doc-unknown', 'no such work'),
                       (z2 + 1000, 'z2', 'doc-z2', 'no such event'),
                       ((SELECT id FROM collaboration.anonymous_grading_event WHERE kind = 'disabled' LIMIT 1),
                        'z1', 'doc-a', 'an event that turned it off')) AS t(e, a, d, what);
SELECT pg_temp.begin_work('iva', 'z2', '00000000-0000-4000-8000-0000000000e1');
SELECT is(pg_temp.add('00000000-0000-4000-8000-0000000000e1', (SELECT val::bigint FROM ref WHERE name = 'z2_event'), 'z2', 'doc-z2'),
  'ZD500: work label is taken', 'the id of a work is no label');
SELECT throws_ok(format('SELECT pg_temp.begin_work(%L, %L, %L)', 'nina', 'z2', v), 'ZD500', 'the id of the work is taken',
  'a label is no id of a work') FROM label, LATERAL (VALUES (val), (upper(val))) AS t(v) WHERE name = 'first-doc-a';
RESET ROLE;
SELECT isnt(pg_temp.shown('marko', 'z2', 'doc-z2'), 'doc-z2', 'Z2 shows a label of its own');

-- 8. After the reveal the id is shown, and every label from before finds its work.
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%L::uuid)::text', pg_temp.id('z1'))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.shown('vesna', 'z1', 'doc-a'), 'doc-a', 'the id is shown after the reveal');
SELECT is(pg_temp.work('vesna', val), regexp_replace(name, '^(z1|first|last)-', ''), name || ' finds its work') FROM label;
SELECT is(pg_temp.work('ana', val), 'none', name || ' still finds nothing for a student') FROM label;
SELECT is(pg_temp.set('vesna', 'z1', true), 'ZD409: revealed', 'Z1 is never hidden again');

-- 9. A label is never changed or removed.
SELECT throws_ok($$ UPDATE collaboration.anonymous_work_label SET document_id = 'x' $$, 'ZD403', NULL, 'a label is not changed');
SELECT throws_ok($$ DELETE FROM collaboration.anonymous_work_label $$, 'ZD403', NULL, 'nor removed');
SELECT throws_ok($$ TRUNCATE collaboration.anonymous_work_label $$, 'ZD403', NULL, 'nor truncated');

SELECT * FROM finish();
ROLLBACK;
