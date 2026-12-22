-- STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md, 20261226220000): the
-- private Studio notebook of a student on her own work. T1 revisions, T2 the
-- access matrix, T3 independence from the teacher's notebook, T4 the bounds of
-- the state, T5 a changed scope, T7 retention and legal hold, T8 the own-data
-- export; S-1 a team member's own notebook; S-5 writable after submission.
-- Personas of institution.inc and evidence-acceptance.inc: doc-a is Ana's
-- work on Z1 of K1 (Vesna), doc-b is Tomo's in fak-b. Every person, document and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Catalogue: owner, forced RLS, one policy, only the required RPCs.
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole
             FROM pg_class WHERE oid = 'collaboration.student_studio'::regclass),
  'the identity role owns the table and RLS is forced');
SELECT ok((SELECT count(*) = 1 AND bool_and(roles = '{ductus_identity}' AND cmd = 'ALL')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'student_studio'),
  'the only policy is for the owner');
SELECT ok(NOT has_table_privilege(r, 'collaboration.student_studio',
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND has_function_privilege(r, 'collaboration.get_student_studio(text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.save_student_studio(text,bigint,text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.delete_student_studio(text,uuid)', 'EXECUTE') = (r = 'ductus_retention')
      AND NOT has_function_privilege(r, 'collaboration.is_student_studio_state(text)', 'EXECUTE'),
  r || ' has only the required RPCs and no direct table access')
FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger','public']) r;
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = f::regprocedure), 'protected function ' || f)
FROM unnest(ARRAY['collaboration.get_student_studio(text)','collaboration.save_student_studio(text,bigint,text)',
                  'collaboration.delete_student_studio(text,uuid)']) f;
SELECT ok((SELECT NOT prosecdef AND provolatile = 'i' AND proowner = 'ductus_identity'::regrole
                  AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = 'collaboration.is_student_studio_state(text)'::regprocedure),
  'the state check is immutable, owned by the identity role, with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE')
      AND NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'), 'temporary privileges revoked');

CREATE FUNCTION pg_temp.studio(a text, d text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision || '':'' || state FROM collaboration.get_student_studio(%L)', d))
$$;
CREATE FUNCTION pg_temp.save_studio(a text, d text, v bigint, s text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision::text FROM collaboration.save_student_studio(%L,%L,%L)', d, v, s))
$$;
CREATE FUNCTION pg_temp.teacher_studio(a text, d text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision || '':'' || state FROM collaboration.get_teacher_studio(%L)', d))
$$;
CREATE FUNCTION pg_temp.save_teacher_studio(a text, d text, v bigint, s text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision::text FROM collaboration.save_teacher_studio(%L,%L,%L)', d, v, s))
$$;

-- T1: revisions.
SELECT is(pg_temp.studio('ana','doc-a'), '0:{}', 'reading the empty notebook starts at revision zero');
SELECT is(pg_temp.save_studio('ana','doc-a',1,'{}'), 'ZD409: conflict', 'cannot update an absent row');
SELECT is(pg_temp.save_studio('ana','doc-a',0,'{"dnevnik":["Odabrati temu"]}'), '1', 'first save gives revision 1');
SELECT is(pg_temp.save_studio('ana','doc-a',0,'{}'), 'ZD409: conflict', 'a second save at 0 is stale');
SELECT is(pg_temp.save_studio('ana','doc-a',1,'{ "dnevnik": ["Suziti temu"] }'), '2', 'save at 1 gives revision 2');
SELECT is(pg_temp.save_studio('ana','doc-a',1,'{}'), 'ZD409: conflict', 'stale edit refused');
SELECT is(pg_temp.studio('ana','doc-a'), '2:{ "dnevnik": ["Suziti temu"] }', 'the original encoding survives unchanged');
SELECT is(pg_temp.save_studio('tomo','doc-b',0,'{}'), '1', 'a student of another institution saves on his own work');

-- S-5: the notebook stays writable after the work is submitted, and the save
-- changes neither the submission nor the work's evidence.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-s5', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded',
  'fixture: the submission is recorded');
SELECT is(pg_temp.ask('ana', $$ SELECT app.work_submitted({z1})::text $$), 'true', 'the work is submitted');
CREATE TEMP TABLE before_s5 AS
  SELECT (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.submission_request r) AS requests,
         (SELECT md5(string_agg(s::text, '|' ORDER BY s::text)) FROM evidence.segment s) AS segments,
         (SELECT md5(string_agg(d::text, '|' ORDER BY d::text)) FROM evidence.document d) AS documents;
SELECT is(pg_temp.studio('ana','doc-a'), '2:{ "dnevnik": ["Suziti temu"] }',
  'the student still reads her notebook after submission');
SELECT is(pg_temp.save_studio('ana','doc-a',2,'{"poslije predaje":"Pripremiti obranu"}'), '3',
  'and still writes it');
SELECT is(pg_temp.studio('vesna','doc-a'), 'ZD403: forbidden', 'submission opens it to no teacher');
SELECT ok((SELECT requests = (SELECT md5(string_agg(r::text, '|' ORDER BY r::text)) FROM evidence.submission_request r)
              AND segments = (SELECT md5(string_agg(s::text, '|' ORDER BY s::text)) FROM evidence.segment s)
              AND documents = (SELECT md5(string_agg(d::text, '|' ORDER BY d::text)) FROM evidence.document d)
             FROM before_s5),
  'the save after submission leaves the submission, segments and documents as they were');

-- Fixture only: the T1 notebook again (text and revision 2), so the checks
-- below read as they did before this block.
SELECT is(pg_temp.save_studio('ana','doc-a',3,'{ "dnevnik": ["Suziti temu"] }'), '4', 'fixture: back to the T1 text');
UPDATE collaboration.student_studio SET revision = 2 WHERE document_id = 'doc-a';

-- T2: anyone but the work's student gets the answer of an unknown work, and
-- nothing is written.
SELECT is(pg_temp.studio(a,'doc-a'), 'ZD403: forbidden', a || ' cannot read the notebook')
FROM unnest(ARRAY['vesna','marko','dora','iva','boris','nina','petra','tomo','lea']) a;
SELECT is(pg_temp.save_studio(a,'doc-a',0,'{}'), 'ZD403: forbidden', a || ' cannot write the notebook')
FROM unnest(ARRAY['vesna','marko','dora','iva','boris','nina','petra','tomo','lea']) a;
SELECT is(pg_temp.save_studio(a,'doc-a',2,'{}'), 'ZD403: forbidden', a || ' cannot overwrite the notebook')
FROM unnest(ARRAY['vesna','dora','iva','tomo']) a;
SELECT is(pg_temp.studio('ana','doc-b'), 'ZD403: forbidden', 'the owner of one work cannot read another student''s');
SELECT is(pg_temp.studio('ana','doc-missing'), 'ZD403: forbidden', 'an unknown work has the same response');
SELECT is(pg_temp.save_studio('ana','doc-missing',-1,'[]'), 'ZD403: forbidden', 'the relation is checked before the input');
SELECT ok(pg_temp.studio(a,'doc-a') LIKE 'ZD401:%' AND pg_temp.save_studio(a,'doc-a',0,'{}') LIKE 'ZD401:%',
          a || ' has no active session')
FROM unnest(ARRAY['anon','expired','closed','unknown']) a;
SELECT is((SELECT string_agg(document_id || ':' || revision, ',' ORDER BY document_id) FROM collaboration.student_studio),
  'doc-a:2,doc-b:1', 'the refused calls wrote nothing');

-- T2: the mentor. Marko mentors Ana's thesis; her thesis work doc-m is his
-- as a teacher, never her notebook on it.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO ref VALUES ('mentorship', '00000000-0000-4000-8000-000000422c01'),
                       ('thesis', '00000000-0000-4000-8000-000000422c02');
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
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-m', pg_temp.id('fak_a'), 'project-m', pg_temp.id('ana'), pg_temp.h('m'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-m', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('m'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.teacher_studio('marko','doc-m'), '0:{}', 'the mentor is a teacher of the thesis work');
SELECT is(pg_temp.studio('marko','doc-m'), 'ZD403: forbidden', 'the mentor cannot read the student''s notebook');
SELECT is(pg_temp.save_studio('marko','doc-m',0,'{}'), 'ZD403: forbidden', 'the mentor cannot write it');
SELECT is(pg_temp.save_studio('ana','doc-m',0,'{"pojmovnik":{}}'), '1', 'the student keeps a notebook on her thesis');
SELECT is(pg_temp.studio('marko','doc-a'), 'ZD403: forbidden', 'the mentor has nothing on her course work either');

-- T3: the teacher's and the student's notebooks of one work are separate.
SELECT is(pg_temp.save_teacher_studio('vesna','doc-a',0,'{"nastavnik":"Pitati za izvore"}'), '1',
  'the teacher saves her own notebook');
SELECT is(pg_temp.teacher_studio('vesna','doc-a'), '1:{"nastavnik":"Pitati za izvore"}', 'the teacher reads only hers');
SELECT is(pg_temp.studio('ana','doc-a'), '2:{ "dnevnik": ["Suziti temu"] }', 'the student reads only hers');
SELECT is(pg_temp.teacher_studio('ana','doc-a'), 'ZD403: forbidden', 'the student has no teacher notebook route');
SELECT is((SELECT count(*)::text FROM collaboration.teacher_studio WHERE state LIKE '%dnevnik%')
          || (SELECT count(*)::text FROM collaboration.student_studio WHERE state LIKE '%nastavnik%'),
  '00', 'neither state reaches the other table');

-- T4: bounds. 8 bytes of JSON syntax and two bytes per letter.
SELECT is(pg_temp.save_studio('ana','doc-a',2,'{"a":"' || repeat('č',131068) || '"}'), '3', 'exactly 256 KiB accepted');
SELECT is(pg_temp.save_studio('ana','doc-a',3,'{"a":"' || repeat('č',131068) || 'x"}'), 'ZD422: invalid input',
          'one byte too many, even though the character count is smaller');
SELECT is(pg_temp.save_studio('ana','doc-a',3,s), 'ZD422: invalid input', 'JSON object required')
FROM unnest(ARRAY['[]','null','"x"','3','{}{}','{','',NULL]) s;
SELECT is(pg_temp.save_studio('ana','doc-a',v,'{}'), 'ZD422: invalid input', 'invalid expected revision')
FROM unnest(ARRAY[-1,9007199254740991,NULL]::bigint[]) v;
SELECT is(pg_temp.save_studio('ana','doc-a',3,s), 'ZD422: invalid input', 'a base64 data: URL is refused: ' || left(s, 60))
FROM unnest(ARRAY[
  '{"creative":{"voice":[{"clip":"data:audio/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibQ=="}]}}',
  '{"data:audio/webm;base64,GkXf":1}',
  '{"slika":"DATA:image/png;BASE64,iVBORw0KGgo="}',
  '{"zvuk":"data\u003aaudio/webm\u003bbase64,GkXf"}',
  '{"a":["prije", {"b":"data:application/pdf;base64,JVBERi0x"}]}',
  '{"a":"\u0000"}']) s;
SELECT is(pg_temp.studio('ana','doc-a'), '3:{"a":"' || repeat('č',131068) || '"}', 'nothing refused was written');
SELECT is(pg_temp.save_studio('ana','doc-a',3,'{"izvor":"data: tablica 2","kodiranje":"base64"}'), '4',
  'the words data: and base64 alone are ordinary text');
SELECT is(pg_temp.save_studio('tomo','doc-b',1,'{"a":"\\u0000 kao tekst"}'), '2',
  'a backslash written out before u0000 is ordinary text');
SELECT throws_ok($$ INSERT INTO collaboration.student_studio (institution_id, document_id, assignment_id, owner_id, revision, state)
                    VALUES (pg_temp.id('fak_a'), 'doc-x', pg_temp.id('z1'), pg_temp.id('dora'), 1,
                            '{"a":"data:audio/webm;base64,AAAA"}') $$,
  '23514', NULL, 'the table refuses a data: URL even without the function');

-- T5: a notebook saved under another scope of the work is not read, and a
-- write against it is a conflict, as for the teacher's.
UPDATE collaboration.student_studio SET assignment_id = pg_temp.id('z2') WHERE document_id = 'doc-a';
SELECT is(pg_temp.studio('ana','doc-a'), '0:{}', 'a notebook of another scope is not read');
SELECT is(pg_temp.save_studio('ana','doc-a',4,'{}'), 'ZD409: conflict', 'an edit against a changed scope conflicts');
SELECT is(pg_temp.save_studio('ana','doc-a',0,'{}'), 'ZD409: conflict', 'and so does a new start');
UPDATE collaboration.student_studio SET assignment_id = pg_temp.id('z1') WHERE document_id = 'doc-a';
SELECT is(pg_temp.save_studio('ana','doc-a',4,'{"a":1}'), '5', 'back in scope the revision continues');

-- S-1: in a team's shared document each current member has her own notebook.
-- Fixture only: the submission of S-5 is taken back out (its rows are append-only,
-- hence the replica role), because a work with a submission request stays its
-- author's own and does not become the team's document (442).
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
SELECT ok(pg_temp.ask('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$) = '1', 'Ana creates a team');
SELECT ok(pg_temp.ask('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$,
  (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))) = '1',
  'Dora joins it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, true) $$),
  'opened doc-a', 'Ana''s work becomes the team''s document');
SELECT is(pg_temp.studio('dora','doc-a'), '0:{}', 'a team member starts with her own empty notebook');
SELECT is(pg_temp.save_studio('dora','doc-a',0,'{"dora":"Moje bilješke"}'), '1', 'she writes her own');
SELECT is(pg_temp.studio('ana','doc-a'), '5:{"a":1}', 'the holder''s notebook is untouched');
SELECT is(pg_temp.save_studio('dora','doc-a',5,'{}'), 'ZD409: conflict', 'a member cannot write the holder''s revision');
SELECT is(pg_temp.studio('boris','doc-a'), 'ZD403: forbidden', 'a student outside the team still gets nothing');

-- T8: the own-data export holds the student's notebooks and no one else's.
INSERT INTO ref VALUES ('export', pg_temp.ask('ana',
  $$ SELECT export_id::text FROM app.request_my_data_export(sha256('izmisljeni-token-422'::bytea)) $$));
CREATE TEMP TABLE pkg AS SELECT pg_temp.ask_as('ductus_app', 'anon',
  $$ SELECT contents::text FROM app.consume_my_data_export(sha256('izmisljeni-token-422'::bytea)) $$)::jsonb AS contents;
SELECT is((SELECT string_agg(n ->> 'documentId' || ':' || (n ->> 'revision') || ':' || (n ->> 'state'), ' | '
                             ORDER BY n ->> 'documentId')
             FROM pkg, jsonb_array_elements(contents -> 'studioNotebooks') n),
  'doc-a:5:{"a":1} | doc-m:1:{"pojmovnik":{}}', 'the export holds exactly Ana''s notebooks, as saved');
SELECT is((SELECT string_agg(DISTINCT n ->> 'assignmentId', ',')
             FROM pkg, jsonb_array_elements(contents -> 'studioNotebooks') n WHERE n ->> 'documentId' = 'doc-a'),
  pg_temp.id('z1')::text, 'each notebook names its assignment');
SELECT ok((SELECT contents::text NOT LIKE '%Moje bilješke%' AND contents::text NOT LIKE '%Pitati za izvore%' FROM pkg),
  'neither the team member''s nor the teacher''s notebook is in it');

-- Losing the relation ends access; the notebook stays the student's own data.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND member_to IS NULL;
SELECT is(pg_temp.studio('dora','doc-a'), 'ZD403: forbidden', 'leaving the course ends access');
SELECT is(pg_temp.save_studio('dora','doc-a',1,'{}'), 'ZD403: forbidden', 'no writes after removal');

-- T7: the work's deletion takes its notebooks; the wrong institution takes nothing.
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_student_studio('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_student_studio('doc-b', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is((SELECT count(*)::text FROM collaboration.student_studio WHERE document_id = 'doc-b'), '0',
  'retention deletes the notebooks of the specified work');
SELECT is((SELECT count(*)::text FROM collaboration.student_studio WHERE document_id = 'doc-a'), '2',
  'the wrong institution cannot delete them');

-- T7: the orphan sweep, with legal holds on the student and on the work.
INSERT INTO collaboration.student_studio (institution_id, document_id, assignment_id, owner_id, revision, state)
VALUES (pg_temp.id('fak_a'), 'gone', pg_temp.id('z1'), pg_temp.id('ana'), 1, '{}'),
       (pg_temp.id('fak_a'), 'held', pg_temp.id('z1'), pg_temp.id('dora'), 1, '{}'),
       (pg_temp.id('fak_a'), 'held-work', pg_temp.id('z1'), pg_temp.id('ana'), 1, '{}');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'work', 'held-work', 'Predmet 2/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'the retention sweep counts only the unheld orphan');
SELECT is((SELECT string_agg(document_id, ',' ORDER BY document_id, owner_id) FROM collaboration.student_studio),
          'doc-a,doc-a,doc-m,held,held-work', 'the current and held notebooks remain');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '2', 'after release the held orphans are removed too');
SELECT is((SELECT string_agg(document_id, ',' ORDER BY document_id, owner_id) FROM collaboration.student_studio),
          'doc-a,doc-a,doc-m', 'only the notebooks of existing works remain');

SELECT * FROM finish();
ROLLBACK;
