-- NF-A-NOVA-GODINA-SRV (Ductus#2064, c.7606102037): the overview of opening
-- an academic year, institution.admin_year_opening_preview. It only reads:
-- the courses of the year before (name, holder, groups, AI policy) with what
-- confirming would do, and the institution's settings and templates, which
-- carry over unchanged. Nothing about students or works is read; a course the
-- new year already has is not offered for creation again. Confirming creates
-- the courses through institution.admin_create_course and
-- create_seminar_group (server/database/admin-courses.ts); part 6 does the
-- same here and checks the overview afterwards.
-- Every person and course below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(31);

-- The rows of an answer as "name:action" in order.
CREATE FUNCTION pg_temp.rows_of(p_answer text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN p_answer LIKE '{%' THEN (
    SELECT coalesce(string_agg((x ->> 'name') || ':' || (x ->> 'action'), ',' ORDER BY ord), '')
      FROM jsonb_array_elements(p_answer::jsonb -> 'courses') WITH ORDINALITY AS t (x, ord))
  ELSE p_answer END
$$;
CREATE FUNCTION pg_temp.preview(p_actor text, p_year text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_year_opening_preview(%L)::text', p_year))
$$;
CREATE FUNCTION pg_temp.state() RETURNS text
LANGUAGE sql AS $$
  SELECT concat_ws(' ', (SELECT count(*) FROM institution.course), (SELECT count(*) FROM institution.course_member),
                   (SELECT count(*) FROM institution.course_holder), (SELECT count(*) FROM institution.seminar_group))
$$;

-- The year before: K1 (Vesna, two groups with a student in one), a second
-- course whose name reads the same as K1, K2 (Marko; the new year has it
-- already), K5 held by Nina (not a confirmed teacher), K6 without a holder and
-- K7 merged away into K2.
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('iva')),
       (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva'));
INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
VALUES ('00000000-0000-4000-8000-0000000000e1', pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa B', pg_temp.id('vesna')),
       ('00000000-0000-4000-8000-0000000000e2', pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa A', pg_temp.id('vesna'));
INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
VALUES ('00000000-0000-4000-8000-0000000000e1', pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'));
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'k1', '2026/2027', 'encouraged', pg_temp.id('marko')),
       ('00000000-0000-4000-8000-0000000000d5', pg_temp.id('fak_a'), 'K5', '2026/2027', 'prohibited', pg_temp.id('iva')),
       ('00000000-0000-4000-8000-0000000000d6', pg_temp.id('fak_a'), 'K6', '2026/2027', 'encouraged', pg_temp.id('iva')),
       ('00000000-0000-4000-8000-0000000000d7', pg_temp.id('fak_a'), 'K7', '2026/2027', 'encouraged', pg_temp.id('marko')),
       ('00000000-0000-4000-8000-0000000000f2', pg_temp.id('fak_a'), 'K2', '2027/2028', 'prohibited', pg_temp.id('iva'));
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES ('00000000-0000-4000-8000-0000000000d5', pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('iva'));
INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d7', 'opened', NULL, pg_temp.id('marko'), now()),
       (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d7', 'merged', pg_temp.id('k2'), pg_temp.id('iva'), now());
INSERT INTO institution.milestone_template_version (institution_id, version, require_final_stage_approval, milestones, created_by)
VALUES (pg_temp.id('fak_a'), 1, false, '[]', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 2, true, '[]', pg_temp.id('iva')),
       (pg_temp.id('fak_b'), 1, false, '[]', pg_temp.id('lea'));
CREATE TEMP TABLE before AS SELECT pg_temp.state() AS s;

-- 0. The function: SECURITY DEFINER of the identity role, EXECUTE only for the web role.
SELECT row_eq(
  $$ SELECT p.proowner::regrole::text, p.prosecdef FROM pg_proc p
      WHERE p.oid = 'institution.admin_year_opening_preview(text)'::regprocedure $$,
  ROW('ductus_identity'::text, true), 'owned by the identity role, SECURITY DEFINER');
SELECT ok(NOT has_function_privilege('public', 'institution.admin_year_opening_preview(text)', 'EXECUTE')
          AND has_function_privilege('ductus_app', 'institution.admin_year_opening_preview(text)', 'EXECUTE'),
  'EXECUTE for the web role, not for PUBLIC');

-- 1. Only a confirmed administrator.
SELECT is(pg_temp.preview(v.actor, '2027/2028'), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'expired', 'ZD401: not authenticated', 'an expired session is refused'),
  (3, 'vesna', 'ZD403: forbidden', 'a teacher is refused'),
  (4, 'nina', 'ZD403: forbidden', 'an unconfirmed teacher is refused'),
  (5, 'ana', 'ZD403: forbidden', 'a student is refused'),
  (6, 'boris', 'ZD403: forbidden', 'a user without a role is refused')
) AS v (n, actor, answer, what) ORDER BY v.n;

-- 2. Input.
SELECT is(pg_temp.ask('iva', format('SELECT institution.admin_year_opening_preview(%s)::text', v.arg)),
          'ZD422: invalid input', 'Iva: ' || v.what)
FROM (VALUES
  (1, $$ '2027/2029' $$, 'a year of two years'),
  (2, $$ '2027-2028' $$, 'another form'),
  (3, $$ NULL $$, 'no year'),
  (4, $$ '1999/2000' $$, 'a year before 2000')
) AS v (n, arg, what) ORDER BY v.n;

-- 3. The overview.
CREATE TEMP TABLE answer (name text PRIMARY KEY, body jsonb NOT NULL);
INSERT INTO answer SELECT 'first', pg_temp.preview('iva', '2027/2028')::jsonb;
SELECT is(pg_temp.rows_of((SELECT body::text FROM answer WHERE name = 'first')),
  'K1:create,k1:same_name,K2:exists,K5:no_holder,K6:no_holder',
  'the courses of the year before, K7 merged away left out, each with its action');
SELECT is((SELECT body ->> 'academicYear' || ' ' || (body ->> 'sourceYear') FROM answer WHERE name = 'first'),
  '2027/2028 2026/2027', 'the new year and the year before');
SELECT is((SELECT body -> 'courses' -> 0 FROM answer WHERE name = 'first'),
  jsonb_build_object('sourceCourseId', pg_temp.id('k1'), 'name', 'K1', 'aiPolicy', 'partially_allowed',
                     'holderId', pg_temp.id('vesna'), 'groups', '["Grupa A", "Grupa B"]'::jsonb,
                     'action', 'create', 'courseId', NULL),
  'K1 carries its name, AI policy, holder and the names of its groups, and nothing about students');
SELECT is((SELECT body -> 'courses' -> 2 ->> 'courseId' FROM answer WHERE name = 'first'),
  '00000000-0000-4000-8000-0000000000f2', 'K2 names the course the new year already has');
SELECT is((SELECT (body -> 'courses' -> 3 ->> 'holderId') || ' ' || (body -> 'courses' -> 4 -> 'holderId')::text
             FROM answer WHERE name = 'first'),
  pg_temp.id('nina')::text || ' null', 'K5 names Nina, who is no teacher; K6 has no holder');
SELECT is((SELECT body -> 'settings' FROM answer WHERE name = 'first'),
  '{"facultyRules": [], "milestoneTemplate": 2, "workTemplates": []}'::jsonb,
  'the institution''s latest milestone template version, not another institution''s');
SELECT is(pg_temp.state(), (SELECT s FROM before), 'the overview writes nothing');
SELECT is(pg_temp.preview('iva', '2027/2028')::jsonb, (SELECT body FROM answer WHERE name = 'first'),
  'the same overview again');

-- 4. Another institution sees only its own; a year without courses is empty.
SELECT is(pg_temp.rows_of(pg_temp.preview('lea', '2027/2028')), 'K3:no_holder',
  'Lea sees only her institution''s course');
SELECT is((pg_temp.preview('lea', '2027/2028')::jsonb -> 'settings' ->> 'milestoneTemplate'), '1',
  'and her institution''s template');
SELECT is(pg_temp.rows_of(pg_temp.preview('iva', '2030/2031')), '', 'a year before without courses is empty');

-- 5. The holder's role decides at the moment of the overview.
UPDATE institution.institution_role SET revoked_at = now()
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';
SELECT is(pg_temp.rows_of(pg_temp.preview('iva', '2027/2028')),
  'K1:no_holder,k1:same_name,K2:exists,K5:no_holder,K6:no_holder', 'a revoked holder is no_holder');
UPDATE institution.institution_role SET revoked_at = NULL
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher';

-- 6. Confirming as the route does, in one transaction: the overview (its locks),
-- then admin_create_course and create_seminar_group for K1.
SELECT is(pg_temp.ask('iva', format($$
  SELECT (SELECT jsonb_array_length(p -> 'courses') FROM institution.admin_year_opening_preview('2027/2028') p)
         || ':' || (SELECT count(*) FROM (
              SELECT institution.create_seminar_group(c.id, g)
                FROM (SELECT institution.admin_create_course('K1', '2027/2028', 'partially_allowed', %L) AS id) c,
                     unnest(ARRAY['Grupa A', 'Grupa B']) AS g) made) $$, pg_temp.id('vesna'))),
  '5:2', 'K1 and its two groups are created by the existing functions');
CREATE TEMP TABLE made AS SELECT id FROM institution.course WHERE name = 'K1' AND academic_year = '2027/2028';
SELECT is((SELECT count(*) FROM made), 1::bigint, 'one K1 in the new year');
SELECT bag_eq($$ SELECT m.user_id, m.role FROM institution.course_member m WHERE m.course_id = (SELECT id FROM made) $$,
  format($$ VALUES (%L::uuid, 'teacher') $$, pg_temp.id('vesna')),
  'its only member is its holder: no student is copied');
SELECT is((SELECT count(*) FROM institution.seminar_group_member m WHERE m.course_id = (SELECT id FROM made))
          + (SELECT count(*) FROM institution.assignment a WHERE a.course_id = (SELECT id FROM made))
          + (SELECT count(*) FROM institution.course_enrollment_code e WHERE e.course_id = (SELECT id FROM made)),
  0::bigint, 'no group member, assignment or enrolment code');
INSERT INTO answer SELECT 'after', pg_temp.preview('iva', '2027/2028')::jsonb;
SELECT is(pg_temp.rows_of((SELECT body::text FROM answer WHERE name = 'after')),
  'K1:exists,k1:exists,K2:exists,K5:no_holder,K6:no_holder',
  'afterwards K1 and its namesake are exists, so confirming again creates nothing');
SELECT is((SELECT body -> 'courses' -> 0 ->> 'courseId' FROM answer WHERE name = 'after'),
  (SELECT id::text FROM made), 'K1 names the course just made');

-- 7. A teacher's opening of the same name is offered the new course, not a second one.
SELECT is(pg_temp.ask('marko', $$ SELECT outcome || ' ' || course_name
                                    FROM institution.teacher_open_course('k1', '2027/2028', 'encouraged') $$),
  'existing K1', 'a teacher opening k1 in the new year is offered K1');

SELECT * FROM finish();
ROLLBACK;
