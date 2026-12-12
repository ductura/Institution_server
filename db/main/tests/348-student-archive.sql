-- NF-S-ARHIVA-SRV (migration 20261223080000): the caller's own archive, every
-- own work with its submissions, also of a course the caller has left, until
-- the work no longer exists (institution.student_archive over
-- app.student_own_archive_works). Without the migration every call below
-- fails (no such function).
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana
-- has doc-a on Z1 of K1 (Vesna teaches K1); Dora, also of K1, gets doc-d;
-- Tomo has doc-b on Z3 of K3 at fak-b; Boris is in no course and gets doc-x
-- on Z1 anyway, which no relation backs.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Dora's work on Z1 and Boris's work without any membership.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
  ('project-x', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('boris'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('a')),
  ('doc-x', pg_temp.id('fak_a'), 'project-x', pg_temp.id('boris'), pg_temp.h('a'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('a')),
  ('doc-x', pg_temp.id('fak_a'), 0, pg_temp.id('boris'), pg_temp.h('a'));
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;

-- Each row the actor reads, as one line: document, kind, title, course, year,
-- and per submission "on-time"/"late", "+withdrawn" if withdrawn; '-' for none.
CREATE FUNCTION pg_temp.archive(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws('|', a.document_id, a.document_kind, a.title, a.course_name,
             a.academic_year,
             coalesce((SELECT string_agg(CASE WHEN l THEN 'late' ELSE 'on-time' END
                                         || CASE WHEN w THEN '+withdrawn' ELSE '' END, ',' ORDER BY o)
                         FROM unnest(a.after_deadline, a.withdrawn) WITH ORDINALITY AS u (l, w, o)), '-'),
             (cardinality(a.submitted_at) = cardinality(a.after_deadline)
              AND cardinality(a.submitted_at) = cardinality(a.withdrawn))::text),
             ' ; ' ORDER BY a.document_id), '-')
      FROM institution.student_archive() a $q$)
$$;
CREATE FUNCTION pg_temp.req() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'
$$;

-- 1. Before any submission: each student reads only the own work.
SELECT is(pg_temp.archive('ana'), 'doc-a|text|Z1|K1|2026/2027|-|true',
          'Ana reads her own doc-a on Z1 of K1, no submission yet');
SELECT is(pg_temp.archive('dora'), 'doc-d|text|Z1|K1|2026/2027|-|true',
          'Dora of the same course reads only her own doc-d, never Ana''s doc-a');
SELECT is(pg_temp.archive('tomo'), 'doc-b|text|Z3|K3|2026/2027|-|true',
          'Tomo of fak-b reads only his own doc-b');
SELECT is(pg_temp.archive('vesna'), '-', 'Vesna teaches K1 and has no own work: reads no row of a student');
SELECT is(pg_temp.archive('boris'), '-',
          'Boris was never a student of K1: his doc-x on Z1 gives no row, a work alone is no relation');
SELECT is(pg_temp.archive('anon'), 'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.archive('expired'), 'ZD401: not authenticated', 'an expired session is refused too');

-- 2. Ana submits doc-a (the RPCs of 065-work-submitted.sql).
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.h('d'))), 'recorded', 'fixture: the submission of revision 1 is recorded');
SELECT is(pg_temp.archive('ana'), 'doc-a|text|Z1|K1|2026/2027|on-time|true',
          'Ana reads her submission, before the deadline');
SELECT is(pg_temp.ask('ana', $$ SELECT (submitted_at[1] = (SELECT requested_at FROM evidence.submission
                                                            WHERE assignment_id = {z1}))::text
                                  FROM institution.student_archive() $$), 'true',
          'the time of the submission is the time of its request');
SELECT is(pg_temp.archive('dora'), 'doc-d|text|Z1|K1|2026/2027|-|true', 'Dora reads no submission of Ana''s');

-- 3. Ana leaves K1: the membership is closed, the archive stays.
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.student_assignments() $$), '0',
          'fixture: Ana no longer reads Z1 among her assignments');
SELECT is(pg_temp.archive('ana'), 'doc-a|text|Z1|K1|2026/2027|on-time|true',
          'the former member still reads her own work and submission');
SELECT is(pg_temp.archive('dora'), 'doc-d|text|Z1|K1|2026/2027|-|true', 'and Dora still only hers');

-- 4. A work that no longer exists is gone from the archive (retention removes
-- the document; the test removes Dora's rows without the append-only triggers).
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.document_revision WHERE document_id = 'doc-d';
DELETE FROM evidence.document WHERE id = 'doc-d';
DELETE FROM evidence.project WHERE id = 'project-d';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.archive('dora'), '-', 'Dora''s removed work is no longer in her archive');
SELECT is(pg_temp.archive('ana'), 'doc-a|text|Z1|K1|2026/2027|on-time|true', 'Ana''s work is untouched');

-- 5. Nothing of a teacher leaves: the columns are exactly these.
SELECT is(
  (SELECT string_agg(a, ',' ORDER BY o)
     FROM pg_proc p, unnest(p.proargnames) WITH ORDINALITY AS u (a, o)
    WHERE p.oid = 'institution.student_archive()'::regprocedure),
  'document_id,document_kind,assignment_id,title,course_id,course_name,academic_year,submitted_at,after_deadline,withdrawn',
  'the archive returns the work, its assignment and course, and the submissions only');

-- 6. The helper is for the archive function only, never the web role.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.student_own_archive_works() $$),
          '42501: permission denied for function student_own_archive_works',
          'the web role cannot call app.student_own_archive_works');

-- 7. The functions: SECURITY DEFINER, empty search_path, STABLE, one grant each.
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
   WHERE p.oid IN ('institution.student_archive()'::regprocedure, 'app.student_own_archive_works()'::regprocedure)
     AND (NOT p.prosecdef OR p.provolatile <> 's' OR p.proconfig::text <> '{"search_path=\"\""}') $$,
  'both are STABLE SECURITY DEFINER with an empty search_path');
SELECT bag_eq($$
  SELECT f || ' ' || r FROM unnest(ARRAY['institution.student_archive()', 'app.student_own_archive_works()']) AS f
   CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
   WHERE has_function_privilege(r, f, 'EXECUTE')
     AND r <> (SELECT pg_get_userbyid(p.proowner)::text FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  $$ VALUES ('institution.student_archive() ductus_app'), ('app.student_own_archive_works() ductus_identity') $$,
  'the web role calls the archive function, only its owner role the helper');

SELECT * FROM finish();
ROLLBACK;
