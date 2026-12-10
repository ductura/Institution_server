-- NF-N-OBJAVA-SRV nf-n-objava-srv (Ductus#2064; orchestrator 6 Dec 2026): announcements of a teacher
-- to the whole course or to one seminar group (migration 20261222000000). Posting: the holder or a
-- teacher of the course itself, or a teacher of the group for that group; reading: the teaching team
-- every announcement, an open student member those of the course and of their own open group; the
-- current students of the audience are told (notification kind course_announcement). Personas of
-- institution.inc: Iva administrator, Vesna teacher of K1, Marko teacher of K2 (fak-a), Ana and Dora
-- students in K1, Boris in no course; Petra teacher of K3 and Tomo student in K3 (fak-b).
-- Synthetic data only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.code(p_answer text) RETURNS text LANGUAGE sql AS $$ SELECT split_part(p_answer, ':', 1) $$;
-- Posts as p_actor; the answer is the new id or the error code.
CREATE FUNCTION pg_temp.post(p_actor text, p_course text, p_group text, p_title text, p_body text,
                             p_corrects text DEFAULT 'NULL') RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[0-9a-f-]{36}$' THEN a ELSE pg_temp.code(a) END FROM pg_temp.ask(p_actor, format(
    'SELECT institution.post_course_announcement({%s}, %s, %L, %L, %s)::text',
    p_course, p_group, p_title, p_body, p_corrects)) a
$$;
CREATE FUNCTION pg_temp.ok_post(p_answer text) RETURNS boolean LANGUAGE sql AS $$ SELECT p_answer ~ '^[0-9a-f-]{36}$' $$;
-- The titles p_actor reads on side p_side ('teacher' or 'student'), newest first, or the error code.
CREATE FUNCTION pg_temp.titles(p_actor text, p_side text, p_course text DEFAULT 'k1') RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN a ~ '^[A-Z0-9]{5}: ' THEN pg_temp.code(a) ELSE coalesce(a, '') END FROM pg_temp.ask(p_actor, format(
    'SELECT string_agg(title, ''|'' ORDER BY created_at DESC, id DESC) FROM institution.%s_course_announcements({%s}, NULL)',
    p_side, p_course)) a
$$;
CREATE FUNCTION pg_temp.told(p_actor text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM institution.notification
   WHERE recipient_id = pg_temp.id(p_actor) AND kind = 'course_announcement'
$$;
CREATE FUNCTION pg_temp.listed(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT count(*)::text FROM institution.list_course_announcement_notifications(NULL)')
$$;

-- A seminar group of K1: Ana is its student, Marko (teacher of K2) its teacher. A group of K2.
INSERT INTO ref VALUES ('g1', '00000000-0000-4000-8000-000000336a01'), ('g2', '00000000-0000-4000-8000-000000336a02');
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa objava', pg_temp.id('vesna')),
       (pg_temp.id('g2'), pg_temp.id('k2'), pg_temp.id('fak_a'), 'Grupa drugog kolegija', pg_temp.id('marko'));
INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'));

-- 1. The teacher posts to the whole course; every current student is told, never the author.
INSERT INTO ref SELECT 'a1', pg_temp.post('vesna', 'k1', 'NULL', 'Predavanje se seli', 'Izmišljeno: predavanje je u dvorani 2.');
SELECT ok(pg_temp.ok_post(pg_temp.id('a1')::text), 'the teacher of K1 posts to the whole course');
SELECT is(pg_temp.titles('ana', 'student'), 'Predavanje se seli', 'a student of K1 reads it');
SELECT is(pg_temp.titles('dora', 'student'), 'Predavanje se seli', 'so does the other student');
SELECT is(pg_temp.ask('ana', 'SELECT body FROM institution.student_course_announcements({k1}, NULL)'),
  'Izmišljeno: predavanje je u dvorani 2.', 'with its text');
SELECT is(pg_temp.ask('ana', 'SELECT author_id::text FROM institution.student_course_announcements({k1}, NULL)'),
  pg_temp.id('vesna')::text, 'and its author');
SELECT is(pg_temp.told('ana'), 1, 'Ana is told');
SELECT is(pg_temp.told('dora'), 1, 'Dora is told');
SELECT is(pg_temp.told('vesna'), 0, 'the author is not told');
SELECT is(pg_temp.told('boris'), 0, 'a student in no course is not told');
SELECT is(pg_temp.told('tomo'), 0, 'a student of another institution is not told');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE kind = 'course_announcement' AND target_id = pg_temp.id('a1')
              AND event_key = 'course_announcement:' || pg_temp.id('a1')), 2,
  'the notice holds identifiers only: the kind and the announcement');
SELECT is(pg_temp.listed('ana'), '1', 'Ana lists her notice');
SELECT is(pg_temp.ask('ana', 'SELECT course_id::text FROM institution.list_course_announcement_notifications(NULL)'),
  pg_temp.id('k1')::text, 'with the course of the announcement');

-- 2. Refused input: ZD422; nothing is written.
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', '', 'Tekst.'), 'ZD422', 'an empty title is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', repeat('a', 121), 'Tekst.'), 'ZD422', 'a title over 120 is refused');
SELECT ok(pg_temp.ok_post(pg_temp.post('vesna', 'k1', 'NULL', repeat('a', 120), 'Tekst.')), 'a title of 120 is accepted');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov' || chr(8203), 'Tekst.'), 'ZD422', 'an invisible character in the title is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', NULL, 'Tekst.'), 'ZD422', 'a null title is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov', ''), 'ZD422', 'an empty text is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov', '   '), 'ZD422', 'a text of white space is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov', repeat('b', 4001)), 'ZD422', 'a text over 4000 is refused');
SELECT ok(pg_temp.ok_post(pg_temp.post('vesna', 'k1', 'NULL', 'Dugo', repeat('b', 3999) || E'\n')),
  'a text of 4000 with a line break is accepted');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov', 'Tekst' || chr(7)), 'ZD422', 'a control character in the text is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Naslov', NULL), 'ZD422', 'a null text is refused');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Ispravak', 'Tekst.', quote_literal(pg_temp.id('nobody'))), 'ZD422',
  'a correction of an unknown announcement is refused');
SELECT is(pg_temp.post('vesna', 'k1', '{g1}', 'Ispravak', 'Tekst.', '{a1}'), 'ZD422',
  'a correction to another audience (a group instead of the course) is refused');
SELECT is((SELECT count(*)::int FROM institution.course_announcement WHERE course_id = pg_temp.id('k1')), 3,
  'no refused post was written');

-- 3. A correction is a new announcement that names the one it corrects; the first stays.
INSERT INTO ref SELECT 'a2', pg_temp.post('vesna', 'k1', 'NULL', 'Ispravak: dvorana 3', 'Izmišljeno: dvorana 3, ne 2.', '{a1}');
SELECT ok(pg_temp.ok_post(pg_temp.id('a2')::text), 'the teacher posts a correction');
SELECT is(pg_temp.ask('ana', format('SELECT corrects_id::text FROM institution.student_course_announcements({k1}, NULL) WHERE id = %L',
  pg_temp.id('a2'))), pg_temp.id('a1')::text, 'the student reads which announcement it corrects');
SELECT is(pg_temp.ask('ana', format('SELECT title FROM institution.student_course_announcements({k1}, NULL) WHERE id = %L',
  pg_temp.id('a1'))), 'Predavanje se seli', 'and the corrected one is still there, unchanged');

-- 4. Append-only: not even the owner changes or removes an announcement.
SELECT throws_ok($$ UPDATE institution.course_announcement SET title = 'Promijenjeno' WHERE id = pg_temp.id('a1') $$,
  NULL, NULL, 'an announcement is never changed');
SELECT throws_ok($$ DELETE FROM institution.course_announcement WHERE id = pg_temp.id('a1') $$,
  NULL, NULL, 'an announcement is never removed');

-- 5. Groups: a group announcement reaches only the group's students; the group's teacher posts to it.
SELECT is(pg_temp.post('marko', 'k1', 'NULL', 'Svima', 'Tekst.'), 'ZD403',
  'a teacher of only a seminar group does not post to the whole course');
INSERT INTO ref SELECT 'ag', pg_temp.post('marko', 'k1', '{g1}', 'Seminar grupe', 'Izmišljeno: seminar grupe u petak.');
SELECT ok(pg_temp.ok_post(pg_temp.id('ag')::text), 'the teacher of the group posts to the group');
SELECT ok(pg_temp.ok_post(pg_temp.post('vesna', 'k1', '{g1}', 'Grupi od nositelja', 'Tekst.')),
  'the teacher of the course posts to a group of it');
SELECT ok(pg_temp.titles('ana', 'student') ~ 'Seminar grupe', 'Ana, a student of the group, reads the group announcement');
SELECT ok(NOT (pg_temp.titles('dora', 'student') ~ 'Seminar grupe'), 'Dora, outside the group, does not');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE kind = 'course_announcement' AND target_id = pg_temp.id('ag')), 1, 'only the group student is told');
SELECT is(pg_temp.post('vesna', 'k1', '{g2}', 'Tuđa grupa', 'Tekst.'), 'ZD404', 'a group of another course is not found');
SELECT is(pg_temp.post('vesna', 'k2', 'NULL', 'Tuđi kolegij', 'Tekst.'), 'ZD404',
  'a teacher of another course of the same institution reads no such course');
SELECT is(pg_temp.post('boris', 'k1', 'NULL', 'Bez odnosa', 'Tekst.'), 'ZD404', 'a student in no course reads no such course');
SELECT is(pg_temp.post('vesna', 'k1', quote_literal(pg_temp.id('nobody')), 'Nema grupe', 'Tekst.'), 'ZD404',
  'an unknown group is not found');
SELECT is(pg_temp.post('ana', 'k1', '{g1}', 'Student', 'Tekst.'), 'ZD403', 'a student posts to no group');
SELECT is(pg_temp.post('iva', 'k1', '{g1}', 'Administrator', 'Tekst.'), 'ZD404',
  'an administrator has no relation to the course: posting to a group is not found');
SELECT is(pg_temp.post('iva', 'k1', 'NULL', 'Administrator', 'Tekst.'), 'ZD404',
  'nor to the whole course: another''s is the same as none');
SELECT is(pg_temp.post('marko', 'k2', '{g1}', 'Kroz drugi kolegij', 'Tekst.'), 'ZD404',
  'a group of K1 through K2 is not found');
SELECT is(pg_temp.post('ana', 'k1', 'NULL', 'Student', 'Tekst.'), 'ZD403',
  'a student of the course has a relation but posts nothing');
SELECT is(pg_temp.post('petra', 'k1', '{g1}', 'Druga ustanova', 'Tekst.'), 'ZD404',
  'a teacher of another institution reads no such course');

-- 6. The teaching team reads every announcement, the group's included; the sides are separate.
SELECT ok(pg_temp.titles('vesna', 'teacher') ~ 'Seminar grupe' AND pg_temp.titles('vesna', 'teacher') ~ 'Predavanje se seli',
  'the teacher of the course reads every announcement');
SELECT ok(pg_temp.titles('marko', 'teacher') ~ 'Predavanje se seli', 'the teacher of the group, in the team, reads them too');
SELECT is(pg_temp.titles('vesna', 'student'), 'ZD404', 'the teacher reads nothing on the student side');
SELECT is(pg_temp.titles('ana', 'teacher'), 'ZD404', 'a student reads nothing on the teacher side');

-- 7. Nobody without a relation reads a word: the administrator, another course, another institution.
SELECT is(pg_temp.titles('iva', 'teacher'), 'ZD404', 'the administrator reads no announcement as a teacher');
SELECT is(pg_temp.titles('iva', 'student'), 'ZD404', 'nor as a student');
SELECT is(pg_temp.titles('boris', 'student'), 'ZD404', 'a student in no course reads none');
SELECT is(pg_temp.titles('tomo', 'student'), 'ZD404', 'a student of another institution reads none');
SELECT is(pg_temp.titles('petra', 'teacher'), 'ZD404', 'a teacher of another institution reads none');
SELECT is(pg_temp.titles('tomo', 'student', 'k3'), '', 'K3 has its own, empty list');
SELECT is(pg_temp.code(pg_temp.ask('iva', 'SELECT count(*)::text FROM institution.course_announcement')), '42501',
  'the web process cannot read the table directly');
SELECT is(pg_temp.code(pg_temp.ask('vesna', $$ INSERT INTO institution.course_announcement
    (institution_id, course_id, title, body, author_id) VALUES ({fak_a}, {k1}, 'Mimo', 'Mimo.', {vesna}) $$)), '42501',
  'nor write it');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT institution.is_announcement_text(''x'')::text')), '42501',
  'the helper is not the web process''s');

-- 8. A student who leaves the group, then the course, reads and lists them no longer.
UPDATE institution.seminar_group_member SET valid_to = now() WHERE user_id = pg_temp.id('ana');
SELECT ok(NOT (pg_temp.titles('ana', 'student') ~ 'Seminar grupe'), 'Ana, out of the group, no longer reads its announcement');
SELECT ok(pg_temp.titles('ana', 'student') ~ 'Predavanje se seli', 'but still the course''s');
SELECT ok(pg_temp.listed('ana')::int < pg_temp.told('ana'), 'the notice of the group announcement leaves her list');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.titles('dora', 'student'), 'ZD404', 'Dora, out of the course, reads no announcement of it');
SELECT is(pg_temp.listed('dora'), '0', 'and lists none of her notices');
INSERT INTO ref SELECT 'a3', pg_temp.post('vesna', 'k1', 'NULL', 'Nakon odlaska', 'Tekst.');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE target_id = pg_temp.id('a3')), 1,
  'a later announcement tells only the students still in the course');

-- 9. Pages: 50 and a cursor; a cursor the reader may not read is not found.
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM institution.student_course_announcements({k1}, %L)',
  pg_temp.id('a2'))), '3', 'a cursor continues with the three posted before the one it names');
SELECT is(pg_temp.code(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.student_course_announcements({k1}, {ag})')),
  'ZD404', 'a cursor of a group the student left is not found');
SELECT is(pg_temp.code(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.teacher_course_announcements({k1}, {z1})')),
  'ZD404', 'a cursor that is no announcement of the course is not found');
SELECT is(pg_temp.code(pg_temp.ask('dora', format('SELECT count(*)::text FROM institution.list_course_announcement_notifications(%L)',
  (SELECT id FROM institution.notification WHERE recipient_id = pg_temp.id('ana') AND kind = 'course_announcement' LIMIT 1)))),
  'ZD403', 'a cursor that is another''s notice is refused');

-- 10. The bound: 50 announcements a course in 24 hours; the 51st is refused.
CREATE TEMP TABLE before_bound AS
  SELECT count(*)::int AS n FROM institution.course_announcement WHERE course_id = pg_temp.id('k1');
SELECT is((SELECT count(*)::int FROM generate_series(1, 60) n
            WHERE pg_temp.ok_post(pg_temp.post('vesna', 'k1', 'NULL', 'Obavijest ' || n, 'Tekst.'))),
          50 - (SELECT n FROM before_bound), 'the course fills up to 50 announcements in 24 hours');
SELECT is(pg_temp.post('vesna', 'k1', 'NULL', 'Previše', 'Tekst.'), 'ZD422', 'the 51st is refused');
SELECT ok(pg_temp.ok_post(pg_temp.post('petra', 'k3', 'NULL', 'Drugi kolegij', 'Tekst.')), 'another course has its own bound');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.teacher_course_announcements({k1}, NULL)'), '50',
  'the 50 of the bound come at once, without a 51st');

SELECT * FROM finish();
ROLLBACK;
