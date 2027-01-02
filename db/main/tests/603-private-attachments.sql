BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO ref VALUES ('picture-p1',gen_random_uuid()::text), ('picture-r2',gen_random_uuid()::text);
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_attachment
  (id,institution_id,assignment_id,student_id,media_type,byte_size,sha256,storage_ref)
VALUES (pg_temp.id('picture-p1'),pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('ana'),'image/png',100,repeat('1',64),'pictures/first'),
       (pg_temp.id('picture-r2'),pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('ana'),'image/png',100,repeat('2',64),'pictures/second');
RESET ROLE;

CREATE FUNCTION pg_temp.picture_read(p_actor text,p_ref text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,format('SELECT storage_ref FROM institution.read_work_attachment({%s})',p_ref))
$$;
CREATE FUNCTION pg_temp.research_read(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor,format('SELECT title FROM institution.read_research_attachment(%L)',
    (SELECT id FROM institution.research_attachment WHERE file_name = 'first.csv')))
$$;
CREATE FUNCTION pg_temp.picture_body(p_ref text,p_hash text) RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('type','image',
    'attachmentId',pg_temp.id(p_ref),'attachmentSha256',repeat(p_hash,64))))::text
$$;

SELECT is(pg_temp.ask('ana', $$ SELECT created::text FROM institution.add_research_attachment({z1},
  'dataset','first.csv','text/csv',2048,repeat('a',64),'research/first','Opis P1',ARRAY['Horvat, A.'],
  2026,NULL,NULL,NULL,true) $$),'true','owner saves included research attachment');
SELECT is(pg_temp.call('ana','pkg-a','r1',pg_temp.descriptor(),0,repeat('a',64),pg_temp.picture_body('picture-p1','1'),
  repeat('b',64)),'reserved','first revision saves exact image reference');
SELECT is(pg_temp.picture_read('ana','picture-p1'),'pictures/first','owner can read own draft image');
SELECT is(pg_temp.picture_read('vesna','picture-p1'),'ZD403: forbidden','teacher cannot read image of draft R1');
SELECT is(pg_temp.research_read('ana'),'Opis P1','owner can read private research attachment');
SELECT is(pg_temp.research_read('vesna'),'ZD403: forbidden','teacher cannot read private research attachment');
SELECT is(pg_temp.ask('ana',$$ SELECT outcome FROM app.request_submission('doc-a',1) $$),'requested','request first submission');
SELECT is(pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L,%L)',
  (SELECT id FROM evidence.submission_request WHERE document_id='doc-a'),
  pg_temp.sha(pg_temp.picture_body('picture-p1','1')))),'recorded','record first submission');
SELECT is(pg_temp.picture_read('vesna','picture-p1'),'pictures/first','recorded submission admits its image');
SELECT is(pg_temp.research_read('vesna'),'ZD403: forbidden','F-10 waits for the receipt');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.research_attachments({z1},{ana}) $$),
  '0','pending receipt does not admit listed research files');

-- This test exercises receipt state, not the signing worker.
SET LOCAL session_replication_role = replica;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_receipt (submission_id,institution_id,principal_id,issuance_id,key_id,key_version,
  signed_at,receipt_payload,payload_digest_sha256,signature)
SELECT id,institution_id,principal_id,gen_random_uuid(),'fixture','1',clock_timestamp(),'{}',pg_temp.sha('{}'),
  '{"keyId":"fixture","keyVersion":"1"}' FROM evidence.submission WHERE revision=1;
RESET ROLE;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.research_read('vesna'),'Opis P1','receipt admits the included research version');
SELECT is(pg_temp.ask('vesna',$$ SELECT outcome FROM app.return_work_for_revision('doc-a','Doradi.',NULL) $$),
  'returned','first submission is returned for revision');
SELECT is(pg_temp.call('ana','pkg-a','r2',pg_temp.descriptor('pkg-a','doc-a','segment-a-2',2,2,1,repeat('c',64),repeat('b',64)),
  1,pg_temp.picture_body('picture-p1','1'),pg_temp.picture_body('picture-r2','2'),repeat('c',64)),'reserved','student saves private R2');
SELECT is(pg_temp.picture_read('vesna','picture-p1'),'pictures/first','P1 image stays readable after R2');
SELECT is(pg_temp.picture_read('vesna','picture-r2'),'ZD403: forbidden','new R2 image stays private');
SELECT is(pg_temp.ask('vesna',$$ SELECT count(*)::text FROM institution.work_attachments({z1},{ana}) $$),
  '1','list includes only the image in the submitted revision');
SELECT is(pg_temp.research_read('vesna'),'Opis P1','first confirmed research version remains available');

SELECT is(pg_temp.ask('ana',$$ SELECT CASE WHEN created THEN 'linked' END
  FROM institution.add_attachment_blur({z1},{picture-r2},{picture-p1}) $$),'linked','owner links a private blurred copy');
SELECT is(pg_temp.picture_read('vesna','picture-p1'),'pictures/first','private blur does not replace the submitted original');
SELECT is(pg_temp.picture_read('vesna','picture-r2'),'ZD403: forbidden','linking a blur does not share the private file');

SET LOCAL session_replication_role = replica;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_withdrawal
  (id,submission_id,institution_id,principal_id,assignment_id,withdrawn_at,due_at,key_id,key_version,
   signed_at,receipt_payload,payload_digest_sha256)
SELECT gen_random_uuid(),s.id,s.institution_id,s.principal_id,s.assignment_id,clock_timestamp(),
       clock_timestamp()+interval '1 day','fixture','1',clock_timestamp(),'withdrawn',pg_temp.sha('withdrawn')
  FROM evidence.submission s WHERE s.revision=1;
RESET ROLE;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.picture_read('vesna','picture-p1'),'ZD403: forbidden','withdrawal closes the only publication of the image');
SELECT is(pg_temp.research_read('vesna'),'ZD403: forbidden','withdrawal also closes the confirmed research package');
SELECT is(pg_temp.picture_read('ana','picture-p1'),'pictures/first','withdrawal preserves owner access to the image');
SELECT is(pg_temp.research_read('ana'),'Opis P1','withdrawal preserves owner access to the research attachment');

SELECT * FROM finish();
ROLLBACK;
