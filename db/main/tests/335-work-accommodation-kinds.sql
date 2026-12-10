-- NF-PRAVEDNOST pravednost-prilagodbe-evidencije (owner 8. 12. 2026., Ductus#2064):
-- the kinds of an accommodation mark (20261221960000). Acceptance: (1) only the
-- closed list, each kind once, no free text; (2) only the student writes them,
-- for themselves, until the submission request; (3) only the readers of the
-- mark read them: the student and the holder of the work (course teacher or
-- mentor), never an assistant, another student or another institution; (4)
-- the kinds go with the mark and a call that only marks keeps them.
-- Personas of institution.inc and mentorship.inc; everything is invented.
--
--   Vesna teaches K1 (Z1), whose students are Ana and Dora; Marko teaches K2
--   and mentors Ana (zm1); Petra and Tomo are of fak-b (K3, Z3).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();

-- (1) The column is a list of codes, checked by the table itself.
SELECT is(
  (SELECT format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
     FROM pg_attribute a WHERE a.attrelid = 'institution.work_accommodation'::regclass AND a.attname = 'kinds'),
  'text[] not null', '1: kinds is a not-null list of codes');
SELECT is(institution.accommodation_kinds_in_order(ARRAY['non_native_language', 'dictation', 'dictation', 'x', NULL]),
  ARRAY['dictation', 'non_native_language'], '1: the ordered list drops repeats, unknown codes and nulls');
SELECT ok(institution.accommodation_kinds_valid(ARRAY['dictation', 'screen_reader', 'dyslexia', 'non_native_language']),
  '1: all four kinds in the order of the list are valid');
SELECT ok(institution.accommodation_kinds_valid('{}'::text[]), '1: no kind is valid');
SELECT ok(NOT institution.accommodation_kinds_valid(ARRAY['dyslexia', 'dictation']), '1: another order is not stored');
SELECT ok(NOT institution.accommodation_kinds_valid(ARRAY['other']), '1: an unknown kind is not valid');
SELECT ok(NOT institution.accommodation_kinds_valid(ARRAY['dictation', 'dictation']), '1: a repeated kind is not valid');
SELECT ok(NOT institution.accommodation_kinds_valid(ARRAY[NULL]::text[]), '1: a null kind is not valid');
SELECT ok(NOT coalesce(has_function_privilege('ductus_app', 'institution.accommodation_kinds_valid(text[])', 'EXECUTE'), false),
  '1: the application does not call the check itself');

-- (2) Ana sets kinds in any order; they are stored once, in the order of the list.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dyslexia', 'dictation'])::text $$),
  '{dictation,dyslexia}', '2: Ana marks her work with two kinds');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.work_accommodation({z1}, {ana})::text $$), 'true',
  '2: setting a kind marks the work');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.work_accommodation_kinds({z1}, {ana})::text $$), '{dictation,dyslexia}',
  '2: Ana reads her own kinds');

-- (2) Refused input, nothing changes.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['other'])::text $$),
  'ZD422: invalid input', '2: an unknown kind is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dictation', 'dictation'])::text $$),
  'ZD422: invalid input', '2: a repeated kind is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY[NULL]::text[])::text $$),
  'ZD422: invalid input', '2: a null kind is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, false, ARRAY['dictation'])::text $$),
  'ZD422: invalid input', '2: unmarking with a kind is a contradiction');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, NULL, '{}'::text[])::text $$),
  'ZD422: invalid input', '2: no yes or no is refused, as for the mark');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.work_accommodation_kinds({z1}, {ana})::text $$), '{dictation,dyslexia}',
  '2: after the refusals the kinds are as they were');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
  $$ UPDATE institution.work_accommodation SET kinds = ARRAY['diagnosis'] WHERE student_id = {ana} $$),
  '23514: new row for relation "work_accommodation" violates check constraint "work_accommodation_kinds_check"',
  '1: the table itself refuses a code outside the list');

-- (2) Nobody writes for another: a teacher, the mentor and another institution are refused
-- before the kinds are looked at, so a bad list does not tell them apart.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dictation'])::text $$),
  'ZD403: forbidden', '2: the holder of the course writes no kind');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['other'])::text $$),
  'ZD403: forbidden', '2: the holder is refused before the input is checked');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.set_work_accommodation_kinds({zm1}, true, ARRAY['dictation'])::text $$),
  'ZD403: forbidden', '2: the mentor writes no kind');
SELECT is(pg_temp.ask('tomo', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dictation'])::text $$),
  'ZD403: forbidden', '2: a student of another institution writes no kind');
SELECT is(pg_temp.ask('anon', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dictation'])::text $$),
  'ZD401: not authenticated', '2: no session writes nothing');

-- (3) Readers: the holder of the course reads the kinds; nobody else does.
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.work_accommodation_kinds({z1}, {ana})::text $$), '{dictation,dyslexia}',
  '3: the holder of the course reads the kinds');
SELECT is(pg_temp.ask('dora', $$ SELECT coalesce(institution.work_accommodation_kinds({z1}, {ana})::text, 'null') $$), 'null',
  '3: another student reads no kind');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM institution.work_accommodation WHERE student_id = {ana} $$), '0',
  '3: another student selects no row of Ana''s');
SELECT is(pg_temp.ask('petra', $$ SELECT coalesce(institution.work_accommodation_kinds({z1}, {ana})::text, 'null') $$), 'null',
  '3: a teacher of another institution reads no kind');
SELECT is(pg_temp.ask('iva', $$ SELECT coalesce(institution.work_accommodation_kinds({z1}, {ana})::text, 'null') $$), 'null',
  '3: the administrator reads no kind');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(institution.work_accommodation_kinds({z1}, {dora})::text, 'null') $$), '{}',
  '3: an unmarked work reads as no kind to its holder');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A')::text IS NOT NULL $$), 'true', '3: a group is opened');
INSERT INTO ref VALUES ('ga', (SELECT id::text FROM institution.seminar_group WHERE course_id = pg_temp.id('k1') ORDER BY created_at DESC LIMIT 1));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_teacher({ga}, {marko}) $$), 'ok', '3: Marko is the assistant of the group');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.assign_group_student({ga}, {ana}) $$), 'ok', '3: Ana is in the group');
SELECT is(pg_temp.ask('marko', $$ SELECT coalesce(institution.work_accommodation_kinds({z1}, {ana})::text, 'null') $$), 'null',
  '3: the assistant of the group reads no kind');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM institution.work_accommodation WHERE assignment_id = {z1} $$), '0',
  '3: the assistant selects no row');

-- (3) The mentor of a mentorship work reads its kinds.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({zm1}, true, ARRAY['screen_reader'])::text $$),
  '{screen_reader}', '3: Ana marks her mentored work with a screen reader');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.work_accommodation_kinds({zm1}, {ana})::text $$), '{screen_reader}',
  '3: the mentor reads the kinds');
SELECT is(pg_temp.ask('vesna', $$ SELECT coalesce(institution.work_accommodation_kinds({zm1}, {ana})::text, 'null') $$), 'null',
  '3: a teacher who is not the mentor reads nothing of that work');

-- (4) A call that only marks keeps the kinds; null keeps them; an empty list clears them.
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation({z1}, true)::text $$), 'true',
  '4: the old call marks again');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.work_accommodation_kinds({z1}, {ana})::text $$), '{dictation,dyslexia}',
  '4: the old call keeps the kinds');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, NULL)::text $$),
  '{dictation,dyslexia}', '4: no list keeps the kinds');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, '{}'::text[])::text $$),
  '{}', '4: an empty list keeps the mark without a kind');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.work_accommodation({z1}, {ana})::text $$), 'true',
  '4: the mark stays');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['non_native_language'])::text $$),
  '{non_native_language}', '4: a kind again');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, false, '{}'::text[])::text $$),
  '{}', '4: unmarking answers no kind');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, NULL)::text $$),
  '{}', '4: marking again does not bring the old kinds back');
SELECT is((SELECT count(*)::text FROM institution.work_accommodation WHERE student_id = pg_temp.id('ana') AND kinds = '{}'),
  '1', '4: one row of Ana''s on Z1 is left, without a kind');

-- (2) After a submission request the kinds are fixed: Dora requests one on Z1.
SELECT is(pg_temp.ask('dora', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dictation'])::text $$),
  '{dictation}', '2: Dora marks her work before her request');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 'project-dora-z1', pg_temp.id('dora'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), repeat('a', 64)),
       ('doc-dora-z1', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), repeat('b', 64));
INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-dora-z1', 'doc-dora-z1', pg_temp.id('dora'), 1,
        repeat('b', 64), now());
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.ask('dora', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['dyslexia'])::text $$),
  'ZD409: conflict', '2: after the request the kinds are fixed');
SELECT is(pg_temp.ask('dora', $$ SELECT institution.set_work_accommodation_kinds({z1}, true, ARRAY['other'])::text $$),
  'ZD409: conflict', '2: after the request even a bad list is the same conflict');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.work_accommodation_kinds({z1}, {dora})::text $$), '{dictation}',
  '2: the holder still reads the kind set before the request');

SELECT * FROM finish();
ROLLBACK;
