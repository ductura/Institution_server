-- The lock of an assignment's work teams (20261227810000): saving into a
-- team's shared document takes it shared, so the teams of one assignment save
-- next to each other; everything that changes who is on a team, opens the
-- team's document or submits it takes the same lock alone. The order with two
-- connections is in tests/db/team-writing-race.pg.integration.test.ts; here is
-- which function takes the lock how, on which key, and who may take it.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Every function that takes the lock, with the way it does. A new one lands
-- in this list, and a function never takes both: a shared lock raised to the
-- exclusive one would let two transactions wait for each other.
CREATE TEMP TABLE taker ON COMMIT DROP AS
SELECT p.oid::regprocedure::text AS fn,
       p.prosrc ~ '\m(lock_team_document|work_team_lock)\(' AS alone,
       p.prosrc ~ '\m(lock_team_document|work_team_lock)_shared\(' AS shared
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
   AND p.prosrc ~ '\m(lock_team_document|work_team_lock)(_shared)?\(';
SELECT set_eq('SELECT fn FROM taker WHERE shared', ARRAY[
  'app.commit_evidence_segment(text,text,bigint,text,text,jsonb,text,text,text,jsonb)',
  'app.evidence_commit_context(text,text)',
  'app.lock_team_document_shared(uuid)'
], 'only the two steps of a save take the lock shared');
SELECT set_eq('SELECT fn FROM taker WHERE alone', ARRAY[
  'app.lock_team_document(uuid)',
  'app.open_student_work(uuid,boolean,integer)',
  'app.record_submission(uuid,text)',
  'app.request_submission(text,bigint)',
  'app.set_assignment_team_setting(uuid,boolean,integer,integer,text,text)',
  'app.teacher_create_team(uuid)',
  'app.teacher_team_member(uuid,uuid,uuid,text)',
  'app.team_action(uuid,text,uuid)',
  'app.team_document_record_change(uuid,bytea)',
  'app.withdraw_submission(uuid,text,text)'
], 'membership, opening the document and submitting take it alone');
SELECT is_empty('SELECT fn FROM taker WHERE alone AND shared', 'no function takes the lock both ways');
SELECT is_empty($$
  SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('app', 'evidence', 'identity', 'institution') AND p.prosrc LIKE '%''work_team:''%'
     AND p.oid NOT IN ('institution.work_team_lock(uuid)'::regprocedure, 'institution.work_team_lock_shared(uuid)'::regprocedure)
$$, 'the key of the lock is spelled only in its two functions');

-- One key, two modes. The owner of the database runs both here.
CREATE FUNCTION pg_temp.advisory() RETURNS TABLE (classid oid, objid oid, objsubid smallint, mode text) LANGUAGE sql AS $$
  SELECT l.classid, l.objid, l.objsubid, l.mode FROM pg_catalog.pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid()
$$;
CREATE TEMP TABLE of_fixture ON COMMIT DROP AS SELECT * FROM pg_temp.advisory();
SELECT institution.work_team_lock_shared('00000000-0000-4000-8000-000000000505');
CREATE TEMP TABLE held ON COMMIT DROP AS SELECT * FROM pg_temp.advisory() EXCEPT SELECT * FROM of_fixture;
SELECT results_eq('SELECT mode FROM held', ARRAY['ShareLock'], 'a save holds the lock shared');
SELECT institution.work_team_lock('00000000-0000-4000-8000-000000000505');
SELECT set_eq($$ SELECT * FROM pg_temp.advisory() EXCEPT SELECT * FROM of_fixture $$,
  $$ SELECT classid, objid, objsubid, m.mode FROM held CROSS JOIN (VALUES ('ShareLock'), ('ExclusiveLock')) AS m (mode) $$,
  'a change of the team takes the same key alone, and no other');
SELECT institution.work_team_lock_shared('00000000-0000-4000-8000-000000000506');
SELECT is((SELECT count(DISTINCT (classid, objid)) FROM (SELECT * FROM pg_temp.advisory() EXCEPT SELECT * FROM of_fixture) AS l),
  2::bigint, 'another assignment has a lock of its own');

-- Owners and grants. No role that serves requests can hold the lock by itself.
SELECT is((SELECT string_agg(format('%s|%s|%s|%s', p.oid::regprocedure, p.proowner::regrole, p.prosecdef, p.proconfig), ';'
                             ORDER BY p.oid::regprocedure::text COLLATE "C")
             FROM pg_catalog.pg_proc p
            WHERE p.oid IN ('app.lock_team_document_shared(uuid)'::regprocedure, 'institution.work_team_lock_shared(uuid)'::regprocedure)),
  'app.lock_team_document_shared(uuid)|ductus_identity|t|{"search_path=\"\""};'
  'institution.work_team_lock_shared(uuid)|ductus_identity|f|{"search_path=\"\""}',
  'the shared lock belongs to the owner of the teams, with an empty search path');
SELECT is_empty($$
  SELECT r.rolname, f FROM pg_catalog.pg_roles r
   CROSS JOIN unnest(ARRAY['app.lock_team_document(uuid)', 'app.lock_team_document_shared(uuid)',
                           'institution.work_team_lock(uuid)', 'institution.work_team_lock_shared(uuid)']) f
   WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth')
     AND has_function_privilege(r.rolname, f, 'EXECUTE')
$$, 'no role that serves requests may take the lock');
SELECT ok(has_function_privilege('ductus_evidence', 'app.lock_team_document_shared(uuid)', 'EXECUTE'),
  'the owner of the evidence functions may');
SELECT is(left(pg_temp.ask('ana', $$ SELECT app.lock_team_document_shared('00000000-0000-4000-8000-000000000505')::text $$), 5), '42501',
  'the web role is refused the shared lock');
SELECT is(left(pg_temp.ask('ana', $$ SELECT app.lock_team_document('00000000-0000-4000-8000-000000000505')::text $$), 5), '42501',
  'and the exclusive one');
SELECT * FROM finish();
ROLLBACK;
