-- PRISTUP-SAMODODJELA-SRV (migration 20261224830000): a course holder must be
-- someone other than the creating administrator (two-person rule). Iva is an
-- administrator of fak-a and here also a confirmed teacher; Boris becomes a
-- second administrator of fak-a. Iva cannot name herself; Boris can name Iva;
-- Iva still names Marko; nothing else changed. Iva opens no course as a
-- teacher (migration 20261224870000); a course Marko opened before he became
-- an administrator is kept or merged by Boris, never by him (20261224850000).
-- The teacher's first call (create_course, migration 20261224860000) does not
-- make Iva a course's teacher alone; Vesna, a teacher only, still may.
-- Every person and course below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(27);

CREATE FUNCTION pg_temp.create(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_create_course(%s)::text', p_args))
$$;
CREATE FUNCTION pg_temp.courses() RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM institution.course $$;
CREATE FUNCTION pg_temp.holder(p_course text) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(p.name || ' by ' || a.name, ' ') FROM institution.course_holder h
    JOIN person p ON p.id = h.user_id JOIN person a ON a.id = h.assigned_by
   WHERE h.course_id = p_course::uuid AND h.valid_to IS NULL
$$;
CREATE FUNCTION pg_temp.members(p_course text) RETURNS text
LANGUAGE sql AS $$
  SELECT string_agg(p.name || ':' || m.role, ' ' ORDER BY p.name) FROM institution.course_member m
    JOIN person p ON p.id = m.user_id
   WHERE m.course_id = p_course::uuid AND m.member_to IS NULL
$$;

-- 0. Before Iva holds the teacher role, naming herself is refused as before.
SELECT is(pg_temp.create('iva', $$ 'Seminar', '2026/2027', 'encouraged', {iva} $$), 'ZD422: invalid input',
          'Iva without the teacher role cannot name herself, as before');

-- Iva is also a confirmed teacher of fak-a; Boris a second administrator.
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('iva'), 'teacher', pg_temp.id('vesna'), now());
DO $$
BEGIN
  PERFORM institution.appoint_institution_admin(pg_temp.id('boris'), 'Zahtjev boris/2026');
END
$$;

-- 1. Iva names herself: the same ZD422 as any holder who cannot be named.
SELECT is(pg_temp.create('iva', $$ 'Izmišljeni seminar Ive', '2026/2027', 'encouraged', {iva} $$),
          'ZD422: invalid input', 'an administrator who is also a teacher cannot name herself holder');
SELECT is(pg_temp.create('iva', $$ 'Izmišljeni seminar Ive', '2026/2027', 'prohibited', {iva} $$),
          'ZD422: invalid input', 'nor with another AI policy');
SELECT is(pg_temp.courses(), 3::bigint, 'the refused calls created no course');
SELECT is((SELECT count(*) FROM institution.course_member WHERE user_id = pg_temp.id('iva')), 0::bigint,
          'and Iva is a member of no course');

-- 2. Another administrator names Iva: a second person is involved.
CREATE TEMP TABLE by_boris AS
SELECT pg_temp.create('boris', $$ 'Izmišljeni seminar Ive', '2026/2027', 'encouraged', {iva} $$) AS id;
SELECT matches((SELECT id FROM by_boris), '^[0-9a-f-]{36}$', 'Boris creates the course with Iva as holder');
SELECT is(pg_temp.holder((SELECT id FROM by_boris)), 'iva by boris', 'Iva is its open holder, named by Boris');
SELECT is(pg_temp.members((SELECT id FROM by_boris)), 'iva:teacher', 'Iva is its only member, as teacher');
SELECT is(pg_temp.create('boris', $$ 'Izmišljeni seminar Ive', '2026/2027', 'encouraged', {iva} $$),
          (SELECT id FROM by_boris), 'the same request of Boris again returns the same course');

-- 3. Iva names someone else: unchanged.
CREATE TEMP TABLE by_iva AS
SELECT pg_temp.create('iva', $$ 'Izmišljeni seminar Marka', '2026/2027', 'encouraged', {marko} $$) AS id;
SELECT matches((SELECT id FROM by_iva), '^[0-9a-f-]{36}$', 'Iva creates a course with Marko as holder');
SELECT is(pg_temp.holder((SELECT id FROM by_iva)) || ' / ' || pg_temp.members((SELECT id FROM by_iva)),
          'marko by iva / marko:teacher', 'Marko is its holder and only member; Iva is no member');

-- 4. Nothing else changed.
SELECT is(pg_temp.create('vesna', $$ 'Seminar', '2026/2027', 'encouraged', {marko} $$), 'ZD403: forbidden',
          'a teacher who is no administrator is still refused');
SELECT is(pg_temp.create('lea', $$ 'Seminar', '2026/2027', 'encouraged', {lea} $$), 'ZD422: invalid input',
          'the administrator of fak-b naming herself, no teacher, is still ZD422');
SELECT is(pg_temp.courses(), 5::bigint, 'two courses were created by administrators');

-- 5. The teacher's path (migrations 20261224870000 and 20261224850000): Iva,
-- an administrator in force, does not open a course as a teacher, where the
-- opener becomes its teacher and holder at once. Marko opens two as a plain
-- teacher and is their teacher and holder before anyone resolves them; once
-- he is an administrator himself he resolves neither, Boris does.
SELECT is(pg_temp.ask('iva', $$ SELECT course_id::text FROM institution.teacher_open_course(
  'Izmišljena radionica Ive', '2026/2027', 'encouraged') $$),
          'ZD403: forbidden', 'an administrator in force does not open a course as a teacher');
SELECT is((SELECT count(*) FROM institution.course WHERE name = 'Izmišljena radionica Ive'), 0::bigint,
          'no course, membership or holder was made for her');
CREATE TEMP TABLE opened_by_marko AS
SELECT pg_temp.ask('marko', $$ SELECT course_id::text FROM institution.teacher_open_course(
  'Izmišljena radionica Marka', '2026/2027', 'encouraged') $$) AS id;
CREATE TEMP TABLE second_by_marko AS
SELECT pg_temp.ask('marko', $$ SELECT course_id::text FROM institution.teacher_open_course(
  'Druga izmišljena radionica Marka', '2026/2027', 'encouraged') $$) AS id;
SELECT matches((SELECT id FROM opened_by_marko) || ' ' || (SELECT id FROM second_by_marko),
               '^[0-9a-f-]{36} [0-9a-f-]{36}$', 'Marko, a teacher only, opens two courses');
SELECT is(pg_temp.holder((SELECT id FROM opened_by_marko)) || ' / ' || pg_temp.members((SELECT id FROM opened_by_marko)),
          'marko by marko / marko:teacher', 'before any resolution he is its teacher and holder, as every opener');
DO $$
BEGIN
  PERFORM institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko/2026');
END
$$;
SELECT is(pg_temp.ask('marko', $$ SELECT course_id::text FROM institution.teacher_open_course(
  'Treća izmišljena radionica Marka', '2026/2027', 'encouraged') $$),
          'ZD403: forbidden', 'as an administrator Marko opens no further course');
SELECT is(pg_temp.ask('marko', format('SELECT institution.admin_resolve_teacher_course(%L, ''kept'', NULL)',
                                      (SELECT id FROM opened_by_marko))),
          'ZD403: forbidden', 'the administrator who opened the course cannot keep it');
SELECT is(pg_temp.ask('boris', format('SELECT institution.admin_resolve_teacher_course(%L, ''kept'', NULL)',
                                      (SELECT id FROM opened_by_marko))),
          'kept', 'another administrator keeps it');
SELECT is(pg_temp.ask('marko', format('SELECT institution.admin_resolve_teacher_course(%L, ''kept'', NULL)',
                                      (SELECT id FROM opened_by_marko))),
          'ZD403: forbidden', 'the opener is refused on a replay too');
-- Merging is the path by which he would become a teacher of an existing
-- course (Iva's, by_boris); it is refused the same way and moves no one.
SELECT is(pg_temp.ask('marko', format('SELECT institution.admin_resolve_teacher_course(%L, ''merged'', %L)',
                                      (SELECT id FROM second_by_marko), (SELECT id FROM by_boris))),
          'ZD403: forbidden', 'the administrator who opened the course cannot merge it either');
SELECT is(pg_temp.members((SELECT id FROM by_boris)), 'iva:teacher', 'and Iva''s course keeps only Iva');

-- 6. The teacher's first call: an administrator in force is refused, a teacher
-- who is no administrator is not.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.create_course('Izmišljeni kolegij Ive', '2026/2027', 'encouraged')::text $$),
          'ZD403: forbidden', 'Iva does not make herself a course''s teacher through create_course');
SELECT is((SELECT count(*) FROM institution.course WHERE name = 'Izmišljeni kolegij Ive'), 0::bigint,
          'and no course was made');
SELECT matches(pg_temp.ask('vesna', $$ SELECT institution.create_course('Izmišljeni kolegij Vesne', '2026/2027', 'encouraged')::text $$),
               '^[0-9a-f-]{36}$', 'Vesna, a teacher only, still creates her course');

SELECT * FROM finish();
ROLLBACK;
