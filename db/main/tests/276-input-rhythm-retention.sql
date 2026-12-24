-- RITAM-ROK-SRV, part A (20261227495000; owner decision D-338 of 24. 12. 2026.): the
-- rhythm of typing is kept with the work and deleted together with it. No date of
-- deletion, no job, no change through a submission, however old; a burst is recorded as
-- long as the work exists; when its last document goes, the bursts of that work go in
-- the same transaction and nothing else does. The migration over rows with a date and
-- the race of a burst with the deletion are in tests/db/rhythm-with-the-work.integration.test.ts.
-- All people are the invented ones of the shared fixture; no text of a real work.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- 1. Catalogue: the rule of 30 days is gone, whole.
SELECT hasnt_column('evidence', 'input_rhythm', 'delete_after', 'a burst has no date of deletion');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('app', 'evidence') AND (p.proname ~ 'rhythm_(purge|due|shorten|lock|retention)'
         OR (p.proname ~ 'rhythm' AND p.prosrc ~ 'delete_after')) $$,
  'no function sets, reads or runs out a date of the rhythm');
SELECT is(
  (SELECT t.tgtype::text || ' ' || t.tgenabled::text || ' ' || t.tgdeferrable::text || ' ' || t.tgfoid::regproc::text
     FROM pg_trigger t
    WHERE t.tgrelid = 'evidence.document'::regclass AND t.tgname = 'evidence_document_takes_its_rhythm'),
  '9 O false evidence.delete_rhythm_with_the_work', 'after each deleted document; enabled, not deferrable');
SELECT ok(p.proowner = 'ductus_evidence'::regrole AND p.prosecdef AND 'search_path=""' = ANY (p.proconfig),
  'the trigger function is SECURITY DEFINER of the evidence role and pins an empty search_path')
  FROM pg_proc p WHERE p.oid = 'evidence.delete_rhythm_with_the_work()'::regprocedure;
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['public', 'ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                'ductus_identity']) AS r
      WHERE has_function_privilege(r, 'evidence.delete_rhythm_with_the_work()', 'EXECUTE') $$,
  'no runtime role executes it');
SELECT is_empty(
  $$ SELECT r || ' ' || t FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth']) AS r
      CROSS JOIN unnest(ARRAY['evidence.document', 'evidence.input_rhythm']) AS t WHERE has_table_privilege(r, t, 'DELETE') $$,
  'no runtime role deletes a document or a burst directly');
SELECT is_empty(
  $$ SELECT problem || ' ' || subject FROM evidence.owner_separation_problems() WHERE problem LIKE 'trigger%' $$,
  'the daily check of the triggers knows the change');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration no role keeps CREATE on the schemas');

-- 2. A burst is recorded before the submission and long after it.
SELECT is(pg_temp.ask('ana', $$ SELECT app.input_rhythm_record('doc-a', ARRAY[120, 80]) $$), 'true',
  'a burst is recorded before the submission');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('a'));
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
DO $$
DECLARE
  v_request uuid := gen_random_uuid();
  v_due timestamptz;
BEGIN
  SELECT v.due_at INTO v_due FROM institution.assignment_version v
   WHERE v.assignment_id = pg_temp.id('z1') AND v.version_no = 1;
  INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
    document_id, principal_id, revision, content_hash, requested_at, attempt)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'project-a', 'doc-a', pg_temp.id('ana'),
          1, pg_temp.h('a'), now() - interval '13 months', 1);
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
    assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
  VALUES (v_request, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 1, 1, pg_temp.h('a'),
         now() - interval '13 months', v_due, now() - interval '13 months');
  RESET ROLE;
END
$$;
SELECT is(pg_temp.ask('ana', $$ SELECT app.input_rhythm_record('doc-a', ARRAY[5]) $$), 'true',
  'and 13 months after the submission');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.input_rhythm_read('doc-a') $$), '2',
  'the teacher still reads both');

-- 3. Only the last document of the work takes the rhythm, and only that work's. The rows that
-- point to the document are taken away first: what a deletion of a work does with them is its own step.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.input_rhythm (institution_id, assignment_id, student_id, gaps_ms) VALUES
  (pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'), ARRAY[1, 2]),
  (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), ARRAY[3, 4]);
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-a2', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), pg_temp.h('a'));
RESET ROLE;
CREATE FUNCTION pg_temp.of(p_student text) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM evidence.input_rhythm WHERE student_id = pg_temp.id(p_student)
$$;
CREATE TEMP TABLE kept AS SELECT (SELECT count(*) FROM evidence.submission) AS submissions,
  (SELECT count(*) FROM evidence.document_revision) AS revisions;
DELETE FROM evidence.document WHERE id = 'doc-a2';
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(pg_temp.of('ana'), 2::bigint, 'while the work has another document, its rhythm stays');
SAVEPOINT deletion;
-- The keys that point to the document would stop the deletion; only they are off, the trigger is not.
ALTER TABLE evidence.document DISABLE TRIGGER ALL;
ALTER TABLE evidence.document ENABLE TRIGGER USER;
DELETE FROM evidence.document WHERE id = 'doc-a';
SELECT is(pg_temp.of('ana'), 0::bigint, 'with the last document the rhythm of the work goes, in the same transaction');
SELECT is(pg_temp.of('tomo'), 1::bigint, 'the rhythm of another work stays');
SELECT is(pg_temp.of('dora'), 1::bigint, 'and that of another student on the same assignment');
SELECT is((SELECT count(*) FROM evidence.submission), (SELECT submissions FROM kept), 'no submission goes with it');
SELECT is((SELECT count(*) FROM evidence.document_revision), (SELECT revisions FROM kept), 'and no revision');
ROLLBACK TO SAVEPOINT deletion;
SELECT is(pg_temp.of('ana'), 2::bigint, 'a deletion that is rolled back leaves the rhythm');

SELECT * FROM finish();
ROLLBACK;
