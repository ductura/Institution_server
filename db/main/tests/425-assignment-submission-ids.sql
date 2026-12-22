-- A bulk return starts from a snapshot of the documents the teacher can read.
-- All actors and work come from the synthetic institution and evidence fixtures.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok(p.prosecdef AND p.provolatile='s' AND p.proowner='ductus_evidence'::regrole
  AND 'search_path=""'=ANY(p.proconfig), 'the projection uses one snapshot and an empty search path')
FROM pg_proc p WHERE p.oid='app.assignment_submission_ids(uuid)'::regprocedure;
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth',
                                'ductus_identity','ductus_test_stranger','public']) r
       WHERE has_function_privilege(r,'app.assignment_submission_ids(uuid)','EXECUTE') $$,
  ARRAY['ductus_app'], 'only the application calls the projection besides its owner');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM app.assignment_submission_ids({z1}) $$),
  '^ZD401', 'a session is required');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM app.assignment_submission_ids({z1})
  WHERE document_id='doc-a' AND student_id={ana} AND submission_id IS NULL AND revision IS NULL $$),
  '1', 'a work can have no submission');

-- Dora also has a work on Z1. The setup follows 086-assignment-submissions.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project(id,institution_id,assignment_id,principal_id)
VALUES ('project-d',pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('dora'));
INSERT INTO evidence.document(id,institution_id,project_id,principal_id,current_content_hash)
VALUES ('doc-d',pg_temp.id('fak_a'),'project-d',pg_temp.id('dora'),pg_temp.h('d'));
INSERT INTO evidence.document_revision(document_id,institution_id,revision,base_revision,principal_id,content_hash)
VALUES ('doc-d',pg_temp.id('fak_a'),0,NULL,pg_temp.id('dora'),pg_temp.h('d')),
       ('doc-d',pg_temp.id('fak_a'),1,0,pg_temp.id('dora'),pg_temp.h('e'));
INSERT INTO evidence.submission_request(institution_id,assignment_id,assignment_version,project_id,document_id,
                                        principal_id,revision,content_hash,requested_at)
VALUES (pg_temp.id('fak_a'),pg_temp.id('z1'),2,'project-d','doc-d',pg_temp.id('dora'),1,pg_temp.h('e'),now());
INSERT INTO evidence.submission(submission_request_id,institution_id,principal_id,assignment_id,assignment_version,
                                revision,artifact_hash,requested_at,due_at,recorded_at)
SELECT id,institution_id,principal_id,assignment_id,assignment_version,revision,content_hash,
       requested_at,now()+interval '30 days',now() FROM evidence.submission_request WHERE document_id='doc-d';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;

CREATE FUNCTION pg_temp.current_ids() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', $q$
    SELECT string_agg(document_id || ':' || coalesce(revision::text || ':' || submission_id::text,'-'),
                      ',' ORDER BY document_id)
      FROM app.assignment_submission_ids({z1})
  $q$)
$$;
CREATE FUNCTION pg_temp.request_ana() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a',1) $q$)
$$;
CREATE FUNCTION pg_temp.record_ana(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',q.id,q.content_hash))
    FROM evidence.submission_request q WHERE document_id='doc-a' AND attempt=n
$$;
INSERT INTO ref SELECT 'd1', id::text FROM evidence.submission WHERE principal_id=pg_temp.id('dora');
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved','Ana saves revision 1');
SELECT is(pg_temp.request_ana(),'requested','Ana requests a submission');
SELECT is(pg_temp.current_ids(),'doc-a:-,doc-d:1:' || pg_temp.id('d1'),'a pending request has no submission id');
SELECT is(pg_temp.record_ana(1),'recorded','Ana submits revision 1');
INSERT INTO ref SELECT 'a1', id::text FROM evidence.submission WHERE principal_id=pg_temp.id('ana');
SELECT is(pg_temp.current_ids(),'doc-a:1:' || pg_temp.id('a1') || ',doc-d:1:' || pg_temp.id('d1'),
  'each work has its own id, even with equal revision numbers');
SELECT is(pg_temp.ask(a.actor,$$ SELECT count(*) FROM app.assignment_submission_ids({z1}) $$),'0',
  a.actor || ' sees no rows') FROM (VALUES ('ana'),('dora'),('marko'),('tomo'),('petra')) a(actor);
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*) FROM app.assignment_submission_ids({z3}) $$),
  '0','another institution has no rows');

SELECT is(pg_temp.ask('vesna',$$ SELECT outcome FROM app.return_work_for_revision(
  'doc-a','Doradi tekst.',NULL,{a1}::uuid) $$),'returned','the first return leaves the earlier selection stale');
SELECT is(pg_temp.current_ids(),'doc-a:-,doc-d:1:' || pg_temp.id('d1'),'a returned attempt has no current id');
SELECT is(pg_temp.request_ana(),'requested','the same revision can be submitted again');
SELECT is(pg_temp.record_ana(2),'recorded','the second submission is recorded');
INSERT INTO ref SELECT 'a2', id::text FROM evidence.submission
 WHERE principal_id=pg_temp.id('ana') AND id<>pg_temp.id('a1');
SELECT is(pg_temp.current_ids(),'doc-a:1:' || pg_temp.id('a2') || ',doc-d:1:' || pg_temp.id('d1'),
  'the new attempt replaces the prior id');

-- One invocation of ask runs the two calls in the same subtransaction.
-- The second work changed after the selection. The first return must roll back.
SELECT matches(pg_temp.ask('vesna',$$
  SELECT outcome FROM app.return_work_for_revision('doc-d','Skupna dorada.',NULL,{d1}::uuid);
  SELECT outcome FROM app.return_work_for_revision('doc-a','Skupna dorada.',NULL,{a1}::uuid)
$$),'^ZD409','a stale second id aborts the batch');
SELECT is((SELECT count(*) FROM evidence.submission_return),1::bigint,'the first work was not returned either');
SELECT is(pg_temp.current_ids(),'doc-a:1:' || pg_temp.id('a2') || ',doc-d:1:' || pg_temp.id('d1'),
  'both current submissions remain active');
SELECT is(pg_temp.ask('vesna',$$
  SELECT outcome FROM app.return_work_for_revision('doc-d','Skupna dorada.',NULL,{d1}::uuid);
  SELECT outcome FROM app.return_work_for_revision('doc-a','Skupna dorada.',NULL,{a2}::uuid)
$$),'returned','the refreshed pair succeeds');
SELECT is(pg_temp.current_ids(),'doc-a:-,doc-d:-','both current submissions were returned');
SELECT * FROM finish();
ROLLBACK;
