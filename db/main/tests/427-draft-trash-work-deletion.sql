-- ARH-D2 (D-299): a student trashes and restores only their own draft; a
-- submitted work is deleted only through a request that the administrator of
-- its institution decides; every step leaves a trail without content. Every
-- person, document and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.v(p_actor text, p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, p_sql)
$$;
CREATE FUNCTION pg_temp.events(p_document text, p_kind text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM evidence.work_deletion_event WHERE document_id = p_document AND kind = p_kind
$$;
CREATE FUNCTION pg_temp.request_of(p_document text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM evidence.work_deletion_request WHERE document_id = p_document ORDER BY created_at DESC LIMIT 1
$$;

-- Shape: owner, definer, empty search_path; who may execute.
SELECT is(
  ARRAY(SELECT p.oid::regprocedure::text || ':' || pg_get_userbyid(p.proowner) FROM pg_proc p
         WHERE p.oid IN ('app.trash_draft(text)'::regprocedure, 'app.restore_draft(text)'::regprocedure,
                         'app.trashed_drafts()'::regprocedure, 'app.request_work_deletion(text,text)'::regprocedure,
                         'app.my_work_deletion_requests()'::regprocedure,
                         'app.work_deletion_decide(uuid,boolean)'::regprocedure,
                         'app.work_deletion_pending_of()'::regprocedure,
                         'app.approve_work_deletion(uuid)'::regprocedure, 'app.reject_work_deletion(uuid)'::regprocedure,
                         'app.pending_work_deletions()'::regprocedure)
           AND p.prosecdef AND 'search_path=""' = ANY (p.proconfig)
         ORDER BY 1),
  ARRAY['app.approve_work_deletion(uuid):ductus_identity', 'app.my_work_deletion_requests():ductus_evidence',
        'app.pending_work_deletions():ductus_identity', 'app.reject_work_deletion(uuid):ductus_identity',
        'app.request_work_deletion(text,text):ductus_evidence', 'app.restore_draft(text):ductus_evidence',
        'app.trash_draft(text):ductus_evidence', 'app.trashed_drafts():ductus_evidence',
        'app.work_deletion_decide(uuid,boolean):ductus_evidence', 'app.work_deletion_pending_of():ductus_evidence'],
  'every function runs as its owner with an empty search_path');
SELECT is(
  ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                   'ductus_test_stranger']) AS r
         WHERE has_function_privilege(r, 'app.trash_draft(text)', 'EXECUTE')),
  ARRAY['ductus_app'], 'only the web role may trash a draft');
SELECT is(
  ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                   'ductus_test_stranger']) AS r
         WHERE has_function_privilege(r, 'app.approve_work_deletion(uuid)', 'EXECUTE')),
  ARRAY['ductus_app', 'ductus_identity'], 'only the web role (and the owner role) may approve a deletion');
SELECT is(
  ARRAY(SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                                   'ductus_test_stranger']) AS r
         WHERE has_function_privilege(r, 'app.work_deletion_decide(uuid,boolean)', 'EXECUTE')),
  ARRAY['ductus_identity'], 'the decision helper is reached only through the administrator check');
SELECT is(
  ARRAY(SELECT t FROM unnest(ARRAY['evidence.draft_trash', 'evidence.work_deletion_request',
                                   'evidence.work_deletion_event']) AS t
         WHERE has_table_privilege('ductus_app', t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')),
  '{}'::text[], 'the web role has no privilege on the three tables');

-- Without a session nothing happens.
SELECT is(pg_temp.v('anon', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'unauthenticated',
  'no session cannot trash');
SELECT is(pg_temp.v('anon', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'x') $$), 'unauthenticated',
  'no session cannot request');
SELECT matches(pg_temp.v('anon', $$ SELECT outcome FROM app.approve_work_deletion(gen_random_uuid()) $$), '^ZD401: ',
  'no session cannot approve');

-- Draft: nobody but Ana trashes it.
SELECT is(pg_temp.v('dora', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'not_found',
  'a classmate cannot trash Ana''s draft');
SELECT is(pg_temp.v('tomo', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'not_found',
  'a student of another institution cannot trash it');
SELECT is(pg_temp.v('vesna', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'not_found',
  'the teacher cannot trash a student''s draft');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'not_found',
  'the institution administrator cannot trash a student''s draft');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('nobody') $$), 'not_found',
  'a document that does not exist is not found');
SELECT is((SELECT count(*) FROM evidence.draft_trash), 0::bigint, 'no refused call left a trash row');

SELECT is(pg_temp.v('ana', $$ SELECT outcome || ':' || (purge_after - now())::text FROM app.trash_draft('doc-a') $$),
  'trashed:30 days', 'Ana trashes her draft for 30 days');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'already_trashed',
  'trashing it again changes nothing');
SELECT is(pg_temp.v('ana', $$ SELECT string_agg(document_id, ',') FROM app.trashed_drafts() $$), 'doc-a',
  'Ana sees her draft in the trash');
SELECT is(pg_temp.v('dora', $$ SELECT count(*)::text FROM app.trashed_drafts() $$), '0',
  'a classmate sees nothing in Ana''s trash');
SELECT is(pg_temp.v('iva', $$ SELECT count(*)::text FROM app.trashed_drafts() $$), '0',
  'the administrator sees nothing in Ana''s trash');

-- Restore: only Ana.
SELECT is(pg_temp.v('dora', $$ SELECT outcome FROM app.restore_draft('doc-a') $$), 'not_found',
  'a classmate cannot restore Ana''s draft');
SELECT is(pg_temp.v('vesna', $$ SELECT outcome FROM app.restore_draft('doc-a') $$), 'not_found',
  'the teacher cannot restore it');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.restore_draft('doc-a') $$), 'restored',
  'Ana restores her draft');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.restore_draft('doc-a') $$), 'not_trashed',
  'a restored draft is no longer in the trash');
SELECT is(pg_temp.v('ana', $$ SELECT count(*)::text FROM app.trashed_drafts() $$), '0', 'and her trash is empty');
SELECT is(pg_temp.events('doc-a', 'draft_trashed') || '/' || pg_temp.events('doc-a', 'draft_restored'), '1/1',
  'the trail holds one trash and one restore');

-- After 30 days a draft is no longer restored (Tomo's, put in the trash 31 days ago).
INSERT INTO evidence.draft_trash (institution_id, document_id, principal_id, trashed_at, purge_after)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('tomo'), now() - interval '31 days', now() - interval '1 day');
SELECT is(pg_temp.v('tomo', $$ SELECT outcome FROM app.restore_draft('doc-b') $$), 'expired',
  'a draft past its 30 days is not restored');

-- Direct changes are refused, even by the owner role.
SELECT throws_ok($$ UPDATE evidence.draft_trash SET purge_after = now() + interval '1 year' WHERE document_id = 'doc-b' $$,
  'ZD403', 'append-only row', 'the purge date cannot be moved');
SELECT throws_ok($$ DELETE FROM evidence.draft_trash $$, 'ZD403', 'append-only row', 'a trash row is never deleted');
SELECT throws_ok($$ UPDATE evidence.work_deletion_event SET kind = kind $$, 'ZD403', 'append-only row',
  'the trail is not changed');

-- A request for a draft is refused; deletion of a draft is the trash.
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Pogrešan rad') $$),
  'not_submitted', 'a draft is not requested for deletion');

-- Ana submits doc-a.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'submitted',
  'a work with a submission request is not a draft and is not trashed');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Pogrešan rad') $$),
  'not_submitted', 'a request alone is not a submission');
SELECT is(pg_temp.v('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded',
  'fixture: the submission is recorded');

-- Request: only the author, with a reason.
SELECT is(pg_temp.v('dora', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Tuđi rad') $$), 'not_found',
  'a request for someone else''s work is refused');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Tuđi rad') $$), 'not_found',
  'the administrator does not request on the student''s behalf');
SELECT is(pg_temp.v('vesna', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Tuđi rad') $$), 'not_found',
  'nor does the teacher');
SELECT matches(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', '   ') $$), '^ZD422: ',
  'a blank reason is refused');
SELECT matches(pg_temp.v('ana', format('SELECT outcome FROM app.request_work_deletion(%L, %L)', 'doc-a',
  repeat('x', 1001))), '^ZD422: ', 'a reason over 1000 characters is refused');
SELECT is((SELECT count(*) FROM evidence.work_deletion_request), 0::bigint, 'no refused call left a request');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Predala sam pogrešan rad') $$),
  'requested', 'Ana requests deletion of her submitted work');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Opet') $$), 'already_pending',
  'a second request while one is open is not made');
SELECT is(pg_temp.v('ana', $$ SELECT state FROM app.my_work_deletion_requests() $$), 'pending',
  'Ana sees her pending request');
SELECT is(pg_temp.v('dora', $$ SELECT count(*)::text FROM app.my_work_deletion_requests() $$), '0',
  'a classmate does not see it');
SELECT throws_ok($$ DELETE FROM evidence.work_deletion_request $$, 'ZD403', 'append-only row',
  'a request is never deleted');
SELECT throws_ok($$ UPDATE evidence.work_deletion_request SET reason = 'drugo' $$, 'ZD403', 'append-only row',
  'a request''s reason is not changed');
SELECT throws_ok($$ TRUNCATE evidence.work_deletion_event $$, 'ZD403', 'append-only row', 'the trail is not emptied');

-- Decision: only the administrator of the work's institution.
INSERT INTO ref (name, val) VALUES ('req', pg_temp.request_of('doc-a'));
SELECT matches(pg_temp.v('ana', $$ SELECT outcome FROM app.approve_work_deletion({req}::uuid) $$), '^ZD403: ',
  'the student does not approve her own request');
SELECT matches(pg_temp.v('vesna', $$ SELECT outcome FROM app.approve_work_deletion({req}::uuid) $$), '^ZD403: ',
  'the teacher does not approve');
SELECT matches(pg_temp.v('vesna', $$ SELECT count(*)::text FROM app.pending_work_deletions() $$), '^ZD403: ',
  'the teacher does not see pending requests');
SELECT is(pg_temp.v('lea', $$ SELECT outcome FROM app.approve_work_deletion({req}::uuid) $$), 'not_found',
  'the administrator of another institution does not approve');
SELECT is(pg_temp.v('lea', $$ SELECT outcome FROM app.reject_work_deletion({req}::uuid) $$), 'not_found',
  'nor reject');
SELECT is(pg_temp.v('lea', $$ SELECT count(*)::text FROM app.pending_work_deletions() $$), '0',
  'nor see it');
SELECT is((SELECT state FROM evidence.work_deletion_request WHERE id = pg_temp.request_of('doc-a')::uuid), 'pending',
  'the refused calls decided nothing');
SELECT is(pg_temp.v('iva', $$ SELECT document_id || ':' || reason FROM app.pending_work_deletions() $$),
  'doc-a:Predala sam pogrešan rad', 'Iva sees the pending request');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.approve_work_deletion({req}::uuid) $$), 'approved',
  'the administrator of the institution approves');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.reject_work_deletion({req}::uuid) $$), 'already_decided',
  'a decided request is not decided again');
SELECT is((SELECT state || ':' || (decided_by = pg_temp.id('iva'))::text FROM evidence.work_deletion_request
            WHERE id = pg_temp.request_of('doc-a')::uuid), 'approved:true', 'the decision records who decided');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_work_deletion('doc-a', 'Opet') $$), 'already_approved',
  'an approved work is not requested again');
SELECT throws_ok($$ UPDATE evidence.work_deletion_request SET state = 'rejected' $$, 'ZD403', 'append-only row',
  'a decision is not changed afterwards');
SELECT is((SELECT count(*) FROM evidence.submission s JOIN evidence.submission_request r ON r.id = s.submission_request_id
            WHERE r.document_id = 'doc-a'), 1::bigint,
  'approval alone keeps the submission while retention lasts');

-- The trail: one event per step, with the actor.
SELECT is(
  ARRAY(SELECT kind || ':' || (actor_id = pg_temp.id(CASE WHEN kind = 'deletion_approved' THEN 'iva' ELSE 'ana' END))::text
          FROM evidence.work_deletion_event WHERE document_id = 'doc-a' ORDER BY occurred_at, kind),
  ARRAY['deletion_approved:true', 'deletion_requested:true', 'draft_restored:true', 'draft_trashed:true'],
  'the trail holds every step of doc-a with its actor');

SELECT * FROM finish();
ROLLBACK;
