-- STE-KAL-1-SRV (migration 20261227990000_calendar_feed_courses.sql): the
-- calendar link of a student for chosen courses only. Personas of
-- institution.inc: Ana and Dora study in K1 (Z1), Tomo in K3 at fak-b (Z3),
-- Boris in no course, Vesna teaches K1, Marko teaches K2 (Z2) and mentors
-- Ana's ZM1. Here Ana also joins K2 and Vesna's K4, so that a choice has
-- something to leave out. Every name and value is invented. The link without a
-- choice is in 343-student-calendar-feed.sql.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
INSERT INTO ref VALUES ('k4', '00000000-0000-4000-8000-0000000000c4'), ('z4', '00000000-0000-4000-8000-0000000009c4');
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES (pg_temp.id('k4'), pg_temp.id('fak_a'), 'K4', '2026/2027', 'prohibited', pg_temp.id('vesna'));
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
SELECT pg_temp.id(m.course), pg_temp.id('fak_a'), pg_temp.id(m.name), m.role
  FROM (VALUES ('k4', 'vesna', 'teacher'), ('k4', 'ana', 'student'), ('k2', 'ana', 'student')) AS m (course, name, role);
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES (pg_temp.id('z4'), pg_temp.id('k4'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'));
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
) VALUES (pg_temp.id('z4'), 1, 'Z4', 'Upute za izmišljeni zadatak.', 'essay', now() - interval '1 day',
          now() + interval '200 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT plan(56);

CREATE FUNCTION pg_temp.hx(p_token text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT format('sha256(convert_to(%L, ''UTF8''))', p_token)
$$;
-- A link for every course, and one for the courses of an SQL array expression.
CREATE FUNCTION pg_temp.rotate(p_actor text, p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT institution.calendar_feed_rotate(%s)::text', pg_temp.hx(p_token)))
$$;
CREATE FUNCTION pg_temp.choose(p_actor text, p_token text, p_courses text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (institution.calendar_feed_rotate_courses(%s, %s) IS NOT NULL)::text',
                                     pg_temp.hx(p_token), p_courses))
$$;
-- The titles behind a token in the order of the alphabet; NULL for no link.
CREATE FUNCTION pg_temp.titles(p_token text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('anon', format($q$
    SELECT CASE WHEN f.feed IS NOT NULL THEN coalesce(
      (SELECT string_agg(e->>'title', ' ' ORDER BY e->>'title') FROM jsonb_array_elements(f.feed->'events') e), '') END
      FROM (SELECT institution.calendar_feed_events(%s) AS feed) f $q$, pg_temp.hx(p_token)))
$$;

-- 1. The function and the column.
SELECT ok((SELECT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']
                  AND p.provolatile = 'v'
                  AND has_function_privilege('ductus_app', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
             FROM pg_proc p WHERE p.oid = 'institution.calendar_feed_rotate_courses(bytea,uuid[])'::regprocedure),
  'the function is SECURITY DEFINER with an empty search_path, owned by ductus_identity, closed to PUBLIC');
SELECT is((SELECT count(*)::integer FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'institution.calendar_feed_rotate_courses(bytea,uuid[])'::regprocedure
              AND a.grantee <> p.proowner AND a.grantee <> 'ductus_app'::regrole), 0, 'only the application may execute it');
SELECT ok(NOT has_column_privilege('ductus_app', 'institution.student_calendar_feed', 'course_ids', 'SELECT,INSERT,UPDATE'),
  'the application holds no privilege on the choice');
SELECT is(pg_temp.ask('ana', 'SELECT count(course_ids) FROM institution.student_calendar_feed'),
  '42501: permission denied for table student_calendar_feed', 'and cannot read it');

-- 2. Without a session.
SELECT is(pg_temp.choose(v.actor, 'demo-x', 'ARRAY[{k1}::uuid]'), 'ZD401: not authenticated', v.actor || ': no live session')
  FROM (VALUES (1, 'anon'), (2, 'unknown'), (3, 'expired'), (4, 'closed')) AS v (n, actor) ORDER BY v.n;

-- 3. A list that is not one to a hundred different courses, or a hash that is not 32 bytes.
SELECT is(pg_temp.choose('ana', 'demo-x', v.courses), 'ZD422: invalid input', v.what)
  FROM (VALUES
    (1, 'NULL::uuid[]', 'no list'),
    (2, '''{}''::uuid[]', 'an empty list'),
    (3, 'ARRAY[NULL::uuid]', 'a NULL'),
    (4, 'ARRAY[{k1}::uuid, NULL]', 'a NULL beside a course'),
    (5, 'ARRAY[{k1}::uuid, {k1}::uuid]', 'a course twice'),
    (6, 'ARRAY[ARRAY[{k1}::uuid], ARRAY[{k2}::uuid]]', 'a list of lists'),
    (7, '(SELECT array_agg(gen_random_uuid()) FROM generate_series(1, 101))', '101 courses'))
    AS v (n, courses, what) ORDER BY v.n;
SELECT is(pg_temp.ask('ana', $$ SELECT institution.calendar_feed_rotate_courses(substring(sha256('x'::bytea) from 1 for 31), ARRAY[{k1}::uuid])::text $$),
  'ZD422: invalid input', 'a hash of 31 bytes');
SELECT is(pg_temp.ask('ana', $$ SELECT institution.calendar_feed_rotate_courses(NULL, ARRAY[{k1}::uuid])::text $$),
  'ZD422: invalid input', 'no hash');

-- 4. Only courses the caller is a student of now, in the institution of the session: one and the same answer.
SELECT is(pg_temp.choose(v.actor, 'demo-x', v.courses), 'ZD404: not found', v.actor || ': ' || v.what)
  FROM (VALUES
    (1, 'dora', 'ARRAY[{k2}::uuid]', 'another student''s course'),
    (2, 'dora', 'ARRAY[{k1}::uuid, {k2}::uuid]', 'her own course and another student''s'),
    (3, 'ana', 'ARRAY[{k3}::uuid]', 'a course of another institution'),
    (4, 'tomo', 'ARRAY[{k1}::uuid]', 'a course of another institution, the other way'),
    (5, 'ana', 'ARRAY[{nobody}::uuid]', 'a course that does not exist'),
    (6, 'boris', 'ARRAY[{k1}::uuid]', 'a student in no course'),
    (7, 'vesna', 'ARRAY[{k1}::uuid]', 'a course the caller only teaches'),
    (8, 'iva', 'ARRAY[{k1}::uuid]', 'an administrator'),
    (9, 'marko', 'ARRAY[{k1}::uuid]', 'a mentor of a student in the course'),
    (10, 'ana', 'ARRAY[{z1}::uuid]', 'an assignment is not a course'))
    AS v (n, actor, courses, what) ORDER BY v.n;
SELECT is((SELECT count(*)::integer FROM institution.student_calendar_feed), 0, 'a refusal stores nothing');

-- 5. The link holds the chosen courses only.
SELECT is(pg_temp.rotate('ana', 'demo-ana-all') IS NOT NULL, true, 'Ana makes a link for everything');
SELECT is(pg_temp.titles('demo-ana-all'), 'Z1 Z2 Z4 ZM1', 'three courses and the mentored work');
SELECT is(pg_temp.choose('ana', 'demo-x', 'ARRAY[{k1}::uuid, {k3}::uuid]'), 'ZD404: not found', 'a refused choice');
SELECT is(pg_temp.titles('demo-ana-all'), 'Z1 Z2 Z4 ZM1', 'leaves the link she has');
SELECT is(pg_temp.choose('ana', 'demo-ana-k1', 'ARRAY[{k1}::uuid]'), 'true', 'Ana chooses K1');
SELECT is(pg_temp.titles('demo-ana-k1'), 'Z1', 'only K1: no other course and no mentored work');
SELECT is(pg_temp.titles('demo-ana-all'), NULL, 'the old link stopped');
SELECT is(pg_temp.choose('ana', 'demo-ana-two', 'ARRAY[{k4}::uuid, {k1}::uuid]'), 'true', 'Ana chooses K4 and K1');
SELECT is(pg_temp.titles('demo-ana-two'), 'Z1 Z4', 'both, and not K2');
SELECT is(pg_temp.titles('demo-ana-k1'), NULL, 'the link for K1 stopped');
SELECT is((SELECT count(*)::integer FROM institution.student_calendar_feed), 1, 'one row per student');
SELECT is(pg_temp.choose('dora', 'demo-dora', 'ARRAY[{k1}::uuid]'), 'true', 'Dora chooses K1');
SELECT is(pg_temp.titles('demo-ana-two') || '|' || pg_temp.titles('demo-dora'), 'Z1 Z4|Z1', 'each link has its own choice');
SELECT is(pg_temp.choose('tomo', 'demo-tomo', 'ARRAY[{k3}::uuid]'), 'true', 'Tomo of fak-b chooses K3');
SELECT is(pg_temp.titles('demo-tomo'), 'Z3', 'and reads K3 only');

-- 6. The choice only narrows: a left course drops out, and a stored id never opens one.
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.titles('demo-ana-two'), 'Z4', 'Ana left K1: its deadlines leave the link');
SELECT is(pg_temp.choose('ana', 'demo-x', 'ARRAY[{k1}::uuid]'), 'ZD404: not found', 'and K1 cannot be chosen any more');
UPDATE institution.student_calendar_feed SET course_ids = ARRAY[pg_temp.id('k4'), pg_temp.id('k3')] WHERE user_id = pg_temp.id('ana');
SELECT is(pg_temp.titles('demo-ana-two'), 'Z4', 'an id of another institution in the row opens nothing');
SELECT throws_ok(format('UPDATE institution.student_calendar_feed SET course_ids = %L WHERE user_id = %L', v.ids, pg_temp.id('ana')),
  '23514', NULL, 'the table refuses ' || v.what)
  FROM (VALUES (1, '{}', 'an empty choice'), (2, '{NULL}', 'a NULL')) AS v (n, ids, what) ORDER BY v.n;

-- 7. A course merged into another stands for the one its members moved to.
SELECT is(pg_temp.choose('ana', 'demo-ana-k2', 'ARRAY[{k2}::uuid]'), 'true', 'Ana chooses K2');
SELECT is(pg_temp.titles('demo-ana-k2'), 'Z2', 'and reads K2');
INSERT INTO audit.teacher_course_event (institution_id, course_id, kind, target_course_id, actor_id, occurred_at)
VALUES (pg_temp.id('fak_a'), pg_temp.id('k2'), 'merged', pg_temp.id('k4'), pg_temp.id('iva'), now());
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k2');
SELECT is(pg_temp.titles('demo-ana-k2'), 'Z4', 'K2 was merged into K4: the link goes on with K4');
SELECT is(pg_temp.titles('demo-dora'), 'Z1', 'and nothing changes for Dora, who is not in K4');

-- 8. A link without a choice is for everything again; a revoke removes the choice with it.
SELECT is(pg_temp.rotate('ana', 'demo-ana-again') IS NOT NULL, true, 'Ana makes a link for everything again');
SELECT is(pg_temp.titles('demo-ana-again'), 'Z4 ZM1', 'every course she is in now and the mentored work');
SELECT is(pg_temp.ask('dora', 'SELECT institution.calendar_feed_revoke()::text'), 'true', 'Dora revokes her link');
SELECT is(pg_temp.titles('demo-dora'), NULL, 'and it answers nothing');

SELECT * FROM finish();
ROLLBACK;
