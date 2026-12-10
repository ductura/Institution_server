-- FUN-KOPIJA-BAZA (20261221220000): a copy of an assignment carries the source's milestones, and a
-- teacher copies every assignment of one course they teach into another (copy_course_assignments).
-- The milestones keep position, title, description and submits; their dates move with the
-- deadline, or stay without a new one, and none stays none. No deadline per work, state or event
-- comes along, nor any other row about a student. The course copy is all or nothing, skips the
-- mentorship assignments, leaves the groups behind and replays with the same key. Who may (C-23):
-- a teacher of both courses; anyone else gets one ZD403. Every person, course and date below is
-- invented (fixtures/institution.inc: Z1 of K1, Vesna teaches K1, Marko K2, Ana and Dora study in
-- K1, Iva is the administrator; Petra and Tomo are of another institution).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SET LOCAL TimeZone TO 'UTC';
SELECT no_plan();

-- 'ok' with the answer, or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.course_copy(p_actor text, p_source text, p_target text, p_key text, p_shift text)
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE coalesce(r, 'none') END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT string_agg(source_id::text || %L || copy_id::text, %L) FROM institution.copy_course_assignments(%s, %s, %s, %s)',
      '>', ',', p_source, p_target, p_key, p_shift)) AS r) x
$$;
-- The milestones of an assignment, as stored, without their ids.
CREATE FUNCTION pg_temp.milestones(p_assignment uuid, p_shift interval DEFAULT interval '0') RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s', position, title, description, due_at + p_shift,
                                    submits, state, institution_id), ';' ORDER BY position), 'none')
    FROM institution.work_milestone WHERE assignment_id = p_assignment
$$;
CREATE FUNCTION pg_temp.utc(p_at timestamptz) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
-- Every row about a student or a work, of the given assignments.
CREATE FUNCTION pg_temp.student_rows(p_assignments uuid[]) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM (
     SELECT assignment_id FROM institution.notice_acknowledgment
     UNION ALL SELECT assignment_id FROM institution.notice_read
     UNION ALL SELECT assignment_id FROM institution.deadline_extension
     UNION ALL SELECT assignment_id FROM institution.work_language_override
     UNION ALL SELECT assignment_id FROM institution.work_accommodation
     UNION ALL SELECT assignment_id FROM institution.work_grant
     UNION ALL SELECT assignment_id FROM institution.work_source
     UNION ALL SELECT assignment_id FROM institution.work_attachment
     UNION ALL SELECT assignment_id FROM institution.source_proof
     UNION ALL SELECT assignment_id FROM institution.assignment_group
     UNION ALL SELECT m.assignment_id FROM institution.work_milestone_deadline d
                JOIN institution.work_milestone m ON m.id = d.milestone_id
     UNION ALL SELECT m.assignment_id FROM institution.work_milestone_progress p
                JOIN institution.work_milestone m ON m.id = p.milestone_id
     UNION ALL SELECT m.assignment_id FROM institution.work_milestone_event e
                JOIN institution.work_milestone m ON m.id = e.milestone_id
     UNION ALL SELECT assignment_id FROM collaboration.work_rubric_level
     UNION ALL SELECT assignment_id FROM evidence.project
     UNION ALL SELECT assignment_id FROM evidence.submission_request
     UNION ALL SELECT assignment_id FROM evidence.submission
     UNION ALL SELECT assignment_id FROM evidence.submission_note
     UNION ALL SELECT assignment_id FROM evidence.event_dispute
     UNION ALL SELECT assignment_id FROM evidence.event_explanation
     UNION ALL SELECT assignment_id FROM collaboration.comment_thread
     UNION ALL SELECT assignment_id FROM collaboration.live_state
     UNION ALL SELECT assignment_id FROM collaboration.teacher_note
     UNION ALL SELECT assignment_id FROM collaboration.work_message
     UNION ALL SELECT assignment_id FROM collaboration.work_review
   ) x WHERE assignment_id = ANY (p_assignments)
$$;

-- K4 (next year, partially allowed AI) is taught by Vesna and Marko; K5 (AI prohibited) by Vesna.
INSERT INTO ref VALUES ('k4', '00000000-0000-4000-8000-0000000000c4'), ('k5', '00000000-0000-4000-8000-0000000000c5'),
  ('z4', '00000000-0000-4000-8000-0000000000a4'), ('z5', '00000000-0000-4000-8000-0000000000a5'),
  ('z6', '00000000-0000-4000-8000-0000000000a6'), ('ms1', '00000000-0000-4000-8000-0000000000e1'),
  ('zm1', '00000000-0000-4000-8000-0000000000e2');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), 'K4', '2027/2028', 'partially_allowed', pg_temp.id('iva')),
       (pg_temp.id('k5'), pg_temp.id('fak_a'), 'K5', '2027/2028', 'prohibited', pg_temp.id('iva'));
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher'),
       (pg_temp.id('k4'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher'),
       (pg_temp.id('k5'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher');

-- K1 also has Z4 (practice, AI prohibited, due in 10 days), Z5 and Z6 (both due in 20 days; Z6's
-- title sorts first), and Vesna mentors Ana's thesis, whose assignment belongs to no course.
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
VALUES (pg_temp.id('z4'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true),
       (pg_temp.id('z5'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), false),
       (pg_temp.id('z6'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), false);
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
SELECT pg_temp.id(v.name), 1, v.title, 'Upute za izmišljeni zadatak.', 'essay', now(), now() + v.due, v.ai_policy,
       v.ai_purposes::text[], 'basic', false, pg_temp.id('vesna')
FROM (VALUES ('z4', 'Probni esej', interval '10 days', 'prohibited', '{}'),
             ('z5', 'Z5 esej', interval '20 days', 'partially_allowed', '{proofreading}'),
             ('z6', 'Y6 esej', interval '20 days', 'partially_allowed', '{}')
) AS v (name, title, due, ai_policy, ai_purposes);
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('ms1'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('ana'), 'master_thesis');
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('zm1'), pg_temp.id('ms1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));

-- Z1's milestones: two set by Vesna, a third without a date that sends the topic.
SELECT is(pg_temp.ask('vesna', format(
  'SELECT count(*)::text FROM app.replace_assignment_milestones({z1}, %L::jsonb)',
  jsonb_build_array(
    jsonb_build_object('title', 'Izmišljeni nacrt', 'description', 'Izmišljeni opis nacrta.',
                       'dueAt', pg_temp.utc(now() + interval '5 days')),
    jsonb_build_object('title', 'Izmišljena prva verzija', 'dueAt', pg_temp.utc(now() + interval '15 days'))))),
  '2', 'Vesna sets two milestones of Z1');
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, description, due_at, submits)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 3, 'Izmišljena tema', 'Bez roka.', NULL, 'topic_text');
-- Ana's work under Z1: her own deadline, a state and an event of the first milestone.
INSERT INTO institution.work_milestone_deadline (institution_id, document_id, milestone_id, due_at)
SELECT pg_temp.id('fak_a'), 'izmisljeni-rad-ane', id, now() + interval '7 days'
  FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND position = 1;
INSERT INTO institution.work_milestone_progress (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
SELECT pg_temp.id('fak_a'), 'izmisljeni-rad-ane', id, 'submitted', 3, now()
  FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND position = 1;
INSERT INTO institution.work_milestone_event (institution_id, document_id, milestone_id, kind, actor_id, revision)
SELECT pg_temp.id('fak_a'), 'izmisljeni-rad-ane', id, 'submitted', pg_temp.id('ana'), 3
  FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND position = 1;
-- Z1's rubric, and Z5 is the assignment of a seminar group of K1.
SELECT is(pg_temp.ask('vesna', format('SELECT version::text FROM app.publish_assignment_rubric({z1}, 0, %L::jsonb)',
  jsonb_build_array(jsonb_build_object('id', 'a', 'title', 'Izmišljena tema', 'levels', jsonb_build_array(
    jsonb_build_object('label', 'Treba doraditi', 'descriptor', 'Izmišljeni opis niže razine.'),
    jsonb_build_object('label', 'Dobro', 'descriptor', ''),
    jsonb_build_object('label', 'Vrlo dobro', 'descriptor', 'Izmišljeni opis.')))))),
  '1', 'Vesna sets a rubric for Z1');
INSERT INTO ref SELECT 'g1', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Izmišljena grupa') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.add_assignment_groups({z5}, ARRAY[{g1}::uuid]) $$), '1',
  'Z5 is the assignment of Vesna''s seminar group of K1');

CREATE TEMP TABLE before_copy AS
SELECT pg_temp.milestones(pg_temp.id('z1')) AS z1_milestones,
       (SELECT count(*) FROM institution.work_milestone_deadline) AS deadlines,
       (SELECT count(*) FROM institution.work_milestone_progress) AS progress,
       (SELECT count(*) FROM institution.work_milestone_event) AS events,
       (SELECT count(*) FROM institution.assignment) AS assignments,
       (SELECT count(*) FROM institution.work_milestone) AS milestones;
GRANT SELECT ON before_copy TO PUBLIC;

-- 1. copy_assignment carries the milestones.
INSERT INTO ref VALUES ('key1', '00000000-0000-4000-8000-00000000c2f1'), ('key2', '00000000-0000-4000-8000-00000000c2f2');
INSERT INTO ref SELECT 'copy1', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({z1}, {k4}, {key1}, NULL, NULL) $$);
SELECT is(pg_temp.milestones(pg_temp.id('copy1')), (SELECT z1_milestones FROM before_copy),
  'without new dates the copy has Z1''s milestones as they are: position, title, description, date, submits');
SELECT ok(pg_temp.milestones(pg_temp.id('copy1')) LIKE '%|topic_text|open|%' AND pg_temp.milestones(pg_temp.id('copy1')) LIKE '%;3|Izmišljena tema|Bez roka.||topic_text|open|%',
  'the milestone without a date has none in the copy and still sends the topic');
SELECT is((SELECT count(*) FROM institution.work_milestone m JOIN institution.work_milestone s
             ON s.assignment_id = pg_temp.id('z1') AND s.id = m.id
          WHERE m.assignment_id = pg_temp.id('copy1')), 0::bigint, 'the copy''s milestones are new rows');

INSERT INTO ref SELECT 'copy2', pg_temp.ask('vesna', format(
  $$ SELECT institution.copy_assignment({z1}, {k4}, {key2}, NULL, %L::timestamptz) $$, now() + interval '37 days'));
SELECT is(pg_temp.milestones(pg_temp.id('copy2')), pg_temp.milestones(pg_temp.id('z1'), interval '7 days'),
  'a deadline 7 days later moves every dated milestone by 7 days; the undated one stays undated');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.copy_assignment({z1}, {k4}, {key2}, NULL, now() + interval '37 days') $$),
  pg_temp.id('copy2')::text, 'a replay of the key answers the same copy and adds no milestone');
SELECT is((SELECT count(*) FROM institution.work_milestone), (SELECT milestones FROM before_copy) + 6,
  'two copies, three milestones each');
SELECT is((SELECT count(*) FROM institution.work_milestone_deadline), (SELECT deadlines FROM before_copy),
  'no deadline per work came along');
SELECT is((SELECT count(*) FROM institution.work_milestone_progress), (SELECT progress FROM before_copy),
  'no state came along');
SELECT is((SELECT count(*) FROM institution.work_milestone_event), (SELECT events FROM before_copy),
  'no event came along');
SELECT is(pg_temp.milestones(pg_temp.id('z1')), (SELECT z1_milestones FROM before_copy), 'Z1''s milestones are unchanged');

-- 2. Who may copy a course: a teacher of both, nobody else, one answer.
CREATE TEMP TABLE before_course AS SELECT count(*) AS n FROM institution.assignment;
SELECT is(pg_temp.course_copy(c.actor, c.source, c.target, 'gen_random_uuid()', '0'), c.result,
  format('%s copies %s into %s: %s', c.actor, c.source, c.target, c.result))
FROM (VALUES
  ('vesna', '{k1}', '{k2}', 'ZD403'),     -- teaches the source only
  ('marko', '{k1}', '{k4}', 'ZD403'),     -- teaches the target only
  ('marko', '{k2}', '{k1}', 'ZD403'),     -- teaches the source only
  ('ana', '{k1}', '{k4}', 'ZD403'),       -- a student of the source
  ('iva', '{k1}', '{k4}', 'ZD403'),       -- the administrator
  ('nina', '{k1}', '{k4}', 'ZD403'),      -- an unconfirmed teacher
  ('petra', '{k3}', '{k4}', 'ZD403'),     -- another institution's teacher
  ('petra', '{k1}', '{k3}', 'ZD403'),
  ('vesna', '{k1}', '{k3}', 'ZD403'),     -- a course of another institution
  ('vesna', '{k1}', '{nobody}', 'ZD403'), -- a course that does not exist
  ('vesna', '{nobody}', '{k4}', 'ZD403'),
  ('vesna', 'NULL', '{k4}', 'ZD403'),
  ('anon', '{k1}', '{k4}', 'ZD401')
) AS c (actor, source, target, result);

-- 3. Invalid input, after the relation.
SELECT is(pg_temp.course_copy('vesna', c.source, c.target, c.key, c.shift), 'ZD422', c.what)
FROM (VALUES
  ('{k1}', '{k1}', 'gen_random_uuid()', '0', 'the same course twice is ZD422'),
  ('{k1}', '{k4}', 'gen_random_uuid()', '-1', 'a negative shift is ZD422'),
  ('{k1}', '{k4}', 'gen_random_uuid()', '732', 'a shift over two years is ZD422'),
  ('{k1}', '{k4}', 'gen_random_uuid()', 'NULL', 'no shift is ZD422'),
  ('{k1}', '{k4}', 'NULL', '0', 'no key is ZD422')
) AS c (source, target, key, shift, what);
-- All or nothing: Z4 (prohibited) would fit K5, Z5 (partially allowed) does not.
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k5}', 'gen_random_uuid()', '0'), 'ZD422',
  'one assignment whose AI rule is wider than K5''s makes the whole copy ZD422');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_course),
  'no refusal wrote an assignment, not even the copy of Z4 that came first');
SELECT is((SELECT count(*) FROM institution.course_copy_request), 0::bigint, 'nor recorded a request');

-- 4. The copy of K1 into K4, a year later.
INSERT INTO ref VALUES ('key3', '00000000-0000-4000-8000-00000000c2f3'), ('key4', '00000000-0000-4000-8000-00000000c2f4');
INSERT INTO ref SELECT 'pairs', pg_temp.course_copy('vesna', '{k1}', '{k4}', '{key3}', '365');
CREATE TEMP TABLE pair AS
SELECT ord, split_part(p, '>', 1)::uuid AS source_id, split_part(p, '>', 2)::uuid AS copy_id
  FROM unnest(string_to_array((SELECT val FROM ref WHERE name = 'pairs'), ',')) WITH ORDINALITY AS x(p, ord);
SELECT is((SELECT array_agg(source_id ORDER BY ord) FROM pair),
  ARRAY[pg_temp.id('z4'), pg_temp.id('z6'), pg_temp.id('z5'), pg_temp.id('z1')],
  'every course assignment of K1, by deadline, then title; the mentorship assignment is not among them');
SELECT is((SELECT count(*) FROM institution.assignment WHERE mentorship_id IS NOT NULL), 1::bigint,
  'the mentorship assignment was not copied');
SELECT is((SELECT row(r.institution_id, r.source_course, r.target_course, r.shift_days, r.source_ids)::text
             FROM institution.course_copy_request r
            WHERE r.created_by = pg_temp.id('vesna') AND r.request_id = pg_temp.id('key3')),
  row(pg_temp.id('fak_a'), pg_temp.id('k1'), pg_temp.id('k4'), 365, (SELECT array_agg(source_id ORDER BY ord) FROM pair))::text,
  'the request is recorded: Vesna''s key, both courses, the shift and the source assignments in order');
SELECT is((SELECT array_agg(copy_id ORDER BY ord) FROM pair),
  (SELECT array_agg(a.id ORDER BY p.ord) FROM pair p JOIN institution.assignment a
     ON a.request_id = md5(pg_temp.id('key3')::text || p.source_id::text)::uuid AND a.created_by = pg_temp.id('vesna')),
  'each copy is made under the key derived from the request key and its source');
SELECT is((SELECT count(*) FROM pair p JOIN institution.assignment a ON a.id = p.copy_id
            WHERE a.course_id = pg_temp.id('k4') AND a.institution_id = pg_temp.id('fak_a')
              AND a.created_by = pg_temp.id('vesna') AND a.current_version = 1 AND a.mentorship_id IS NULL), 4::bigint,
  'four new assignments of K4 at version 1, made by Vesna');
SELECT results_eq(
  $$ SELECT c.title, c.opens_at, c.due_at, c.ai_policy, c.ai_purposes, ca.is_practice
       FROM pair p
       JOIN institution.assignment ca ON ca.id = p.copy_id
       JOIN institution.assignment_version c ON c.assignment_id = p.copy_id AND c.version_no = 1
      ORDER BY p.ord $$,
  $$ SELECT s.title, s.opens_at + interval '365 days', s.due_at + interval '365 days', s.ai_policy, s.ai_purposes, sa.is_practice
       FROM pair p
       JOIN institution.assignment sa ON sa.id = p.source_id
       JOIN institution.assignment_version s ON s.assignment_id = p.source_id AND s.version_no = sa.current_version
      ORDER BY p.ord $$,
  'each copy has its source''s current content with both dates 365 days later');
SELECT is((SELECT ca.is_practice FROM pair p JOIN institution.assignment ca ON ca.id = p.copy_id
            WHERE p.source_id = pg_temp.id('z4')), true, 'the copy of the practice assignment Z4 is practice');
SELECT is(pg_temp.milestones((SELECT copy_id FROM pair WHERE source_id = pg_temp.id('z1'))),
  pg_temp.milestones(pg_temp.id('z1'), interval '365 days'),
  'the copy of Z1 has its milestones 365 days later, the undated one undated');
SELECT results_eq(
  $$ SELECT version, criteria FROM institution.assignment_rubric_version
      WHERE assignment_id = (SELECT copy_id FROM pair WHERE source_id = pg_temp.id('z1')) $$,
  $$ SELECT 1, criteria FROM institution.assignment_rubric_version WHERE assignment_id = pg_temp.id('z1') $$,
  'the copy of Z1 has Z1''s rubric');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM institution.assignment_groups(%L)',
  (SELECT copy_id FROM pair WHERE source_id = pg_temp.id('z5')))), '0',
  'the copy of the group assignment Z5 has no group: it is an assignment of the whole of K4');
SELECT is((SELECT count(*) FROM institution.assignment_group WHERE assignment_id = pg_temp.id('z5')), 1::bigint,
  'Z5 keeps its group');
SELECT is(pg_temp.student_rows((SELECT array_agg(copy_id) FROM pair)), 0::bigint,
  'no copy has a row about a student: no acknowledgment, extension, deadline per work, state, event, mark or submission');
SELECT is(pg_temp.student_rows(ARRAY[pg_temp.id('copy1'), pg_temp.id('copy2')]), 0::bigint,
  'neither have the single copies');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_assignments() WHERE course_id = {k4} $$),
  '0', 'Ana, a student of K1, gets nothing in K4');

-- 5. The same key again answers the same pairs and writes nothing.
CREATE TEMP TABLE before_replay AS SELECT count(*) AS n, (SELECT count(*) FROM institution.work_milestone) AS m
  FROM institution.assignment;
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k4}', '{key3}', '365'), (SELECT val FROM ref WHERE name = 'pairs'),
  'a replay of the request key answers the same pairs in the same order');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_replay), 'and writes no assignment');
SELECT is((SELECT count(*) FROM institution.work_milestone), (SELECT m FROM before_replay), 'and no milestone');
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k4}', '{key3}', '366'), 'ZD409',
  'the same key with another shift is a conflict');
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k5}', '{key3}', '365'), 'ZD409',
  'the same key with another target is a conflict');
SELECT is(pg_temp.course_copy('vesna', '{k5}', '{k4}', '{key3}', '365'), 'ZD409',
  'the same key with another source is a conflict, though that source has nothing to copy');
INSERT INTO ref VALUES ('z7', '00000000-0000-4000-8000-0000000000a7');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z7'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z7'), 1, 'Naknadni esej', 'Upute.', 'essay', now(), now() + interval '40 days', 'prohibited', '{}',
        'basic', false, pg_temp.id('vesna'));
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k4}', '{key3}', '365'), 'ZD409',
  'a replay after an assignment was added to K1 is a conflict, not one more copy');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_replay) + 1,
  'and writes nothing but the added source assignment');
-- Z7 stays in K1 (a version is never deleted); section 6 counts it.
INSERT INTO ref SELECT 'pairs4', pg_temp.course_copy('marko', '{k2}', '{k4}', '{key4}', '0');
SELECT is((SELECT val FROM ref WHERE name = 'pairs4'), (
  SELECT pg_temp.id('z2')::text || '>' || a.id::text FROM institution.assignment a
   WHERE a.request_id = md5(pg_temp.id('key4')::text || pg_temp.id('z2')::text)::uuid AND a.created_by = pg_temp.id('marko')),
  'Marko, who teaches K2 and K4, copies K2 into K4 without a shift');
SELECT is((SELECT v.due_at FROM institution.assignment a JOIN institution.assignment_version v ON v.assignment_id = a.id
            WHERE a.request_id = md5(pg_temp.id('key4')::text || pg_temp.id('z2')::text)::uuid),
  (SELECT due_at FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z2')),
  'with shift 0 the copy keeps the deadline');
-- An empty source is recorded too: the same key after an assignment was added to it is ZD409.
INSERT INTO ref VALUES ('key10', '00000000-0000-4000-8000-00000000c210'), ('z8', '00000000-0000-4000-8000-0000000000a8');
SELECT is(pg_temp.course_copy('vesna', '{k5}', '{k4}', '{key10}', '0'), 'none',
  'a course without assignments copies nothing');
SELECT is((SELECT cardinality(source_ids) FROM institution.course_copy_request
            WHERE created_by = pg_temp.id('vesna') AND request_id = pg_temp.id('key10')), 0,
  'and the request is recorded with no source assignment');
SELECT is(pg_temp.course_copy('vesna', '{k5}', '{k4}', '{key10}', '0'), 'none', 'its replay answers nothing again');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z8'), pg_temp.id('k5'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z8'), 1, 'Prvi esej K5', 'Upute.', 'essay', now(), now() + interval '9 days', 'prohibited', '{}',
        'basic', false, pg_temp.id('vesna'));
CREATE TEMP TABLE before_empty AS SELECT count(*) AS n FROM institution.assignment;
SELECT is(pg_temp.course_copy('vesna', '{k5}', '{k4}', '{key10}', '0'), 'ZD409',
  'the replay of the empty copy after an assignment was added to K5 is a conflict, not a new copy');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_empty), 'and writes no assignment');
SELECT is((SELECT count(*) FROM institution.assignment
            WHERE request_id = md5(pg_temp.id('key10')::text || pg_temp.id('z8')::text)::uuid), 0::bigint,
  'no copy of the added assignment exists under the derived key');

-- 6. More than 100 course assignments is ZD422.
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT ('00000000-0000-4000-8000-0000000b' || lpad(n::text, 4, '0'))::uuid, pg_temp.id('k1'), pg_temp.id('fak_a'), 1,
       pg_temp.id('vesna')
  FROM generate_series(1, 95) n;
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT ('00000000-0000-4000-8000-0000000b' || lpad(n::text, 4, '0'))::uuid, 1, 'Izmišljeni zadatak ' || n,
       'Upute.', 'essay', now(), now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
  FROM generate_series(1, 95) n;
SELECT is((SELECT count(*) FROM institution.assignment WHERE course_id = pg_temp.id('k1')), 100::bigint, 'K1 has 100 assignments');
SELECT is((SELECT count(*)::text FROM unnest(string_to_array(
  pg_temp.course_copy('vesna', '{k1}', '{k4}', 'gen_random_uuid()', '1'), ','))), '100', '100 are copied');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES ('00000000-0000-4000-8000-0000000b0101', pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES ('00000000-0000-4000-8000-0000000b0101', 1, 'Izmišljeni zadatak 101', 'Upute.', 'essay', now(),
        now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
CREATE TEMP TABLE before_limit AS SELECT count(*) AS n FROM institution.assignment;
SELECT is(pg_temp.course_copy('vesna', '{k1}', '{k4}', 'gen_random_uuid()', '1'), 'ZD422', '101 assignments are ZD422');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_limit), 'and nothing is written');

-- 6b. A milestone that the new deadline would move past the table's range is ZD422, not the
-- table's error that quotes the row; without a new deadline the same copy goes through.
INSERT INTO ref VALUES ('key5', '00000000-0000-4000-8000-00000000c2f5'), ('key6', '00000000-0000-4000-8000-00000000c2f6');
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, due_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z2'), 1, 'Izmišljeni kasni međurok', '9999-12-31T00:00:00Z');
CREATE TEMP TABLE before_range AS SELECT count(*) AS n, (SELECT count(*) FROM institution.work_milestone) AS m
  FROM institution.assignment;
SELECT is(substr(pg_temp.ask('marko', format(
  $$ SELECT institution.copy_assignment({z2}, {k4}, {key5}, NULL, %L::timestamptz) $$,
  (SELECT due_at + interval '30 days' FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z2')))), 1, 5),
  'ZD422', 'a deadline that would move a milestone past the year 9999 is ZD422');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_range), 'and writes no assignment');
SELECT is((SELECT count(*) FROM institution.work_milestone), (SELECT m FROM before_range), 'and no milestone');
-- Without a new deadline the milestone keeps its date, which is past Z2's deadline: that is
-- outside the copy's window as well (6c), so it is ZD422 too and writes nothing.
SELECT is(substr(pg_temp.ask('marko', $$ SELECT institution.copy_assignment({z2}, {k4}, {key6}, NULL, NULL) $$), 1, 5),
  'ZD422', 'without a new deadline a milestone past Z2''s deadline is ZD422 too');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_range), 'and writes no assignment either');

-- 6c. Every milestone of a copy falls in the copy's [opens_at, due_at], the rule of
-- app.replace_assignment_milestones; otherwise the whole call is ZD422 and nothing is written
-- (orchestrator's decision on Ductus#2063). Z1 opens now and is due in 30 days; its dated
-- milestones are in 5 and 15 days.
INSERT INTO ref VALUES ('key7', '00000000-0000-4000-8000-00000000c2f7'), ('key8', '00000000-0000-4000-8000-00000000c2f8'),
  ('key9', '00000000-0000-4000-8000-00000000c2f9');
CREATE TEMP TABLE before_window AS SELECT count(*) AS n, (SELECT count(*) FROM institution.work_milestone) AS m,
  (SELECT count(*) FROM institution.assignment_version) AS v, (SELECT count(*) FROM institution.assignment_rubric_version) AS r
  FROM institution.assignment;
GRANT SELECT ON before_window TO PUBLIC;
SELECT is(substr(pg_temp.ask('vesna', format(
  $$ SELECT institution.copy_assignment({z1}, {k4}, {key7}, %L::timestamptz, NULL) $$, now() + interval '6 days')), 1, 5),
  'ZD422', 'a new opening alone, after Z1''s first milestone, is ZD422');
SELECT is(substr(pg_temp.ask('vesna', format(
  $$ SELECT institution.copy_assignment({z1}, {k4}, {key8}, %L::timestamptz, %L::timestamptz) $$,
  now() + interval '3 days', now() + interval '20 days')), 1, 5),
  'ZD422', 'a narrower window (deadline 10 days earlier takes the first milestone before the new opening) is ZD422');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_window), 'neither writes an assignment');
SELECT is((SELECT count(*) FROM institution.assignment_version), (SELECT v FROM before_window), 'nor a version');
SELECT is((SELECT count(*) FROM institution.assignment_rubric_version), (SELECT r FROM before_window), 'nor a rubric');
SELECT is((SELECT count(*) FROM institution.work_milestone), (SELECT m FROM before_window), 'nor a milestone');
SELECT is((SELECT count(*) FROM institution.assignment WHERE request_id IN (pg_temp.id('key7'), pg_temp.id('key8'))),
  0::bigint, 'no assignment is kept under either key');
-- The window holds its ends: opening exactly at the first milestone, the copy is made.
INSERT INTO ref SELECT 'copy9', pg_temp.ask('vesna', format(
  $$ SELECT institution.copy_assignment({z1}, {k4}, {key9}, %L::timestamptz, NULL) $$,
  (SELECT due_at FROM institution.work_milestone WHERE assignment_id = pg_temp.id('z1') AND position = 1)));
SELECT is(pg_temp.milestones(pg_temp.id('copy9')), pg_temp.milestones(pg_temp.id('z1')),
  'a new opening alone on the first milestone''s date is made, the milestones as they are');

-- 6d. Summer time (Europe/Zagreb): the dates move by calendar days, the local time of day stays,
-- and the milestones move by the same days as the assignment, whatever the session's TimeZone.
-- In 2027 summer time starts on 28 March and ends on 31 October. K6 and K7 (AI prohibited) are
-- Vesna's; ZS opens on 26 March at noon and is due on 27 March at noon, its first milestone at
-- the opening; ZA opens on 29 October at noon and is due on 30 October at noon, its second
-- milestone at the deadline. An elapsed day (23 or 25 hours) would take ZS's first milestone
-- before the copy's opening (ZD422), or ZA's first an hour off.
INSERT INTO ref VALUES ('k6', '00000000-0000-4000-8000-0000000000c6'), ('k7', '00000000-0000-4000-8000-0000000000c7'),
  ('zs', '00000000-0000-4000-8000-0000000000b7'), ('za', '00000000-0000-4000-8000-0000000000b8'),
  ('keyd1', '00000000-0000-4000-8000-00000000d2f1'), ('keyd2', '00000000-0000-4000-8000-00000000d2f2'),
  ('keyd3', '00000000-0000-4000-8000-00000000d2f3'), ('keyd4', '00000000-0000-4000-8000-00000000d2f4');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('k6'), pg_temp.id('fak_a'), 'K6', '2026/2027', 'prohibited', pg_temp.id('iva')),
       (pg_temp.id('k7'), pg_temp.id('fak_a'), 'K7', '2027/2028', 'prohibited', pg_temp.id('iva'));
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k6'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher'),
       (pg_temp.id('k7'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('zs'), pg_temp.id('k6'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')),
       (pg_temp.id('za'), pg_temp.id('k6'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('zs'), 1, 'Izmišljeni proljetni esej', 'Upute.', 'essay', '2027-03-26 12:00 Europe/Zagreb',
        '2027-03-27 12:00 Europe/Zagreb', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna')),
       (pg_temp.id('za'), 1, 'Izmišljeni jesenski esej', 'Upute.', 'essay', '2027-10-29 12:00 Europe/Zagreb',
        '2027-10-30 12:00 Europe/Zagreb', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, due_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('zs'), 1, 'Izmišljena tema', '2027-03-26 12:00 Europe/Zagreb'),
       (pg_temp.id('fak_a'), pg_temp.id('zs'), 2, 'Izmišljeni nacrt', '2027-03-27 09:00 Europe/Zagreb'),
       (pg_temp.id('fak_a'), pg_temp.id('za'), 1, 'Izmišljena tema', '2027-10-29 12:00 Europe/Zagreb'),
       (pg_temp.id('fak_a'), pg_temp.id('za'), 2, 'Izmišljeni nacrt', '2027-10-30 12:00 Europe/Zagreb');
-- An assignment's dates and milestones in local time of Europe/Zagreb.
CREATE FUNCTION pg_temp.zagreb(p_assignment uuid) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT to_char(v.opens_at AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD HH24:MI') || '..'
                 || to_char(v.due_at AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD HH24:MI')
            FROM institution.assignment a JOIN institution.assignment_version v
              ON v.assignment_id = a.id AND v.version_no = a.current_version
           WHERE a.id = p_assignment)
         || ' ' || coalesce((SELECT string_agg(position || '@' || to_char(due_at AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD HH24:MI'),
                                               ';' ORDER BY position)
                               FROM institution.work_milestone WHERE assignment_id = p_assignment), 'none')
$$;
-- The copy of a source assignment that copy_course_assignments made under a key.
CREATE FUNCTION pg_temp.course_copy_of(p_key text, p_source text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM institution.assignment
   WHERE created_by = pg_temp.id('vesna') AND request_id = md5(pg_temp.id(p_key)::text || pg_temp.id(p_source)::text)::uuid
$$;

SET LOCAL TimeZone TO 'Europe/Zagreb';
CREATE TEMP TABLE dst_pairs AS SELECT pg_temp.course_copy('vesna', '{k6}', '{k7}', '{keyd1}', '1') AS pairs;
SELECT is((SELECT pairs FROM dst_pairs),
  format('%s>%s,%s>%s', pg_temp.id('zs'), pg_temp.course_copy_of('keyd1', 'zs'), pg_temp.id('za'), pg_temp.course_copy_of('keyd1', 'za')),
  'in Europe/Zagreb a one-day shift across the start and the end of summer time copies both assignments');
SELECT is(pg_temp.zagreb(pg_temp.course_copy_of('keyd1', 'zs')),
  '2027-03-27 12:00..2027-03-28 12:00 1@2027-03-27 12:00;2@2027-03-28 09:00',
  'across the start of summer time the dates and the milestones keep their local time, the first still at the opening');
SELECT is(pg_temp.zagreb(pg_temp.course_copy_of('keyd1', 'za')),
  '2027-10-30 12:00..2027-10-31 12:00 1@2027-10-30 12:00;2@2027-10-31 12:00',
  'across the end of summer time as well, the second still at the deadline');
-- The session's TimeZone does not change the move: a replay in UTC answers the same pairs (the
-- same dates, or copy_assignment would be ZD409), and a new copy in UTC has the same dates.
SET LOCAL TimeZone TO 'UTC';
SELECT is(pg_temp.course_copy('vesna', '{k6}', '{k7}', '{keyd1}', '1'), (SELECT pairs FROM dst_pairs),
  'a replay of the key in UTC answers the same pairs');
SELECT is(pg_temp.course_copy('vesna', '{k6}', '{k7}', '{keyd2}', '1') IS NOT NULL
          AND pg_temp.zagreb(pg_temp.course_copy_of('keyd2', 'zs')) = pg_temp.zagreb(pg_temp.course_copy_of('keyd1', 'zs'))
          AND pg_temp.zagreb(pg_temp.course_copy_of('keyd2', 'za')) = pg_temp.zagreb(pg_temp.course_copy_of('keyd1', 'za')),
  true, 'a new copy in UTC has the same local dates and milestones as the one in Europe/Zagreb');
-- copy_assignment alone: a deadline one calendar day later moves the milestones by one calendar
-- day; what is left beyond whole days moves them as elapsed time.
INSERT INTO ref SELECT 'copyd3', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zs}, {k7}, {keyd3}, NULL, '2027-03-28 12:00 Europe/Zagreb') $$);
SELECT is(pg_temp.zagreb(pg_temp.id('copyd3')),
  '2027-03-26 12:00..2027-03-28 12:00 1@2027-03-27 12:00;2@2027-03-28 09:00',
  'copy_assignment with a deadline a day later, across the start of summer time, moves the milestones a calendar day');
INSERT INTO ref SELECT 'copyd4', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zs}, {k7}, {keyd4}, NULL, '2027-03-28 14:30 Europe/Zagreb') $$);
SELECT is(pg_temp.zagreb(pg_temp.id('copyd4')),
  '2027-03-26 12:00..2027-03-28 14:30 1@2027-03-27 14:30;2@2027-03-28 11:30',
  'and a deadline a day and two and a half hours later moves them by a calendar day and two and a half hours');

-- 6e. The move keeps the order (Codex on SRV#1133). A local time the new day skips (02:00-03:00 on
-- 28 March 2027) is read an hour later, one it repeats (02:00-03:00 on 31 October 2027) is the
-- later of the two, in standard time, whatever the session's TimeZone. A move that would swap two
-- dates, or bring two different ones together, is ZD422 for the whole call and writes nothing;
-- one that keeps the order is made and its list saves unchanged. K8 to K11 (AI prohibited) are
-- Vesna's; every window is wide enough for rule (a) to hold.
--   ZG (K8): milestones on 27 March at 02:45 and 03:15; a day later 03:45 and 03:15 (swapped).
--   ZF (K9): on 31 October at 02:45 summer time and 02:15 standard time (half an hour later);
--            a day later 02:45 and 02:15 (swapped).
--   ZT (K10): on 31 October at 02:30 summer time and 02:30 standard time; a day later both 02:30.
--   ZO (K10): opens on 31 October at 02:30 summer time, first milestone at 02:30 standard time;
--            a day later both 02:30.
--   ZD (K10): first milestone on 31 October at 02:30 summer time, due at 02:30 standard time;
--            a day later both 02:30.
--   ZK1, ZK2 (K11): 27 March at 02:45 and 04:00 become 03:45 and 04:00 summer time; 30 October
--            at 02:15 and 02:45 become the standard-time 02:15 and 02:45 of 31 October.
INSERT INTO ref VALUES ('k8', '00000000-0000-4000-8000-0000000000c8'), ('k9', '00000000-0000-4000-8000-0000000000c9'),
  ('k10', '00000000-0000-4000-8000-0000000000ca'), ('k11', '00000000-0000-4000-8000-0000000000cb'),
  ('zg', '00000000-0000-4000-8000-0000000000b9'), ('zf', '00000000-0000-4000-8000-0000000000ba'),
  ('zt', '00000000-0000-4000-8000-0000000000bb'), ('zo', '00000000-0000-4000-8000-0000000000bc'),
  ('zk1', '00000000-0000-4000-8000-0000000000bd'), ('zk2', '00000000-0000-4000-8000-0000000000be'),
  ('zd', '00000000-0000-4000-8000-0000000000bf'), ('keye7', '00000000-0000-4000-8000-00000000e2f7'),
  ('keye1', '00000000-0000-4000-8000-00000000e2f1'), ('keye2', '00000000-0000-4000-8000-00000000e2f2'),
  ('keye3', '00000000-0000-4000-8000-00000000e2f3'), ('keye4', '00000000-0000-4000-8000-00000000e2f4'),
  ('keye5', '00000000-0000-4000-8000-00000000e2f5'), ('keye6', '00000000-0000-4000-8000-00000000e2f6');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
SELECT pg_temp.id(c), pg_temp.id('fak_a'), upper(c), '2026/2027', 'prohibited', pg_temp.id('iva')
  FROM unnest(ARRAY['k8', 'k9', 'k10', 'k11']) c;
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id(c), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher'
  FROM unnest(ARRAY['k8', 'k9', 'k10', 'k11']) c;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id(z), pg_temp.id(c), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
  FROM (VALUES ('zg', 'k8'), ('zf', 'k9'), ('zt', 'k10'), ('zo', 'k10'), ('zd', 'k10'), ('zk1', 'k11'), ('zk2', 'k11')) x (z, c);
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
SELECT pg_temp.id(z), 1, 'Izmišljeni esej ' || z, 'Upute.', 'essay', o::timestamptz, d::timestamptz,
       'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
  FROM (VALUES ('zg', '2027-03-20 12:00 Europe/Zagreb', '2027-03-30 12:00 Europe/Zagreb'),
               ('zf', '2027-10-25 12:00 Europe/Zagreb', '2027-11-05 12:00 Europe/Zagreb'),
               ('zt', '2027-10-25 12:00 Europe/Zagreb', '2027-11-05 12:00 Europe/Zagreb'),
               ('zo', '2027-10-31 00:30Z', '2027-11-05 12:00 Europe/Zagreb'),
               ('zd', '2027-10-25 12:00 Europe/Zagreb', '2027-10-31 01:30Z'),
               ('zk1', '2027-03-27 01:00 Europe/Zagreb', '2027-03-27 12:00 Europe/Zagreb'),
               ('zk2', '2027-10-30 01:00 Europe/Zagreb', '2027-10-30 12:00 Europe/Zagreb')) x (z, o, d);
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, due_at)
SELECT pg_temp.id('fak_a'), pg_temp.id(z), p, 'Izmišljena etapa ' || p, d::timestamptz
  FROM (VALUES ('zg', 1, '2027-03-27 02:45 Europe/Zagreb'), ('zg', 2, '2027-03-27 03:15 Europe/Zagreb'),
               ('zf', 1, '2027-10-31 00:45Z'), ('zf', 2, '2027-10-31 01:15Z'),
               ('zt', 1, '2027-10-31 00:30Z'), ('zt', 2, '2027-10-31 01:30Z'),
               ('zo', 1, '2027-10-31 01:30Z'), ('zd', 1, '2027-10-31 00:30Z'),
               ('zk1', 1, '2027-03-27 02:45 Europe/Zagreb'), ('zk1', 2, '2027-03-27 04:00 Europe/Zagreb'),
               ('zk2', 1, '2027-10-30 02:15 Europe/Zagreb'), ('zk2', 2, '2027-10-30 02:45 Europe/Zagreb')) x (z, p, d);
-- The milestones of an assignment, in UTC.
CREATE FUNCTION pg_temp.milestones_utc(p_assignment uuid) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(position || '@' || pg_temp.utc(due_at), ';' ORDER BY position), 'none')
    FROM institution.work_milestone WHERE assignment_id = p_assignment
$$;
SELECT is(pg_temp.milestones_utc(pg_temp.id('zg')), '1@2027-03-27T01:45:00Z;2@2027-03-27T02:15:00Z',
  'ZG''s milestones are half an hour apart, in order');
SELECT is(pg_temp.milestones_utc(pg_temp.id('zf')), '1@2027-10-31T00:45:00Z;2@2027-10-31T01:15:00Z',
  'and so are ZF''s, the first in summer time, the second in standard time');

SET LOCAL TimeZone TO 'Europe/Zagreb';
CREATE TEMP TABLE before_order AS SELECT count(*) AS n, (SELECT count(*) FROM institution.work_milestone) AS m,
  (SELECT count(*) FROM institution.assignment_version) AS v, (SELECT count(*) FROM institution.course_copy_request) AS q
  FROM institution.assignment;
GRANT SELECT ON before_order TO PUBLIC;
SELECT is(pg_temp.course_copy('vesna', '{k8}', '{k7}', '{keye1}', '1'), 'ZD422',
  'a day later across the start of summer time, 02:45 and 03:15 would become 03:45 and 03:15: ZD422');
SELECT is(pg_temp.course_copy('vesna', '{k9}', '{k7}', '{keye2}', '1'), 'ZD422',
  'a day later across the end of summer time, the repeated hour''s 02:45 and 02:15 would swap: ZD422');
SET LOCAL TimeZone TO 'UTC';
SELECT is(pg_temp.course_copy('vesna', '{k8}', '{k7}', '{keye1}', '1'), 'ZD422', 'in UTC as well');
SELECT is(substr(pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zt}, {k7}, {keye3}, '2027-10-26 12:00 Europe/Zagreb', '2027-11-06 12:00 Europe/Zagreb') $$), 1, 5),
  'ZD422', 'two milestones an hour apart in the repeated hour would meet at 02:30 the next day: ZD422 (the window holds them)');
SELECT is(substr(pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zo}, {k7}, {keye4}, '2027-11-01 02:30 Europe/Zagreb', '2027-11-06 12:00 Europe/Zagreb') $$), 1, 5),
  'ZD422', 'a milestone an hour after the opening would meet the opening moved alike: ZD422');
SELECT is(substr(pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zd}, {k7}, {keye7}, '2027-10-26 12:00 Europe/Zagreb', '2027-11-01 02:30 Europe/Zagreb') $$), 1, 5),
  'ZD422', 'a milestone an hour before the deadline would meet the deadline: ZD422 (rule (a) alone allows it)');
SELECT is((SELECT count(*) FROM institution.assignment), (SELECT n FROM before_order), 'none writes an assignment');
SELECT is((SELECT count(*) FROM institution.assignment_version), (SELECT v FROM before_order), 'nor a version');
SELECT is((SELECT count(*) FROM institution.work_milestone), (SELECT m FROM before_order), 'nor a milestone');
SELECT is((SELECT count(*) FROM institution.course_copy_request), (SELECT q FROM before_order), 'nor a request');
-- The same moves, opened earlier (not moved alike), are made: the opening is outside the order.
INSERT INTO ref SELECT 'copye5', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zo}, {k7}, {keye5}, '2027-11-01 01:00 Europe/Zagreb', '2027-11-06 12:00 Europe/Zagreb') $$);
SELECT is(pg_temp.milestones_utc(pg_temp.id('copye5')), '1@2027-11-01T01:30:00Z',
  'an opening not moved alike keeps only rule (a): the milestone moves a calendar day');

-- A move that keeps the order is made: a skipped local time an hour later, a repeated one in
-- standard time.
SELECT is(pg_temp.course_copy('vesna', '{k11}', '{k7}', '{keye6}', '1'),
  format('%s>%s,%s>%s', pg_temp.id('zk1'), pg_temp.course_copy_of('keye6', 'zk1'),
         pg_temp.id('zk2'), pg_temp.course_copy_of('keye6', 'zk2')),
  'a move that keeps the order across either change is made');
SELECT is(pg_temp.milestones_utc(pg_temp.course_copy_of('keye6', 'zk1')), '1@2027-03-28T01:45:00Z;2@2027-03-28T02:00:00Z',
  '02:45, skipped on 28 March, is 03:45 summer time, before 04:00');
SELECT is(pg_temp.milestones_utc(pg_temp.course_copy_of('keye6', 'zk2')), '1@2027-10-31T01:15:00Z;2@2027-10-31T01:45:00Z',
  '02:15 and 02:45, repeated on 31 October, are the standard-time ones, in order');
SELECT is(pg_temp.ask('vesna', format(
  'SELECT count(*)::text FROM app.replace_assignment_milestones(%L::uuid, %L::jsonb)',
  pg_temp.course_copy_of('keye6', c),
  (SELECT jsonb_agg(jsonb_build_object('title', title, 'dueAt', pg_temp.utc(due_at)) ORDER BY position)
     FROM institution.work_milestone WHERE assignment_id = pg_temp.course_copy_of('keye6', c)))),
  '2', format('the teacher saves the list of %s''s copy unchanged', c))
  FROM unnest(ARRAY['zk1', 'zk2']) c;

-- 6f. The rest of a move beyond whole days is elapsed time, whatever the session's TimeZone (Codex
-- on SRV#1134). A deadline moved from 30 October 00:15 to 31 October 23:45 (Europe/Zagreb) is a
-- calendar day and 24 h 30 min of elapsed time, as the end of summer time repeats an hour: a
-- difference of timestamptz would be '1 day 00:30', and its day a calendar day in the session's
-- TimeZone, an hour off in Europe/Zagreb. ZW: due 30 October 00:15, its milestone on 29 October
-- at 12:00 summer time, which moves a calendar day to 30 October 12:00 summer time (10:00Z) and
-- 24 h 30 min on, to 31 October 10:30Z (11:30 standard time). ZV, across the start of summer time:
-- due 27 March 00:15, a deadline of 28 March 23:45 is a calendar day and 22 h 30 min (no day can
-- be left over there); its milestone on 26 March at 12:00 standard time (11:00Z) moves to
-- 27 March 11:00Z and on to 28 March 09:30Z (11:30 summer time). Both moves are over 24 hours, and
-- each copy is made in three TimeZones with its own key: the same instants in every one.
INSERT INTO ref VALUES ('zw', '00000000-0000-4000-8000-0000000000a9'), ('zv', '00000000-0000-4000-8000-0000000000aa');
INSERT INTO ref SELECT 'keyf' || z || n, format('00000000-0000-4000-8000-000000000f%s%s', CASE z WHEN 'w' THEN 'a' ELSE 'b' END, n)::uuid
  FROM unnest(ARRAY['w', 'v']) z, generate_series(1, 3) n;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('zw'), pg_temp.id('k6'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')),
       (pg_temp.id('zv'), pg_temp.id('k6'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                            ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('zw'), 1, 'Izmišljeni esej ZW', 'Upute.', 'essay', '2027-10-25 12:00 Europe/Zagreb',
        '2027-10-30 00:15 Europe/Zagreb', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna')),
       (pg_temp.id('zv'), 1, 'Izmišljeni esej ZV', 'Upute.', 'essay', '2027-03-20 12:00 Europe/Zagreb',
        '2027-03-27 00:15 Europe/Zagreb', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, due_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('zw'), 1, 'Izmišljena tema', '2027-10-29 12:00 Europe/Zagreb'),
       (pg_temp.id('fak_a'), pg_temp.id('zv'), 1, 'Izmišljena tema', '2027-03-26 12:00 Europe/Zagreb');
SELECT is(pg_temp.milestones_utc(pg_temp.id('zw')) || ' ' || pg_temp.milestones_utc(pg_temp.id('zv')),
  '1@2027-10-29T10:00:00Z 1@2027-03-26T11:00:00Z', 'ZW''s and ZV''s milestones as written');
CREATE TEMP TABLE elapsed_rest (z text, tz text, copy uuid);
GRANT SELECT, INSERT ON elapsed_rest TO PUBLIC;
SET LOCAL TimeZone TO 'UTC';
INSERT INTO elapsed_rest SELECT 'zw', 'UTC', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zw}, {k7}, {keyfw1}, NULL, '2027-10-31 23:45 Europe/Zagreb') $$)::uuid;
INSERT INTO elapsed_rest SELECT 'zv', 'UTC', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zv}, {k7}, {keyfv1}, NULL, '2027-03-28 23:45 Europe/Zagreb') $$)::uuid;
SET LOCAL TimeZone TO 'Europe/Zagreb';
INSERT INTO elapsed_rest SELECT 'zw', 'Europe/Zagreb', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zw}, {k7}, {keyfw2}, NULL, '2027-10-31 23:45 Europe/Zagreb') $$)::uuid;
INSERT INTO elapsed_rest SELECT 'zv', 'Europe/Zagreb', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zv}, {k7}, {keyfv2}, NULL, '2027-03-28 23:45 Europe/Zagreb') $$)::uuid;
SET LOCAL TimeZone TO 'America/New_York';
INSERT INTO elapsed_rest SELECT 'zw', 'America/New_York', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zw}, {k7}, {keyfw3}, NULL, '2027-10-31 23:45 Europe/Zagreb') $$)::uuid;
INSERT INTO elapsed_rest SELECT 'zv', 'America/New_York', pg_temp.ask('vesna',
  $$ SELECT institution.copy_assignment({zv}, {k7}, {keyfv3}, NULL, '2027-03-28 23:45 Europe/Zagreb') $$)::uuid;
SET LOCAL TimeZone TO 'UTC';
SELECT is(pg_temp.milestones_utc(e.copy), '1@2027-10-31T10:30:00Z',
  format('in %s, a deadline a day and 23.5 local hours later across the end of summer time moves the milestone by a calendar day and 24 h 30 min', e.tz))
  FROM elapsed_rest e WHERE e.z = 'zw';
SELECT is(pg_temp.milestones_utc(e.copy), '1@2027-03-28T09:30:00Z',
  format('in %s, a deadline a day and 23.5 local hours later across the start of summer time moves the milestone by a calendar day and 22 h 30 min', e.tz))
  FROM elapsed_rest e WHERE e.z = 'zv';
SELECT is((SELECT count(DISTINCT copy) FROM elapsed_rest), 6::bigint, 'six copies, one per key');
-- The rest of the move holds no day or month, which + would add in the session's TimeZone.
SELECT ok(prosrc ~ 'v_rest := make_interval\(secs => extract\(epoch FROM v_due_at\)'
          AND prosrc !~ 'v_rest := v_due_at -',
  'copy_assignment keeps the rest of the move as seconds only')
  FROM pg_proc WHERE oid = 'institution.copy_assignment(uuid,uuid,uuid,timestamptz,timestamptz)'::regprocedure;

-- 7. Races: each source assignment is locked FOR SHARE before it is read, the lock that
-- app.replace_assignment_milestones and a new version wait for (FOR UPDATE), so the checks
-- and the copy see one list of milestones. One session cannot interleave two calls, so this
-- holds the lock statements in the bodies.
SELECT ok(prosrc ~ 'PERFORM 1 FROM institution\.assignment a\s+WHERE a\.id = p_assignment_id[^;]*FOR SHARE;',
  'copy_assignment locks its source assignment FOR SHARE before reading it')
  FROM pg_proc WHERE oid = 'institution.copy_assignment(uuid,uuid,uuid,timestamptz,timestamptz)'::regprocedure;
-- Under READ COMMITTED the set copied is the set that the locking statement took (an assignment
-- published after it is not read unlocked), and the versions are read only for that set.
SELECT ok(prosrc ~ 'SELECT coalesce\(array_agg\(l\.id\), ''\{\}''\)\s+INTO v_ids\s+FROM \(SELECT a\.id FROM institution\.assignment a\s+WHERE a\.course_id = p_source_course[^;]*ORDER BY a\.id\s+FOR SHARE\) l;',
  'copy_course_assignments takes the set it copies from the rows it locks FOR SHARE, by id')
  FROM pg_proc WHERE oid = 'institution.copy_course_assignments(uuid,uuid,uuid,integer)'::regprocedure;
SELECT ok(prosrc ~ 'FOR SHARE\) l;\s+SELECT coalesce\(array_agg\(a\.id ORDER BY v\.due_at, v\.title, a\.id\), ''\{\}''\)[^;]*WHERE a\.id = ANY \(v_ids\)'
          AND prosrc !~ 'JOIN institution\.assignment_version[^;]*WHERE a\.course_id = p_source_course',
  'and reads the versions, by a later statement, of that locked set only')
  FROM pg_proc WHERE oid = 'institution.copy_course_assignments(uuid,uuid,uuid,integer)'::regprocedure;
SELECT ok(position('FOR SHARE' IN prosrc) < position('institution.work_milestone' IN prosrc),
  'copy_assignment takes the lock before it reads the milestones')
  FROM pg_proc WHERE oid = 'institution.copy_assignment(uuid,uuid,uuid,timestamptz,timestamptz)'::regprocedure;

-- 8. Only the application may run it, through the function only.
SELECT is_definer('institution', 'copy_course_assignments', ARRAY['uuid', 'uuid', 'uuid', 'integer'],
  'copy_course_assignments is SECURITY DEFINER');
SELECT is((SELECT proconfig FROM pg_proc WHERE oid = 'institution.copy_course_assignments(uuid,uuid,uuid,integer)'::regprocedure),
  ARRAY['search_path=""'], 'with an empty search_path');
SELECT is_empty(
  $$ SELECT r.rolname FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
                            UNION ALL SELECT 'public') r
      WHERE r.rolname NOT IN ('ductus_app', 'ductus_identity')
        AND CASE WHEN r.rolname = 'public'
                 THEN EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                               WHERE p.oid = 'institution.copy_course_assignments(uuid,uuid,uuid,integer)'::regprocedure
                                 AND x.grantee = 0 AND x.privilege_type = 'EXECUTE')
                 ELSE has_function_privilege(r.rolname, 'institution.copy_course_assignments(uuid,uuid,uuid,integer)', 'EXECUTE') END $$,
  'EXECUTE only for ductus_app (and the owner role)');

SELECT * FROM finish();
ROLLBACK;
