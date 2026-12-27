-- ED-POB-54-SRV: the student's own note with a named version of her work. The
-- holder of the document writes, changes and deletes it; every present author
-- reads it; the teacher, the mentor, another student and a member who left get
-- the answer of an unknown work. Only a version with a name the versions list
-- shows has a note, and no note changes the work, its evidence or submission.
-- Who left the team or the course still deletes the note she wrote, and no other.
-- Every person, document, text and hash is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.note(p_actor text, p_revision bigint, p_note text, p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.set_version_note(%L, %L, %L)::text', p_document, p_revision, p_note))
$$;
CREATE FUNCTION pg_temp.notes(p_actor text, p_before bigint DEFAULT NULL, p_limit integer DEFAULT 201,
                              p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg('r' || revision || '=' || note, ','), 'none')
          FROM collaboration.list_version_notes(%L, %L, %L) $q$, p_document, p_before, p_limit))
$$;
CREATE FUNCTION pg_temp.point(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$ SELECT outcome || coalesce('@' || revision, '')
                                         FROM app.record_revision_point('doc-a', %L) $q$, p_name))
$$;
-- The notes in the export of one's own data (one open export at a time).
CREATE FUNCTION pg_temp.exported(p_actor text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_token text := 'izmisljeni-token-532-' || gen_random_uuid();
  v_contents jsonb;
BEGIN
  PERFORM pg_temp.ask(p_actor, format('SELECT export_id::text FROM app.request_my_data_export(sha256(%L::bytea))', v_token));
  v_contents := pg_temp.ask_as('ductus_app', 'anon',
    format('SELECT contents::text FROM app.consume_my_data_export(sha256(%L::bytea))', v_token))::jsonb;
  RETURN (SELECT coalesce(string_agg(concat_ws(':', n ->> 'documentId', n ->> 'assignmentId' = pg_temp.id('z1')::text,
                                               'r' || (n ->> 'revision') || '=' || (n ->> 'note')), ',' ORDER BY i), 'none')
            FROM jsonb_array_elements(v_contents -> 'versionNotes') WITH ORDINALITY AS e (n, i));
END
$$;
CREATE FUNCTION pg_temp.kept() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(document_id || ':r' || revision || '=' || note, ',' ORDER BY document_id COLLATE "C", revision), '')
    FROM collaboration.version_note
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters).
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.call('ana', 'pkg-a', 'request-' || p_revision,
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_revision > 1 THEN repeat(
                         (ARRAY['b', 'c', '7', '8', '9'])[(p_revision - 1)::int], 64) END),
    p_revision - 1, repeat(p_from, 64), repeat(p_to, 64), repeat(p_segment_hash, 64))
$$;
-- What a note must never change.
CREATE FUNCTION pg_temp.work_rows() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/',
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.document r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.document_revision r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.segment r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.receipt r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.revision_point r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.submission_request r),
    (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.submission r))
$$;

-- Shape and rights.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'the notes have forced RLS and belong to the identity role')
  FROM pg_class c WHERE c.oid = 'collaboration.version_note'::regclass;
SELECT is((SELECT string_agg(format('%s %s %s', policyname, cmd, roles::text), ';')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'version_note'),
  'version_note_owner ALL {ductus_identity}', 'the one policy is the owner''s');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                            'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, 'collaboration.version_note', p) $$,
  'no runtime role reads or writes the notes directly');
SELECT bag_eq(
  $$ SELECT r || ' ' || p.proname FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                                    'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace AND p.proname ~ 'version_notes?$'
        AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  $$ VALUES ('ductus_app list_version_notes'), ('ductus_app set_version_note'),
            ('ductus_retention delete_version_notes') $$,
  'the web role lists and sets, the retention role deletes, nobody else executes any');
SELECT ok(p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""'],
  p.proname || ' is SECURITY DEFINER of the identity role with an empty path')
  FROM pg_proc p WHERE p.proname IN ('list_version_notes', 'set_version_note', 'delete_version_notes');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the migration leaves no schema right behind');

-- Only a named version of the work takes a note.
SELECT is(pg_temp.commit(1, 'a', 'd', 'b'), 'reserved', 'fixture: revision 1');
SELECT is(pg_temp.note('ana', 1, 'Bez naziva'), 'ZD403: forbidden', 'a version without a name takes no note');
SELECT is(pg_temp.point('Prva verzija'), 'saved@1', 'fixture: revision 1 is named');
SELECT is(pg_temp.commit(2, 'd', 'e', 'c'), 'reserved', 'fixture: revision 2');
SELECT is(pg_temp.point('Druga verzija'), 'saved@2', 'fixture: revision 2 is named');
CREATE TEMP TABLE before AS SELECT pg_temp.work_rows() AS rows;
SELECT is(pg_temp.notes('ana'), 'none', 'no note yet');
SELECT is(pg_temp.note('ana', 1, 'Prije mentorovih primjedbi'), 'true', 'Ana writes a note');
SELECT is(pg_temp.notes('ana'), 'r1=Prije mentorovih primjedbi', 'and reads it');
SELECT is(pg_temp.note('ana', 1, E'Prvi redak\ndrugi redak'), 'true', 'she changes it, line break kept');
SELECT is(pg_temp.note('ana', 2, 'Kraća analiza'), 'true', 'each named version has its own');
SELECT is(pg_temp.notes('ana'), E'r2=Kraća analiza,r1=Prvi redak\ndrugi redak', 'the newest first');
SELECT is(pg_temp.notes('ana', 2), E'r1=Prvi redak\ndrugi redak', 'those before a revision');
SELECT is(pg_temp.notes('ana', NULL, 1), 'r2=Kraća analiza', 'no more than asked for');
SELECT is(pg_temp.note('ana', 1, NULL), 'false', 'she deletes one');
SELECT is(pg_temp.note('ana', 1, NULL), 'false', 'deleting it again changes nothing');
SELECT is(pg_temp.kept(), 'doc-a:r2=Kraća analiza', 'the other stays');
SELECT is(pg_temp.note('ana', 99, NULL), 'false', 'deleting asks for no named version of her own work');
SELECT is(pg_temp.note('ana', r, 'x'), 'ZD403: forbidden', format('no named revision %s', coalesce(r::text, 'NULL')))
FROM unnest(ARRAY[0, -1, 3, NULL]::bigint[]) r;

-- Anyone else: the answer of an unknown work, whatever else is asked.
SELECT unnest(ARRAY[
       is(pg_temp.notes(a), 'ZD403: forbidden', a || ' reads no note'),
       is(pg_temp.note(a, 2, 'Tuđe'), 'ZD403: forbidden', a || ' writes no note'),
       is(pg_temp.note(a, 2, NULL), 'ZD403: forbidden', a || ' deletes no note')])
FROM unnest(ARRAY['vesna', 'marko', 'dora', 'iva', 'boris', 'nina', 'petra', 'tomo', 'lea']) a;
SELECT unnest(ARRAY[
       is(pg_temp.notes('ana', NULL, 201, d), 'ZD403: forbidden', format('no work %L to read', d)),
       is(pg_temp.note('ana', 2, '', d), 'ZD403: forbidden', format('no work %L to write; checked before the text', d))])
FROM unnest(ARRAY['doc-b', 'doc-nema', '', NULL]) d;
SELECT ok(pg_temp.notes(a) LIKE 'ZD401:%' AND pg_temp.note(a, 2, 'x') LIKE 'ZD401:%', a || ' has no active session')
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) a;

-- The text.
SELECT is(pg_temp.note('ana', 2, n), 'ZD422: invalid input', 'refused: ' || label)
FROM (VALUES ('', 'an empty note'), (' x', 'a blank at the start'), (E'x\n', 'a line break at the end'),
             (E'x\u00A0', 'a no-break space at the end'), (E'x\ty', 'a tab'), (E'x\ry', 'a carriage return'),
             (E'x\u007Fy', 'DEL'), (E'x\u202Ey', 'a bidi control'), (E'x\u2066y', 'a bidi isolate'),
             (E'c\u030C', 'a text not in NFC'), (repeat('č', 501), '501 characters')) AS t (n, label);
SELECT is(pg_temp.note('ana', 1, repeat('č', 500)), 'true', '500 characters are accepted');
SELECT is(pg_temp.note('ana', 1, NULL), 'false', 'fixture: and deleted');
SELECT is(pg_temp.notes('ana', b, l), 'ZD422: invalid input', format('no page before %s of %s', b, l))
FROM (VALUES (0::bigint, 10), (NULL, 0), (NULL, 202), (NULL, NULL)) AS t (b, l);
SELECT throws_ok($$ INSERT INTO collaboration.version_note (institution_id, document_id, revision, assignment_id, owner_id, note)
                    VALUES (pg_temp.id('fak_a'), 'doc-x', 1, pg_temp.id('z1'), pg_temp.id('ana'), E'x\u202E') $$,
  '23514', NULL, 'the table holds the same rule');
SELECT is(pg_temp.work_rows(), (SELECT rows FROM before), 'no note changed the work, its names, evidence or submission');

-- Past the deadline nothing changes: the note is no part of the work. Fixture
-- only: a published version of the task is append-only, hence the replica role.
SAVEPOINT past_deadline;
SET LOCAL session_replication_role = replica;
UPDATE institution.assignment_version SET opens_at = now() - interval '9 days', due_at = now() - interval '2 days'
 WHERE assignment_id = pg_temp.id('z1');
SET LOCAL session_replication_role = origin;
SELECT is((SELECT count(*)::int FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND due_at < now()), 2,
  'fixture: the deadline of the task has passed');
SELECT is(pg_temp.notes('ana'), 'r2=Kraća analiza', 'past the deadline she reads her note');
SELECT is(pg_temp.note('ana', 2, 'Nakon roka'), 'true', 'changes it');
SELECT is(pg_temp.note('ana', 2, NULL), 'false', 'and deletes it');
SELECT is(pg_temp.notes('vesna'), 'ZD403: forbidden', 'the deadline opens the notes to no teacher');
SELECT is(pg_temp.note('dora', 2, 'x'), 'ZD403: forbidden', 'nor to another student');
ROLLBACK TO SAVEPOINT past_deadline;

-- After submission the note stays hers to change. Revision 3 is written, named
-- and noted after the request (as 312): past the submitted revision the versions
-- list shows no name, so it has no note either.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested', 'fixture: submission asked');
SELECT is(pg_temp.commit(3, 'e', 'f', '7'), 'reserved', 'fixture: revision 3, after the request');
SELECT is(pg_temp.point('Treća verzija'), 'saved@3', 'fixture: revision 3 is named');
SELECT is(pg_temp.note('ana', 3, 'Nakon zahtjeva'), 'true', 'and noted while it is in the list');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('e'))), 'recorded',
  'fixture: the submission of revision 2 is recorded');
SELECT is(pg_temp.ask('ana', $$ SELECT app.work_submitted({z1})::text $$), 'true', 'the work is submitted');
UPDATE before SET rows = pg_temp.work_rows();
SELECT is(pg_temp.note('ana', 2, 'Predana verzija'), 'true', 'the note of a submitted work is still hers to change');
SELECT is(pg_temp.notes('ana', NULL, 1), 'r2=Predana verzija', 'a note past the submitted version is neither shown nor counted');
SELECT is(pg_temp.note('ana', 3, 'x'), 'ZD403: forbidden', 'nor written');
SELECT is(pg_temp.notes('vesna'), 'ZD403: forbidden', 'submission opens the notes to no teacher');
SELECT is(pg_temp.exported('ana'), 'doc-a:t:r2=Predana verzija,doc-a:t:r3=Nakon zahtjeva',
  'the export of her own data holds her notes, also the one the list hides');
SELECT is(pg_temp.exported('vesna'), 'none', 'the teacher''s export holds none');
SELECT is(pg_temp.note('vesna', 3, NULL), 'ZD403: forbidden', 'the hidden note is not the teacher''s to delete');
SELECT is(pg_temp.note('ana', 3, NULL), 'false', 'but she deletes it');
SELECT is(pg_temp.kept(), 'doc-a:r2=Predana verzija', 'and it is gone');
SELECT is(pg_temp.work_rows(), (SELECT rows FROM before), 'the submission and the evidence are as they were');

-- The mentor of a thesis is no author of it.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('mentorship', '00000000-0000-4000-8000-000000532c01'), ('thesis', '00000000-0000-4000-8000-000000532c02');
INSERT INTO institution.faculty_work_rule (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 'prohibited', '{}', 'basic', false);
INSERT INTO institution.faculty_rule_version (
  institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin)
VALUES (pg_temp.id('fak_a'), 'master_thesis', 1, 'prohibited', '{}', 'basic', false, 'operator');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('mentorship'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'master_thesis');
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('thesis'), pg_temp.id('mentorship'), pg_temp.id('fak_a'), 1, pg_temp.id('marko'));
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('thesis'), 1, 'Izmišljeni diplomski rad', 'Izmišljena uputa.', 'master_thesis',
        now(), now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('marko'));
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-m', pg_temp.id('fak_a'), pg_temp.id('thesis'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash, current_revision)
VALUES ('doc-m', pg_temp.id('fak_a'), 'project-m', pg_temp.id('ana'), pg_temp.h('n'), 1);
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-m', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), pg_temp.h('m')),
       ('doc-m', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('n'));
INSERT INTO evidence.revision_point (document_id, institution_id, revision, name, principal_id)
VALUES ('doc-m', pg_temp.id('fak_a'), 1, 'Nacrt diplomskog', pg_temp.id('ana'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.note('ana', 1, 'Pitati za opseg', 'doc-m'), 'true', 'the student keeps a note on her thesis');
SELECT is(pg_temp.notes('marko', NULL, 201, 'doc-m'), 'ZD403: forbidden', 'the mentor does not read it');
SELECT is(pg_temp.note('marko', 1, NULL, 'doc-m'), 'ZD403: forbidden', 'nor deletes it');

-- A team's shared document: every current member reads, the holder writes, as
-- with the name. Fixture only: the submission is taken back out (append-only
-- rows, hence the replica role); a submitted work does not become the team's.
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.submission_request_message WHERE request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a');
DELETE FROM evidence.submission WHERE submission_request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a');
DELETE FROM evidence.submission_request WHERE document_id = 'doc-a';
SET LOCAL session_replication_role = origin;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT ok(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$) = '1', 'fixture: Ana creates a team');
SELECT ok(pg_temp.ask('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$,
  (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))) = '1',
  'fixture: Dora joins it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'fixture: Ana''s work becomes the team''s document');
SELECT is(pg_temp.notes('dora'), 'r2=Predana verzija', 'a member of the team reads the note of the shared document');
SELECT is(pg_temp.exported('dora'), 'none', 'the note is Ana''s data, not in the member''s own export');
SELECT is(pg_temp.note('dora', 2, 'x'), 'ZD403: forbidden', 'but, as with the name, does not write it');
SELECT is(pg_temp.note('dora', 2, NULL), 'ZD403: forbidden', 'nor delete it');
SELECT is(pg_temp.notes('boris'), 'ZD403: forbidden', 'a student outside the team reads nothing');
SELECT is(pg_temp.notes('vesna'), 'ZD403: forbidden', 'nor does the teacher');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND member_to IS NULL;
SELECT is(pg_temp.notes('dora'), 'ZD403: forbidden', 'leaving the course ends the reading');

-- Who left deletes the note she wrote and nothing else; every refusal is the
-- answer of an unknown work. Dora has left the course; Ana, the holder, leaves
-- the team. Fixture only: the rows are written directly.
INSERT INTO collaboration.version_note (institution_id, document_id, revision, assignment_id, owner_id, note)
VALUES (pg_temp.id('fak_a'), 'doc-a', 1, pg_temp.id('z1'), pg_temp.id('dora'), 'Dorina'),
       (pg_temp.id('fak_a'), 'doc-a', 3, pg_temp.id('z1'), pg_temp.id('ana'), 'Anina'),
       (pg_temp.id('fak_a'), 'doc-a', 4, pg_temp.id('z1'), pg_temp.id('dora'), 'Dorina druga'),
       (pg_temp.id('fak_a'), 'no-work', 1, pg_temp.id('z1'), pg_temp.id('dora'), 'Obrisani rad');
SELECT is(pg_temp.note('dora', 2, NULL), 'ZD403: forbidden', 'who left the course does not delete someone else''s note');
SELECT is(pg_temp.note('dora', 5, NULL), 'ZD403: forbidden', 'and gets the same answer where there is no note');
SELECT is(pg_temp.note('dora', 1, NULL, 'unknown'), 'ZD403: forbidden', 'and for an unknown work');
SELECT is(pg_temp.note('dora', 1, NULL, 'no-work'), 'ZD403: forbidden', 'the note of a deleted work is left to the sweep');
SELECT is(pg_temp.note('dora', 1, 'Izmjena'), 'ZD403: forbidden', 'she does not change her own note');
SELECT is(pg_temp.note('vesna', 1, NULL), 'ZD403: forbidden', 'the teacher does not delete it');
SELECT is(pg_temp.note('boris', 1, NULL), 'ZD403: forbidden', 'nor does another student');
-- Another institution: Tomo, also with a note of his own under the same document id.
INSERT INTO collaboration.version_note (institution_id, document_id, revision, assignment_id, owner_id, note)
VALUES (pg_temp.id('fak_b'), 'doc-a', 1, pg_temp.id('z3'), pg_temp.id('tomo'), 'Tomina');
SELECT is(pg_temp.note('tomo', r, NULL, d), 'ZD403: forbidden', format('another institution: %s r%s', d, r))
FROM (VALUES ('doc-a', 1), ('doc-a', 5), ('unknown', 1)) AS t (d, r);
SELECT is((SELECT string_agg(note, ',' ORDER BY note) FROM collaboration.version_note WHERE document_id = 'doc-a' AND revision = 1),
  'Dorina,Tomina', 'and both notes stay');
DELETE FROM collaboration.version_note WHERE institution_id = pg_temp.id('fak_b');
SELECT is(pg_temp.kept(), 'doc-a:r1=Dorina,doc-a:r2=Predana verzija,doc-a:r3=Anina,doc-a:r4=Dorina druga,doc-m:r1=Pitati za opseg,no-work:r1=Obrisani rad',
  'the refusals change nothing');
-- The checks of the sweep come first: the work, its students and the task.
CREATE FUNCTION pg_temp.held(p_type text, p_subject text, p_actor text, p_revision bigint) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_answer text;
BEGIN
  INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
  VALUES (pg_temp.id('fak_a'), p_type, p_subject, 'Predmet 9/2026', pg_temp.id('iva'));
  v_answer := pg_temp.note(p_actor, p_revision, NULL);
  UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
   WHERE released_at IS NULL;
  RETURN v_answer;
END
$$;
SELECT is(pg_temp.held('work', 'doc-a', 'dora', 1), 'ZD403: forbidden', 'the check of the work gives the common refusal');
SELECT is(pg_temp.held('student', pg_temp.id('dora')::text, 'dora', 1), 'ZD403: forbidden', 'and of the note''s author');
SELECT is(pg_temp.held('student', pg_temp.id('ana')::text, 'dora', 1), 'ZD403: forbidden', 'and of the work''s holder');
SELECT is(pg_temp.held('assignment', pg_temp.id('z1')::text, 'dora', 1), 'ZD403: forbidden', 'and of the task');
SELECT is((SELECT count(*) FROM collaboration.version_note WHERE document_id = 'doc-a' AND revision = 1), 1::bigint, 'and the note stays');
SELECT is(pg_temp.note('dora', 1, NULL), 'false', 'who left the course deletes the note she wrote');
SELECT is(pg_temp.note('dora', 1, NULL), 'ZD403: forbidden', 'the repeated request gets the refusal');
SELECT ok(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$) = '1', 'fixture: Ana leaves the team');
SELECT is(pg_temp.notes('ana'), 'ZD403: forbidden', 'the holder who left the team reads no notes');
SELECT is(pg_temp.note('ana', 3, 'Izmjena'), 'ZD403: forbidden', 'nor writes one');
SELECT is(pg_temp.note('ana', 4, NULL), 'ZD403: forbidden', 'nor deletes the note another member wrote');
SELECT is(pg_temp.note('ana', 3, NULL), 'false', 'but deletes the note she wrote');
SELECT is(pg_temp.kept(), 'doc-a:r2=Predana verzija,doc-a:r4=Dorina druga,doc-m:r1=Pitati za opseg,no-work:r1=Obrisani rad', 'and only that one');
DELETE FROM collaboration.version_note WHERE document_id = 'no-work' OR revision = 4;

-- The work's deletion takes the notes; the sweep waits for the legal holds.
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_version_notes('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_version_notes('doc-m', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.kept(), 'doc-a:r2=Predana verzija', 'retention deletes the notes of that work in that institution only');
INSERT INTO collaboration.version_note (institution_id, document_id, revision, assignment_id, owner_id, note)
VALUES (pg_temp.id('fak_a'), 'gone', 1, pg_temp.id('z1'), pg_temp.id('ana'), 'x'),
       (pg_temp.id('fak_a'), 'held', 1, pg_temp.id('z1'), pg_temp.id('dora'), 'x'),
       (pg_temp.id('fak_a'), 'held-task', 1, pg_temp.id('z2'), pg_temp.id('ana'), 'x'),
       (pg_temp.id('fak_a'), 'held-work', 1, pg_temp.id('z1'), pg_temp.id('ana'), 'x');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'assignment', pg_temp.id('z2')::text, 'Predmet 2/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'work', 'held-work', 'Predmet 3/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '1', 'the sweep counts only the unheld orphan');
SELECT is(pg_temp.kept(), 'doc-a:r2=Predana verzija,held:r1=x,held-task:r1=x,held-work:r1=x', 'the current and the held notes remain');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
  '3', 'after release they go too');
SELECT is(pg_temp.kept(), 'doc-a:r2=Predana verzija', 'only the note of a living work remains');

SELECT * FROM finish();
ROLLBACK;
