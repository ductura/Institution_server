-- PLAN-MENTORSTVO (migration 20261227970000): the plan of steps of a mentored
-- work, whose assignment has no course. The student of the active mentorship
-- reads and writes it and gets the basis of the automatic plan; everybody else
-- gets no row, as for a course assignment (359). Personas of institution.inc
-- and mentorship.inc, all invented: Marko mentors Ana's thesis zm1; Vesna's
-- mentorship of Dora's thesis zm2 has ended; Nina, whose teacher role nobody
-- confirmed, mentors Boris's thesis zm3. Z1 is the assignment of K1, with Ana
-- and Dora; Tomo is a student of fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
\ir fixtures/mentorship.inc
SELECT no_plan();

-- The three calls on one assignment: what the caller reads, writes at version
-- p_version (one step named after them), and gets as the basis.
CREATE FUNCTION pg_temp.plan_of(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce((SELECT jsonb_array_length(s.steps) || ''@'' || s.state_version FROM institution.student_task_plan(%s) s), ''no row'')', p_assignment))
$$;
CREATE FUNCTION pg_temp.write_of(p_actor text, p_assignment text, p_version bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce((SELECT w.status || ''@'' || w.state_version FROM institution.set_student_task_plan(%s, %s, %L) w), ''no row'')',
    p_assignment, p_version, jsonb_build_array(jsonb_build_object('id', p_actor, 'text', 'Korak', 'done', false))))
$$;
CREATE FUNCTION pg_temp.basis_of(p_actor text, p_assignment text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce((SELECT concat_ws(''|'', coalesce(b.word_min::text, ''-''), coalesce(b.word_max::text, ''-''), b.due_at = institution.fixture_due(%1$s), b.today = (now() AT TIME ZONE ''Europe/Zagreb'')::date) FROM institution.student_task_plan_basis(%1$s) b), ''no row'')', p_assignment))
$$;
-- The effective deadline as the fixtures know it, readable by the caller's role.
CREATE FUNCTION institution.fixture_due(p_assignment uuid) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT greatest(v.due_at, (SELECT max(e.due_at) FROM institution.deadline_extension e WHERE e.assignment_id = a.id))
    FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version WHERE a.id = p_assignment
$$;
GRANT EXECUTE ON FUNCTION institution.fixture_due(uuid) TO PUBLIC;
-- The word range comes with version 2: a version is never changed.
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, word_min, word_max, created_by)
SELECT v.assignment_id, 2, v.title, v.instructions, v.work_type, v.opens_at, v.due_at + interval '1 day',
       v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, 9000, 15000, v.created_by
  FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('zm1');
UPDATE institution.assignment SET current_version = 2 WHERE id = pg_temp.id('zm1');
INSERT INTO institution.deadline_extension (institution_id, assignment_id, student_id, previous_due_at, due_at, reason_id, created_by)
SELECT pg_temp.id('fak_a'), v.assignment_id, pg_temp.id('ana'), v.due_at, v.due_at + interval '7 days', 'justified', pg_temp.id('marko')
  FROM institution.assignment_version v WHERE v.assignment_id = pg_temp.id('zm1') AND v.version_no = 2;

-- What a plan must never move: the assignments, their versions and extensions, the works and their submissions.
CREATE FUNCTION pg_temp.untouched() RETURNS text LANGUAGE sql AS $$
  SELECT md5(concat_ws('#',
    (SELECT string_agg(to_jsonb(a)::text, ',' ORDER BY a.id) FROM institution.assignment a),
    (SELECT string_agg(to_jsonb(v)::text, ',' ORDER BY v.assignment_id, v.version_no) FROM institution.assignment_version v),
    (SELECT count(*) FROM institution.deadline_extension),
    (SELECT count(*) FROM evidence.document), (SELECT count(*) FROM evidence.segment)))
$$;
CREATE TEMP TABLE before AS SELECT pg_temp.untouched() AS digest;

-- 1. The privileges of the new call: the web role alone.
SELECT is(
  (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['ductus_app', 'ductus_auth', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_test_stranger', 'public']) r
    WHERE has_function_privilege(r, 'institution.student_task_plan_basis(uuid)', 'EXECUTE')),
  'ductus_app', 'only ductus_app calls student_task_plan_basis');
SELECT ok((SELECT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']
             FROM pg_proc p WHERE p.oid = 'institution.student_task_plan_basis(uuid)'::regprocedure),
  'it is a SECURITY DEFINER function of the identity role with an empty search_path');

-- 2. The student of the active mentorship.
SELECT is(pg_temp.plan_of('ana', '{zm1}'), '0@0', 'Ana reads a plan never written of her thesis');
SELECT is(pg_temp.write_of('ana', '{zm1}', 0), 'ok@1', 'and writes it');
SELECT is(pg_temp.write_of('ana', '{zm1}', 0), 'conflict@1', 'a second first write is a conflict');
SELECT is(pg_temp.write_of('ana', '{zm1}', 1), 'ok@2', 'a write at the version read is kept');
SELECT is(pg_temp.plan_of('ana', '{zm1}'), '1@2', 'and read back');
SELECT is(pg_temp.basis_of('ana', '{zm1}'), '9000|15000|t|t', 'the basis is the word range of the current version, the extended deadline and today');
SELECT is(pg_temp.basis_of('boris', '{zm3}'), '-|-|t|t', 'a work without a word range has a basis without one');
SELECT is(pg_temp.plan_of('boris', '{zm3}'), '0@0', 'the plan is the student''s also while the mentor''s teacher role is not in force');

-- 3. Everybody else: no row from any of the three calls.
INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at,
                                             proposed_at, decision, decided_at, decided_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() - interval '9 days', now() - interval '3 days', now() - interval '10 days', 'confirmed', now() - interval '9 days', pg_temp.id('iva'));
SELECT is(pg_temp.plan_of('vesna', '{zm1}') || ', ' || pg_temp.write_of('vesna', '{zm1}', 0) || ', ' || pg_temp.basis_of('vesna', '{zm1}'),
          'no row, no row, no row', 'a former substitute of the mentor');
INSERT INTO institution.mentor_substitution (institution_id, mentorship_id, mentor_id, substitute_id, starts_at, ends_at,
                                             decision, decided_at, decided_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ms1'), pg_temp.id('marko'), pg_temp.id('vesna'),
        now() - interval '1 hour', now() + interval '2 days', 'confirmed', now(), pg_temp.id('iva'));
SELECT is(pg_temp.plan_of(c.actor, c.assignment) || ', ' || pg_temp.write_of(c.actor, c.assignment, c.version) || ', ' || pg_temp.basis_of(c.actor, c.assignment),
          'no row, no row, no row', c.why)
FROM (VALUES
  ('marko', '{zm1}', 0, 'the mentor of the work'),
  ('marko', '{zm1}', 2, 'the mentor at the version kept'),
  ('vesna', '{zm1}', 0, 'the live substitute of the mentor'),
  ('nina', '{zm1}', 0, 'a teacher without a relation'),
  ('iva', '{zm1}', 0, 'the administrator of the institution'),
  ('dora', '{zm1}', 0, 'another student of the institution'),
  ('boris', '{zm1}', 0, 'a student with an active mentorship of his own'),
  ('ana', '{zm3}', 0, 'and the other way round'),
  ('tomo', '{zm1}', 0, 'a student of another institution'),
  ('dora', '{zm2}', 0, 'the student of a mentorship that ended'),
  ('vesna', '{zm2}', 0, 'the mentor of a mentorship that ended'),
  ('ana', '''00000000-0000-4000-8000-00000000ffff''', 0, 'an unknown assignment'),
  ('ana', 'NULL', 0, 'a null assignment')
) AS c (actor, assignment, version, why);
-- The shape is looked at first, on every assignment alike: it says nothing of whose it is.
SELECT is(pg_temp.ask(c.actor, format('SELECT count(*)::text FROM institution.set_student_task_plan(%s, 0, ''{}'')', c.assignment)),
          'ZD422: invalid input', 'a malformed plan of ' || c.actor || ' on ' || c.assignment)
FROM (VALUES ('ana', '{zm1}'), ('dora', '{zm1}'), ('marko', '{zm1}'), ('ana', '{zm3}'),
             ('ana', '''00000000-0000-4000-8000-00000000ffff''')) AS c (actor, assignment);
SELECT is(pg_temp.plan_of('anon', '{zm1}'), 'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.write_of('anon', '{zm1}', 0), 'ZD401: not authenticated', 'and the write');
SELECT matches(pg_temp.basis_of('anon', '{zm1}'), '^ZD401', 'and the basis');
SELECT is((SELECT string_agg(p.name || '@' || u.state_version, ',') FROM institution.student_task_plan u JOIN person p ON p.id = u.student_id),
  'ana@2', 'no refused call wrote a row or moved Ana''s');

-- 4. A course assignment is as before, and its plan is apart from the thesis.
SELECT is(pg_temp.plan_of('ana', '{z1}'), '0@0', 'Ana''s plan of Z1 is its own');
SELECT is(pg_temp.write_of('ana', '{z1}', 0), 'ok@1', 'and written on its own');
SELECT is(pg_temp.untouched(), (SELECT digest FROM before), 'no plan moved an assignment, a deadline or a work');
SELECT is(pg_temp.basis_of('dora', '{z1}'), pg_temp.basis_of('ana', '{z1}'), 'students of one course get the same basis');
SELECT isnt(pg_temp.basis_of('dora', '{z1}'), 'no row', 'and get one');
SELECT is(pg_temp.basis_of('vesna', '{z1}'), 'no row', 'the teacher of the course gets none');
SELECT is(pg_temp.basis_of('ana', '{z2}'), 'no row', 'nor does a student of another course');
SELECT is(pg_temp.basis_of(s.actor, '{z1}'), (SELECT pg_temp.ask(s.actor,
    $$ SELECT concat_ws('|', coalesce(w.word_min::text, '-'), coalesce(w.word_max::text, '-'), w.due_at = institution.fixture_due({z1}), w.today = (now() AT TIME ZONE 'Europe/Zagreb')::date) FROM institution.student_writing_pace({z1}) w $$)),
  'the basis of a course assignment is that of the writing pace')
  FROM (VALUES ('ana')) AS s (actor);

INSERT INTO institution.deadline_extension (institution_id, assignment_id, student_id, previous_due_at, due_at, reason_id, created_by)
SELECT pg_temp.id('fak_a'), v.assignment_id, pg_temp.id('dora'), v.due_at, v.due_at + interval '7 days', 'justified', pg_temp.id('vesna')
  FROM institution.assignment a JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
 WHERE a.id = pg_temp.id('z1');
SELECT is(split_part(pg_temp.basis_of('dora', '{z1}'), '|', 3) || split_part(pg_temp.basis_of('ana', '{z1}'), '|', 3), 'tf',
  'an extension of Dora moves her deadline and not Ana''s');

-- 5. The mentor's teacher role ends: the plan stays the student's, the mentor still has nothing.
UPDATE institution.institution_role SET revoked_at = now() WHERE user_id = pg_temp.id('marko') AND role = 'teacher';
SELECT is(pg_temp.plan_of('ana', '{zm1}') || ', ' || pg_temp.write_of('ana', '{zm1}', 2), '1@2, ok@3', 'Ana goes on without the mentor''s role');
SELECT is(pg_temp.plan_of('marko', '{zm1}') || ', ' || pg_temp.write_of('marko', '{zm1}', 3), 'no row, no row', 'and Marko has nothing');
SELECT is(pg_temp.plan_of('vesna', '{zm1}'), 'no row', 'nor has his substitute');

-- 6. The mentorship ends: the plan closes, and stays as it was.
UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.plan_of('ana', '{zm1}') || ', ' || pg_temp.write_of('ana', '{zm1}', 3) || ', ' || pg_temp.basis_of('ana', '{zm1}'),
  'no row, no row, no row', 'after the mentorship ended Ana gets no row');
SELECT is((SELECT u.state_version FROM institution.student_task_plan u WHERE u.assignment_id = pg_temp.id('zm1')), 3::bigint,
  'and what she had written is unchanged');
-- A new mentorship by the same mentor is another assignment, with a plan of its own.
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('ms4'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'master_thesis');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO institution.assignment (id, mentorship_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('zm4'), pg_temp.id('ms4'), pg_temp.id('fak_a'), 1, pg_temp.id('marko'));
INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
  ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('zm4'), 1, 'ZM4', 'Upute za izmišljeni mentorski rad.', 'master_thesis', now() - interval '9 days', now() - interval '2 days',
        'prohibited', '{}', 'basic', false, pg_temp.id('marko'));
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.plan_of('ana', '{zm4}') || ', ' || pg_temp.plan_of('ana', '{zm1}'), '0@0, no row', 'the new mentorship starts with an empty plan, the old one stays closed');
SELECT is(pg_temp.basis_of('ana', '{zm4}'), '-|-|t|t', 'a deadline that has passed is answered as it is');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.plan_of('ana', '{z1}') || ', ' || pg_temp.basis_of('ana', '{z1}'), 'no row, no row', 'and out of the course none of Z1');


SELECT * FROM finish();
ROLLBACK;
