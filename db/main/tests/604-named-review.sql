BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
  'named review grants enforce RLS under the identity owner')
FROM pg_class WHERE oid = 'collaboration.named_review_share'::regclass;
SELECT is_empty(
  $$ SELECT r.role FROM (
       SELECT rolname::text AS role FROM pg_roles
        WHERE rolname LIKE 'ductus\_%' AND NOT rolsuper AND NOT pg_has_role(oid, 'ductus_identity', 'MEMBER')
       UNION ALL SELECT 'public'
     ) r
     WHERE has_table_privilege(r.role, 'collaboration.named_review_share', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(r.role, 'collaboration.named_review_share', 'SELECT,INSERT,UPDATE,REFERENCES') $$,
  'no runtime role outside the owner role has direct table or column rights on named review grants');
INSERT INTO ref VALUES ('named-r1-image',gen_random_uuid()::text), ('named-r2-image',gen_random_uuid()::text),
  ('named-wrong-hash',gen_random_uuid()::text);

SET LOCAL ROLE ductus_identity;
INSERT INTO institution.course_member (course_id,institution_id,user_id,role,member_from)
VALUES (pg_temp.id('k1'),pg_temp.id('fak_a'),pg_temp.id('marko'),'teacher',now()-interval '1 day');
INSERT INTO identity.person_name (institution_id,user_id,given_name,family_name)
VALUES (pg_temp.id('fak_a'),pg_temp.id('vesna'),'Vesna','Test'),
       (pg_temp.id('fak_a'),pg_temp.id('marko'),'Marko','Test')
ON CONFLICT DO NOTHING;
INSERT INTO institution.work_attachment
  (id,institution_id,assignment_id,student_id,media_type,byte_size,sha256,storage_ref)
VALUES (pg_temp.id('named-r1-image'),pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('ana'),
        'image/png',100,repeat('1',64),'pictures/named-r1'),
       (pg_temp.id('named-r2-image'),pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('ana'),
        'image/png',100,repeat('2',64),'pictures/named-r2'),
       (pg_temp.id('named-wrong-hash'),pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('ana'),
        'image/png',100,repeat('3',64),'pictures/named-wrong-hash');
RESET ROLE;

CREATE FUNCTION pg_temp.named_text(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('id','6f36108d-22f3-4ee9-ac75-b3bf81501eae',
    'children',jsonb_build_array(jsonb_build_object('text',p_text))),
    jsonb_build_object('type','image',
      'attachmentId',pg_temp.id(CASE WHEN p_text = 'Odabrani tekst.' THEN 'named-r1-image' ELSE 'named-r2-image' END),
      'attachmentSha256',repeat(CASE WHEN p_text = 'Odabrani tekst.' THEN '1' ELSE '2' END,64)),
    jsonb_build_object('type','image','attachmentId',pg_temp.id('named-wrong-hash'),'attachmentSha256',repeat('0',64))))::text
$$;
CREATE FUNCTION pg_temp.named_anchor(p_text text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('nodeId','6f36108d-22f3-4ee9-ac75-b3bf81501eae','quote',p_text,
    'prefix','','suffix','','startHint',0,'endHint',length(p_text))
$$;
CREATE FUNCTION pg_temp.named_live(p_actor text,p_etag text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,format($q$ SELECT concat_ws('|',outcome,revision,attempt,body::jsonb #>> '{nodes,0,children,0,text}')
    FROM collaboration.read_teacher_live_state('doc-a',%L) $q$,p_etag))
$$;
CREATE FUNCTION pg_temp.named_comment(p_actor text,p_revision integer,p_quote text,p_original text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,format($q$ SELECT collaboration.create_shared_suggestion_comment('doc-a','Prijedlog.',
    %L::jsonb,%s,'Ispravljeni tekst.',%L,'sugg')::text $q$,pg_temp.named_anchor(p_quote),p_revision,
    pg_temp.sha(pg_temp.named_text(p_original))))
$$;
CREATE FUNCTION pg_temp.named_thread() RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM collaboration.comment_thread WHERE document_id = 'doc-a' AND named_review_share_id IS NOT NULL
$$;
CREATE FUNCTION pg_temp.named_request(p_action text,p_store boolean) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna',CASE WHEN p_store THEN format($q$ SELECT collaboration.record_work_request_key(
    %L,'doc-a','9d1678b9-7cf8-46ae-a221-84d0e1520afa',%L::uuid)::text $q$,p_action,
    CASE WHEN p_action = 'collaboration.suggestions' THEN
      (SELECT id FROM collaboration.suggestion WHERE document_id = 'doc-a') ELSE pg_temp.named_thread() END)
  ELSE format($q$ SELECT coalesce(outcome_id::text,'new') FROM collaboration.take_work_request_key(
    %L,'doc-a','9d1678b9-7cf8-46ae-a221-84d0e1520afa','{}') $q$,p_action) END)
$$;

CREATE FUNCTION pg_temp.named_image(p_actor text,p_ref text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,format('SELECT storage_ref FROM institution.read_work_attachment({%s})',p_ref))
$$;
SELECT is(pg_temp.ask('ana', $$ SELECT created::text FROM institution.add_research_attachment({z1},
  'dataset','named.csv','text/csv',2048,repeat('a',64),'research/named','Dokaz',ARRAY['Horvat, A.'],
  2026,NULL,NULL,NULL,true) $$),'true','owner saves research data governed by F-10');

SELECT is(pg_temp.call('ana','pkg-a','r1',pg_temp.descriptor(),0,repeat('a',64),
  pg_temp.named_text('Odabrani tekst.'),repeat('b',64)),'reserved','student saves R1');
SELECT is(pg_temp.named_live('vesna'),'empty','R1 is private before the explicit grant');
SELECT is(pg_temp.named_image('vesna','named-r1-image'),'ZD403: forbidden','image is private before grant');
SELECT is(pg_temp.named_image('ana','named-r1-image'),'pictures/named-r1','owner can open their image before grant');
SELECT is(pg_temp.ask('ana',$$ SELECT count(*)::text FROM collaboration.work_revision_share_recipients('doc-a') $$),
  '2','eligible named recipients are offered to owner');
SELECT is(pg_temp.ask('dora',$$ SELECT count(*)::text FROM collaboration.work_revision_share_recipients('doc-a') $$),
  'ZD403: forbidden','another student cannot list recipients');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',1,{petra},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  'ZD403: forbidden','cross-institution grant refused');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',9,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  'ZD404: not found','unsaved revision refused');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',1,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  '1','owner shares one revision with Vesna');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',2,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  'ZD409: share intent conflict','an earlier intent cannot be reused for revision 2');
INSERT INTO ref SELECT 'first-grant',pg_temp.ask('ana',$$ SELECT share_id::text FROM collaboration.work_revision_shares('doc-a') $$);
SELECT is(pg_temp.ask('ana',$$ SELECT share_id::text FROM collaboration.share_work_revision('doc-a',1,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  (SELECT val FROM ref WHERE name='first-grant'),'a repeated share of the same revision returns the original grant');
SELECT is(pg_temp.ask(who,$$ SELECT count(*)::text FROM collaboration.named_review_share $$),
  '42501: permission denied for table named_review_share', who || ' reads shares only through the scoped API')
FROM (VALUES ('ana'), ('vesna')) AS actor(who);
SELECT is(pg_temp.ask('vesna',$$ UPDATE collaboration.named_review_share SET revoked_at = now()
  WHERE id = {first-grant} RETURNING id::text $$),
  '42501: permission denied for table named_review_share','the named recipient cannot change the active grant directly');

SELECT is(pg_temp.named_live('vesna'),'shared|1|Odabrani tekst.','shared snapshot carries a revision and no attempt');
SELECT is(pg_temp.named_live('vesna',pg_temp.sha(pg_temp.named_text('Odabrani tekst.'))),'shared|1','matching ETag keeps shared provenance');
SELECT is(pg_temp.named_live('marko'),'empty','different eligible teacher cannot read R1');
SELECT is(pg_temp.named_image('vesna','named-r1-image'),'pictures/named-r1','named teacher can open the selected image');
SELECT is(pg_temp.named_image('marko','named-r1-image'),'ZD403: forbidden','other eligible teacher cannot open the selected image');
SELECT is(pg_temp.named_image('vesna','named-r2-image'),'ZD403: forbidden','grant does not open a different image');
SELECT is(pg_temp.named_image('vesna','named-wrong-hash'),'ZD403: forbidden','UUID with a mismatched digest does not grant access');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.work_attachments({z1},{ana}) $$),
  '1','list includes only the named revision image');
SELECT is(pg_temp.ask('marko',$$ SELECT count(*)::text FROM institution.work_attachments({z1},{ana}) $$),
  '0','list hides the image from the other teacher');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.research_attachments({z1},{ana}) $$),
  '0','named grant cannot bypass F-10 for research attachments');
SELECT is(pg_temp.ask('vesna',$$ SELECT outcome FROM collaboration.read_live_state('doc-a',NULL) $$),
  'empty','old live reader does not consume named shares');
SELECT is(pg_temp.ask('vesna',$$ SELECT outcome FROM app.read_replay_source('doc-a') $$),'not_found','replay remains closed');
SELECT is(pg_temp.call('ana','pkg-a','r2',pg_temp.descriptor('pkg-a','doc-a','segment-a-2',2,2,1,repeat('e',64),repeat('b',64)),
  1,pg_temp.named_text('Odabrani tekst.'),pg_temp.named_text('Privatan nastavak.'),repeat('e',64)),
  'reserved','student saves R2');
SELECT is(pg_temp.named_live('vesna'),'shared|1|Odabrani tekst.','R2 does not follow the grant');
SELECT is(pg_temp.named_image('vesna','named-r2-image'),'ZD403: forbidden','saved R2 image does not follow the named grant');
SELECT is(pg_temp.named_comment('vesna',2,'Privatan nastavak.','Privatan nastavak.'),'ZD409: conflict','exact R2 suggestion refused');
SELECT is(pg_temp.named_comment('vesna',1,'Privatan nastavak.','Odabrani tekst.'),'ZD422: invalid anchor','anchor must resolve on R1');
SELECT matches(pg_temp.named_comment('vesna',1,'Odabrani tekst.','Odabrani tekst.'),'^[0-9a-f-]{36}$','atomic comment and suggestion');
SELECT is(pg_temp.ask('ana',$$ SELECT count(*)::text FROM collaboration.list_comments_v4('doc-a') $$),'1','owner sees the discussion');
SELECT is(pg_temp.ask('marko',$$ SELECT count(*)::text FROM collaboration.list_comments_v4('doc-a') $$),'0','other teacher cannot see the discussion');
SELECT is(pg_temp.named_request('collaboration.comments.create',false),'new','reserve comment key');
SELECT is(pg_temp.named_request('collaboration.comments.create',true),'','store comment key');
SELECT is(pg_temp.named_request('collaboration.suggestions',false),'new','reserve suggestion key');
SELECT is(pg_temp.named_request('collaboration.suggestions',true),'','store suggestion key');
SELECT matches(pg_temp.ask('vesna',format('SELECT collaboration.reply_comment_draft(''doc-a'', %L::uuid, ''Odgovor.'')::text',
  pg_temp.named_thread())),'^[0-9a-f-]{36}$','active recipient can draft a reply');
SELECT is(pg_temp.sign_suggestion_receipt('ana','r2'),'signed','R2 has a signed segment receipt');
-- Bind a synthetic accepted suggestion to the signed result to exercise both
-- legacy readers with an otherwise admissible, identifiable origin row.
SET LOCAL ROLE ductus_identity;
UPDATE collaboration.suggestion SET state = 'accepted', decided_at = statement_timestamp()
 WHERE document_id='doc-a' AND named_review_share_id IS NOT NULL;
INSERT INTO collaboration.suggestion_application
  (suggestion_id,institution_id,document_id,base_hash,result_hash,node_id,range_start,range_end,revision,bound_at)
SELECT id,institution_id,document_id,pg_temp.sha(pg_temp.named_text('Odabrani tekst.')),
       pg_temp.sha(pg_temp.named_text('Privatan nastavak.')),'6f36108d-22f3-4ee9-ac75-b3bf81501eae',0,4,2,statement_timestamp()
 FROM collaboration.suggestion WHERE document_id='doc-a' AND named_review_share_id IS NOT NULL;
RESET ROLE;

-- The original active grant allows the suggested change to appear in replay
-- only after the accepted segment becomes part of the recorded submission.
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') $$),
  '0','an active grant does not open replay before submission');
SAVEPOINT submitted_named_suggestion;
SELECT pg_temp.ask('ana',$$ SELECT outcome FROM app.request_submission('doc-a',2) $$) AS replay_request \gset
SELECT pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L,%L)',
  (SELECT id FROM evidence.submission_request WHERE document_id='doc-a'),
  pg_temp.sha(pg_temp.named_text('Privatan nastavak.')))) AS replay_submission \gset
SELECT pg_temp.ask('vesna',$$ SELECT concat_ws('|', left(segment_hash,1), revision, before_revision, anchor->>'quote')
  FROM app.read_replay_suggestions('doc-a') $$) AS replay_recipient \gset
SELECT pg_temp.ask('marko',$$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') $$) AS replay_other_teacher \gset
ROLLBACK TO SAVEPOINT submitted_named_suggestion;
SELECT is(:'replay_request'::text,'requested','fixture: owner requests submission with the accepted suggestion');
SELECT is(:'replay_submission'::text,'recorded','fixture: owner submits the accepted suggestion');
SELECT is(:'replay_recipient'::text,'e|2|1|Odabrani tekst.','active named recipient sees the exact accepted segment after submission');
SELECT is(:'replay_other_teacher'::text,'0','another teacher sees no replay event from the named discussion');
SELECT is(pg_temp.ask('ana',$$ SELECT collaboration.revoke_work_revision_share('doc-a',share_id)
  FROM collaboration.work_revision_shares('doc-a') $$),'revoked','owner revokes R1');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',1,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  'ZD409: share intent conflict','an earlier intent cannot be reused for revision 1');
SELECT is(pg_temp.named_live('vesna'),'empty','revocation hides R1');
SELECT is(pg_temp.named_image('vesna','named-r1-image'),'ZD403: forbidden','revocation closes direct image access');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.work_attachments({z1},{ana}) $$),
  '0','revocation removes the image from the list');
SELECT is(pg_temp.ask('vesna',$$ SELECT collaboration.publish_comments('doc-a')::text $$),'ZD409: conflict','revoked grant cannot publish its draft');
SELECT is(pg_temp.ask('vesna',format('SELECT collaboration.set_comment_thread_criterion(''doc-a'',%L::uuid,NULL,NULL)::text',
  pg_temp.named_thread())),'ZD404: not found','revoked grant cannot alter criterion');
SELECT is(pg_temp.ask('vesna',format('SELECT collaboration.add_comment_thread_place(''doc-a'',%L::uuid,%L::jsonb)::text',
  pg_temp.named_thread(),pg_temp.named_anchor('Privatan nastavak.'))),'ZD404: not found','revoked grant cannot add a place');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',1,{vesna},gen_random_uuid()) $$),
  '1','same revision can be explicitly shared again');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',1,{vesna},'30411ab4-7af3-4f34-814f-a16e9812ac81') $$),
  'ZD409: share intent conflict','a revoked intent cannot take over a new grant for the same revision');
SELECT isnt(pg_temp.ask('ana',$$ SELECT share_id::text FROM collaboration.work_revision_shares('doc-a') $$),
  (SELECT val FROM ref WHERE name='first-grant'),'a fresh decision has a distinct grant identifier');
SELECT is(pg_temp.named_request('collaboration.comments.create',false),'ZD403: forbidden','comment retry cannot recover old grant outcome');
SELECT is(pg_temp.named_request('collaboration.suggestions',false),'ZD403: forbidden','suggestion retry cannot recover old grant outcome');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM collaboration.list_suggestions('doc-a') $$),
  '0','new grant does not restore old suggestion visibility');
SELECT is((SELECT count(*) FROM audit.access_log WHERE document_id='doc-a' AND surface='shared_text'
  AND reader_id=pg_temp.id('vesna')),1::bigint,'shared read was audited');

SELECT is(pg_temp.ask('ana',$$ SELECT count(*)::text FROM collaboration.suggestion_origin_ranges('doc-a',2) $$),
  '1','owner can read provenance of accepted named suggestion');
SELECT is(pg_temp.ask('marko',$$ SELECT count(*)::text FROM collaboration.suggestion_origin_ranges('doc-a',2) $$),
  '0','other teacher cannot read signed private suggestion provenance');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM collaboration.suggestion_origin_ranges('doc-a',2) $$),
  '0','a new grant does not restore old suggestion provenance');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') $$),
  '0','replay cannot use the named grant to disclose the accepted suggestion');

SELECT is(pg_temp.ask('ana',$$ SELECT outcome FROM app.request_submission('doc-a',2) $$),
  'requested','owner asks to submit revision 2');
SELECT is(pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L,%L)',
  (SELECT id FROM evidence.submission_request WHERE document_id='doc-a' AND revision=2),
  pg_temp.sha(pg_temp.named_text('Privatan nastavak.')))), 'recorded','revision 2 is submitted');
SELECT is(pg_temp.named_live('vesna'),'submitted|2|1|Privatan nastavak.','submission takes precedence over an older grant');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.share_work_revision('doc-a',2,{vesna},gen_random_uuid()) $$),
  'ZD409: revision already covered by submission','same submission revision cannot replace grant');
SELECT is(pg_temp.ask('ana',$$ SELECT revision::text FROM collaboration.work_revision_shares('doc-a') $$),
  '1','failed replacement preserves the existing grant');
SELECT is(pg_temp.ask('marko',$$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') $$),
  '0','submission does not expose a named discussion to another teacher');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM app.read_replay_suggestions('doc-a') $$),
  '0','submission and a renewed grant do not restore replay of the revoked discussion');

SELECT is(pg_temp.named_image('vesna','named-r1-image'),'pictures/named-r1','the renewed R1 grant still admits its image');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.research_attachments({z1},{ana}) $$),
  '0','recorded but unconfirmed submission still does not admit research data');
SET LOCAL ROLE ductus_identity;
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND role='teacher';
RESET ROLE;
SELECT is(pg_temp.named_image('vesna','named-r1-image'),'ZD403: forbidden','a grant cannot outlive teacher authority');

SELECT * FROM finish();
ROLLBACK;
