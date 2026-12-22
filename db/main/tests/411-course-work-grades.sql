-- SRV-OCJENE-KOLEGIJ-POPIS: a teacher of a course reads the working grades already written for the
-- works of the course (collaboration.read_course_work_grades), for the ISVU screen. Read only. One
-- row per work, the latest row of its chain, never ordered by grade, no reason and no name. Only a
-- teacher of the course with a relation to the work; another course, another institution, an
-- administrator, a student, a co-mentor and an unconfirmed teacher are refused (C-23). Every
-- person, course and work is invented (fixtures/institution.inc, fixtures/evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Dora's doc-d on Z1 (K1, Vesna), next to Ana's doc-a of the fixture.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- Boris: a student of K2 and a co-mentor of Ana's Z1 work by work grant.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                    valid_from, valid_to, granted_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
        '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));

-- The grades, as the per-work routes leave them (their rules are 337's): doc-a has a chain of
-- two drafts, 4 then 3; doc-d one draft 5; Tomo's doc-b of the other institution one draft 2.
INSERT INTO collaboration.work_grade (id, institution_id, document_id, assignment_id, owner_id, author_id,
                                      grade, reason, published, replaces_id, recorded_at)
VALUES ('00000000-0000-4000-8000-000000411a01', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'),
        pg_temp.id('ana'), pg_temp.id('vesna'), '4', NULL, false, NULL, now() - interval '2 hours'),
       ('00000000-0000-4000-8000-000000411a02', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'),
        pg_temp.id('ana'), pg_temp.id('vesna'), '3', 'Izmišljeni razlog.', false,
        '00000000-0000-4000-8000-000000411a01', now() - interval '1 hour'),
       ('00000000-0000-4000-8000-000000411d01', pg_temp.id('fak_a'), 'doc-d', pg_temp.id('z1'),
        pg_temp.id('dora'), pg_temp.id('vesna'), '5', NULL, false, NULL, now() - interval '1 hour'),
       ('00000000-0000-4000-8000-000000411b01', pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'),
        pg_temp.id('tomo'), pg_temp.id('petra'), '2', NULL, false, NULL, now() - interval '1 hour');
RESET ROLE;

-- The list as "document:student:grade:published", in the order the function answers.
CREATE FUNCTION pg_temp.list(p_actor text, p_course uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(document_id || ':' || (SELECT name FROM pg_temp.person WHERE id = student_id)
                                   || ':' || grade || ':' || published, ' '), '')
          FROM collaboration.read_course_work_grades(%L) $q$, p_course));
$$;
GRANT SELECT ON pg_temp.person TO PUBLIC;

-- 1. Catalogue: only the application role calls the list; the index it reads.
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
       'ductus_evidence', 'ductus_test_stranger']) r
      WHERE has_function_privilege(r, 'collaboration.read_course_work_grades(uuid)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$,
  'only the application role calls the course list of working grades');
SELECT ok(p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""'],
          'the list is a stable security definer function with an empty search path')
  FROM pg_proc p WHERE p.oid = 'collaboration.read_course_work_grades(uuid)'::regprocedure;
SELECT has_index('collaboration', 'work_grade', 'work_grade_assignment', ARRAY['assignment_id', 'institution_id'],
  'the grades of an assignment have an index');

-- 2. The teacher of the course reads the latest grade of each work, drafts included.
SELECT is(pg_temp.list('vesna', pg_temp.id('k1')), 'doc-a:ana:3:false doc-d:dora:5:false',
  'the teacher of the course reads the latest grade of each graded work, never the older one');
SELECT is(pg_temp.list('petra', pg_temp.id('k3')), 'doc-b:tomo:2:false',
  'the teacher of the other institution''s course reads her own course only');
SELECT is(pg_temp.list('marko', pg_temp.id('k2')), '', 'a course with no grade reads an empty list');

-- 3. Refusals: the relation decides, never the role (C-23); another institution is not found.
SELECT is(pg_temp.list(actor, pg_temp.id('k1')), 'ZD403: forbidden', actor || ' may not read the grades of K1')
  FROM (VALUES ('marko'), ('iva'), ('ana'), ('dora'), ('boris'), ('nina')) AS actors(actor);
SELECT is(pg_temp.list('vesna', pg_temp.id('k2')), 'ZD403: forbidden',
  'a teacher of another course of the institution is refused');
SELECT is(pg_temp.list(actor, pg_temp.id('k1')), 'ZD404: not found', actor || ' of another institution finds no K1')
  FROM (VALUES ('petra'), ('lea'), ('tomo')) AS actors(actor);
SELECT is(pg_temp.list('vesna', pg_temp.id('k3')), 'ZD404: not found',
  'a course of another institution is not found');
SELECT is(pg_temp.list('vesna', '00000000-0000-4000-8000-0000000004c9'), 'ZD404: not found',
  'an unknown course is not found');
SELECT matches(pg_temp.list('anon', pg_temp.id('k1')), '^ZD401', 'the list needs an active session');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM collaboration.read_course_work_grades(NULL)'),
  'ZD404: not found', 'no course is not found');

-- 4. A teacher who joined the course after a work was started has no relation to it, as the
-- per-work read: Marko joins K1 now, after both works began.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() + interval '1 second');
SELECT is(pg_temp.list('marko', pg_temp.id('k1')), '',
  'a teacher of the course reads no grade of a work started before he joined');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM collaboration.read_work_grade_history('doc-a') $$),
  'ZD403: forbidden', 'the per-work read refuses him the same work');

-- 5. A teacher who left the course reads nothing.
UPDATE institution.course_member SET member_to = greatest(now(), member_from)
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.list('vesna', pg_temp.id('k1')), 'ZD403: forbidden',
  'a teacher who left the course is refused');

-- 6. Read only: nothing was written.
SELECT is((SELECT count(*) FROM collaboration.work_grade), 4::bigint, 'the list writes no grade');

SELECT * FROM finish();
ROLLBACK;
