-- ARH-S9a: app.review_flag_class_facts, the numbers behind the review flags of the
-- class of one work. Only a reader of the named work who is not its owner gets rows;
-- each work of the class is judged by the readers themselves. All people and works
-- are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. Catalogue: owner, SECURITY DEFINER, empty search path, one caller, no CREATE left.
SELECT ok(p.prosecdef AND p.provolatile = 's' AND p.proowner = 'ductus_identity'::regrole
  AND 'search_path=""' = ANY (p.proconfig), 'the function has its owner, definer rights and an empty search path')
FROM pg_proc p WHERE p.oid = 'app.review_flag_class_facts(text)'::regprocedure;
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                'ductus_evidence', 'ductus_test_stranger', 'public']) r
      WHERE has_function_privilege(r, 'app.review_flag_class_facts(text)', 'EXECUTE') $$,
  ARRAY['ductus_app'], 'only the application calls it besides its owner');
SELECT ok(NOT has_schema_privilege('ductus_identity', s.name, 'CREATE'),
  'the migration leaves its owner no CREATE on ' || s.name)
FROM (VALUES ('app'), ('collaboration')) AS s (name);

-- Dora also has a work on Z1; Ana and Dora each record changes, Ana a rhythm too.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('d'));
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;
CREATE FUNCTION pg_temp.class_of(p_actor text, p_document text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(concat_ws('/', total, coalesce(pasted::text, '-'), changes, coalesce(gap::text, '-')),
                               ',' ORDER BY total DESC), 'none')
      FROM app.review_flag_class_facts(%L) $q$, p_document))
$$;
SELECT is(pg_temp.class_of('vesna', 'doc-a'), '0/0/0/-,0/0/0/-', 'a class with nothing recorded has a row of zeros per student');
SELECT matches(pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 300) $$), '^[0-9a-f-]{36}$', 'Ana types');
SELECT matches(pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'pasted_unknown', 100) $$), '^[0-9a-f-]{36}$', 'Ana pastes');
SELECT is(pg_temp.ask('ana', $$ SELECT app.input_rhythm_record('doc-a', ARRAY[100, 200, 300]) $$), 'true', 'Ana has a rhythm');
SELECT matches(pg_temp.ask('dora', $$ SELECT app.work_origin_record('doc-d', 'typed', 50) $$), '^[0-9a-f-]{36}$', 'Dora types');

-- 2. The numbers: a row per student, the same whichever work of the class is named.
SELECT is(pg_temp.class_of('vesna', d.id), '400/25.0/2/200,50/0.0/1/-', 'the teacher reads the class through ' || d.id)
FROM (VALUES ('doc-a'), ('doc-d')) AS d (id);

-- 3. Refusals: the owner, a classmate, no relation, another institution, no session.
SELECT is(pg_temp.class_of(a.name, 'doc-a'), 'ZD403: forbidden', a.name || ' reads no class through Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo')) AS a (name);
SELECT is(pg_temp.class_of('vesna', d.id), 'ZD403: forbidden', 'Vesna reads no class through ' || d.id)
FROM (VALUES ('doc-b'), ('doc-nema')) AS d (id);
SELECT matches(pg_temp.class_of(t.name, 'doc-a'), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- 4. The class is the list of works of the assignment, so a student who left is not in it.
-- The teacher still reads that student's work by itself, and the class through it.
UPDATE institution.course_member SET member_from = member_from - interval '1 minute' WHERE user_id = pg_temp.id('dora');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.class_of('vesna', 'doc-a'), '400/25.0/2/200', 'a student who left the course is not in the class');
SELECT is(pg_temp.ask('vesna', $$ SELECT sum(characters) FROM app.work_origin_composition('doc-d') $$), '50',
  'the teacher still reads the work of the student who left');
SELECT is(pg_temp.class_of('vesna', 'doc-d'), '400/25.0/2/200', 'the class read through that work is the same');

SELECT * FROM finish();
ROLLBACK;
