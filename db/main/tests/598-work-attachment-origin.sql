-- TEH-88 (20270102210000): what the file a picture was added from said about itself. The stored picture holds
-- no metadata; only its author reads the time the camera wrote and the hash of the file received.
-- K1/Z1 of institution.inc: Ana, Dora and Boris are students, Vesna teaches the course, Marko is the mentor of
-- Ana on ZM1, Iva is an administrator. Every person, hash and file is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE TEMP TABLE file (name text, letter text, who text, work text, type text) ON COMMIT DROP;
INSERT INTO file VALUES
  ('first', 'a', 'ana', 'z1', 'image/png'), ('second', 'b', 'ana', 'z1', 'image/jpeg'), ('old', 'c', 'ana', 'z1', 'image/png'),
  ('drawn', 'd', 'ana', 'z1', 'image/svg+xml'), ('mentor1', 'e', 'ana', 'zm1', 'image/jpeg'),
  ('dora1', 'f', 'dora', 'z1', 'image/png'), ('boris1', '1', 'boris', 'z1', 'image/png');
INSERT INTO ref SELECT name, gen_random_uuid()::text FROM file;
INSERT INTO ref VALUES ('unknown', gen_random_uuid()::text);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.work_attachment (id, institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref, created_at)
SELECT pg_temp.id(name), pg_temp.id('fak_a'), pg_temp.id(work), pg_temp.id(who), type, 100, repeat(letter, 64),
       'privitci/' || name, now() + ascii(letter) * interval '1 microsecond'
  FROM file;
CREATE TEMP TABLE ref_name ON COMMIT DROP AS SELECT r.name, r.val AS id FROM ref r JOIN file USING (name);
GRANT SELECT ON ref_name TO PUBLIC;

CREATE FUNCTION pg_temp.short(r text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
$$;
CREATE FUNCTION pg_temp.note(p_actor text, p_picture text, p_hash text, p_taken text, p_removed text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT CASE WHEN created THEN ''new'' ELSE ''same'' END FROM institution.add_attachment_origin(%s, %s, %s, %s)',
    p_picture, p_hash, p_taken, p_removed)))
$$;
CREATE FUNCTION pg_temp.mine(p_actor text, p_work text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.short(pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(n.name || '' '' || left(m.original_sha256, 1) || '' '' || coalesce(m.taken_at, ''-'') || '' '' || array_to_string(m.removed, ''+''), '' | '' ORDER BY m.ord), ''-'')
       FROM institution.my_attachment_origins(%s) WITH ORDINALITY AS m (attachment_id, original_sha256, taken_at, removed, ord)
       JOIN pg_temp.ref_name n ON n.id = m.attachment_id::text', p_work)))
$$;

-- 1. Catalogue.
SELECT table_owner_is('institution', 'work_attachment_origin', 'ductus_identity', 'the owner role owns the rows');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'institution.work_attachment_origin'::regclass),
  'ENABLE and FORCE ROW LEVEL SECURITY');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
       FROM (SELECT rolname::text FROM pg_roles
              WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
             UNION ALL SELECT 'public') AS r
      CROSS JOIN unnest(ARRAY['institution.add_attachment_origin(uuid,text,timestamp,text[])', 'institution.my_attachment_origins(uuid)']) f
      WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the functions');
SELECT is((SELECT string_agg(attname, ' ' ORDER BY attnum) FROM pg_attribute
            WHERE attrelid = 'institution.work_attachment_origin'::regclass AND attnum > 0 AND NOT attisdropped),
  'attachment_id institution_id original_sha256 taken_at removed created_at', 'the table has no place for a location or a device');

-- 2. Who may add it, and what.
SELECT is(pg_temp.note(c.who, c.picture, 'repeat(''9'', 64)', 'NULL', 'ARRAY[]::text[]'), c.said, format('%s adds to %s: %s', c.who, c.picture, c.said))
  FROM (VALUES ('anon', '{first}', 'ZD401'), ('vesna', '{first}', 'ZD403'), ('marko', '{mentor1}', 'ZD403'), ('dora', '{first}', 'ZD403'),
               ('iva', '{first}', 'ZD403'), ('tomo', '{first}', 'ZD403'), ('ana', '{dora1}', 'ZD403'), ('ana', '{unknown}', 'ZD403'),
               ('ana', 'NULL', 'ZD403'), ('ana', '{drawn}', 'ZD422')) AS c (who, picture, said);
SELECT is(pg_temp.note('ana', '{first}', c.hash, c.taken, c.removed), 'ZD422', format('refused: %s, %s, %s', c.hash, c.taken, c.removed))
  FROM (VALUES ('NULL', 'NULL', 'ARRAY[''time'']'), ('''9''', 'NULL', 'ARRAY[''time'']'), ('repeat(''A'', 64)', 'NULL', 'ARRAY[''time'']'),
               ('repeat(''9'', 64)', '''1899-12-31 23:59:59''', 'ARRAY[''time'']'), ('repeat(''9'', 64)', '''infinity''', 'ARRAY[''time'']'),
               ('repeat(''9'', 64)', '''-infinity''', 'ARRAY[''time'']'), ('repeat(''9'', 64)', 'NULL', 'NULL'),
               ('repeat(''9'', 64)', 'NULL', 'ARRAY[NULL]::text[]'), ('repeat(''9'', 64)', 'NULL', 'ARRAY[''address'']'),
               ('repeat(''9'', 64)', 'NULL', 'ARRAY[''time'', ''time'', ''time'', ''time'', ''time'']')) AS c (hash, taken, removed);
SELECT is((SELECT count(*) FROM institution.work_attachment_origin), 0::bigint, 'a refusal writes nothing');

-- 3. The first file wins; the author reads her own, oldest first.
SELECT is(pg_temp.note('ana', '{second}', 'repeat(''8'', 64)', 'NULL', 'ARRAY[]::text[]'), 'new', 'a file that said nothing');
SELECT is(pg_temp.note('ana', '{first}', 'repeat(''9'', 64)', '''2026-11-14 16:32:05''', 'ARRAY[''location'', ''device'', ''time'']'), 'new', 'a file of a camera');
SELECT is(pg_temp.note('ana', '{first}', 'repeat(''7'', 64)', '''2020-01-01 00:00:00''', 'ARRAY[''other'']'), 'same', 'another file of the same picture changes nothing');
SELECT is(pg_temp.note('ana', '{mentor1}', 'repeat(''6'', 64)', 'NULL', 'ARRAY[''other'']'), 'new', 'a picture of the mentored work');
SELECT is(pg_temp.note('boris', '{boris1}', 'repeat(''5'', 64)', 'NULL', 'ARRAY[''location'']'), 'new', 'Boris adds his own');
SELECT is(pg_temp.mine(c.who, c.work), c.said, format('the list on %s for %s: %s', c.work, c.who, c.said))
  FROM (VALUES ('ana', '{z1}', 'first 9 2026-11-14T16:32:05 location+device+time | second 8 - '), ('ana', '{zm1}', 'mentor1 6 - other'),
               ('dora', '{z1}', '-'), ('boris', '{z1}', 'boris1 5 - location'), ('vesna', '{z1}', 'ZD403'), ('marko', '{zm1}', 'ZD403'),
               ('tomo', '{z1}', 'ZD403'), ('iva', '{z1}', 'ZD403'), ('anon', '{z1}', 'ZD401'), ('ana', '{unknown}', 'ZD403'), ('ana', 'NULL', 'ZD403')) AS c (who, work, said);

-- 4. A shared document: a member still sees only what their own files said.
INSERT INTO institution.assignment_team_setting (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
INSERT INTO ref VALUES ('team', gen_random_uuid()::text);
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('vesna'));
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m), 'join', pg_temp.id('vesna'), 'teacher' FROM unnest(ARRAY['dora', 'boris']) m;
SELECT is(pg_temp.mine('dora', '{z1}'), '-', 'Dora does not see what the file of Boris said');
SELECT is(pg_temp.mine('boris', '{z1}'), 'boris1 5 - location', 'Boris does');

-- 5. Append-only, even for the owner role; a mistaken grant reaches no row; no read is logged.
SELECT throws_ok(s.sql, 'ZD403', NULL, s.label)
  FROM (VALUES ('UPDATE institution.work_attachment_origin SET taken_at = NULL', 'no row is changed'),
               ('DELETE FROM institution.work_attachment_origin', 'no row is removed'),
               ('TRUNCATE institution.work_attachment_origin', 'the table is not truncated')) AS s (sql, label);
SELECT is(substr(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_attachment_origin'), 1, 5), '42501', 'the web role does not read the table');
GRANT SELECT, INSERT ON institution.work_attachment_origin TO ductus_app;
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.work_attachment_origin'), '0', 'mistaken grant: SELECT sees no row');
SELECT is(substr(pg_temp.ask('ana', 'INSERT INTO institution.work_attachment_origin (attachment_id, institution_id, original_sha256, removed) VALUES ({old}, {fak_a}, repeat(''9'', 64), ARRAY[''time''])'), 1, 5), '42501',
  'mistaken grant: INSERT is refused by RLS');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'nothing here writes the access log');
SELECT ok(EXISTS (SELECT 1 FROM app.institution_exit_sources() s WHERE s::text LIKE '%institution.work_attachment_origin%'),
  'the rows leave with the institution');

SELECT * FROM finish();
ROLLBACK;
