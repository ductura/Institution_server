-- NF-A-NOVA-GODINA-SRV (Ductus#2064): an administrator opens an academic year.
-- The draft carries the courses of the year before (name, holder, groups, AI
-- policy) and the institution's settings and templates; confirming creates the
-- courses. Nothing about students or works is copied, an existing course of
-- the same year and name is not duplicated, and both steps are idempotent.
-- Every person and course below is invented (fixtures/institution.inc).
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT plan(49);

-- The rows of an answer as "name:action" in order.
CREATE FUNCTION pg_temp.rows_of(p_answer text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN p_answer LIKE '{%' THEN (
    SELECT string_agg((x ->> 'name') || ':' || (x ->> 'action'), ',' ORDER BY ord)
      FROM jsonb_array_elements(p_answer::jsonb -> 'courses') WITH ORDINALITY AS t (x, ord))
  ELSE p_answer END
$$;
CREATE FUNCTION pg_temp.prepare(p_actor text, p_year text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_prepare_year_opening(%L)::text', p_year))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_id text, p_revision integer) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.admin_confirm_year_opening(%L, %s)::text', p_id, p_revision))
$$;
CREATE FUNCTION pg_temp.courses(p_year text) RETURNS bigint
LANGUAGE sql AS $$ SELECT count(*) FROM institution.course WHERE academic_year = p_year $$;
CREATE TEMP TABLE answer (name text PRIMARY KEY, body jsonb NOT NULL);
GRANT SELECT ON answer TO PUBLIC;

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
VALUES (pg_temp.id('fak_a'), 1, false, '[]', pg_temp.id('iva'));

-- 0. Catalogue: owner, forced RLS, only the owner's policy, no privilege for the web role.
SELECT row_eq(
  format($$ SELECT relowner::regrole::text, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = %L::regclass $$, t),
  ROW('ductus_identity'::text, true, true), t || ': owned by the identity role, RLS enabled and forced')
FROM unnest(ARRAY['institution.year_opening', 'institution.year_opening_course']) AS t;
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
  CROSS JOIN unnest(ARRAY['institution.year_opening', 'institution.year_opening_course']) AS t
  WHERE has_table_privilege(r, t, p)
), 'no other role reads or writes the openings directly');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM institution.year_opening'),
  '42501: permission denied for table year_opening', 'the web role cannot read an opening directly');

-- 1. Only a confirmed administrator.
SELECT is(pg_temp.prepare(v.actor, '2027/2028'), v.answer, v.actor || ': ' || v.what)
FROM (VALUES
  (1, 'anon', 'ZD401: not authenticated', 'without a session is refused'),
  (2, 'expired', 'ZD401: not authenticated', 'an expired session is refused'),
  (3, 'vesna', 'ZD403: forbidden', 'a teacher is refused'),
  (4, 'nina', 'ZD403: forbidden', 'an unconfirmed teacher is refused'),
  (5, 'ana', 'ZD403: forbidden', 'a student is refused')
) AS v (n, actor, answer, what) ORDER BY v.n;

-- 2. Input.
SELECT is(pg_temp.ask('iva', format('SELECT institution.admin_prepare_year_opening(%s)::text', v.arg)),
          'ZD422: invalid input', 'Iva: ' || v.what)
FROM (VALUES
  (1, $$ '2027/2029' $$, 'a year of two years'),
  (2, $$ '2027-2028' $$, 'another form'),
  (3, $$ NULL $$, 'no year'),
  (4, $$ '1999/2000' $$, 'a year before 2000')
) AS v (n, arg, what) ORDER BY v.n;
SELECT is((SELECT count(*) FROM institution.year_opening), 0::bigint, 'the refused calls wrote nothing');

-- 3. The draft.
INSERT INTO answer SELECT 'first', pg_temp.prepare('iva', '2027/2028')::jsonb;
SELECT is(pg_temp.rows_of((SELECT body::text FROM answer WHERE name = 'first')),
  'K1:create,k1:same_name,K2:exists,K5:no_holder,K6:no_holder',
  'the courses of the year before, K7 merged away left out, each with its action');
SELECT is((SELECT body ->> 'state' || ' ' || (body ->> 'revision') || ' ' || (body ->> 'sourceYear') || ' '
                  || (body -> 'previousSettings')::text FROM answer WHERE name = 'first'),
  'draft 1 2026/2027 null', 'a draft, revision 1, from 2026/2027, no earlier opening');
SELECT is((SELECT body -> 'courses' -> 0 FROM answer WHERE name = 'first'),
  jsonb_build_object('sourceCourseId', pg_temp.id('k1'), 'name', 'K1', 'aiPolicy', 'partially_allowed',
                     'holderId', pg_temp.id('vesna'), 'groups', '["Grupa A", "Grupa B"]'::jsonb,
                     'action', 'create', 'courseId', NULL),
  'K1 carries its name, AI policy, holder and the names of its groups');
SELECT is((SELECT body -> 'courses' -> 2 ->> 'courseId' FROM answer WHERE name = 'first'),
  '00000000-0000-4000-8000-0000000000f2', 'K2 names the course the new year already has');
SELECT is((SELECT body -> 'settings' ->> 'milestoneTemplate' FROM answer WHERE name = 'first'), '1',
  'the draft holds the latest milestone template version');
SELECT is((SELECT count(*) FROM institution.course_member m JOIN institution.course c ON c.id = m.course_id
            WHERE c.academic_year = '2027/2028'), 0::bigint, 'preparing creates no course and no member');

-- 4. Preparing again with nothing changed is the same draft.
SELECT is(pg_temp.prepare('iva', '2027/2028')::jsonb, (SELECT body FROM answer WHERE name = 'first'),
  'the same draft again, nothing written');
SELECT is((SELECT count(*) FROM institution.year_opening), 1::bigint, 'one opening only');

-- 5. Another institution.
SELECT is(pg_temp.rows_of(pg_temp.prepare('lea', '2027/2028')), 'K3:no_holder',
  'Lea''s draft has only her institution''s course');
SELECT is(pg_temp.confirm('lea', (SELECT body ->> 'openingId' FROM answer WHERE name = 'first'), 1),
  'ZD404: not found', 'Lea cannot confirm Iva''s opening');
SELECT is(pg_temp.confirm('iva', pg_temp.id('nobody')::text, 1), 'ZD404: not found', 'an unknown opening');
SELECT is(pg_temp.confirm('vesna', (SELECT body ->> 'openingId' FROM answer WHERE name = 'first'), 1),
  'ZD403: forbidden', 'a teacher cannot confirm');

-- 6. A change since: K6 gets a holder, so the draft is replaced.
INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
VALUES ('00000000-0000-4000-8000-0000000000d6', pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva'));
INSERT INTO answer SELECT 'second', pg_temp.prepare('iva', '2027/2028')::jsonb;
SELECT is((SELECT (body ->> 'revision') || ' ' || pg_temp.rows_of(body::text) FROM answer WHERE name = 'second'),
  '2 K1:create,k1:same_name,K2:exists,K5:no_holder,K6:create', 'revision 2 and K6 is created');
SELECT is((SELECT body ->> 'openingId' FROM answer WHERE name = 'second'),
          (SELECT body ->> 'openingId' FROM answer WHERE name = 'first'), 'the same opening');

-- 7. Confirming.
SELECT is(pg_temp.confirm('iva', (SELECT body ->> 'openingId' FROM answer WHERE name = 'first'), 1),
  'ZD409: conflict', 'a revision replaced since is not confirmed');
SELECT is(pg_temp.courses('2027/2028'), 1::bigint, 'nothing was created');
INSERT INTO answer SELECT 'confirmed', pg_temp.confirm('iva', (SELECT body ->> 'openingId' FROM answer WHERE name = 'second'), 2)::jsonb;
SELECT is((SELECT body ->> 'state' FROM answer WHERE name = 'confirmed'), 'confirmed', 'confirmed');
SELECT ok((SELECT body ->> 'confirmedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$' FROM answer WHERE name = 'confirmed'),
  'confirmedAt is an instant');
SELECT is(pg_temp.courses('2027/2028'), 3::bigint, 'K1 and K6 were created, K2 not again');
CREATE TEMP TABLE made AS
  SELECT (x ->> 'courseId')::uuid AS id, x ->> 'name' AS name
    FROM answer, jsonb_array_elements(body -> 'courses') AS x
   WHERE answer.name = 'confirmed' AND x ->> 'action' = 'create';
SELECT bag_eq($$ SELECT c.name, c.academic_year, c.ai_policy, c.created_by FROM institution.course c JOIN made USING (id) $$,
  format($$ VALUES ('K1', '2027/2028', 'partially_allowed', %L::uuid), ('K6', '2027/2028', 'encouraged', %L::uuid) $$,
         pg_temp.id('iva'), pg_temp.id('iva')),
  'the new courses: name and AI policy of the old, created by the administrator');
SELECT bag_eq($$ SELECT made.name, m.user_id, m.role FROM institution.course_member m JOIN made ON made.id = m.course_id $$,
  format($$ VALUES ('K1', %L::uuid, 'teacher'), ('K6', %L::uuid, 'teacher') $$, pg_temp.id('vesna'), pg_temp.id('marko')),
  'the only member of each is its holder, as a teacher: no student is copied');
SELECT bag_eq($$ SELECT made.name, h.user_id, h.assigned_by FROM institution.course_holder h JOIN made ON made.id = h.course_id $$,
  format($$ VALUES ('K1', %L::uuid, %L::uuid), ('K6', %L::uuid, %L::uuid) $$,
         pg_temp.id('vesna'), pg_temp.id('iva'), pg_temp.id('marko'), pg_temp.id('iva')),
  'each holder assigned by the administrator');
SELECT bag_eq($$ SELECT made.name AS course, g.name FROM institution.seminar_group g JOIN made ON made.id = g.course_id $$,
  $$ VALUES ('K1', 'Grupa A'), ('K1', 'Grupa B') $$, 'K1''s groups, by name');
SELECT is((SELECT count(*) FROM institution.seminar_group_member m JOIN made ON made.id = m.course_id)
          + (SELECT count(*) FROM institution.seminar_group_teacher t JOIN made ON made.id = t.course_id)
          + (SELECT count(*) FROM institution.assignment a JOIN made ON made.id = a.course_id)
          + (SELECT count(*) FROM institution.course_enrollment_code e JOIN made ON made.id = e.course_id),
  0::bigint, 'no group member, group teacher, assignment or enrolment code is copied');

-- 8. Idempotent once confirmed.
SELECT is(pg_temp.confirm('iva', (SELECT body ->> 'openingId' FROM answer WHERE name = 'second'), 2)::jsonb,
  (SELECT body FROM answer WHERE name = 'confirmed'), 'confirming again answers the same');
SELECT is(pg_temp.confirm('iva', (SELECT body ->> 'openingId' FROM answer WHERE name = 'second'), 3),
  'ZD409: conflict', 'another revision of a confirmed opening is a conflict');
SELECT is(pg_temp.prepare('iva', '2027/2028')::jsonb, (SELECT body FROM answer WHERE name = 'confirmed'),
  'preparing a confirmed year answers it unchanged');
SELECT is(pg_temp.courses('2027/2028'), 3::bigint, 'and creates nothing');
SELECT throws_ok($$ UPDATE institution.year_opening SET revision = 9 $$, 'ZD409', 'year opening is immutable',
  'a confirmed opening never changes');
SELECT throws_ok($$ DELETE FROM institution.year_opening_course $$, 'ZD409', 'confirmed year opening is immutable',
  'nor do its rows');

-- 9. The next year starts from the new one and compares with its settings.
INSERT INTO answer SELECT 'next', pg_temp.prepare('iva', '2028/2029')::jsonb;
SELECT is((SELECT pg_temp.rows_of(body::text) FROM answer WHERE name = 'next'), 'K1:create,K2:no_holder,K6:create',
  'the next year lists the new year''s courses (K2 there has no holder)');
SELECT is((SELECT body -> 'previousSettings' FROM answer WHERE name = 'next'),
  (SELECT body -> 'settings' FROM answer WHERE name = 'confirmed'), 'compared with the settings of 2027/2028');

-- 10. A course of the same name made since the draft: confirming refuses, nothing is written.
INSERT INTO institution.course (institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('fak_a'), 'k6', '2028/2029', 'encouraged', pg_temp.id('marko'));
SELECT is(pg_temp.confirm('iva', (SELECT body ->> 'openingId' FROM answer WHERE name = 'next'), 1),
  'ZD409: conflict', 'a course of the same name made since: prepare again');
SELECT is(pg_temp.courses('2028/2029'), 1::bigint, 'nothing was created');
SELECT is(pg_temp.rows_of(pg_temp.prepare('iva', '2028/2029')), 'K1:create,K2:no_holder,K6:exists',
  'prepared again, K6 is not duplicated');

SELECT * FROM finish();
ROLLBACK;
