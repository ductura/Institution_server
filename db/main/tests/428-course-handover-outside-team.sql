-- ARH-D4 (decision of the owner, 21. 12. 2026.; migration
-- 20261226490000_course_handover_outside_team): an administrator hands a course
-- over to any teacher of the institution. The new holder at once reaches the
-- works already started on that course, through the handover their membership
-- names (course_member.handover_id) and nothing else: an ordinary later member
-- of the team stays behind the boundary of 129, and no other course opens.
-- The previous holder reads nothing of the course any more (O8), and a handover
-- back opens all of it to them again. The refusals of the caller and the trail
-- are in 123; two open connections are in
-- tests/db/ductus/course-handover-revocation-race.integration.test.ts.
-- Personas of institution.inc; the works, texts and names are invented.
--
--   Vesna holds K1 and also teaches K4. Ana starts works on both, then Nina
--   joins K1 and Marko joins K4, each an ordinary later member; then Dora
--   starts her work on K1. Marko teaches K2 and has no relation to K1.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/work-reach.inc
SELECT no_plan();

-- As 129: a work of p_owner on p_assignment with one checkpoint text, started at now().
CREATE FUNCTION pg_temp.add_work(p_owner text, p_assignment text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_id text := 'doc-' || p_owner || '-' || p_assignment;
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-' || v_id, pg_temp.id('fak_a'), pg_temp.id(p_assignment), pg_temp.id(p_owner));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 'project-' || v_id, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 0, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
  VALUES (v_id, pg_temp.id('fak_a'), 0, 'Prvi odlomak.', pg_temp.text_hash(), now());
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES (v_id, pg_temp.id('fak_a'), 1, 0, pg_temp.id(p_owner), pg_temp.text_hash());
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
  VALUES (v_id, pg_temp.id('fak_a'), 1, 'Prvi odlomak.');
  UPDATE evidence.document SET current_revision = 1 WHERE id = v_id;
  SET CONSTRAINTS ALL IMMEDIATE;
  RESET ROLE;
END
$$;
-- Record a real submission of the checkpoint. The test only supplies the request.
CREATE FUNCTION pg_temp.hand_in(p_owner text, p_assignment text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_id text := 'doc-' || p_owner || '-' || p_assignment;
  v_request uuid;
BEGIN
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id, document_id,
    principal_id, revision, content_hash, requested_at)
  SELECT d.institution_id, p.assignment_id, 1, p.id, d.id, d.principal_id, 1, pg_temp.text_hash(), now()
    FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE d.id = v_id
  RETURNING id INTO v_request;
  RESET ROLE;
  RETURN pg_temp.ask(p_owner, format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
                                      v_request, pg_temp.text_hash()));
END
$$;
-- Ask the actual review paths. With no package, an admitted summary or replay
-- returns unavailable; an unauthorized or private work returns not_found.
CREATE FUNCTION pg_temp.review_reach(p_actor text, p_doc text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(s.name, ',' ORDER BY s.pos), '-')
  FROM (VALUES
    (1, 'text', pg_temp.ask(p_actor, format(
          'SELECT outcome FROM collaboration.read_teacher_live_state(%L,NULL)',p_doc)) = 'submitted'),
    (2, 'comments', pg_temp.ask(p_actor, format(
          'SELECT count(*)::text FROM collaboration.list_comments(%L)',p_doc)) ~ '^[0-9]+$'),
    (3, 'summary', pg_temp.ask(p_actor, format(
          'SELECT outcome FROM app.read_process_summary_source(%L)',p_doc)) = 'unavailable'),
    (4, 'replay', pg_temp.ask(p_actor, format(
          'SELECT outcome FROM app.read_replay_source(%L)',p_doc)) = 'unavailable'),
    (5, 'checkpoints', pg_temp.ask(p_actor, format(
          'SELECT count(*)::text FROM app.read_replay_checkpoints(%L, ARRAY[%L])',p_doc,pg_temp.text_hash())) = '1'),
    (6, 'fast_path', pg_temp.ask_as('ductus_identity',p_actor,format(
          'SELECT ''ok'' FROM app.record_fast_path_opening(%L)',p_doc)) = 'ok'),
    (7, 'comment', pg_temp.ask(p_actor,format(
          'SELECT collaboration.create_revision_comment(%L, %L, NULL, 1)::text',
           p_doc,'Ovdje nedostaje izvor.')) ~ '^[0-9a-f-]{36}$')
  ) s(pos,name,ok)
  WHERE s.ok
$$;
-- A handover as p_actor, who was shown p_expected: "id", "null" or the refusal.
CREATE FUNCTION pg_temp.hand(p_actor text, p_course text, p_holder text, p_expected text) RETURNS text
LANGUAGE sql AS $$
  SELECT regexp_replace(pg_temp.ask(p_actor, format(
    'SELECT coalesce(institution.hand_over_course(%s, %s, %s)::text, ''null'')', p_course, p_holder, p_expected)),
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', 'id')
$$;
-- Everything p_actor has of one work: every surface, every can() action, the
-- accommodation and the language.
CREATE FUNCTION pg_temp.whole(p_actor text, p_owner text, p_assignment text) RETURNS text
LANGUAGE sql AS $$
  SELECT format('%s | %s | %s | %s',
    pg_temp.review_reach(p_actor, 'doc-' || p_owner || '-' || p_assignment),
    pg_temp.can(p_actor, 'doc-' || p_owner || '-' || p_assignment),
    pg_temp.ask(p_actor, format('SELECT coalesce(institution.work_accommodation({%s}, {%s})::text, ''null'')', p_assignment, p_owner)),
    pg_temp.ask(p_actor, format('SELECT coalesce(institution.work_language({%s}, {%s}), ''null'')', p_assignment, p_owner)))
$$;
CREATE FUNCTION pg_temp.all_of_it() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'text,comments,summary,replay,checkpoints,fast_path,comment | read,comment,open_fast_path,propose | false | hr'
$$;
CREATE FUNCTION pg_temp.nothing() RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT '- | - | null | null' $$;
-- The teacher rows of a course, "(ended)" when closed and "+" when they name a handover.
CREATE FUNCTION pg_temp.team(p_course text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT string_agg(p.name || CASE WHEN m.handover_id IS NULL THEN '' ELSE '+' END
                           || CASE WHEN m.member_to IS NULL THEN '' ELSE '(ended)' END, ' '
                    ORDER BY p.name, m.member_to IS NULL, m.member_from, m.handover_id IS NOT NULL)
  FROM institution.course_member m JOIN person p ON p.id = m.user_id
  WHERE m.course_id = pg_temp.id(p_course) AND m.role = 'teacher'
$$;
-- Who is told of a new message or slot of a student's work.
CREATE FUNCTION pg_temp.told(p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(string_agg(p.name, ' ' ORDER BY p.name), '-')
  FROM institution.work_teachers(pg_temp.id('z1'), pg_temp.id(p_student), NULL) w JOIN person p ON p.id = w.user_id
$$;

-- Setup.
INSERT INTO ref VALUES ('k4', '00000000-0000-4000-8000-0000000000c4'), ('z4', '00000000-0000-4000-8000-0000000000a4');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), 'K4', '2026/2027', 'prohibited', pg_temp.id('vesna'));
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher'),
       (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z4'), pg_temp.id('k4'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z4'), 1, 'Z4', 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
  'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k1}, {vesna}) $$), 'ok', 'Vesna holds K1');
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM institution.set_course_holder({k4}, {vesna}) $$), 'ok', 'Vesna holds K4');
-- A separate earlier draft keeps language writes testable: language freezes at the first submission request.
INSERT INTO ref VALUES ('z-language','00000000-0000-4000-8000-000000000428');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z-language'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z-language'), 1, 'Jezični odabir', 'Probni zadatak.', 'essay', now(), now() + interval '30 days',
  'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
DO $$ BEGIN
  PERFORM pg_temp.add_work('ana', 'z1');
  PERFORM pg_temp.add_work('ana', 'z4');
  PERFORM pg_temp.add_work('ana', 'z-language');
END $$;

-- The same answer for everyone who is no teacher in force of the institution,
-- asked before Nina's role is confirmed. Boris holds a teacher role that lapsed.
INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at, expires_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', pg_temp.id('iva'), now() - interval '2 days', now() - interval '1 day');
SELECT is(pg_temp.hand('iva', '{k1}', c.holder, '{vesna}'), 'ZD422: invalid input', 'refused alike: ' || c.note)
FROM (VALUES (1, '{petra}', 'a teacher of another institution'), (2, '{nobody}', 'an unknown person'),
             (3, '{nina}', 'a teacher nobody confirmed'), (4, '{boris}', 'a teacher whose role lapsed'),
             (5, '{ana}', 'a student'), (6, 'NULL', 'nobody named')) AS c (n, holder, note) ORDER BY c.n;
-- A teacher in force who is an open student of the course is not its holder.
UPDATE institution.institution_role SET expires_at = NULL WHERE user_id = pg_temp.id('boris') AND role = 'teacher';
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SELECT is(pg_temp.hand('iva', '{k1}', '{boris}', '{vesna}'), 'ZD422: invalid input', 'refused alike: a teacher enrolled in the course as a student');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('boris') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.hand('iva', '{k1}', '{iva}', '{vesna}'), 'ZD403: forbidden', 'the administrator does not take the course herself');
SELECT is(pg_temp.team('k1'), 'vesna', 'no refusal opened a membership');

-- A minute later Nina, now confirmed, joins K1 and Marko joins K4, as any later member does.
UPDATE institution.institution_role SET confirmed_at = now(), confirmed_by = pg_temp.id('iva') WHERE user_id = pg_temp.id('nina');
SELECT pg_temp.tick();
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'teacher'),
       (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');
-- Another minute later Dora starts her work, and a minute after that comes the handover.
SELECT pg_temp.tick();
DO $$ BEGIN PERFORM pg_temp.add_work('dora', 'z1'); END $$;
SELECT pg_temp.tick();

SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM collaboration.read_teacher_live_state('doc-ana-z1', NULL) $$),
  'empty', 'even the current holder cannot see the earlier private text');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-ana-z1') $$),
  'not_found', 'the source summary stays private before submission');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.create_revision_comment('doc-ana-z1','Dopuni.',NULL,1) $$),
  'ZD422: invalid input', 'the holder cannot comment on a private revision');
-- The language of an earlier work is behind the same boundary, reading and writing.
SELECT is(pg_temp.ask('nina', $$ SELECT institution.set_work_language({z1}, {ana}, 'en') $$), 'ZD403: forbidden',
  'a later member does not set the language of an earlier work');
SELECT is(pg_temp.ask('nina', $$ SELECT institution.set_work_language({z1}, {dora}, 'en') $$), 'en',
  'and still sets that of a later one');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_language({z1}, {dora}, NULL) $$), 'hr', 'Vesna takes it back');

SELECT is(pg_temp.hand_in(p.owner,p.assignment),'recorded',p.owner || ' submits on ' || p.assignment)
FROM (VALUES ('ana','z1'),('ana','z4'),('dora','z1')) p(owner,assignment);
SELECT is(pg_temp.whole(c.actor, c.owner, c.z), c.want, 'before: ' || c.actor || ' on the work of ' || c.owner || ' on ' || c.z)
FROM (VALUES
  (1, 'vesna', 'ana', 'z1', pg_temp.all_of_it()), (2, 'vesna', 'dora', 'z1', pg_temp.all_of_it()),
  (3, 'vesna', 'ana', 'z4', pg_temp.all_of_it()),
  (4, 'marko', 'ana', 'z1', pg_temp.nothing()), (5, 'marko', 'dora', 'z1', pg_temp.nothing()),
  (6, 'marko', 'ana', 'z4', pg_temp.nothing()),
  (7, 'nina', 'ana', 'z1', pg_temp.nothing()), (8, 'nina', 'dora', 'z1', pg_temp.all_of_it())
) AS c (n, actor, owner, z, want) ORDER BY c.n;
SELECT is(pg_temp.told('ana'), 'vesna', 'before: only Vesna is told of a message on Ana''s work');
-- The handover to a teacher with no relation to K1.
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{vesna}'), 'id', 'Iva hands K1 over to Marko, who was not on its team');
SELECT is(pg_temp.team('k1'), 'marko+ nina vesna(ended)', 'Marko has one open membership, which names the handover; Vesna''s ended');
SELECT is(pg_temp.team('k4'), 'marko vesna', 'the team of K4 is as it was');
SELECT is(
  (SELECT count(*) FROM institution.course_member m JOIN audit.course_handover e
     ON e.id = m.handover_id AND e.course_id = m.course_id AND e.to_holder_id = m.user_id),
  1::bigint, 'the membership names the trail row of its own course and person');
SELECT is(pg_temp.whole(c.actor, c.owner, c.z), c.want, 'after: ' || c.actor || ' on the work of ' || c.owner || ' on ' || c.z)
FROM (VALUES
  (1, 'marko', 'ana', 'z1', pg_temp.all_of_it()), (2, 'marko', 'dora', 'z1', pg_temp.all_of_it()),
  (3, 'marko', 'ana', 'z4', pg_temp.nothing()),
  (4, 'vesna', 'ana', 'z1', pg_temp.nothing()), (5, 'vesna', 'dora', 'z1', pg_temp.nothing()),
  (6, 'vesna', 'ana', 'z4', pg_temp.all_of_it()),
  (7, 'nina', 'ana', 'z1', pg_temp.nothing()), (8, 'nina', 'dora', 'z1', pg_temp.all_of_it()),
  (9, 'iva', 'ana', 'z1', pg_temp.nothing()), (10, 'iva', 'dora', 'z1', pg_temp.nothing()),
  (11, 'petra', 'ana', 'z1', pg_temp.nothing())
) AS c (n, actor, owner, z, want) ORDER BY c.n;
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('ana,dora', 'doc-ana-z1,doc-dora-z1'), 'Marko lists every student and work of K1, each once');
SELECT is(pg_temp.lists('vesna'), pg_temp.lists('petra'), 'Vesna''s lists of K1 answer as those of a teacher of another institution');
SELECT is(pg_temp.told('ana') || '/' || pg_temp.told('dora'), 'marko/marko nina', 'Marko is told of messages on earlier works too, Vesna of none');
SELECT is((SELECT string_agg(DISTINCT reader_role, ',') FROM audit.access_log
            WHERE reader_id = pg_temp.id('marko') AND document_id = 'doc-ana-z1'),
  'teacher', 'Marko''s reads of the earlier work are logged as the course teacher''s');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.set_work_language({z-language}, {ana}, 'en') $$), 'en', 'Marko sets the language of an earlier work');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_work_language({z-language}, {ana}, 'hr') $$), 'ZD403: forbidden', 'Vesna does not');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.set_work_language({z-language}, {ana}, NULL) $$), 'hr', 'and takes it back');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.notification n JOIN person p ON p.id = n.recipient_id
    WHERE n.kind = 'course_handover' AND n.target_id = pg_temp.id('k1')),
  'ana dora marko vesna', 'the open students, the new and the previous holder are told, nobody else');
SELECT is(pg_temp.ask(c.actor, $$ SELECT string_agg(kind || ':' || (target_id = {k1}), ' ')
                                  FROM institution.list_notifications(NULL, 300) WHERE kind = 'course_handover' $$),
  'course_handover:true', c.actor || ' reads it in the published list')
FROM (VALUES ('marko'), ('vesna')) AS c (actor);

-- The key binds a membership to a handover of its own course and person, and only a teacher's.
CREATE FUNCTION pg_temp.bind(p_course text, p_person text, p_role text) RETURNS text
LANGUAGE sql AS $$
  SELECT left(pg_temp.ask_as('ductus_identity', 'anon', format(
    $q$ INSERT INTO institution.course_member (course_id, institution_id, user_id, role, handover_id)
        SELECT {%s}, {fak_a}, {%s}, %L, e.id FROM audit.course_handover e RETURNING 'ok' $q$, p_course, p_person, p_role)), 5)
$$;
SELECT is(pg_temp.bind('k2', 'vesna', 'teacher'), '23503', 'no other person takes the handover');
SELECT is(pg_temp.bind('k2', 'nina', 'teacher'), '23503', 'no other course takes it');
SELECT is(pg_temp.bind('k2', 'boris', 'student'), '23514', 'no student row carries one');

-- The old screen, sent again, hands nothing over a second time.
SELECT is(pg_temp.hand('iva', '{k1}', '{nina}', '{vesna}'), 'ZD409: conflict', 'a stale page is refused');
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{vesna}'), 'ZD409: conflict', 'also when it repeats the same handover');
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{marko}'), 'null', 'the present holder, shown as such, changes nothing');
SELECT is((SELECT count(*) FROM audit.course_handover), 1::bigint, 'one trail row');

-- The way back: Vesna holds K1 again and reaches every work, also the ones
-- started before this second membership of hers; Marko reaches nothing.
SELECT pg_temp.tick();
SELECT is(pg_temp.hand('iva', '{k1}', '{vesna}', '{marko}'), 'id', 'Iva hands K1 back to Vesna');
SELECT is(pg_temp.team('k1'), 'marko+(ended) nina vesna(ended) vesna+', 'Vesna has a new open row beside the ended one');
SELECT is(pg_temp.whole(c.actor, c.owner, 'z1'), c.want, 'back: ' || c.actor || ' on the work of ' || c.owner)
FROM (VALUES
  (1, 'vesna', 'ana', pg_temp.all_of_it()), (2, 'vesna', 'dora', pg_temp.all_of_it()),
  (3, 'marko', 'ana', pg_temp.nothing()), (4, 'marko', 'dora', pg_temp.nothing()),
  (5, 'nina', 'ana', pg_temp.nothing())
) AS c (n, actor, owner, want) ORDER BY c.n;

-- A former holder who comes back as an ordinary member has no more than any other.
SELECT pg_temp.tick();
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');
SELECT is(pg_temp.whole('marko', 'ana', 'z1'), pg_temp.nothing(), 'the ended handover opens nothing to Marko''s new membership');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko') AND member_to IS NULL;

-- A member of the team becomes the holder: her own row goes on, no second one.
SELECT is(pg_temp.hand('iva', '{k1}', '{nina}', '{vesna}'), 'id', 'Iva hands K1 over to Nina, a later member of its team');
SELECT is(
  (SELECT count(*) || ':' || count(*) FILTER (WHERE member_to IS NULL AND handover_id IS NOT NULL)
     FROM institution.course_member WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('nina')),
  '1:1', 'Nina keeps her one row, which now names the handover');
SELECT is(pg_temp.whole('nina', 'ana', 'z1'), pg_temp.all_of_it(), 'and reaches the work started before she joined');
SELECT is(pg_temp.whole('vesna', 'ana', 'z1'), pg_temp.nothing(), 'Vesna again reaches nothing');

-- A teacher of a group of the course becomes the holder: one membership, the group place stays.
INSERT INTO ref VALUES ('ga', pg_temp.ask('nina', $$ SELECT institution.create_seminar_group({k1}, 'Grupa A') $$));
SELECT is(pg_temp.ask('nina', $$ SELECT institution.assign_group_teacher({ga}, {marko})::text $$), 'true', 'Marko teaches a group of K1');
SELECT is(pg_temp.ask('nina', $$ SELECT 'ok' FROM institution.assign_group_student({ga}, {ana}) $$), 'ok', 'Ana joins it');
SELECT is(pg_temp.whole('marko', 'ana', 'z1'), pg_temp.nothing(), 'the group alone does not open her earlier work');
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{nina}'), 'id', 'Iva hands K1 over to the teacher of the group');
SELECT is(
  (SELECT count(*) FROM institution.course_member WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko') AND member_to IS NULL),
  1::bigint, 'Marko has one open membership');
SELECT is(
  (SELECT count(*) FROM institution.seminar_group_teacher WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko') AND valid_to IS NULL),
  1::bigint, 'and keeps his group');
SELECT is(pg_temp.lists('marko'), pg_temp.all_lists('ana,dora', 'doc-ana-z1,doc-dora-z1'), 'both paths together list each student and work once');
SELECT is(pg_temp.whole('marko', 'ana', 'z1'), pg_temp.all_of_it(), 'Marko reaches Ana''s work');

-- Return the submissions for the separate milestone and grading sequence below.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_return
 (submission_id,institution_id,principal_id,assignment_id,document_id,returned_by,comment)
SELECT s.id,s.institution_id,s.principal_id,s.assignment_id,q.document_id,pg_temp.id('marko'),'Dopuni rad.'
FROM evidence.submission s JOIN evidence.submission_request q ON q.id=s.submission_request_id
WHERE q.document_id IN ('doc-ana-z1','doc-dora-z1');
RESET ROLE;

-- The assistant place of the previous holder ends with the rest (O8). Marko has one
-- from before he held the course; Vesna's stays.
INSERT INTO institution.course_assistant (course_id, institution_id, user_id)
SELECT pg_temp.id(c), pg_temp.id('fak_a'), pg_temp.id(n)
FROM (VALUES ('k1', 'marko'), ('k4', 'marko'), ('k1', 'vesna')) AS x (c, n);

-- A former student of the course may become its holder, but is never the teacher
-- of their own work. Boris returns to K1 as a student, starts a work, submits a
-- milestone of it, shares Dora's document in one team, and is removed.
SELECT pg_temp.tick();
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
DO $$ BEGIN PERFORM pg_temp.add_work('boris', 'z1'); END $$;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES ('00000000-0000-4000-8000-000000000401', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt');
INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
VALUES ('00000000-0000-4000-8000-000000000411', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('nina'));
CREATE FUNCTION pg_temp.milestone(p_actor text, p_doc text, p_step text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(CASE p_step
    WHEN 'submit' THEN 'SELECT state FROM app.submit_work_milestone(%L, ''00000000-0000-4000-8000-000000000401'')'
    WHEN 'revise' THEN 'SELECT state FROM app.request_work_milestone_revision(%L, ''00000000-0000-4000-8000-000000000401'', ''Doradi.'', NULL)'
    WHEN 'approve' THEN 'SELECT state FROM app.approve_work_milestone(%L, ''00000000-0000-4000-8000-000000000401'', NULL)' END, p_doc))
$$;
CREATE FUNCTION pg_temp.grade(p_actor text, p_doc text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN r ELSE 'graded' END
  FROM pg_temp.ask(p_actor, format('SELECT collaboration.put_work_grade(%L, ''5'', NULL, false)::text', p_doc)) r
$$;
SELECT is(pg_temp.milestone('boris', 'doc-boris-z1', 'submit'), 'submitted', 'Boris, a student, submits a milestone of his work');
SELECT is(pg_temp.milestone('dora', 'doc-dora-z1', 'submit'), 'submitted', 'Dora one of hers');
SELECT is(pg_temp.ask('marko', $$ SELECT institution.remove_student({k1}, {boris})::text $$), 'true', 'Marko removes Boris from K1');
SELECT pg_temp.tick();
SELECT is(pg_temp.hand('iva', '{k1}', '{boris}', '{marko}'), 'id', 'the handover to Boris, a teacher who was a student of K1, is not refused');
SELECT is(
  (SELECT string_agg(p.name, ' ' ORDER BY p.name) FROM institution.course_assistant x JOIN person p ON p.id = x.user_id
    WHERE x.course_id = pg_temp.id('k1') AND x.revoked_at IS NULL),
  'vesna', 'Marko''s place as an assistant of K1 ended with his holding');
SELECT is(
  (SELECT count(*) FROM institution.course_assistant x
    WHERE x.course_id = pg_temp.id('k4') AND x.user_id = pg_temp.id('marko') AND x.revoked_at IS NULL),
  1::bigint, 'and his place in another course did not');
SELECT is(pg_temp.whole('boris', 'ana', 'z1'), pg_temp.all_of_it(), 'Boris reaches the earlier work of another student');
SELECT is(pg_temp.whole('boris', 'boris', 'z1'), pg_temp.nothing(), 'and nothing of his own: no surface, no comment, no action');
SELECT isnt(pg_temp.milestone('boris', 'doc-boris-z1', 'approve'), 'approved', 'he does not approve his own milestone');
SELECT is(pg_temp.milestone('boris', 'doc-boris-z1', c.step), 'ZD404: not found', 'his own milestone: ' || c.step || ' is refused')
FROM (VALUES ('approve'), ('revise')) AS c (step);
SELECT is(pg_temp.grade('boris', 'doc-boris-z1'), 'ZD403: forbidden', 'nor grades his own work');
SELECT is(pg_temp.grade('boris', 'doc-ana-z1'), 'ZD409: not submitted', 'on the work of another he passes that check and is told it is not submitted');
SELECT is(pg_temp.ask('boris', $$ SELECT institution.set_work_language({z1}, {boris}, 'en') $$), 'ZD403: forbidden',
  'nor sets the language of his own');
SELECT is(
  (SELECT string_agg(state, ',') FROM institution.work_milestone_progress WHERE document_id = 'doc-boris-z1'),
  'submitted', 'the milestone of his work is as he left it');
-- The shared document of the team he was in is his own work as well, though Dora holds it.
SELECT is(pg_temp.whole('boris', 'dora', 'z1'), pg_temp.all_of_it(), 'before the team, Dora''s document is another student''s');
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000411', pg_temp.id(n), 'join', pg_temp.id('nina'), 'teacher'
FROM unnest(ARRAY['dora', 'boris']) AS n;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-dora-z1', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000411', pg_temp.id('dora'));
RESET ROLE;
-- Every surface of the team's document stays closed to him: while he is on the
-- team, after he left it, and when he left it before he became the holder.
CREATE FUNCTION pg_temp.team_document_closed(p_when text) RETURNS SETOF text
LANGUAGE sql AS $$
  SELECT is(pg_temp.whole('boris', 'dora', 'z1'), pg_temp.nothing(), p_when || ': the shared document of his team is closed to him')
  UNION ALL SELECT is(pg_temp.milestone('boris', 'doc-dora-z1', 'approve'), 'ZD404: not found', p_when || ': nor does he approve its milestone')
  UNION ALL SELECT is(pg_temp.grade('boris', 'doc-dora-z1'), 'ZD403: forbidden', p_when || ': nor grades it, though it is submitted')
  UNION ALL SELECT is(pg_temp.told('dora'), '-', p_when || ': nor is he told of messages on it')
$$;
-- The document is submitted, so that only the relation refuses a grade.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
  principal_id, revision, content_hash, requested_at, attempt)
VALUES ('00000000-0000-4000-8000-000000428e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-doc-dora-z1',
        'doc-dora-z1', pg_temp.id('dora'), 1, pg_temp.text_hash(), now(), 2);
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
  revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, now() + interval '30 days',
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000428e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT team_document_closed FROM pg_temp.team_document_closed('on the team');
INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-000000000411', pg_temp.id('boris'), 'leave', pg_temp.id('boris'), 'teacher');
SELECT team_document_closed FROM pg_temp.team_document_closed('off the team as the holder');
SELECT is(pg_temp.hand('iva', '{k1}', '{vesna}', '{boris}'), 'id', 'Iva hands K1 to Vesna');
SELECT is(pg_temp.grade('vesna', 'doc-dora-z1'), 'graded', 'Vesna, who was never on the team, grades the document');
SELECT is(pg_temp.told('dora'), 'vesna', 'and is told of messages on it');
SELECT is(pg_temp.hand('iva', '{k1}', '{boris}', '{vesna}'), 'id', 'and back to Boris, now off the team');
SELECT team_document_closed FROM pg_temp.team_document_closed('off the team before the handover');
-- The same through a seminar group, for a document started after both places in it:
-- as the holder who teaches the group, and as a teacher of the group only.
INSERT INTO ref VALUES ('gt', pg_temp.ask('boris', $$ SELECT institution.create_seminar_group({k1}, 'Grupa T') $$));
SELECT is(pg_temp.ask('boris', $$ SELECT institution.assign_group_teacher({gt}, {boris})::text $$), 'true', 'Boris teaches a group of K1');
SELECT is(pg_temp.ask('boris', $$ SELECT 'ok' FROM institution.assign_group_student({gt}, {dora}) $$), 'ok', 'Dora is in it');
UPDATE evidence.project SET created_at = now() WHERE id = 'project-doc-dora-z1';
SELECT team_document_closed FROM pg_temp.team_document_closed('the holder who teaches her group');
SELECT is(pg_temp.hand('iva', '{k1}', '{vesna}', '{boris}'), 'id', 'Iva hands K1 to Vesna again');
SELECT is(pg_temp.ask('vesna', format('SELECT institution.assign_group_teacher({gt}, {%s})::text', n)), 'true', n || ' becomes a teacher of the group only')
FROM (VALUES ('boris'), ('nina')) AS v (n);
SELECT is(pg_temp.can('nina', 'doc-dora-z1'), 'read,comment,open_fast_path,propose', 'Nina, never on the team, reaches the document through the group');
SELECT is(pg_temp.whole('boris', 'dora', 'z1'), pg_temp.nothing(), 'a teacher of the group only: the document of his team is closed to him');
SELECT is(pg_temp.milestone('boris', 'doc-dora-z1', 'approve'), 'ZD404: not found', 'a teacher of the group only: nor does he approve its milestone');
SELECT is(pg_temp.grade('boris', 'doc-dora-z1'), 'ZD403: forbidden', 'a teacher of the group only: nor grades it');
SELECT is(pg_temp.ask('vesna', format('SELECT ''ok'' FROM institution.end_group_assignment({gt}, {%s})', n)), 'ok', n || ' leaves the group')
FROM (VALUES ('boris'), ('nina')) AS v (n);
SELECT is(pg_temp.hand('iva', '{k1}', '{boris}', '{vesna}'), 'id', 'and Boris holds K1 once more');
SELECT is(pg_temp.whole('nina', 'dora', 'z1'), pg_temp.nothing(), 'Nina, no longer of K1, reads none of it');
SELECT is(pg_temp.hand('iva', '{k1}', '{marko}', '{boris}'), 'id', 'Iva hands K1 to Marko again');
SELECT is(pg_temp.milestone('marko', 'doc-boris-z1', 'approve'), 'approved', 'another holder approves Boris''s milestone');

-- The access is the relation, not the role: with the role revoked it is gone.
SELECT is(pg_temp.ask('iva', $$ SELECT institution.revoke_teacher_role({marko})::text $$), 'true', 'Iva revokes Marko''s teacher role');
SELECT is(pg_temp.whole('marko', 'ana', 'z1'), pg_temp.nothing(), 'a holder without the teacher role reaches nothing');

SELECT * FROM finish();
ROLLBACK;
