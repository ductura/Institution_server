-- IDN-17-SRV: a person who is a student and holds a teacher role gets a mentor
-- as any student does. app.open_mentorship asks for the student status of the
-- login (identity.student_affiliation), not for the absence of a teacher role;
-- the approval of a request and the administrator's transfer are tested for
-- the same person. Nobody mentors oneself on any of the three paths.
-- Synthetic fixtures only: every person, work and topic below is invented.
--
--   marko  teacher and student        vesna, nina, petra  teacher, no student status
--   dora   neither teacher nor, since the last login, student
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();
SET CONSTRAINTS ALL DEFERRED;

DELETE FROM identity.student_affiliation
 WHERE user_id IN (pg_temp.id('vesna'), pg_temp.id('nina'), pg_temp.id('petra'), pg_temp.id('dora'));
UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now()
 WHERE user_id = pg_temp.id('nina') AND role = 'teacher';
INSERT INTO institution.faculty_work_rule (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed)
VALUES (pg_temp.id('fak_a'), 'doctoral_thesis', 'prohibited', '{}', 'basic', false);
INSERT INTO institution.faculty_rule_version (institution_id, work_type, version_no, ai_policy, ai_purposes,
                                              evidence_profile, import_allowed, origin)
VALUES (pg_temp.id('fak_a'), 'doctoral_thesis', 1, 'prohibited', '{}', 'basic', false, 'operator');

-- 1. The teacher opens.
SELECT is(pg_temp.ask(c.actor, format($$ SELECT app.open_mentorship({%s}, 'doctoral_thesis', NULL) $$, c.student)),
  'ZD403: forbidden', c.label)
FROM (VALUES
  ('marko', 'marko', 'a teacher who is also a student opens none for oneself'),
  ('vesna', 'nina', 'a teacher without the student status is no student'),
  ('vesna', 'dora', 'an account whose last login gave no student status is no student'),
  ('vesna', 'tomo', 'a student of another institution reads as none'),
  ('petra', 'marko', 'a teacher of another institution opens none'),
  ('ana', 'marko', 'a student opens none'),
  ('iva', 'marko', 'the administrator opens none')
) AS c (actor, student, label);
SELECT matches(pg_temp.ask('anon', $$ SELECT app.open_mentorship({marko}, 'doctoral_thesis', NULL) $$), '^ZD401',
  'opening without a session is not signed in');
SELECT is((SELECT count(*)::integer FROM institution.mentorship_opening), 0, 'no refusal wrote an opening');

INSERT INTO ref SELECT 'mo', pg_temp.ask('vesna',
  $$ SELECT app.open_mentorship({marko}, 'doctoral_thesis', 'Izmišljena tema o oborinama') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'mo'), '^[0-9a-f-]{36}$',
  'Vesna opens a doctoral mentorship for Marko, who also teaches');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.open_mentorship({marko}, 'doctoral_thesis', NULL) $$), 'ZD409: conflict',
  'one open mentorship of a kind, as for any student');

-- 2. The student side of the same person, and of nobody else.
SELECT is(pg_temp.ask(c.actor, $$ SELECT count(*) FROM app.student_mentorships() WHERE mentorship_id = {mo} $$), c.result, c.label)
FROM (VALUES
  ('marko', '1', 'Marko reads his mentorship'),
  ('ana', '0', 'another student does not'),
  ('tomo', '0', 'a student of another institution does not'),
  ('vesna', 'ZD403: forbidden', 'a teacher without the student status has no student side'),
  ('petra', 'ZD403: forbidden', 'nor has one of another institution')
) AS c (actor, result, label);
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM institution.student_mentored_assignments() s
    JOIN app.student_mentorships() m ON m.assignment_id = s.assignment_id WHERE m.mentorship_id = {mo} $$), '1',
  'the work of the mentorship is among his assignments');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(topic, ',') FROM institution.list_mentorship_notifications(NULL) $$),
  'Izmišljena tema o oborinama', 'and he is told');

-- 3. A request of the same person and its approval.
SELECT is(pg_temp.ask('marko', $$ SELECT institution.request_mentorship({marko}, 'bachelor_thesis') $$), 'ZD403: forbidden',
  'Marko asks himself for no mentorship');
INSERT INTO ref SELECT 'rq', pg_temp.ask('marko', $$ SELECT institution.request_mentorship({vesna}, 'bachelor_thesis') $$);
SELECT is(pg_temp.ask(c.actor, $$ SELECT coalesce(string_agg(state, ','), 'none') FROM app.student_mentorship_requests()
    WHERE request_id = {rq} $$), c.result, c.label)
FROM (VALUES
  ('marko', 'requested', 'Marko reads his own request'),
  ('ana', 'none', 'another student does not'),
  ('tomo', 'none', 'a student of another institution does not'),
  ('vesna', 'ZD403: forbidden', 'a teacher without the student status has no own requests')
) AS c (actor, result, label);
SELECT is(pg_temp.ask(c.actor, $$ SELECT app.approve_mentorship_request_once({rq}) $$), 'ZD403: forbidden', c.label)
FROM (VALUES
  ('marko', 'the teacher role does not let Marko approve his own request'),
  ('nina', 'a teacher who was not asked approves none'),
  ('petra', 'a teacher of another institution approves none'),
  ('ana', 'a student approves none')
) AS c (actor, label);
INSERT INTO ref SELECT 'mr', pg_temp.ask('vesna', $$ SELECT app.approve_mentorship_request_once({rq}) $$);
SELECT is(pg_temp.ask('marko', $$ SELECT format('%s|%s', mentor_id = {vesna}, opened_by) FROM app.student_mentorships()
    WHERE mentorship_id = {mr} $$), 't|request', 'Vesna approves and Marko reads the mentorship');

-- 4. The administrator's transfer.
SELECT is(pg_temp.ask('iva', 'SELECT mentorships::text FROM app.transfer_mentorships({vesna}, {marko})'), 'ZD422: invalid input',
  'Marko''s own mentorships do not move to Marko');
SELECT is((SELECT count(*)::integer FROM institution.mentorship
            WHERE student_id = pg_temp.id('marko') AND mentor_id = pg_temp.id('vesna') AND ended_at IS NULL), 2,
  'and both stay with Vesna');
SELECT is(pg_temp.ask('iva', 'SELECT mentorships::text FROM app.transfer_mentorships({vesna}, {nina})'), '2',
  'they move to another teacher');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) FROM app.student_mentorships() WHERE mentor_id = {nina} $$), '2',
  'and Marko reads the new mentor');
SELECT is(pg_temp.ask('iva', 'SELECT mentorships::text FROM app.transfer_mentorships({marko}, {vesna})'), '1',
  'what Marko mentors moves as his work as a mentor');
SELECT is((SELECT count(*)::integer FROM institution.mentorship
            WHERE student_id = pg_temp.id('marko') AND mentor_id = pg_temp.id('nina') AND ended_at IS NULL), 2,
  'and leaves his own mentorships as a student alone');

-- 5. The status of the last login decides, on every call.
DELETE FROM identity.student_affiliation WHERE user_id = pg_temp.id('marko');
SELECT is(pg_temp.ask('marko', 'SELECT count(*) FROM app.student_mentorships()'), 'ZD403: forbidden',
  'without the student status Marko is a teacher only');
SELECT is(pg_temp.ask('marko', 'SELECT count(*) FROM app.student_mentorship_requests()'), 'ZD403: forbidden',
  'in both reads');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.open_mentorship({marko}, 'master_thesis', NULL) $$), 'ZD403: forbidden',
  'and no new mentorship opens for him');

SELECT * FROM finish();
ROLLBACK;
