-- FUN-ROKOVI-LJUSKA-SRV (migration 20261221190000): institution.upcoming_deadlines(p_limit),
-- the nearest deadlines of the shell. A student reads the open (not submitted) assignments
-- with an effective deadline from the start of today on; a teacher reads the assignments of
-- the courses they teach with works waiting (live submissions of students they may read), by
-- the assignment's deadline. Nothing of another institution, another course or another
-- person. Personas of institution.inc: Vesna teaches K1 (Ana, Dora), Marko K2, Petra K3 at
-- fak-b (Tomo). Added here: Z4 of K1 closed yesterday, Z5 of K1 closes early today, Z6 of K1
-- closed just before today began. Everything is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT plan(30);

CREATE TEMP TABLE day AS
SELECT date_trunc('day', statement_timestamp(), 'Europe/Zagreb') AS today,
       (SELECT due_at FROM institution.assignment_version
         WHERE assignment_id = pg_temp.id('z1') AND version_no = 2) AS z1_due,
       (SELECT due_at FROM institution.assignment_version
         WHERE assignment_id = pg_temp.id('z3') AND version_no = 1) AS z3_due;
GRANT SELECT ON day TO PUBLIC;
INSERT INTO ref VALUES
  ('z4', '00000000-0000-4000-8000-0000000000a4'),
  ('z5', '00000000-0000-4000-8000-0000000000a5'),
  ('z6', '00000000-0000-4000-8000-0000000000a6');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
SELECT pg_temp.id(n), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
  FROM unnest(ARRAY['z4', 'z5', 'z6']) n;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by
)
SELECT pg_temp.id(v.name), 1, upper(v.name), 'Upute za izmišljeni zadatak.', 'essay',
       day.today - interval '10 days', v.due, 'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
  FROM day, LATERAL (VALUES
    ('z4', day.today - interval '1 day'),
    ('z5', day.today + interval '1 second'),
    ('z6', day.today - interval '1 second')) AS v (name, due);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;

-- "kind:title[:pending][+]" of each row in the function's order, or "-", or "SQLSTATE: ...".
CREATE FUNCTION pg_temp.near(p_actor text, p_limit integer DEFAULT 5) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(d.kind || ':' || d.title || coalesce(':' || d.pending_count, '')
                               || CASE WHEN d.extended THEN '+' ELSE '' END, ' ' ORDER BY d.n), '-')
      FROM institution.upcoming_deadlines(%s) WITH ORDINALITY AS d (kind, assignment_id, course_id,
           course_name, title, due_at, extended, pending_count, n) $q$, coalesce(p_limit::text, 'NULL')))
$$;

-- 1. A student: open work from the start of today on, nearest first.
SELECT is(pg_temp.near('ana'), 'submission:Z5 submission:Z1',
  'Ana reads Z5 (closes today) and Z1; Z4 and Z6 closed before today and are left out');
SELECT is(pg_temp.near('ana', 1), 'submission:Z5', 'the limit keeps only the nearest');
SELECT is(pg_temp.ask('ana', $$ SELECT course_name || ' ' || (due_at = (SELECT z1_due FROM day))::text
    FROM institution.upcoming_deadlines(5) WHERE assignment_id = {z1} $$),
  'K1 true', 'with the course name and the published deadline');
SELECT is(pg_temp.near('tomo'), 'submission:Z3', 'Tomo of fak-b reads only Z3 of his own course');
SELECT is(pg_temp.near('boris'), '-', 'Boris in no course reads nothing');
SELECT is(pg_temp.near('vesna'), '-', 'Vesna before any submission: no work waits for her');
SELECT is(pg_temp.near('anon'), 'ZD401: not authenticated', 'without a session the read is refused');

-- 2. An extension moves the deadline of the one student it is for.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.extend_assignment_deadline(
    {z4}, {dora}, (SELECT today FROM day) + interval '2 days', 'justified') $$), '1',
  'Vesna extends the closed Z4 for Dora only');
SELECT is(pg_temp.near('dora'), 'submission:Z5 submission:Z4+ submission:Z1',
  'Dora reads Z4 again, at her extended deadline and marked as extended');
SELECT is(pg_temp.ask('dora', $$ SELECT (due_at = (SELECT today FROM day) + interval '2 days')::text
    FROM institution.upcoming_deadlines(5) WHERE assignment_id = {z4} $$),
  'true', 'the deadline Dora reads is the extended one');
SELECT is(pg_temp.near('ana'), 'submission:Z5 submission:Z1', 'Ana does not get Dora''s extension');

-- 3. A submitted work leaves the student's list and waits for the teacher.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('e')),
       ('doc-b', pg_temp.id('fak_b'), 1, 0, pg_temp.id('tomo'), pg_temp.h('t'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
SELECT r.id::uuid, pg_temp.id(r.fak), pg_temp.id(r.z), r.version, r.project, r.doc, pg_temp.id(r.who),
       r.revision, pg_temp.h(r.letter), r.at
  FROM day, LATERAL (VALUES
    ('00000000-0000-4000-8000-0000000003e1', 'fak_a', 'z1', 2, 'project-d', 'doc-d', 'dora', 1, 'e',
     day.z1_due - interval '1 day'),
    ('00000000-0000-4000-8000-0000000003e2', 'fak_b', 'z3', 1, 'project-b', 'doc-b', 'tomo', 1, 't',
     day.z3_due - interval '1 day')
  ) AS r (id, fak, z, version, project, doc, who, revision, letter, at);
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, CASE WHEN q.assignment_id = pg_temp.id('z1') THEN day.z1_due ELSE day.z3_due END,
       q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q, day
 WHERE q.id IN ('00000000-0000-4000-8000-0000000003e1', '00000000-0000-4000-8000-0000000003e2');
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

SELECT is(pg_temp.near('dora'), 'submission:Z5 submission:Z4+', 'Dora submitted Z1: it leaves her list');
SELECT is(pg_temp.near('ana'), 'submission:Z5 submission:Z1', 'Ana has not submitted Z1: it stays');
SELECT is(pg_temp.near('vesna'), 'review:Z1:1', 'Vesna reads Z1 of her K1 with one work waiting');
SELECT is(pg_temp.ask('vesna', $$ SELECT concat_ws(' ', course_name, extended,
    due_at = (SELECT z1_due FROM day)) FROM institution.upcoming_deadlines(3) $$),
  'K1 f t', 'by the assignment''s own deadline, since the model has no deadline of a review');
SELECT is(pg_temp.near('tomo'), '-', 'Tomo submitted Z3: nothing is open for him');
SELECT is(pg_temp.near('petra'), 'review:Z3:1', 'Petra reads Z3 of her K3 at fak-b with one work waiting');

-- 4. Someone else's course, institution or work yields nothing.
SELECT is(pg_temp.near('marko'), '-', 'Marko teaches K2 only: Dora''s work in K1 is not his');
SELECT is(pg_temp.near('iva'), '-', 'Iva administers fak-a and teaches nothing: no rows');
SELECT is(pg_temp.near('lea'), '-', 'Lea administers fak-b: no rows');
SELECT is(pg_temp.near('nina'), '-', 'Nina, a teacher no one confirmed, in no course: no rows');

-- A teacher who leaves the course no longer sees its waiting works.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.near('vesna'), '-', 'Vesna left K1: Z1 no longer waits for her');

-- 5. The limit is 1..5.
SELECT is(pg_temp.near('ana', 0), '22023: limit must be between 1 and 5', 'a limit of 0 is refused');
SELECT is(pg_temp.near('ana', 6), '22023: limit must be between 1 and 5', 'a limit of 6 is refused');
SELECT is(pg_temp.near('ana', NULL), '22023: limit must be between 1 and 5', 'a null limit is refused');

-- 6. Security settings, the one grant and the index.
SELECT is((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'institution.upcoming_deadlines(integer)'::regprocedure),
          true, 'SECURITY DEFINER');
SELECT is((SELECT p.proconfig::text FROM pg_proc p WHERE p.oid = 'institution.upcoming_deadlines(integer)'::regprocedure),
          '{"search_path=\"\""}', 'with an empty search_path');
SELECT is((SELECT p.provolatile::text FROM pg_proc p WHERE p.oid = 'institution.upcoming_deadlines(integer)'::regprocedure),
          's', 'STABLE: it writes nothing');
SELECT is((SELECT count(*)::integer FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'institution.upcoming_deadlines(integer)'::regprocedure
              AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
              AND a.grantee <> (SELECT oid FROM pg_roles WHERE rolname = 'ductus_app')),
          0, 'only ductus_app may execute it besides its owner, PUBLIC included');
SELECT has_index('institution', 'seminar_group_teacher', 'seminar_group_teacher_user_open_idx', ARRAY['user_id'],
  'a teacher''s open group places are found by user');

SELECT * FROM finish();
ROLLBACK;
