-- TEH-150: the worker lists every stored file with its recorded sum and size, in pages that skip none; nobody else may
-- ask, and no name, work or person is among the answers. Every person, hash and file is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.page(p_after text, p_limit integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
    'SELECT coalesce(string_agg(storage_ref || '':'' || left(sha256, 1) || '':'' || byte_size, '' '' ORDER BY storage_ref COLLATE "C", sha256), ''none'')
       FROM app.worker_stored_files(%L, %L)', p_after, p_limit))
$$;
SELECT is(pg_temp.page(NULL, 10), 'none', 'nothing stored: an empty list');

INSERT INTO institution.work_attachment (institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'image/png', 11, repeat('a', 64), 'f1'),
       (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'image/png', 12, repeat('b', 64), 'f3');
INSERT INTO institution.research_attachment (institution_id, assignment_id, student_id, kind, file_name, media_type, byte_size, sha256, storage_ref)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'dataset', 'podaci.csv', 'text/csv', 13, repeat('c', 64), 'f2'),
       -- The same file under another sum: both have to be seen.
       (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'dataset', 'podaci.csv', 'text/csv', 14, repeat('d', 64), 'f3');
SELECT is(pg_temp.ask('ana', $$ SELECT bool_or(created)::text FROM institution.add_work_drawing({z1}, 'Tlocrt', NULL, 'tlocrt.dwg',
    'image/vnd.dwg', 15, repeat('e', 64), 'f4', 'application/pdf', 16, repeat('f', 64), 'f5') $$), 'true', 'fixture: a drawing with a preview');
SELECT is(pg_temp.ask('ana', $$ SELECT bool_or(created)::text FROM institution.add_work_drawing({z1}, 'Presjek', NULL, 'presjek.pdf',
    'application/pdf', 17, repeat('1', 64), 'f6', 'application/pdf', 17, repeat('1', 64), 'f6') $$), 'true', 'fixture: a drawing that is its own preview');
INSERT INTO institution.course_week (institution_id, course_id, week_number) VALUES (pg_temp.id('fak_a'), pg_temp.id('k1'), 5);
INSERT INTO institution.course_week_material (institution_id, course_id, week_id, kind, title, file_name, media_type, byte_size, sha256, storage_ref, link_url, added_by)
SELECT w.institution_id, w.course_id, w.id, m.kind, m.title, m.file_name, m.media_type, m.byte_size, m.sha256, m.storage_ref, m.link_url, pg_temp.id('vesna')
  FROM institution.course_week w,
       (VALUES ('presentation', 'Predavanje 5', 'predavanje-5.pdf', 'application/pdf', 18, repeat('2', 64), 'f7', NULL),
               -- Only a link: there is no file to check.
               ('literature', 'Izmišljeni članak', NULL, NULL, NULL, NULL, NULL, 'https://primjer.invalid/clanak'))
         m (kind, title, file_name, media_type, byte_size, sha256, storage_ref, link_url)
 WHERE w.course_id = pg_temp.id('k1') AND w.week_number = 5;

SELECT is(pg_temp.page(NULL, 1000), 'f1:a:11 f2:c:13 f3:b:12 f3:d:14 f4:e:15 f5:f:16 f6:1:17 f7:2:18',
  'pictures, research attachments, drawings, previews and course files, each once; a link is left out');
SELECT is(pg_temp.page(NULL, 3), 'f1:a:11 f2:c:13 f3:b:12 f3:d:14', 'two sums of one file stay on one page');
SELECT is(pg_temp.page('f3', 3), 'f4:e:15 f5:f:16 f6:1:17', 'the next page starts after the last file');
SELECT is(pg_temp.page('f7', 3), 'none', 'after the last page nothing is left');
SELECT is(pg_temp.page(NULL, n), 'f1:a:11', 'a limit of ' || coalesce(n::text, 'null') || ' is read as one')
  FROM unnest(ARRAY[NULL, 0, -5]::integer[]) n;

SELECT is(pg_get_function_result('app.worker_stored_files(text, integer)'::regprocedure),
  'TABLE(storage_ref text, sha256 text, byte_size integer)', 'the answer has no name, work or person');
SELECT set_eq($$ SELECT r::text FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention']) r
                  WHERE has_function_privilege(r, 'app.worker_stored_files(text, integer)'::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_worker'], 'only the worker may list the files');
SELECT is(pg_temp.ask('ana', 'SELECT count(*) FROM app.worker_stored_files(NULL, 10)'),
  '42501: permission denied for function worker_stored_files', 'the web role is refused');

SELECT * FROM finish();
ROLLBACK;
