-- PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074): the versioned drawings of a
-- student's work (migration 20261224600000). The student records a drawing
-- and its next versions, each with a summary and optionally a display image;
-- a reader of the work (teacher of the course, mentor) reads them; nobody
-- changes or removes a drawing or a version; while the work has a live
-- submission request nothing is added. Every person, course, hash, title and
-- storage reference below is invented (fixtures/institution.inc,
-- fixtures/evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc

SELECT plan(78);

-- 'ok' (new), 'same' (the version already there) or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.draw(p_actor text, p_assignment text, p_sha text,
                             p_title text DEFAULT 'Tlocrt prizemlja', p_format text DEFAULT 'dxf',
                             p_name text DEFAULT 'tlocrt.dxf', p_size integer DEFAULT 64,
                             p_dformat text DEFAULT NULL, p_dsize integer DEFAULT NULL, p_dsha text DEFAULT NULL,
                             p_summary text DEFAULT 'Prva verzija') RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r = 'true' THEN 'ok' WHEN r = 'false' THEN 'same' ELSE substr(r, 1, 5) END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT created::text FROM institution.add_drawing_attachment(%s, %L, %L, %L, %s, %L, %L, %L, %s, %L, %L, %L)',
      p_assignment, p_title, p_name, p_format, coalesce(p_size::text, 'NULL'), p_sha, 'crtezi/' || left(p_sha, 8),
      p_dformat, coalesce(p_dsize::text, 'NULL'), p_dsha,
      CASE WHEN p_dsha IS NULL THEN NULL ELSE 'prikazi/' || left(p_dsha, 8) END, p_summary)) AS r) x
$$;
-- The next version: its number, 'same' for a repeat of the newest, or the SQLSTATE.
CREATE FUNCTION pg_temp.revise(p_actor text, p_drawing text, p_expected integer, p_sha text,
                             p_size integer DEFAULT 64, p_dformat text DEFAULT NULL, p_dsize integer DEFAULT NULL,
                             p_dsha text DEFAULT NULL, p_summary text DEFAULT 'Dodane kote') RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT CASE WHEN created THEN version::text ELSE ''same'' END FROM institution.add_drawing_version(%s, %s, %L, %L, %s, %L, %L, %L, %s, %L, %L, %L)',
      p_drawing, p_expected, 'tlocrt.dxf', 'dxf', coalesce(p_size::text, 'NULL'), p_sha, 'crtezi/' || left(p_sha, 8),
      p_dformat, coalesce(p_dsize::text, 'NULL'), p_dsha,
      CASE WHEN p_dsha IS NULL THEN NULL ELSE 'prikazi/' || left(p_dsha, 8) END, p_summary)) AS r) x
$$;
-- The first five hex digits and the number of each version, oldest drawing first, '-' for none, or the SQLSTATE.
CREATE FUNCTION pg_temp.list(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT coalesce(string_agg(left(sha256, 5) || ''v'' || version, ''|'' ORDER BY created_at, drawing_id, version), ''-'') FROM institution.drawing_attachments(%s, %s)',
      p_assignment, p_student)) AS r) x
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_drawing text, p_version integer) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT left(sha256, 5) || '' '' || format || '' v'' || version || '' '' || coalesce(display_format, ''-'') FROM institution.read_drawing_version(%s, %s)',
      p_drawing, p_version)) AS r) x
$$;

-- 1. Catalogue: the tables, their RLS, their policies and who may call what.
SELECT table_owner_is('institution', t, 'ductus_identity', 'the owner role owns ' || t)
  FROM unnest(ARRAY['drawing_attachment', 'drawing_attachment_version']) t;
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('institution.drawing_attachment'::regclass, 'institution.drawing_attachment_version'::regclass)),
  'ENABLE and FORCE ROW LEVEL SECURITY on both tables');
SELECT bag_eq(
  $$ SELECT tablename || ': ' || policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
      WHERE schemaname = 'institution' AND tablename LIKE 'drawing\_attachment%' $$,
  ARRAY['drawing_attachment: drawing_attachment_owner ALL to ductus_identity',
        'drawing_attachment_version: drawing_attachment_version_owner ALL to ductus_identity'],
  'only the owner''s policies: no role reads or writes the tables but through the RPCs'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY[
       'institution.add_drawing_attachment(uuid,text,text,text,integer,text,text,text,integer,text,text,text)',
       'institution.add_drawing_version(uuid,integer,text,text,integer,text,text,text,integer,text,text,text)',
       'institution.drawing_attachments(uuid,uuid)', 'institution.read_drawing_version(uuid,integer)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the RPCs; nobody else, nor PUBLIC'
);
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not execute ' || f)
  FROM unnest(ARRAY['institution.refuse_drawing_attachment_change()',
                    'institution.drawing_attachment_rows(uuid,uuid,uuid,integer)',
                    'institution.drawing_version_input_ok(text,text,integer,text,text,text,integer,text,text,text)',
                    'institution.drawing_attachment_full(uuid,uuid,integer,integer)',
                    'institution.drawing_format_ok(text,boolean)',
                    'institution.drawing_file_ok(integer,integer,text,text)']) f;

-- 2. The input: checked before the relation, so a refusal says nothing of the assignment.
SELECT is(pg_temp.draw('ana', '{z1}', t.sha, t.title, t.fmt, t.name, t.size, t.dfmt, t.dsize, t.dsha, t.summary),
          'ZD422', t.label)
FROM (VALUES
  (repeat('a', 64), 'T', 'dwgx', 't.dwg', 64, NULL, NULL::integer, NULL, 'S', 'an unknown format is refused'),
  (repeat('a', 64), 'T', 'html', 't.html', 64, NULL, NULL, NULL, 'S', 'HTML is refused'),
  (repeat('a', 64), 'T', 'dxf', '../t.dxf', 64, NULL, NULL, NULL, 'S', 'a name with a path is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 0, NULL, NULL, NULL, 'S', 'an empty drawing is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 10485761, NULL, NULL, NULL, 'S', 'a drawing over 10 MiB is refused'),
  (repeat('A', 64), 'T', 'dxf', 't.dxf', 64, NULL, NULL, NULL, 'S', 'a hash in capitals is refused'),
  (repeat('a', 64), '', 'dxf', 't.dxf', 64, NULL, NULL, NULL, 'S', 'an empty title is refused'),
  (repeat('a', 64), repeat('t', 201), 'dxf', 't.dxf', 64, NULL, NULL, NULL, 'S', 'a title over 200 is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, NULL, NULL, NULL, '', 'an empty summary is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, NULL, NULL, NULL, repeat('s', 501), 'a summary over 500 is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, 'dxf', 10, repeat('f', 64), 'S', 'a DXF display image is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, 'png', NULL, NULL, 'S', 'a display format without its file is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, 'png', 5242881, repeat('f', 64), 'S', 'a display image over 5 MiB is refused'),
  (repeat('a', 64), 'T', 'dxf', 't.dxf', 64, NULL, 10, repeat('f', 64), 'S', 'a display file without its format is refused')
) AS t (sha, title, fmt, name, size, dfmt, dsize, dsha, summary, label);
SELECT is(pg_temp.draw('boris', '{z1}', repeat('a', 63)), 'ZD422',
  'the input is checked before the relation, so its refusal says nothing of the assignment');

-- 3. A new drawing, the same request again, the stored rows.
SELECT is(pg_temp.draw('ana', '{z1}', repeat('a', 64), p_dformat => 'png', p_dsize => 10, p_dsha => repeat('f', 64)),
  'ok', 'Ana records a plan in DXF with a PNG display image');
SELECT is(pg_temp.draw('ana', '{z1}', repeat('a', 64), p_dformat => 'png', p_dsize => 10, p_dsha => repeat('f', 64)),
  'same', 'the same request again answers the version already there');
SELECT is(pg_temp.draw('ana', '{z1}', repeat('b', 64), 'Presjek A-A', 'pdf', 'presjek.pdf', 2048), 'ok',
  'Ana records a section in PDF without a display image');
SELECT results_eq(
  $$ SELECT p.name, d.institution_id, d.title, v.version, v.format, v.byte_size, v.display_format,
            v.display_byte_size, v.summary, v.recorded_by = d.student_id
       FROM institution.drawing_attachment d JOIN person p ON p.id = d.student_id
       JOIN institution.drawing_attachment_version v ON v.drawing_id = d.id
      ORDER BY d.created_at, d.id, v.version $$,
  $$ VALUES ('ana', pg_temp.id('fak_a'), 'Tlocrt prizemlja', 1, 'dxf', 64, 'png', 10, 'Prva verzija', true),
            ('ana', pg_temp.id('fak_a'), 'Presjek A-A', 1, 'pdf', 2048, NULL::text, NULL::integer, 'Prva verzija', true) $$,
  'two drawings with one version each, Ana''s, of her institution, recorded by her; the repeat changed nothing'
);
INSERT INTO ref SELECT 'dr_a', id::text FROM institution.drawing_attachment WHERE title = 'Tlocrt prizemlja';
SELECT is(pg_temp.list('ana', '{z1}', 'NULL'), 'aaaaav1|bbbbbv1', 'Ana reads both, oldest first');

-- 4. The next version: only on the newest, only the student, append-only.
SELECT is(pg_temp.revise('ana', '{dr_a}', 1, repeat('c', 64)), '2', 'Ana records version 2 of the plan');
SELECT is(pg_temp.revise('ana', '{dr_a}', 1, repeat('d', 64)), 'ZD409', 'another change of version 1 is a conflict');
SELECT is(pg_temp.revise('ana', '{dr_a}', 1, repeat('c', 64)), 'same', 'a repeat of the newest answers it');
SELECT is(pg_temp.revise('ana', '{dr_a}', 2, repeat('e', 64), p_summary => ''), 'ZD422', 'an empty summary is refused');
SELECT is(pg_temp.revise('vesna', '{dr_a}', 2, repeat('e', 64)), 'ZD403', 'the teacher records no version of Ana''s drawing');
SELECT is(pg_temp.revise('dora', '{dr_a}', 2, repeat('e', 64)), 'ZD403', 'another student does not either');
SELECT is(pg_temp.revise('ana', 'NULL', 1, repeat('e', 64)), 'ZD422', 'no drawing is invalid input');
SELECT is(pg_temp.revise('ana', '''00000000-0000-4000-8000-00000000ffff''', 1, repeat('e', 64)), 'ZD403',
  'an unknown drawing is ZD403');
SELECT is(pg_temp.revise('ana', '{dr_a}', 0, repeat('e', 64)), 'ZD422', 'version 0 is invalid input');
SELECT is(pg_temp.revise('ana', '{dr_a}', 2, repeat('a', 64), p_dformat => 'png', p_dsize => 10, p_dsha => repeat('f', 64)),
  '3', 'the bytes of version 1 again are a new version 3 (a return to an older state)');
SELECT is(pg_temp.list('ana', '{z1}', 'NULL'), 'aaaaav1|cccccv2|aaaaav3|bbbbbv1', 'the list shows every version');
SELECT is((SELECT count(*) FROM institution.drawing_attachment_version), 4::bigint, 'the older versions are kept');
SELECT throws_ok($$ UPDATE institution.drawing_attachment SET title = 'x' $$, 'ZD403', NULL, 'no drawing is changed');
SELECT throws_ok($$ DELETE FROM institution.drawing_attachment $$, 'ZD403', NULL, 'no drawing is removed');
SELECT throws_ok($$ UPDATE institution.drawing_attachment_version SET summary = 'x' $$, 'ZD403', NULL,
  'no version is changed');
SELECT throws_ok($$ DELETE FROM institution.drawing_attachment_version $$, 'ZD403', NULL, 'no version is removed');
SELECT throws_ok($$ TRUNCATE institution.drawing_attachment_version $$, 'ZD403', NULL, 'the versions are not truncated');

-- 5. Who reads: the teacher of the course and the mentor; nobody else.
SELECT is(pg_temp.list(c.actor, c.assignment, c.student), c.outcome,
  format('%s reads the drawings of %s on %s: %s', c.actor, c.student, c.assignment, c.outcome))
FROM (VALUES
  ('vesna', '{z1}', '{ana}', 'aaaaav1|cccccv2|aaaaav3|bbbbbv1'), ('dora', '{z1}', '{ana}', 'ZD403'),
  ('marko', '{z1}', '{ana}', 'ZD403'), ('petra', '{z1}', '{ana}', 'ZD403'), ('tomo', '{z1}', '{ana}', 'ZD403'),
  ('vesna', '{z1}', '{nobody}', 'ZD403'), ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, outcome);
SELECT is(pg_temp.read(c.actor, c.drawing, c.version), c.outcome,
  format('%s reads version %s of %s: %s', c.actor, c.version, c.drawing, c.outcome))
FROM (VALUES
  ('vesna', '{dr_a}', 1, 'aaaaa dxf v1 png'), ('ana', '{dr_a}', 2, 'ccccc dxf v2 -'),
  ('ana', '{dr_a}', 3, 'aaaaa dxf v3 png'), ('ana', '{dr_a}', 9, 'ZD403'), ('dora', '{dr_a}', 1, 'ZD403'),
  ('petra', '{dr_a}', 1, 'ZD403'), ('anon', '{dr_a}', 1, 'ZD401')
) AS c (actor, drawing, version, outcome);
SELECT is(pg_temp.draw('vesna', '{z1}', repeat('e', 64)), 'ZD403', 'the teacher records no drawing in her own name');
SELECT is(pg_temp.draw('tomo', '{z1}', repeat('e', 64)), 'ZD403', 'a student of another institution records none on Z1');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'no read of the drawings writes the access log');

-- 6. A live submission request fixes the drawings: nothing is added, not even the same bytes again.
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
SELECT is(pg_temp.draw('ana', '{z1}', repeat('9', 64), 'Detalj'), 'ZD423', 'requested: no new drawing');
SELECT is(pg_temp.revise('ana', '{dr_a}', 3, repeat('9', 64)), 'ZD423', 'requested: no new version');
SELECT is(pg_temp.draw('ana', '{z1}', repeat('a', 64), p_dformat => 'png', p_dsize => 10, p_dsha => repeat('f', 64)),
  'ZD423', 'requested: not even the same request again');
SELECT is(pg_temp.draw('dora', '{z1}', repeat('c', 64)), 'ok', 'Dora''s work is not submitted: she still adds');
INSERT INTO ref SELECT 'dr_dora', id::text FROM institution.drawing_attachment WHERE student_id = pg_temp.id('dora');

-- 7. At most 50 drawings and 500 MiB per work, 100 versions per drawing; the same request still passes.
INSERT INTO institution.drawing_attachment (institution_id, assignment_id, student_id, title)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'Crtež ' || n FROM generate_series(1, 49) n;
INSERT INTO institution.drawing_attachment_version (drawing_id, version, institution_id, file_name, format, byte_size,
                                                    sha256, storage_ref, summary, recorded_by)
SELECT d.id, 1, d.institution_id, 'c.dxf', 'dxf', 1, encode(sha256(convert_to(d.title, 'UTF8')), 'hex'), 'x',
       'Prva verzija', d.student_id
  FROM institution.drawing_attachment d WHERE d.student_id = pg_temp.id('dora') AND d.title LIKE 'Crtež %';
SELECT is(pg_temp.draw('dora', '{z1}', repeat('d', 64), 'Pedeset prvi'), 'ZD422', 'the 51st drawing is refused');
SELECT is(pg_temp.draw('dora', '{z1}', repeat('c', 64)), 'same', 'the same request as one of the 50 still answers it');
INSERT INTO institution.drawing_attachment_version (drawing_id, version, institution_id, file_name, format, byte_size,
                                                    sha256, storage_ref, summary, recorded_by)
SELECT d.id, n, d.institution_id, 'tlocrt.dxf', 'dxf', 1, lpad(to_hex(n), 64, 'e'), 'x', 'Izmjena', d.student_id
  FROM institution.drawing_attachment d CROSS JOIN generate_series(2, 100) n
 WHERE d.id = (SELECT val::uuid FROM ref WHERE name = 'dr_dora');
SELECT is(pg_temp.revise('dora', '{dr_dora}', 100, repeat('7', 64)), 'ZD422', 'the 101st version is refused');
INSERT INTO institution.drawing_attachment (institution_id, assignment_id, student_id, title)
SELECT pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'), 'Plan ' || n FROM generate_series(1, 33) n;
INSERT INTO institution.drawing_attachment_version (drawing_id, version, institution_id, file_name, format, byte_size,
                                                    sha256, storage_ref, display_format, display_byte_size,
                                                    display_sha256, display_storage_ref, summary, recorded_by)
SELECT d.id, 1, d.institution_id, 'p.dwg', 'dwg', 10485760, encode(sha256(convert_to(d.title, 'UTF8')), 'hex'), 'x',
       'png', 5242880, encode(sha256(convert_to(d.title || 'p', 'UTF8')), 'hex'), 'y', 'Prva verzija', d.student_id
  FROM institution.drawing_attachment d WHERE d.student_id = pg_temp.id('tomo');
SELECT is(pg_temp.draw('tomo', '{z3}', repeat('6', 64), 'Granica', p_size => 5242880), 'ok',
  'a drawing that makes exactly 500 MiB together passes');
INSERT INTO ref SELECT 'dr_tomo', id::text FROM institution.drawing_attachment WHERE title = 'Granica';
SELECT is(pg_temp.revise('tomo', '{dr_tomo}', 1, repeat('9', 64), p_size => 1), 'ZD422',
  'a version one byte over 500 MiB together is refused');
SELECT is(pg_temp.draw('tomo', '{z3}', repeat('8', 64), 'Druga', p_size => 1), 'ZD422',
  'a drawing one byte over 500 MiB together is refused');

-- 8. A mistaken grant to the web role still reaches no row.
GRANT SELECT, INSERT, UPDATE, DELETE ON institution.drawing_attachment, institution.drawing_attachment_version TO ductus_app;
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.drawing_attachment'), '0',
  'mistaken grant: SELECT sees 0 drawings');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.drawing_attachment_version'), '0',
  'mistaken grant: SELECT sees 0 versions');
SELECT is(substr(pg_temp.ask('dora', format(
  'INSERT INTO institution.drawing_attachment (institution_id, assignment_id, student_id, title) VALUES (%L, %L, %L, %L)',
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'Krivo')), 1, 5),
  '42501', 'mistaken grant: INSERT is refused by RLS');

SELECT * FROM finish();
ROLLBACK;
