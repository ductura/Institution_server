-- SLIKA-SVG-SRV (Ductus#2074; migration 20261224800000): an image of a work
-- may also be an SVG the server has already sanitized (server/import/svg), at
-- most 512 KiB. The relation check, the readers and append-only are those of
-- 156. Every person, course, hash and storage reference below is invented
-- (fixtures/institution.inc, fixtures/mentorship.inc).
BEGIN;
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SET LOCAL lc_messages TO 'C';

SELECT plan(18);

-- 'ok' (new), 'same' (the row already there) or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.add(p_actor text, p_assignment text, p_sha text,
                            p_type text DEFAULT 'image/png', p_size integer DEFAULT 2048,
                            p_ref text DEFAULT 'privitci/izmisljeno',
                            p_width integer DEFAULT 640, p_height integer DEFAULT 480) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r = 'true' THEN 'ok' WHEN r = 'false' THEN 'same' ELSE substr(r, 1, 5) END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT created::text FROM institution.add_work_attachment(%s, %L, %s, %L, %L, %s, %s)',
      p_assignment, p_type, coalesce(p_size::text, 'NULL'), p_sha, p_ref,
      coalesce(p_width::text, 'NULL'), coalesce(p_height::text, 'NULL'))) AS r) x
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_attachment text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT left(sha256, 5) || '' '' || media_type || '' '' || byte_size FROM institution.read_work_attachment(%s)',
      p_attachment)) AS r) x
$$;

-- 1. The table and the function know the third type, with its own bound.
SELECT ok((SELECT pg_get_constraintdef(oid) LIKE '%image/svg+xml%' FROM pg_constraint
            WHERE conrelid = 'institution.work_attachment'::regclass AND conname = 'work_attachment_media_type_check'),
  'the table allows image/svg+xml');
SELECT has_function('institution', 'add_work_attachment',
  ARRAY['uuid', 'text', 'integer', 'text', 'text', 'integer', 'integer'],
  'add_work_attachment keeps its signature, so its grants and matrix rows stay');

-- 2. Accepted and refused SVGs.
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), 'image/svg+xml', 524288, 'privitci/svg', 100, 50), 'ok',
  'Ana records an SVG of exactly 512 KiB with its natural size');
SELECT is(pg_temp.add('ana', '{z1}', repeat('b', 64), 'image/svg+xml', 300, 'privitci/svg2', NULL, NULL), 'ok',
  'an SVG without a size in pixels is recorded');
SELECT is(pg_temp.add('ana', '{z1}', repeat('c', 64), 'image/svg+xml', 524289, 'privitci/svg3'), 'ZD422',
  'one byte over 512 KiB is refused');
SELECT is(pg_temp.add('ana', '{z1}', repeat('d', 64), 'image/png', 524289, 'privitci/png'), 'ok',
  'the bound is only the SVG''s: a PNG of the same size passes');
SELECT is(pg_temp.add('ana', '{z1}', repeat('e', 64), 'image/SVG+XML', 300, 'privitci/x'), 'ZD422',
  'the type in capitals is refused');
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), 'image/svg+xml', 300, 'privitci/ponovo'), 'same',
  'the same bytes again answer the row already there');
SELECT is(pg_temp.add('boris', '{z1}', repeat('f', 64), 'image/svg+xml', 300, 'privitci/b'), 'ZD403',
  'a student without the work records no SVG in it');

-- 3. Who reads it: the student and a reader of the work, no one else.
INSERT INTO ref SELECT 'att_svg', id::text FROM institution.work_attachment WHERE sha256 = repeat('a', 64);
SELECT is(pg_temp.read('ana', '{att_svg}'), 'aaaaa image/svg+xml 524288', 'Ana reads her SVG');
SELECT is(pg_temp.read('vesna', '{att_svg}'), 'ZD403', 'the SVG is private until submitted');
CREATE FUNCTION pg_temp.svg_body() RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('type','image',
    'attachmentId',pg_temp.id('att_svg'),'attachmentSha256',repeat('a',64))))::text
$$;
SELECT is(pg_temp.call('ana','pkg-a','r1',pg_temp.descriptor(),0,repeat('a',64),pg_temp.svg_body(),
  repeat('b',64)),'reserved','save the SVG reference');
SELECT is(pg_temp.ask('ana',$$ SELECT outcome FROM app.request_submission('doc-a',1) $$),'requested','request first submission');
SELECT is(pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L,%L)',
  (SELECT id FROM evidence.submission_request WHERE document_id='doc-a'),pg_temp.sha(pg_temp.svg_body()))),
  'recorded','record first submission');
SELECT is(pg_temp.read('vesna', '{att_svg}'), 'aaaaa image/svg+xml 524288', 'the teacher of the course reads it');
SELECT is(pg_temp.read('lea', '{att_svg}'), 'ZD403', 'another person does not');

-- 4. The table holds the bound even for the owner role, and stays append-only.
SELECT is(substr(pg_temp.ask_as('ductus_identity', 'anon', format(
  'INSERT INTO institution.work_attachment (institution_id, assignment_id, student_id, media_type, byte_size, sha256, storage_ref) VALUES (%L, %L, %L, %L, 524289, %L, %L)',
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'image/svg+xml', repeat('9', 64), 'x')), 1, 5), '23514',
  'the table refuses an SVG over 512 KiB written past the function');
SELECT throws_ok($$ UPDATE institution.work_attachment SET media_type = 'image/svg+xml' $$, 'ZD403', NULL,
  'no row changes its type');

SELECT * FROM finish();
ROLLBACK;
