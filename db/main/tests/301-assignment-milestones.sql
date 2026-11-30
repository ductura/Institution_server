-- FUN-PLANER-BAZA (meduroci-zadatka-baza): the teacher of a course reads and replaces the
-- milestones of a course assignment. Personas of institution.inc and mentorship.inc, all
-- invented: Vesna teaches K1 and its assignment Z1 (doc-a is Ana's work in Z1); Marko
-- teaches K2 and mentors Ana's zm1; Ana and Dora study in K1; Petra and Tomo are of
-- another institution.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- Who may call.
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM (VALUES ('ductus_worker'), ('public')) AS x(r)
  CROSS JOIN unnest(ARRAY['app.read_assignment_milestones(uuid)', 'app.replace_assignment_milestones(uuid,jsonb)',
                          'institution.require_course_assignment_teacher(uuid)']) AS f;
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE'), 'ductus_app calls ' || f)
  FROM unnest(ARRAY['app.read_assignment_milestones(uuid)', 'app.replace_assignment_milestones(uuid,jsonb)']) AS f;
SELECT ok(NOT has_function_privilege('ductus_app', 'institution.require_course_assignment_teacher(uuid)', 'EXECUTE'),
  'the helper is not callable by the application');
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'], p.oid::regprocedure::text || ' is SECURITY DEFINER with an empty search_path')
  FROM pg_proc p
 WHERE p.oid IN ('app.read_assignment_milestones(uuid)'::regprocedure, 'app.replace_assignment_milestones(uuid,jsonb)'::regprocedure);

-- An instant of the test transaction as an ISO string with its offset.
CREATE FUNCTION pg_temp.at(p_offset interval) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char((now() + p_offset) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
CREATE FUNCTION pg_temp.item(p_title text, p_offset interval, p_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('id', p_id, 'title', p_title, 'dueAt', pg_temp.at(p_offset)))
$$;
-- The list as one value: title@position, or 'empty'.
CREATE FUNCTION pg_temp.read(p_actor text, p_assignment uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(title || %L || position, %L ORDER BY position), %L) FROM app.read_assignment_milestones(%L::uuid)',
    '@', ',', 'empty', p_assignment))
$$;
CREATE FUNCTION pg_temp.put(p_actor text, p_assignment uuid, p_list jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(title || %L || position, %L ORDER BY position), %L) FROM app.replace_assignment_milestones(%L::uuid, %L::jsonb)',
    '@', ',', 'empty', p_assignment, p_list))
$$;
CREATE FUNCTION pg_temp.mid(p_title text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND title = p_title
$$;

-- A milestone of the mentorship assignment zm1, to be named from Z1.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES ('00000000-0000-4000-8000-000000000301', pg_temp.id('fak_a'), pg_temp.id('zm1'), 1, 'Mentorska etapa');
RESET ROLE;

-- The teacher of the course reads and writes.
SELECT is(pg_temp.read('vesna', pg_temp.id('z1')), 'empty', 'a course assignment starts without milestones');
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), jsonb_build_array(
    pg_temp.item('Nacrt', '5 days'), pg_temp.item('Poglavlje', '10 days'), pg_temp.item('Sažetak', '10 days'))),
  'Nacrt@1,Poglavlje@2,Sažetak@3', 'the teacher of the course sets three milestones, two on the same day');
SELECT is(pg_temp.read('vesna', pg_temp.id('z1')), 'Nacrt@1,Poglavlje@2,Sažetak@3', 'and reads them back');
SELECT is((SELECT description FROM institution.work_milestone WHERE id = pg_temp.mid('Nacrt')), '', 'the description defaults to empty');
SELECT is((SELECT submits FROM institution.work_milestone WHERE id = pg_temp.mid('Nacrt')), 'current_version', 'submits keeps its default');

-- Anybody else: the same answer as for an assignment that does not exist (C-23).
SELECT is(pg_temp.read(a, pg_temp.id('z1')), 'ZD404: not found', a || ' does not read the milestones of Z1')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('iva'), ('petra'), ('tomo'), ('lea')) AS t(a);
SELECT is(pg_temp.put(a, pg_temp.id('z1'), '[]'::jsonb), 'ZD404: not found', a || ' does not replace the milestones of Z1')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('boris'), ('iva'), ('petra'), ('tomo'), ('lea')) AS t(a);
SELECT is(pg_temp.read('anon', pg_temp.id('z1')), 'ZD401: not authenticated', 'reading needs a session');
SELECT is(pg_temp.put('anon', pg_temp.id('z1'), '[]'::jsonb), 'ZD401: not authenticated', 'writing needs a session');
SELECT is(pg_temp.read('petra', pg_temp.id('z3')), 'empty', 'Petra reads the assignment of her own course');
SELECT is(pg_temp.read('vesna', pg_temp.id('z3')), 'ZD404: not found', 'a teacher of another institution is a stranger');
SELECT is(pg_temp.read('vesna', pg_temp.id('z2')), 'ZD404: not found', 'a teacher of another course is a stranger');
SELECT is(pg_temp.read('marko', pg_temp.id('zm1')), 'ZD404: not found', 'the mentor does not read a mentorship assignment here');
SELECT is(pg_temp.put('marko', pg_temp.id('zm1'), '[]'::jsonb), 'ZD404: not found', 'nor replaces its milestones');
SELECT is((SELECT count(*)::int FROM institution.work_milestone WHERE assignment_id = pg_temp.id('zm1')), 1, 'the mentorship milestone is untouched');
SELECT is(pg_temp.read('vesna', '00000000-0000-4000-8000-0000000003ff'), 'ZD404: not found', 'an unknown assignment');
SELECT is(pg_temp.put('vesna', '00000000-0000-4000-8000-0000000003ff', '[]'::jsonb), 'ZD404: not found', 'an unknown assignment is not written');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM app.read_assignment_milestones(NULL)'), 'ZD404: not found', 'no assignment');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM app.read_assignment_milestones(%L)', 'nije-uuid')),
  '22P02: invalid input syntax for type uuid: "nije-uuid"', 'a malformed id never reaches the function');
-- A stranger is refused before the input is looked at.
SELECT is(pg_temp.put('ana', pg_temp.id('z1'), '"x"'::jsonb), 'ZD404: not found', 'a stranger learns nothing from bad input');

-- Invalid input.
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), l), 'ZD422: invalid input', what)
  FROM (VALUES
    ((SELECT jsonb_agg(pg_temp.item('Etapa ' || n, '1 day')) FROM generate_series(1, 21) n), '21 milestones'),
    (jsonb_build_array(pg_temp.item('Rano', '-1 day')), 'a deadline before the assignment opens'),
    (jsonb_build_array(pg_temp.item('Kasno', '31 days')), 'a deadline after the assignment is due'),
    (jsonb_build_array(pg_temp.item('Prva', '6 days'), pg_temp.item('Druga', '5 days')), 'a decreasing deadline'),
    (jsonb_build_array(pg_temp.item('Tuđa', '5 days', '00000000-0000-4000-8000-000000000301')), 'the id of a milestone of another assignment'),
    (jsonb_build_array(pg_temp.item('Nepoznata', '5 days', '00000000-0000-4000-8000-0000000003fe')), 'an unknown id'),
    (jsonb_build_array(pg_temp.item('A', '5 days', pg_temp.mid('Nacrt')), pg_temp.item('B', '6 days', pg_temp.mid('Nacrt'))), 'the same id twice'),
    (jsonb_build_array(jsonb_build_object('id', 'nije-uuid', 'title', 'X', 'dueAt', pg_temp.at('5 days'))), 'a malformed id'),
    (jsonb_build_array(jsonb_build_object('id', 7, 'title', 'X', 'dueAt', pg_temp.at('5 days'))), 'an id that is not a string'),
    (jsonb_build_array(pg_temp.item('   ', '5 days')), 'a blank title'),
    (jsonb_build_array(pg_temp.item(repeat('a', 201), '5 days')), 'a title of 201 characters'),
    (jsonb_build_array(jsonb_build_object('title', 7, 'dueAt', pg_temp.at('5 days'))), 'a title that is not a string'),
    (jsonb_build_array(jsonb_build_object('dueAt', pg_temp.at('5 days'))), 'no title'),
    (jsonb_build_array(pg_temp.item('X', '5 days') || jsonb_build_object('description', repeat('b', 2001))), 'a description of 2001 characters'),
    (jsonb_build_array(pg_temp.item('X', '5 days') || jsonb_build_object('description', 5)), 'a description that is not a string'),
    (jsonb_build_array(jsonb_build_object('title', 'X')), 'no deadline'),
    (jsonb_build_array(jsonb_build_object('title', 'X', 'dueAt', 'now')), 'a deadline that is a word'),
    (jsonb_build_array(jsonb_build_object('title', 'X', 'dueAt', to_char(now() + interval '5 days', 'YYYY-MM-DD"T"HH24:MI:SS'))), 'a deadline without an offset'),
    (jsonb_build_array(jsonb_build_object('title', 'X', 'dueAt', '2026-13-45T10:00:00Z')), 'a deadline that is no date'),
    (jsonb_build_array(pg_temp.item('X', '5 days') || jsonb_build_object('submits', 'topic_text')), 'an unknown key'),
    (jsonb_build_array('"Nacrt"'::jsonb), 'an item that is not an object'),
    ('{"title": "X"}'::jsonb, 'an object instead of a list'),
    (NULL::jsonb, 'no list')
  ) AS t(l, what);
SELECT is(pg_temp.read('vesna', pg_temp.id('z1')), 'Nacrt@1,Poglavlje@2,Sažetak@3', 'refused input changes nothing');
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), jsonb_build_array(
    pg_temp.item('Nacrt', '5 days', pg_temp.mid('Nacrt')), pg_temp.item('Poglavlje', '10 days', pg_temp.mid('Poglavlje')),
    pg_temp.item('Sažetak', '10 days', pg_temp.mid('Sažetak')), pg_temp.item('Kraj', '30 days'))),
  'Nacrt@1,Poglavlje@2,Sažetak@3,Kraj@4', 'the due time of the assignment itself is inside');

-- The student owner and the teacher of the work see the milestones at once.
SELECT is(pg_temp.ask(a, $$ SELECT string_agg(title, ',') FROM app.read_work_milestones('doc-a') $$),
  'Nacrt,Poglavlje,Sažetak,Kraj', a || ' sees the milestones of the work')
  FROM (VALUES ('ana'), ('vesna')) AS t(a);

-- Keeping, renaming, reordering and removing.
SELECT is(pg_temp.ask('vesna', format('SELECT title FROM app.set_work_milestone_due(%L, %L::uuid, %L)',
    'doc-a', pg_temp.mid('Poglavlje'), pg_temp.at('12 days'))), 'Poglavlje', 'Vesna moves the deadline of one milestone for Ana');
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), jsonb_build_array(
    pg_temp.item('Sažetak teme', '4 days', pg_temp.mid('Sažetak')) || jsonb_build_object('description', 'Pola stranice.'),
    pg_temp.item('Nacrt', '5 days', pg_temp.mid('Nacrt')), pg_temp.item('Novo poglavlje', '20 days'))),
  'Sažetak teme@1,Nacrt@2,Novo poglavlje@3', 'the list is replaced in its new order');
SELECT is((SELECT id FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND position = 1),
  (SELECT id FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND title = 'Sažetak teme'), 'a kept milestone keeps its id');
SELECT is((SELECT description || '|' || to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM institution.work_milestone WHERE title = 'Sažetak teme'),
  'Pola stranice.|' || to_char((now() + interval '4 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'and takes its new description and deadline');
SELECT is((SELECT count(*)::int FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND title IN ('Poglavlje', 'Kraj')),
  0, 'the milestones left out are removed');
SELECT is((SELECT count(*)::int FROM institution.work_milestone_deadline WHERE document_id = 'doc-a'), 0,
  'with the deadline of the removed milestone for Ana');

-- A milestone with a state of some work stays.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone_progress (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.mid('Nacrt'), 'submitted', 0, now());
RESET ROLE;
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), jsonb_build_array(pg_temp.item('Sažetak teme', '4 days', pg_temp.mid('Sažetak teme')))),
  'ZD409: conflict', 'a milestone with progress is not removed');
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), jsonb_build_array(
    pg_temp.item('Nacrt v2', '5 days', pg_temp.mid('Nacrt')))),
  'Nacrt v2@1', 'it can be kept and renamed while the others go');
SET LOCAL ROLE ductus_identity;
DELETE FROM institution.work_milestone_progress WHERE milestone_id = pg_temp.mid('Nacrt v2');
INSERT INTO institution.work_milestone_event (institution_id, document_id, milestone_id, kind, actor_id, revision)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.mid('Nacrt v2'), 'submitted', pg_temp.id('ana'), 0);
RESET ROLE;
SELECT is(pg_temp.put('vesna', pg_temp.id('z1'), '[]'::jsonb), 'ZD409: conflict', 'a milestone with an event is not removed');
SELECT is(pg_temp.read('vesna', pg_temp.id('z1')), 'Nacrt v2@1', 'the refused replacement changed nothing');

-- Submitting: since FUN-ETAPE-PREDAJA-BAZA (302) the student submits a course milestone too;
-- the mentorship flow is unchanged.
SELECT is(pg_temp.ask('ana', format('SELECT state FROM app.submit_work_milestone(%L, %L::uuid)', 'doc-a', pg_temp.mid('Nacrt v2'))),
  'submitted', 'a course milestone is submitted');
SELECT is(pg_temp.ask('ana', format('SELECT state FROM app.submit_work_milestone(%L, %L::uuid)', 'doc-a', '00000000-0000-4000-8000-000000000301')),
  'ZD404: not found', 'a milestone of another assignment is still not found');
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
SELECT is(pg_temp.ask('ana', format('SELECT state FROM app.submit_work_milestone(%L, %L::uuid)',
    (SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
      WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')),
    '00000000-0000-4000-8000-000000000301')),
  'submitted', 'a mentorship milestone is still submitted');

-- Another institution: its own teacher writes, an empty list removes every milestone.
SELECT is(pg_temp.put('vesna', pg_temp.id('z3'), jsonb_build_array(pg_temp.item('Uvod', '3 days'))), 'ZD404: not found', 'Vesna cannot write Z3');
SELECT is(pg_temp.put('petra', pg_temp.id('z3'), jsonb_build_array(pg_temp.item('Uvod', '3 days'))), 'Uvod@1', 'Petra writes Z3');
SELECT is(pg_temp.put('petra', pg_temp.id('z3'), '[]'::jsonb), 'empty', 'and empties it');

SELECT * FROM finish();
ROLLBACK;
