-- NF-KOL-TJEDNI-SRV kol-tjedni-plan-srv (Ductus#2064; Daniel 7 Dec 2026): the weekly plan of a course
-- (migration 20261221920000). The teacher writes weeks, adds presentations and literature (a stored
-- file or a link) and links the course's assignments for the week's seminar; the students of the
-- course read the plan and the files. Reading: an open student member, the open holder or a member of
-- the teaching team; writing: the open holder or a teacher of the course itself; both within their
-- institution (C-23). Personas of institution.inc: Vesna teacher of K1, Marko teacher of K2 (fak-a),
-- Ana and Dora students in K1, Boris in no course; Petra teacher of K3 and Tomo student in K3 (fak-b).
-- Z1 is K1's assignment, Z2 K2's, Z3 K3's. Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
-- Writes week p_week of K1 as p_actor; the answer is 'true', 'false' or the error.
CREATE FUNCTION pg_temp.week(p_actor text, p_week integer, p_title text, p_starts date, p_note text,
                             p_assignments text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.code(pg_temp.ask(p_actor, format(
    'SELECT institution.set_course_week({k1}, %s, %L, %L::date, %L, %s)::text',
    coalesce(p_week::text, 'NULL'), p_title, p_starts, p_note, p_assignments)))
$$;
-- Adds a material to week p_week of K1 as p_actor: 'ok' or the error.
CREATE FUNCTION pg_temp.add(p_actor text, p_week integer, p_kind text, p_title text, p_file text,
                            p_type text, p_size integer, p_sha text, p_ref text, p_url text,
                            p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN 'ok' ELSE pg_temp.code(a) END FROM pg_temp.ask(p_actor, format(
    'SELECT institution.add_course_week_material({%s}, %s, %L, %L, %L, %L, %s, %L, %L, %L)::text',
    p_course, p_week, p_kind, p_title, p_file, p_type, coalesce(p_size::text, 'NULL'), p_sha, p_ref, p_url)) a
$$;
CREATE FUNCTION pg_temp.plan(p_actor text, p_course text DEFAULT 'k1') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT weeks::text FROM institution.course_weekly_plan({%s})', p_course))
$$;
CREATE FUNCTION pg_temp.plan_json(p_actor text, p_course text DEFAULT 'k1') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.plan(p_actor, p_course)::jsonb
$$;

-- 1. An empty plan; a student and the teacher read the same.
SELECT is(pg_temp.plan('ana'), '[]', 'a course without weeks has an empty plan');
SELECT is(pg_temp.plan('vesna'), '[]', 'the teacher reads the same empty plan');

-- 2. Writing a week: title, first day, note and the linked assignment; the same week again changes nothing.
SELECT is(pg_temp.week('vesna', 3, 'Kompostiranje u gradu', '2026-10-19', 'Seminar u grupama.', 'ARRAY[{z1}]::uuid[]'),
  'true', 'the teacher writes week 3');
SELECT is(pg_temp.week('vesna', 3, 'Kompostiranje u gradu', '2026-10-19', 'Seminar u grupama.', 'ARRAY[{z1}]::uuid[]'),
  'false', 'the same week again changes nothing');
SELECT is(pg_temp.plan_json('ana') -> 0 ->> 'weekNumber', '3', 'the student reads week 3');
SELECT is(pg_temp.plan_json('ana') -> 0 ->> 'title', 'Kompostiranje u gradu', 'with its title');
SELECT is(pg_temp.plan_json('ana') -> 0 ->> 'startsOn', '2026-10-19', 'its first day');
SELECT is(pg_temp.plan_json('ana') -> 0 -> 'assignments' -> 0 ->> 'assignmentId',
  pg_temp.id('z1')::text, 'and the linked assignment of the course');
SELECT ok((pg_temp.plan_json('ana') -> 0 -> 'assignments' -> 0 ->> 'title') IS NOT NULL
  AND (pg_temp.plan_json('ana') -> 0 -> 'assignments' -> 0 ->> 'dueAt') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$',
  'the linked assignment carries the title and due time of its current version');
SELECT is(pg_temp.week('vesna', 3, NULL, NULL, NULL, '''{}''::uuid[]'), 'true', 'the week is cleared at once');
SELECT is(pg_temp.plan_json('ana') -> 0, '{"weekNumber": 3, "title": null, "startsOn": null, "note": null,
  "materials": [], "assignments": []}'::jsonb, 'a cleared week stays, with nothing in it');
SELECT is(pg_temp.week('vesna', 1, 'Uvod', NULL, NULL, '''{}''::uuid[]'), 'true', 'week 1 comes later');
SELECT is((SELECT array_agg((w ->> 'weekNumber')::int) FROM jsonb_array_elements(pg_temp.plan_json('ana')) w),
  ARRAY[1, 3], 'the weeks are in order of their number');

-- 3. Refused input: ZD422; nothing changes.
SELECT is(pg_temp.week('vesna', 0, NULL, NULL, NULL, '''{}''::uuid[]'), 'ZD422', 'week 0 is refused');
SELECT is(pg_temp.week('vesna', 61, NULL, NULL, NULL, '''{}''::uuid[]'), 'ZD422', 'week 61 is refused');
SELECT is(pg_temp.week('vesna', NULL, NULL, NULL, NULL, '''{}''::uuid[]'), 'ZD422', 'a null week is refused');
SELECT is(pg_temp.week('vesna', 2, '', NULL, NULL, '''{}''::uuid[]'), 'ZD422', 'an empty title is refused');
SELECT is(pg_temp.week('vesna', 2, repeat('a', 201), NULL, NULL, '''{}''::uuid[]'), 'ZD422', 'a title over 200 is refused');
SELECT is(pg_temp.week('vesna', 2, 'Naslov' || chr(8203), NULL, NULL, '''{}''::uuid[]'), 'ZD422',
  'an invisible character in the title is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, repeat('b', 2001), '''{}''::uuid[]'), 'ZD422', 'a note over 2000 is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, '1999-12-31', NULL, '''{}''::uuid[]'), 'ZD422', 'a first day before 2000 is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'NULL'), 'ZD422', 'null instead of a list is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'ARRAY[{z2}]::uuid[]'), 'ZD422',
  'an assignment of another course is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'ARRAY[{z3}]::uuid[]'), 'ZD422',
  'an assignment of another institution is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'ARRAY[{z1}, {z1}]::uuid[]'), 'ZD422', 'an assignment named twice is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'ARRAY[{z1}, NULL]::uuid[]'), 'ZD422', 'a null assignment is refused');
SELECT is(pg_temp.week('vesna', 2, NULL, NULL, NULL, 'ARRAY[{nobody}]::uuid[]'), 'ZD422', 'an unknown assignment is refused');
SELECT is((SELECT count(*)::int FROM institution.course_week WHERE course_id = pg_temp.id('k1') AND week_number = 2), 0,
  'no refused write made week 2');

-- 4. Materials: a stored file and a link; a week is made on the first material.
SELECT is(pg_temp.add('vesna', 5, 'presentation', 'Predavanje 5', 'predavanje-5.pdf', 'application/pdf', 1000,
  repeat('a', 64), '00000000-0000-4000-8000-00000000f101', NULL), 'ok', 'the teacher adds a PDF presentation to week 5');
SELECT is(pg_temp.add('vesna', 5, 'literature', 'Izmišljeni članak', NULL, NULL, NULL, NULL, NULL,
  'https://izmisljeno.example.invalid/clanak'), 'ok', 'and a link to literature');
SELECT is(jsonb_array_length(pg_temp.plan_json('ana') -> 2 -> 'materials'), 2, 'the student sees both materials of week 5');
SELECT is(pg_temp.plan_json('ana') -> 2 -> 'materials' -> 0 ->> 'fileName', 'predavanje-5.pdf',
  'the file comes first, with its name');
SELECT is(pg_temp.plan_json('ana') -> 2 -> 'materials' -> 1 ->> 'url', 'https://izmisljeno.example.invalid/clanak',
  'the link with its address');
SELECT ok(NOT (pg_temp.plan('ana') ~ 'storage|sha256|00000000f101'), 'the plan never shows where or how a file is stored');
SELECT is(pg_temp.code(pg_temp.ask('ana', $$ SELECT sha256 FROM institution.read_course_week_material({k1},
  (SELECT id FROM institution.course_week_material WHERE storage_ref = '00000000-0000-4000-8000-00000000f101')) $$)),
  '42501', 'the web process cannot look up a file in the table; the id comes from the plan');

-- Refused materials.
SELECT is(pg_temp.add('vesna', 5, 'video', 'Snimka', NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/v'),
  'ZD422', 'a kind outside presentation and literature is refused');
SELECT is(pg_temp.add('vesna', 5, 'presentation', 'Predavanje', 'p.exe', 'application/x-msdownload', 10, repeat('a', 64),
  '00000000-0000-4000-8000-00000000f102', NULL), 'ZD422', 'a file type outside PDF, PPTX and DOCX is refused');
SELECT is(pg_temp.add('vesna', 5, 'presentation', 'Predavanje', 'p.pdf', 'application/pdf', 10485761, repeat('a', 64),
  '00000000-0000-4000-8000-00000000f103', NULL), 'ZD422', 'a file over 10 MiB is refused');
SELECT is(pg_temp.add('vesna', 5, 'presentation', 'Predavanje', 'p.pdf', 'application/pdf', 10, repeat('a', 64),
  '00000000-0000-4000-8000-00000000f104', 'https://izmisljeno.example.invalid/x'), 'ZD422', 'a file and a link together are refused');
SELECT is(pg_temp.add('vesna', 5, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL, 'http://izmisljeno.example.invalid/x'),
  'ZD422', 'a link that is not https is refused');
SELECT is(pg_temp.add('vesna', 5, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL, NULL), 'ZD422',
  'neither a file nor a link is refused');
SELECT is(pg_temp.add('vesna', 5, 'literature', 'Članak', 'c.pdf', NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/x'),
  'ZD422', 'a link with a file name is refused');
SELECT is(pg_temp.add('vesna', 61, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/x'),
  'ZD422', 'a week outside 1 to 60 is refused');
SELECT is(pg_temp.add('ana', 5, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/x'),
  'ZD403', 'a student of the course adds nothing');
SELECT is(pg_temp.add('petra', 5, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL, 'https://izmisljeno.example.invalid/x'),
  'ZD404', 'a teacher of another institution reads no such course');

-- The bounds: 30 materials a week, 300 MiB of files a course.
SELECT is((SELECT count(*)::int FROM generate_series(1, 28) n
            WHERE pg_temp.add('vesna', 5, 'literature', 'Članak ' || n, NULL, NULL, NULL, NULL, NULL,
                              'https://izmisljeno.example.invalid/' || n) = 'ok'), 28, 'week 5 fills up to 30 materials');
SELECT is(pg_temp.add('vesna', 5, 'literature', 'Članak 31', NULL, NULL, NULL, NULL, NULL,
  'https://izmisljeno.example.invalid/31'), 'ZD422', 'the 31st material of a week is refused');
SELECT is((SELECT count(*)::int FROM generate_series(1, 29) n
            WHERE pg_temp.add('vesna', 10 + n, 'presentation', 'Predavanje ' || n, 'p.pdf', 'application/pdf', 10485760,
                              repeat('b', 64), format('00000000-0000-4000-8000-%s', lpad(n::text, 12, '0')), NULL) = 'ok'),
  29, 'files up to 300 MiB of the course are accepted');
SELECT is(pg_temp.add('vesna', 50, 'presentation', 'Predavanje', 'p.pdf', 'application/pdf', 10485760, repeat('b', 64),
  '00000000-0000-4000-8000-00000000f1ff', NULL), 'ZD422', 'a file past 300 MiB of the course is refused');

-- 5. Reading a file: the course's student or teacher; nobody else, never a link or a removed one.
CREATE TEMP TABLE m AS
  SELECT id, storage_ref, link_url FROM institution.course_week_material
   WHERE storage_ref = '00000000-0000-4000-8000-00000000f101'
      OR link_url = 'https://izmisljeno.example.invalid/clanak';
INSERT INTO ref SELECT 'mfile', id::text FROM m WHERE storage_ref IS NOT NULL;
INSERT INTO ref SELECT 'mlink', id::text FROM m WHERE link_url IS NOT NULL;
SELECT is(pg_temp.ask(c.actor, format('SELECT storage_ref FROM institution.read_course_week_material({%s}, {mfile})', c.course)),
  c.result, format('%s reads the file through %s: %s', c.actor, c.course, c.result))
FROM (VALUES ('ana', 'k1', '00000000-0000-4000-8000-00000000f101'), ('dora', 'k1', '00000000-0000-4000-8000-00000000f101'),
             ('vesna', 'k1', '00000000-0000-4000-8000-00000000f101'),
             ('boris', 'k1', 'ZD404: not found'), ('marko', 'k1', 'ZD404: not found'), ('tomo', 'k1', 'ZD404: not found'),
             ('marko', 'k2', 'ZD404: not found'), ('petra', 'k3', 'ZD404: not found'), ('tomo', 'k3', 'ZD404: not found'))
  AS c (actor, course, result);
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT storage_ref FROM institution.read_course_week_material({k1}, {mlink})')),
  'ZD404', 'a link has no file to read');

-- 6. Removing: the teacher only; the plan and the file path no longer see it, the row stays.
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT institution.remove_course_week_material({k1}, {mfile})::text')), 'ZD403',
  'a student removes nothing');
SELECT is(pg_temp.code(pg_temp.ask('marko', 'SELECT institution.remove_course_week_material({k2}, {mfile})::text')), 'ZD404',
  'the teacher of another course cannot remove it through that course');
SELECT is(pg_temp.ask('vesna', 'SELECT institution.remove_course_week_material({k1}, {mfile})::text'), '',
  'the teacher removes the file');
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.remove_course_week_material({k1}, {mfile})::text')), 'ZD404',
  'a removed material is not removed twice');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT storage_ref FROM institution.read_course_week_material({k1}, {mfile})')),
  'ZD404', 'a removed file is not read');
SELECT ok(NOT (pg_temp.plan('ana') ~ 'predavanje-5.pdf'), 'a removed file leaves the plan');
SELECT is((SELECT count(*)::int FROM institution.course_week_material
            WHERE id = pg_temp.id('mfile') AND removed_at IS NOT NULL AND removed_by = pg_temp.id('vesna')), 1,
  'its row stays, with who removed it and when');

-- 7. Other institutions and relations.
SELECT is(pg_temp.code(pg_temp.plan('tomo')), 'ZD404', 'a student of another institution reads no plan of K1');
SELECT is(pg_temp.code(pg_temp.plan('boris')), 'ZD404', 'a student in no course reads no plan');
SELECT is(pg_temp.code(pg_temp.plan('petra')), 'ZD404', 'a teacher of another institution reads no plan');
SELECT is(pg_temp.plan('tomo', 'k3'), '[]', 'K3 has its own, empty plan');

-- 7b. A teacher of only a seminar group of K1 (Marko, teacher of K2) is in the teaching team: he reads
-- the plan and its files as a teacher, one rule for both, but writes nothing (course_rules_role).
INSERT INTO ref VALUES ('plan-g1', '00000000-0000-4000-8000-000000334b01');
INSERT INTO ref VALUES ('mfile2', '00000000-0000-4000-8000-000000334f02');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('plan-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa plana', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('plan-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.course_week_material
  (id, institution_id, course_id, week_id, kind, title, file_name, media_type, byte_size, sha256, storage_ref, added_by)
SELECT pg_temp.id('mfile2'), w.institution_id, w.course_id, w.id, 'presentation', 'Predavanje grupe', 'grupa.pdf',
       'application/pdf', 10, repeat('c', 64), '00000000-0000-4000-8000-000000334f02', pg_temp.id('vesna')
  FROM institution.course_week w WHERE w.course_id = pg_temp.id('k1') AND w.week_number = 1;
SELECT is(pg_temp.ask('marko', 'SELECT relation FROM institution.course_weekly_plan({k1})'), 'teacher',
  'a teacher of only a seminar group of K1 reads its plan as a teacher');
SELECT ok(pg_temp.plan('marko') ~ 'grupa.pdf', 'and sees its materials');
SELECT is(pg_temp.ask('marko', 'SELECT sha256 FROM institution.read_course_week_material({k1}, {mfile2})'), repeat('c', 64),
  'and reads its files, under the same rule as the plan');
SELECT is(pg_temp.week('marko', 7, NULL, NULL, NULL, '''{}''::uuid[]'), 'ZD403', 'but writes no week');
SELECT is(pg_temp.add('marko', 7, 'literature', 'Članak', NULL, NULL, NULL, NULL, NULL,
  'https://izmisljeno.example.invalid/g'), 'ZD403', 'adds no material');
SELECT is(pg_temp.code(pg_temp.ask('marko', 'SELECT institution.remove_course_week_material({k1}, {mfile2})::text')),
  'ZD403', 'and removes none');

-- 8. Tables only through the definers; the helper is not the web process's.
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.course_week')), '42501',
  'the web process cannot read the weeks directly');
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT institution.course_weekly_plan_of({k1})::text')), '42501',
  'the web process cannot call the helper that builds the plan');

SELECT * FROM finish();
ROLLBACK;
