BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
CREATE FUNCTION pg_temp.private_live(actor text, known text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(actor, format($q$ SELECT concat_ws('|',outcome,content_hash,revision,attempt,left(body,1))
    FROM collaboration.read_teacher_live_state('doc-a', %L) $q$,known))
$$;
CREATE FUNCTION pg_temp.private_legacy(actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(actor,$q$ SELECT concat_ws('|',outcome,left(body,2)) FROM collaboration.read_live_state('doc-a',NULL) $q$)
$$;
CREATE FUNCTION pg_temp.private_record(rev bigint, letter text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$ SELECT outcome FROM app.record_submission(
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = %s
     ORDER BY attempt DESC LIMIT 1), %L) $q$,rev,pg_temp.h(letter)))
$$;
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)), 'reserved','R1 checkpoint');
SELECT is(pg_temp.ask('ana',$q$ SELECT outcome FROM collaboration.publish_live_state('doc-a',NULL,'R1') $q$),'accepted','R1 live write');
SELECT is(pg_temp.private_legacy('ana'),'state|R1','owner reads the unsent draft');
SELECT is(pg_temp.private_legacy('vesna'),'empty','legacy teacher read is private');
SELECT is(pg_temp.private_live('vesna',pg_temp.sha('R1')),'empty','a private ETag cannot expose R1');
SELECT is(pg_temp.private_live('ana'),'ZD403: forbidden','owner cannot use the teacher RPC');
SELECT is(pg_temp.private_live('dora'),'ZD403: forbidden','other student cannot use the teacher RPC');
SELECT is(pg_temp.ask('vesna',$q$ SELECT outcome FROM app.read_replay_source('doc-a') $q$),'not_found','teacher replay does not reveal R1');
SELECT is(pg_temp.ask('vesna',$q$ SELECT outcome FROM app.read_work_export('doc-a') $q$),'not_found','teacher export does not reveal R1');
SELECT is(pg_temp.ask('vesna',$q$ SELECT coalesce(left(body,1), '-') FROM app.fast_path_works({z1}) WHERE student_id = {ana} $q$),
  '-', 'the first fast-path window contains no private draft');
SELECT is(pg_temp.ask('ana',$q$ SELECT outcome FROM app.request_submission('doc-a',1) $q$),'requested','request first submission');
SELECT is(pg_temp.private_live('vesna'),'empty','request alone does not publish');
SELECT is(pg_temp.private_record(1,'d'),'recorded','record P1');
SELECT is((SELECT count(*) FROM evidence.submission_receipt r
            JOIN evidence.submission s ON s.id = r.submission_id
            JOIN evidence.submission_request q ON q.id = s.submission_request_id
           WHERE q.document_id = 'doc-a'),0::bigint,'P1 is recorded before its signed receipt');
SELECT is(pg_temp.private_live('vesna'),format('submitted|%s|1|1|d',pg_temp.h('d')),'publish immutable P1');
SELECT is((SELECT count(*) FROM audit.access_log WHERE document_id='doc-a' AND surface='submitted_text'),1::bigint,'teacher read is audited');
SELECT is(pg_temp.ask('vesna',$q$ SELECT outcome FROM app.return_work_for_revision('doc-a','Doradi uvod.',NULL) $q$),'returned','return P1');
SELECT is(pg_temp.ask('vesna',$q$ SELECT collaboration.guard_shown_comment('doc-a',1,true,encode(sha256(convert_to(repeat('d',64),'UTF8')),'hex'))::text $q$),
  'true','returned P1 still identifies the shown submission');
SELECT matches(pg_temp.ask('vesna',$q$ SELECT collaboration.create_revision_comment('doc-a','Vraćena revizija.',NULL,1)::text $q$),
  '^[0-9a-f-]{36}$','an unmarked comment can name returned P1 before P2');
SELECT is(pg_temp.call('ana','pkg-a','request-2',pg_temp.descriptor('pkg-a','doc-a','segment-a-2',2,2,1,repeat('c',64),repeat('b',64)),
 1,repeat('d',64),repeat('e',64),repeat('c',64)),'reserved','private R2 checkpoint');
SELECT is(pg_temp.private_live('vesna',pg_temp.h('d')),format('submitted|%s|1|1',pg_temp.h('d')),'teacher retains P1 at the same ETag through R2');
UPDATE evidence.fast_path_window SET works = jsonb_build_object('doc-a',jsonb_build_object('revision',2,'submitted',false))
 WHERE reader_id = pg_temp.id('vesna');
SELECT is(pg_temp.ask('vesna',$q$ SELECT coalesce(left(body,1), '-') FROM app.fast_path_works({z1}) WHERE student_id = {ana} $q$),
  'd', 'an old fast-path window carrying private R2 falls back to P1');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT string_agg(left(body,1),',' ORDER BY body)
  FROM app.read_replay_checkpoints('doc-a',%L::text[]) $q$,ARRAY[pg_temp.h('d'),pg_temp.h('e')])),
  'd', 'the checkpoint reader returns P1 and keeps R2 private');
SELECT is(pg_temp.ask('vesna',$q$ SELECT outcome FROM app.read_work_export('doc-a',2) $q$),'not_found','explicit revision cannot export R2');
SELECT is(pg_temp.ask('ana',$q$ SELECT outcome FROM app.request_submission('doc-a',2) $q$),'requested','request P2');
SELECT is(pg_temp.ask('vesna',$q$ SELECT collaboration.guard_shown_comment('doc-a',1,true,encode(sha256(convert_to(repeat('d',64),'UTF8')),'hex'))::text $q$),
  'true','the pending request does not replace P1');
SELECT is(pg_temp.private_record(2,'e'),'recorded','record P2');
SELECT is(pg_temp.ask('vesna',$q$ SELECT collaboration.create_revision_comment('doc-a','Stara revizija.',NULL,1)::text $q$),
  'ZD422: invalid input','an unmarked comment also rejects stale P1 after P2');
SELECT matches(pg_temp.ask('vesna',$q$ SELECT collaboration.create_revision_comment('doc-a','Aktualna revizija.',NULL,2)::text $q$),
  '^[0-9a-f-]{36}$','an unmarked comment can name the current P2');
SELECT is(pg_temp.ask('vesna',$q$ SELECT collaboration.guard_shown_comment('doc-a',1,true,encode(sha256(convert_to(repeat('d',64),'UTF8')),'hex'))::text $q$),
  'ZD409: conflict','a comment for the previously displayed P1 cannot attach after P2');
SELECT is(pg_temp.ask('vesna',$q$ SELECT collaboration.guard_shown_comment('doc-a',2,true,encode(sha256(convert_to(repeat('e',64),'UTF8')),'hex'))::text $q$),
  'true','P2 now identifies the shown submission');
SELECT is(pg_temp.private_live('vesna'),format('submitted|%s|2|2|e',pg_temp.h('e')),'publish P2');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT string_agg(left(body,1),',' ORDER BY body)
  FROM app.read_replay_checkpoints('doc-a',%L::text[]) $q$,ARRAY[pg_temp.h('d'),pg_temp.h('e')])),
  'd,e', 'after P2 the teacher can read both the historical P1 and P2 checkpoints');
SELECT is(pg_temp.private_live('dora'),'ZD403: forbidden','other student still has no access');
SELECT is(pg_temp.ask('vesna',$q$ SELECT outcome FROM app.return_work_for_revision('doc-a','Provjeri naslov.',NULL) $q$),
  'returned','return P2');
SELECT is(pg_temp.ask('ana',$q$ SELECT outcome FROM app.request_submission('doc-a',2) $q$),
  'requested','resubmit the same revision');
SELECT is(pg_temp.private_record(2,'e'),'recorded','same checkpoint records as a new attempt');
SELECT is(pg_temp.private_live('vesna',pg_temp.h('e')),format('submitted|%s|2|3',pg_temp.h('e')),
  'a matching P2 ETag retains the new submission attempt without returning bytes');
SELECT * FROM finish();
ROLLBACK;
