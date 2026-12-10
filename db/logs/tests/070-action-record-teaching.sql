-- KONZ-NASTAVA-SRV: the actions of teaching in public.action_record
-- (20261118100000). A teaching action is an account acting as a teacher on an
-- assignment or a work, with its request: the writer records each of the nine,
-- and everything else is refused (another role, a job of the system, a subject
-- that is an account, a session or none, free text as the action or the
-- subject, a grade or a date where an id goes). The rows chain as every other
-- row of the table and the operator's read returns them. Rows other runs left
-- may be there: the rows of this file are those after the last seq found.
--
-- The search path and the guard against planted functions are those of
-- 000-rls-everywhere.sql. The file rolls back, so nothing stays.
BEGIN;
-- Nothing below resolves through the caller's search path: "$user" or any
-- schema before pgTAP's could hold a planted is_empty, ok or operator. The
-- path is pg_catalog, pg_temp (so the helper views below, which are also
-- named with pg_temp., come before anything in pgTAP's schema), then the
-- schema pgTAP lives in, and nothing else. pg_temp is never searched for
-- functions or operators.
SET LOCAL search_path TO pg_catalog, pg_temp;
CREATE EXTENSION IF NOT EXISTS pgtap SCHEMA public;
SET LOCAL lc_messages TO 'C';
-- pgTAP's schema can also hold objects that are not pgTAP's (the migrator
-- owns each database and may create in public): a function there that is not
-- part of an extension and carries the name of a pgTAP or pg_catalog
-- function, or any such operator, could change what the assertions compute.
-- This raises rather than asserts, as a planted object could bend the
-- assertion itself.
DO $$
DECLARE
  tap_schema name;
  planted text;
BEGIN
  SELECT n.nspname INTO STRICT tap_schema
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
  WHERE e.extname OPERATOR(pg_catalog.=) 'pgtap';
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, pg_temp, %I', tap_schema), true);

  SELECT pg_catalog.string_agg(x.found, ', ') INTO planted FROM (
    SELECT p.oid::pg_catalog.regprocedure::text AS found FROM pg_catalog.pg_proc p
    WHERE p.pronamespace OPERATOR(pg_catalog.=) ANY (pg_catalog.current_schemas(false)::pg_catalog.regnamespace[])
      AND p.pronamespace OPERATOR(pg_catalog.<>) 'pg_catalog'::pg_catalog.regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) p.oid AND d.deptype OPERATOR(pg_catalog.=) 'e')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc q
                  WHERE q.proname OPERATOR(pg_catalog.=) p.proname
                    AND (q.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
                         OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                                    WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                                      AND d.objid OPERATOR(pg_catalog.=) q.oid
                                      AND d.deptype OPERATOR(pg_catalog.=) 'e')))
    UNION ALL
    SELECT o.oid::pg_catalog.regoperator::text FROM pg_catalog.pg_operator o
    WHERE o.oprnamespace OPERATOR(pg_catalog.=) ANY (pg_catalog.current_schemas(false)::pg_catalog.regnamespace[])
      AND o.oprnamespace OPERATOR(pg_catalog.<>) 'pg_catalog'::pg_catalog.regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) o.oid AND d.deptype OPERATOR(pg_catalog.=) 'e')
  ) x;
  IF planted IS NOT NULL THEN
    RAISE EXCEPTION 'a function or operator beside pgTAP shadows pgTAP or pg_catalog: %', planted;
  END IF;
END
$$;



SELECT plan(26);

CREATE TABLE pg_temp.found_before AS SELECT coalesce(max(seq), 0) AS seq FROM public.action_record;
GRANT SELECT ON pg_temp.found_before TO PUBLIC;

CREATE FUNCTION pg_temp.try_as(who text, sql text) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    IF who IS NOT NULL THEN EXECUTE pg_catalog.format('SET LOCAL ROLE %I', who); END IF;
    EXECUTE sql;
    RESET ROLE;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
  END;
END
$$;

-- 1. The migration and the one new rule.
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118100000'),
  'the teaching migration is in the ledger');
SELECT ok(EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.action_record'::regclass
                    AND conname = 'action_record_teaching' AND contype = 'c' AND convalidated),
  'action_record_teaching is a validated CHECK');

-- 2. The writer records every teaching action of a teacher, on an assignment or a work.
SELECT is(pg_temp.try_as('ductus_logs_writer', pg_catalog.format(
  'INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id) '
  || 'VALUES (''account'', ''00000000-0000-4000-8000-0000000000a1'', ''teacher'', %L, %L, '
  || '''00000000-0000-4000-8000-0000000000b1'', ''00000000-0000-4000-8000-0000000000c1'')',
  a.action, a.subject_kind)), 'ok', 'the writer records ' || a.action || ' on a ' || a.subject_kind)
FROM (VALUES
  ('assignment_created', 'assignment'), ('assignment_changed', 'assignment'),
  ('deadline_changed', 'assignment'), ('criteria_changed', 'assignment'),
  ('criteria_changed', 'work'), ('grade_given', 'work'), ('grade_changed', 'work'),
  ('submission_returned', 'work'), ('exam_mode_enabled', 'assignment'),
  ('accommodation_approved', 'work')
) a (action, subject_kind);

-- 3. Nothing else is a teaching action.
SELECT is(pg_temp.try_as('ductus_logs_writer',
  'INSERT INTO public.action_record (actor_kind, actor_id, actor_role, system_job, action, subject_kind, subject_id, request_id) VALUES '
  || b.sql), '23514', 'refused: ' || b.why)
FROM (VALUES
  ('a student giving a grade',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'student', NULL, 'grade_given', 'work', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('an operator changing an assignment',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', NULL, 'assignment_changed', 'assignment', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('an administrator moving a due date',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'institution_admin', NULL, 'deadline_changed', 'assignment', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('a job of the system returning a submission',
   $$ ('system', NULL, NULL, 'backup', 'submission_returned', 'work', '00000000-0000-4000-8000-0000000000b1', NULL) $$),
  ('a grade on an account (the student)',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'grade_given', 'account', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('a teaching action on a session',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'criteria_changed', 'session', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('a teaching action on nothing',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'assignment_created', 'none', NULL, '00000000-0000-4000-8000-0000000000c1') $$),
  ('a teaching action without its request',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'grade_changed', 'work', '00000000-0000-4000-8000-0000000000b1', NULL) $$),
  ('the grade itself as the action',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'ocjena izvrstan (5)', 'work', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$),
  ('a date as the subject',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'deadline_changed', 'assignment', '2026-12-24', '00000000-0000-4000-8000-0000000000c1') $$),
  ('a name as the subject of a return',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'submission_returned', 'work', 'Ana Izmišljena', '00000000-0000-4000-8000-0000000000c1') $$),
  ('an assignment subject kind outside the list',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', NULL, 'grade_given', 'grade', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1') $$)
) b (why, sql);
SELECT is((SELECT count(*)::int FROM public.action_record WHERE seq > (SELECT seq FROM pg_temp.found_before)), 10,
  'the ten teaching records and no refused one reached the table');

-- 4. In the chain and in the operator's read.
SELECT is(pg_temp.try_as('ductus_logs_reader',
  $$ DO $d$ BEGIN
       IF EXISTS (SELECT 1 FROM public.action_record_chain_verify()) THEN
         RAISE EXCEPTION 'chain broken' USING ERRCODE = 'P0001';
       END IF;
       IF (SELECT count(*) FROM public.operator_action_records(
             clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 minute',
             (SELECT seq FROM pg_temp.found_before)) r
           WHERE r.actor_role = 'teacher') <> 10 THEN
         RAISE EXCEPTION 'unexpected rows' USING ERRCODE = 'P0001';
       END IF;
     END $d$ $$), 'ok', 'the teaching rows chain without a break and the operator reads them');

SELECT * FROM finish();
ROLLBACK;
