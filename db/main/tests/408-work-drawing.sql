-- PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074): the drawings of a student's work as
-- versioned attachments (migration 20261225270000). The student records the
-- own drawings and their versions (file, the image shown for it, who, when,
-- summary); a reader of the work (teacher of the course, mentor) reads them;
-- nobody changes or removes a drawing or a version; every version is recorded
-- in the evidence; while the work has a live submission nothing is added.
-- Every person, course, hash, title and storage reference below is invented
-- (fixtures/institution.inc, fixtures/evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc

SELECT plan(88);

-- The answer of a write: 'ok' (new), 'same' (the row already there) or the SQLSTATE.
CREATE FUNCTION pg_temp.verdict(p_answer text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN p_answer = 'true' THEN 'ok' WHEN p_answer = 'false' THEN 'same' ELSE substr(p_answer, 1, 5) END
$$;
-- A new drawing. p_preview_sha NULL: the file is its own image.
CREATE FUNCTION pg_temp.add(p_actor text, p_assignment text, p_sha text,
                            p_type text DEFAULT 'image/vnd.dwg', p_size integer DEFAULT 4096,
                            p_preview_sha text DEFAULT repeat('0', 64), p_preview_type text DEFAULT 'application/pdf',
                            p_preview_size integer DEFAULT 1024, p_title text DEFAULT 'Tlocrt prizemlja',
                            p_summary text DEFAULT NULL, p_name text DEFAULT 'tlocrt.dwg') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.verdict(pg_temp.ask(p_actor, format(
    'SELECT bool_or(created)::text FROM institution.add_work_drawing(%s, %L, %L, %L, %L, %s, %L, %L, %L, %s, %L, %L)',
    p_assignment, p_title, p_summary, p_name, p_type, coalesce(p_size::text, 'NULL'), p_sha, 'crtezi/' || left(p_sha, 8),
    CASE WHEN p_preview_sha IS NULL THEN p_type ELSE p_preview_type END,
    coalesce(CASE WHEN p_preview_sha IS NULL THEN p_size ELSE p_preview_size END::text, 'NULL'),
    coalesce(p_preview_sha, p_sha),
    'crtezi/' || left(coalesce(p_preview_sha, p_sha), 8) || CASE WHEN p_preview_sha IS NULL THEN '' ELSE 'p' END)))
$$;
-- The next version of a drawing.
CREATE FUNCTION pg_temp.next(p_actor text, p_drawing text, p_expected integer, p_sha text,
                             p_summary text DEFAULT 'Dodani prozori na sjevernom zidu.',
                             p_type text DEFAULT 'image/vnd.dwg', p_size integer DEFAULT 4096,
                             p_preview_sha text DEFAULT repeat('0', 64)) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.verdict(pg_temp.ask(p_actor, format(
    'SELECT bool_or(created)::text FROM institution.add_work_drawing_version(%s, %s, %L, %L, %L, %s, %L, %L, %L, %s, %L, %L)',
    p_drawing, p_expected, p_summary, 'tlocrt.dwg', p_type, p_size, p_sha, 'crtezi/' || left(p_sha, 8),
    CASE WHEN p_preview_sha IS NULL THEN p_type ELSE 'application/pdf' END,
    CASE WHEN p_preview_sha IS NULL THEN p_size ELSE 1024 END, coalesce(p_preview_sha, p_sha),
    'crtezi/' || left(coalesce(p_preview_sha, p_sha), 8) || CASE WHEN p_preview_sha IS NULL THEN '' ELSE 'p' END)))
$$;
-- Each drawing as "title: hash-version,…" (newest version first), '|' between drawings, '-' for none, or the SQLSTATE.
CREATE FUNCTION pg_temp.drawings(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$SELECT coalesce(string_agg(line, '|' ORDER BY created, id), '-') FROM (
           SELECT drawing_id AS id, min(drawing_created_at) AS created,
                  min(title) || ': ' || string_agg(left(sha256, 3) || 'v' || version, ',' ORDER BY version DESC) AS line
             FROM institution.work_drawings(%s, %s) GROUP BY drawing_id) x$q$,
      p_assignment, p_student)) AS r) x
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_version text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT left(sha256, 3) || '' v'' || version || '' '' || preview_media_type FROM institution.read_work_drawing_version(%s)',
      p_version)) AS r) x
$$;

-- 1. Catalogue: the tables, their RLS, their triggers and who may call what.
SELECT table_owner_is('institution', t, 'ductus_identity', 'the owner role owns ' || t)
  FROM unnest(ARRAY['work_drawing', 'work_drawing_version']) t;
SELECT table_owner_is('evidence', 'work_drawing_record', 'ductus_evidence', 'the evidence role owns the record');
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('institution.work_drawing'::regclass, 'institution.work_drawing_version'::regclass,
                          'evidence.work_drawing_record'::regclass)),
  'ENABLE and FORCE ROW LEVEL SECURITY on the three tables');
SELECT bag_eq(
  $$ SELECT schemaname || '.' || tablename || ': ' || policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',')
       FROM pg_policies WHERE tablename LIKE 'work\_drawing%' $$,
  ARRAY['institution.work_drawing: work_drawing_owner ALL to ductus_identity',
        'institution.work_drawing_version: work_drawing_version_owner ALL to ductus_identity',
        'evidence.work_drawing_record: evidence_work_drawing_record_owner ALL to ductus_evidence'],
  'only the owners'' policies: no role reads or writes the tables but through the RPCs'
);
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_test_stranger',
                         'public']) AS r
      CROSS JOIN unnest(ARRAY['institution.work_drawing', 'institution.work_drawing_version',
                              'evidence.work_drawing_record']) AS t
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role reads or writes a table directly');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY[
       'institution.add_work_drawing(uuid,text,text,text,text,integer,text,text,text,integer,text,text)',
       'institution.add_work_drawing_version(uuid,integer,text,text,text,integer,text,text,text,integer,text,text)',
       'institution.work_drawings(uuid,uuid)', 'institution.read_work_drawing_version(uuid)',
       'app.record_work_drawing_version(uuid,uuid,uuid,integer,text,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owners execute the RPCs; nobody else, nor PUBLIC'
);
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not execute ' || f)
  FROM unnest(ARRAY['institution.refuse_work_drawing_change()',
                    'app.record_work_drawing_version(uuid,uuid,uuid,integer,text,text)',
                    'institution.work_drawing_rows(uuid,uuid,uuid)',
                    'institution.work_drawing_within_bounds(uuid,uuid,boolean,bigint)',
                    'institution.work_drawing_version_ok(integer,text,text,text,integer,text,text,text,integer,text,text)']) f;
SELECT ok(has_function_privilege('ductus_identity', 'app.record_work_drawing_version(uuid,uuid,uuid,integer,text,text)',
                                 'EXECUTE'), 'the owner role of the RPCs writes the evidence record');

-- 2. The input: checked before the relation, so a refusal says nothing of the assignment.
SELECT is(pg_temp.add('ana', '{z1}', t.sha, t.typ, t.size, t.psha, t.ptyp, t.psize, t.title, t.summary, t.name),
          'ZD422', t.label)
FROM (VALUES
  (repeat('a', 64), 'image/jpeg', 10, repeat('0', 64), 'application/pdf', 10, 'T', NULL, 'a.jpg', 'JPEG is no drawing'),
  (repeat('a', 64), 'text/html', 10, NULL, NULL, NULL, 'T', NULL, 'a.html', 'HTML is refused'),
  (repeat('a', 64), 'image/vnd.dwg', 10, NULL, NULL, NULL, 'T', NULL, 'a.dwg', 'a DWG without an image is refused'),
  (repeat('a', 64), 'image/vnd.dxf', 10, NULL, NULL, NULL, 'T', NULL, 'a.dxf', 'a DXF without an image is refused'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'image/vnd.dxf', 10, 'T', NULL, 'a.dwg', 'a DXF is no image'),
  (repeat('a', 64), 'application/pdf', 10, repeat('0', 64), 'image/png', 10, 'T', NULL, 'a.pdf',
   'a PDF is its own image, not with another'),
  (repeat('a', 64), 'image/vnd.dwg', 0, repeat('0', 64), 'application/pdf', 10, 'T', NULL, 'a.dwg', 'an empty file'),
  (repeat('a', 64), 'image/vnd.dwg', 16777217, repeat('0', 64), 'application/pdf', 10, 'T', NULL, 'a.dwg',
   'a file over 16 MiB'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 8388609, 'T', NULL, 'a.dwg',
   'an image over 8 MiB'),
  (repeat('a', 64), 'image/svg+xml', 524289, NULL, NULL, NULL, 'T', NULL, 'a.svg', 'an SVG over 512 KiB'),
  (repeat('a', 64), 'image/vnd.dxf', 10, repeat('0', 64), 'image/svg+xml', 524289, 'T', NULL, 'a.dxf',
   'an SVG image over 512 KiB'),
  (repeat('A', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, 'T', NULL, 'a.dwg', 'a hash in capitals'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, '', NULL, 'a.dwg', 'an empty title'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, repeat('t', 201), NULL, 'a.dwg',
   'a title over 200'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, 'T', repeat('s', 501), 'a.dwg',
   'a summary over 500'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, 'T', 'a' || chr(10) || 'b', 'a.dwg',
   'a control character in the summary'),
  (repeat('a', 64), 'image/vnd.dwg', 10, repeat('0', 64), 'application/pdf', 10, 'T', NULL, '../a.dwg',
   'a name with a path')
) AS t (sha, typ, size, psha, ptyp, psize, title, summary, name, label);
SELECT is(pg_temp.add('boris', '{z1}', repeat('a', 63)), 'ZD422',
  'the input is checked before the relation, so its refusal says nothing of the assignment');

-- 3. A new drawing, the same file and image again, the stored rows and the evidence.
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), p_size => 16777216), 'ok',
  'Ana records a DWG of 16 MiB with a PDF image');
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), p_title => 'Drugi naslov'), 'same',
  'the same file and image again answer the drawing already there');
SELECT is(pg_temp.add('ana', '{z1}', repeat('b', 64), 'image/svg+xml', 524288, NULL, p_title => 'Presjek A-A',
                      p_name => 'presjek.svg'), 'ok', 'Ana records an SVG of 512 KiB that is its own image');
SELECT is(pg_temp.add('ana', '{z1}', repeat('c', 64), 'image/vnd.dxf', 100, repeat('1', 64), 'image/png', 8388608,
                      p_title => 'Situacija', p_name => 'situacija.dxf'), 'ok',
  'Ana records a DXF with a PNG image of 8 MiB');
SELECT results_eq(
  $$ SELECT p.name, d.institution_id, d.title, v.version, v.media_type, v.preview_media_type,
            v.preview_storage_ref = v.storage_ref, a.name
       FROM institution.work_drawing d JOIN person p ON p.id = d.student_id
       JOIN institution.work_drawing_version v ON v.drawing_id = d.id
       JOIN person a ON a.id = v.author_id
      ORDER BY d.created_at, d.id $$,
  $$ VALUES ('ana', pg_temp.id('fak_a'), 'Tlocrt prizemlja', 1, 'image/vnd.dwg', 'application/pdf', false, 'ana'),
            ('ana', pg_temp.id('fak_a'), 'Presjek A-A', 1, 'image/svg+xml', 'image/svg+xml', true, 'ana'),
            ('ana', pg_temp.id('fak_a'), 'Situacija', 1, 'image/vnd.dxf', 'image/png', false, 'ana') $$,
  'three drawings with one version each, Ana''s, written by Ana; the repeat changed nothing'
);
SELECT results_eq(
  $$ SELECT p.name, r.institution_id, r.assignment_id, r.version, left(r.sha256, 1), left(r.preview_sha256, 1)
       FROM evidence.work_drawing_record r JOIN person p ON p.id = r.principal_id
      ORDER BY r.recorded_at, r.version_id $$,
  $$ VALUES ('ana', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'a', '0'), ('ana', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'b', 'b'),
            ('ana', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'c', '1') $$,
  'each version is recorded in the evidence: who, which work, the file and the image'
);
INSERT INTO ref SELECT 'dr_a', id::text FROM institution.work_drawing WHERE title = 'Tlocrt prizemlja';
INSERT INTO ref SELECT 'dv_a1', v.id::text FROM institution.work_drawing_version v WHERE v.sha256 = repeat('a', 64);
SELECT is(pg_temp.drawings('ana', '{z1}', 'NULL'), 'Tlocrt prizemlja: aaav1|Presjek A-A: bbbv1|Situacija: cccv1',
  'Ana reads her drawings, oldest first');
SELECT is(pg_temp.read('ana', '{dv_a1}'), 'aaa v1 application/pdf', 'and one version by id');

-- 4. The next version: only the newest, only the student, append-only.
SELECT is(pg_temp.next('ana', '{dr_a}', 1, repeat('d', 64)), 'ok', 'Ana records version 2 of the floor plan');
SELECT is(pg_temp.next('ana', '{dr_a}', 1, repeat('d', 64)), 'same', 'the same version 2 again is a safe retry');
SELECT is(pg_temp.next('ana', '{dr_a}', 1, repeat('e', 64)), 'ZD409', 'another version after 1 is a conflict');
SELECT is(pg_temp.next('ana', '{dr_a}', 2, repeat('e', 64), p_summary => NULL), 'ZD422',
  'a version after the first needs a summary');
SELECT is(pg_temp.next('ana', '{dr_a}', 2, repeat('e', 64), p_type => 'application/pdf', p_preview_sha => NULL), 'ok',
  'version 3 may be a PDF that is its own image');
SELECT is(pg_temp.next('vesna', '{dr_a}', 3, repeat('f', 64)), 'ZD403', 'the teacher adds no version to Ana''s drawing');
SELECT is(pg_temp.next('dora', '{dr_a}', 3, repeat('f', 64)), 'ZD403', 'another student does not either');
SELECT is(pg_temp.next('ana', 'NULL', 1, repeat('f', 64)), 'ZD422', 'no drawing is invalid input');
SELECT is(pg_temp.next('ana', '''00000000-0000-4000-8000-00000000ffff''', 1, repeat('f', 64)), 'ZD403',
  'an unknown drawing is ZD403');
SELECT is(pg_temp.drawings('ana', '{z1}', 'NULL'),
  'Tlocrt prizemlja: eeev3,dddv2,aaav1|Presjek A-A: bbbv1|Situacija: cccv1',
  'the list shows every version, newest first');
SELECT results_eq(
  $$ SELECT v.version, v.summary FROM institution.work_drawing_version v
       JOIN institution.work_drawing d ON d.id = v.drawing_id
      WHERE d.title = 'Tlocrt prizemlja' ORDER BY v.version $$,
  $$ VALUES (1, NULL::text), (2, 'Dodani prozori na sjevernom zidu.'), (3, 'Dodani prozori na sjevernom zidu.') $$,
  'the history keeps each version with its summary');
SELECT is((SELECT count(*) FROM evidence.work_drawing_record), 5::bigint, 'five versions, five evidence records');
SELECT throws_ok($$ UPDATE institution.work_drawing SET title = 'x' $$, 'ZD403', NULL, 'no drawing is changed');
SELECT throws_ok($$ DELETE FROM institution.work_drawing_version $$, 'ZD403', NULL, 'no version is removed');
SELECT throws_ok($$ TRUNCATE institution.work_drawing_version $$, 'ZD403', NULL, 'the versions are not truncated');
SELECT throws_ok($$ UPDATE institution.work_drawing_version SET summary = 'x' $$, 'ZD403', NULL, 'no version is changed');
SELECT throws_ok($$ DELETE FROM evidence.work_drawing_record $$, 'ZD403', NULL, 'no evidence record is removed');
SELECT throws_ok($$ UPDATE evidence.work_drawing_record SET version = 1 $$, 'ZD403', NULL,
  'no evidence record is changed');

-- 5. Who reads: the teacher of the course; nobody else.
SELECT is(pg_temp.drawings(c.actor, c.assignment, c.student), c.outcome,
  format('%s reads the drawings of %s on %s: %s', c.actor, c.student, c.assignment, c.outcome))
FROM (VALUES
  ('vesna', '{z1}', '{ana}', 'Tlocrt prizemlja: eeev3,dddv2,aaav1|Presjek A-A: bbbv1|Situacija: cccv1'),
  ('dora', '{z1}', '{ana}', 'ZD403'), ('marko', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'),
  ('tomo', '{z1}', '{ana}', 'ZD403'), ('vesna', '{z1}', '{nobody}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401'),
  ('dora', '{z1}', 'NULL', '-')
) AS c (actor, assignment, student, outcome);
SELECT is(pg_temp.read(c.actor, c.ver), c.outcome, format('%s reads %s by id: %s', c.actor, c.ver, c.outcome))
FROM (VALUES
  ('vesna', '{dv_a1}', 'aaa v1 application/pdf'), ('dora', '{dv_a1}', 'ZD403'), ('petra', '{dv_a1}', 'ZD403'),
  ('tomo', '{dv_a1}', 'ZD403'), ('anon', '{dv_a1}', 'ZD401'),
  ('ana', '''00000000-0000-4000-8000-00000000ffff''', 'ZD403')
) AS c (actor, ver, outcome);
SELECT is(pg_temp.add('vesna', '{z1}', repeat('e', 64)), 'ZD403', 'the teacher records no drawing in her own name');
SELECT is(pg_temp.add('tomo', '{z1}', repeat('e', 64)), 'ZD403', 'a student of another institution records none on Z1');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'no read of the drawings writes the access log');

-- 6. A live submission request fixes the drawings.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('e'));
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
SELECT '00000000-0000-4000-8000-0000000000e3', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
       pg_temp.id('ana'), 1, pg_temp.h('e'), clock_timestamp();
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.add('ana', '{z1}', repeat('f', 64)), 'ZD423', 'requested: no new drawing');
SELECT is(pg_temp.next('ana', '{dr_a}', 3, repeat('f', 64)), 'ZD423', 'requested: no new version');
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64)), 'ZD423', 'requested: not even the same drawing again');
SELECT is(pg_temp.drawings('vesna', '{z1}', '{ana}'),
  'Tlocrt prizemlja: eeev3,dddv2,aaav1|Presjek A-A: bbbv1|Situacija: cccv1', 'the teacher still reads them');
SELECT is(pg_temp.add('dora', '{z1}', repeat('f', 64)), 'ok', 'Dora''s work is not submitted: she still adds');

-- 7. At most 50 drawings and 512 MiB per work, 100 versions per drawing.
INSERT INTO institution.work_drawing (institution_id, assignment_id, student_id, title)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'Crtež ' || n FROM generate_series(1, 49) n;
INSERT INTO institution.work_drawing_version (drawing_id, institution_id, version, author_id, file_name, media_type,
                                              byte_size, sha256, storage_ref, preview_media_type, preview_byte_size,
                                              preview_sha256, preview_storage_ref)
SELECT d.id, d.institution_id, 1, d.student_id, 'c.png', 'image/png', 1, lpad(to_hex(n), 64, 'f'), 'x' || n,
       'image/png', 1, lpad(to_hex(n), 64, 'f'), 'x' || n
  FROM (SELECT *, row_number() OVER (ORDER BY id) AS n FROM institution.work_drawing
         WHERE student_id = pg_temp.id('dora') AND title LIKE 'Crtež %') d;
SELECT is(pg_temp.add('dora', '{z1}', repeat('9', 64)), 'ZD422', 'the 51st drawing is refused');
SELECT is(pg_temp.add('dora', '{z1}', repeat('f', 64)), 'same', 'the same drawing as one of the 50 still answers it');
SELECT is(pg_temp.add('tomo', '{z3}', repeat('1', 64), p_size => 16777216), 'ok', 'Tomo''s work has its own bound');
INSERT INTO ref SELECT 'dr_t', id::text FROM institution.work_drawing WHERE student_id = pg_temp.id('tomo');
-- Tomo's drawing has 16 MiB + 1 KiB; 30 more versions of 16 MiB + 1 KiB are 496 MiB + 31 KiB together.
INSERT INTO institution.work_drawing_version (drawing_id, institution_id, version, summary, author_id, file_name,
                                              media_type, byte_size, sha256, storage_ref, preview_media_type,
                                              preview_byte_size, preview_sha256, preview_storage_ref)
SELECT d.id, d.institution_id, n, 'Izmjena.', d.student_id, 't.dwg', 'image/vnd.dwg', 16777216,
       lpad(to_hex(n), 64, 'e'), 'y' || n, 'application/pdf', 1024, repeat('0', 64), 'yp' || n
  FROM institution.work_drawing d, generate_series(2, 31) n WHERE d.student_id = pg_temp.id('tomo');
SELECT is(pg_temp.next('tomo', '{dr_t}', 31, repeat('2', 64), p_size => 16777216 - 31 * 1024 - 1024), 'ok',
  'a version that makes exactly 512 MiB together passes');
SELECT is(pg_temp.next('tomo', '{dr_t}', 32, repeat('3', 64), p_size => 1, p_preview_sha => NULL,
                       p_type => 'image/png'), 'ZD422', 'one more byte over 512 MiB together is refused');
INSERT INTO institution.work_drawing_version (drawing_id, institution_id, version, summary, author_id, file_name,
                                              media_type, byte_size, sha256, storage_ref, preview_media_type,
                                              preview_byte_size, preview_sha256, preview_storage_ref)
SELECT d.id, d.institution_id, n, 'Izmjena.', d.student_id, 'c.png', 'image/png', 1, lpad(to_hex(n), 64, 'd'),
       'z' || n, 'image/png', 1, lpad(to_hex(n), 64, 'd'), 'z' || n
  FROM institution.work_drawing d, generate_series(2, 100) n WHERE d.title = 'Presjek A-A';
INSERT INTO ref SELECT 'dr_b', id::text FROM institution.work_drawing WHERE title = 'Presjek A-A';
SELECT is(pg_temp.next('ana', '{dr_b}', 100, repeat('4', 64), p_type => 'image/png', p_size => 1,
                       p_preview_sha => NULL), 'ZD422', 'version 101 is refused');

-- 8. A mistaken grant to the web role still reaches no row.
GRANT SELECT, INSERT, UPDATE, DELETE ON institution.work_drawing, institution.work_drawing_version TO ductus_app;
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_drawing'), '0',
  'mistaken grant: SELECT sees 0 drawings');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_drawing_version'), '0',
  'mistaken grant: SELECT sees 0 versions');
SELECT is(substr(pg_temp.ask('dora', format(
  'INSERT INTO institution.work_drawing (institution_id, assignment_id, student_id, title) VALUES (%L, %L, %L, %L)',
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'x')), 1, 5),
  '42501', 'mistaken grant: INSERT is refused by RLS');

SELECT * FROM finish();
ROLLBACK;
