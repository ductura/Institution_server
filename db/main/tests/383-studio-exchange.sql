-- Shared Studio. All people, documents and data are fictitious.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok((SELECT relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole
             FROM pg_class WHERE oid = 'collaboration.studio_exchange'::regclass),
  'the identity role owns the table and RLS is forced');
SELECT ok((SELECT count(*) = 1 AND bool_and(roles = '{ductus_identity}' AND cmd = 'ALL')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'studio_exchange'),
  'the only policy is for the owner');
SELECT ok(NOT has_table_privilege(r, 'collaboration.studio_exchange',
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND has_function_privilege(r, 'collaboration.get_studio_exchange(text,text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.write_studio_exchange(text,text,text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.delete_studio_exchange(text,uuid)', 'EXECUTE') = (r = 'ductus_retention'),
  r || ' has only the required RPCs and no direct table access')
FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger']) r;
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = f::regprocedure), 'protected function ' || f)
FROM unnest(ARRAY['collaboration.get_studio_exchange(text,text)','collaboration.write_studio_exchange(text,text,text)',
                  'collaboration.delete_studio_exchange(text,uuid)']) f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'), 'temporary privilege revoked');

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.feed(a text, l text, d text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT collaboration.get_studio_exchange(%L, %L)', d, l))
$$;
CREATE FUNCTION pg_temp.share(a text, l text, c jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT collaboration.write_studio_exchange(''doc-a'', %L, %L)::text', l,
                               c || jsonb_build_object('lane', l)))
$$;
CREATE FUNCTION pg_temp.step(a text, l text, op text, v bigint, body text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.share(a, l,
    jsonb_strip_nulls(jsonb_build_object('id', (SELECT id FROM collaboration.studio_exchange WHERE lane = l LIMIT 1),
                                       'revision', v, 'op', op, 'text', body)))
$$;

SELECT ok(NOT has_function_privilege(r, 'collaboration.studio_participants(text,text)', 'EXECUTE'),
          r || ' cannot call the internal relation helper')
FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger']) r;
SELECT is(pg_temp.feed('vesna','audio')::jsonb::text, '{"items": [], "candidates": []}', 'no audio or candidates yet');
SELECT is(pg_temp.feed('ana','portfolio')::jsonb::text, '{"items": [], "candidates": []}', 'no portfolio yet');
SELECT is(pg_temp.feed('ana','mentors'), 'ZD403: forbidden', 'no student can list the pairs');
SELECT is(pg_temp.feed('vesna','mentors')::jsonb #>> '{candidates,0,id}', pg_temp.id('marko')::text,
          'the other eligible teacher is available');
SELECT is(jsonb_array_length(pg_temp.feed('vesna','mentors')::jsonb->'candidates')::text, '1',
          'self, unrelated and unconfirmed teachers are not offered');
SELECT is(pg_temp.feed('vesna','audio','unknown'), 'ZD403: forbidden', 'an unknown work opens nothing');
SELECT ok(pg_temp.feed(a,l) LIKE 'ZD401:%', a || ' reads no ' || l)
  FROM unnest(ARRAY['anon','closed','expired']) a CROSS JOIN unnest(ARRAY['audio','portfolio','private','mentors']) l;
SELECT is(pg_temp.feed(a,l),'ZD403: forbidden', a || ' reads no ' || l)
  FROM unnest(ARRAY['dora','iva','nina','boris','petra','tomo','lea']) a
  CROSS JOIN unnest(ARRAY['audio','portfolio','private','mentors']) l;
SELECT is(pg_temp.share(a,l,'{}'),'ZD403: forbidden', a || ' writes no ' || l)
  FROM unnest(ARRAY['dora','iva','nina','boris','petra','tomo','lea']) a
  CROSS JOIN unnest(ARRAY['audio','portfolio','private','mentors']) l;
SELECT is(pg_temp.share('ana','audio','{"op":"create"}'), 'ZD403: forbidden', 'only a teacher shares audio');
SELECT is(pg_temp.share('vesna','audio', jsonb_build_object('op','create','nodeId','a','quote','Prva.','note','','audio',b)),
          'ZD422: invalid input', 'invalid, oversized or non-audio data does not enter the exchange')
  FROM unnest(ARRAY['data:text/plain;base64,QQ==','data:audio/wav;base64,A','data:audio/wav;base64,'||repeat('AAAA',103334)]) b;
SELECT is(pg_temp.share('vesna','audio','{"op":"create","nodeId":"a","quote":"Prva.","note":"","audio":"data:audio/wav;base64,UklGRgQAAABXQVZF"}'),
          '', 'share audio');
SELECT is(pg_temp.feed('ana','audio')::jsonb #>> '{items,0,own}', 'false', 'student sees the teacher recording');
SELECT is(pg_temp.feed('vesna','audio')::jsonb #>> '{items,0,own}', 'true', 'creator sees her recording');
SELECT is(pg_temp.feed('marko','audio')::jsonb->>'items', '[]', 'a second teacher cannot read a recording');
SELECT is(pg_temp.step('marko','audio','revoke',1), 'ZD409: conflict', 'another teacher cannot revoke it');
SELECT is(pg_temp.step('ana','audio','revoke',1),'ZD403: forbidden', 'student cannot revoke');
SELECT is(pg_temp.step('vesna','audio','revoke',2),'ZD409: conflict', 'stale revoke');
SELECT is(pg_temp.step('vesna','audio','revoke',1),'','creator revokes');
SELECT is(pg_temp.feed('ana','audio')::jsonb->>'items', '[]', 'no audio remains');

SELECT is(pg_temp.share('vesna','audio', jsonb_build_object(
            'op','create','nodeId','a','quote','Prva.','note',i::text,'audio','data:audio/WAV;base64,UklGRgQAAABXQVZF')),
          CASE WHEN i = 6 THEN 'ZD409: conflict' ELSE '' END, 'five recording limit, item ' || i)
  FROM generate_series(1,6) i;
SELECT is(jsonb_array_length(pg_temp.feed('ana','audio')::jsonb->'items')::text, '5', 'the sixth clip was not stored');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_exchange('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.feed('ana','audio')::jsonb->>'items', '[]', 'retention deletes only that work');

SELECT is(pg_temp.share('vesna','portfolio','{"op":"create"}'), 'ZD403: forbidden', 'only owner shares a reflection');
SELECT is(pg_temp.share('ana','portfolio',c::jsonb), 'ZD422: invalid input', 'validate every shared field')
FROM unnest(ARRAY['{"op":"create","period":"1.","skill":"Kriterij","text":"  "}',
                  '{"op":"create","period":"1.","skill":"Kriterij","text":1}',
                  '{"op":"create","period":"1.","text":"Moj osvrt."}',
                  '{"op":"create","period":"1.","skill":"Prvi","text":"a","feedback":"x"}',
                  '{"op":"create","period":"1.","skill":"Prvi","text":"'||repeat('Č',1801)||'"}']) c;
SELECT is(pg_temp.share('ana','portfolio','{"op":"create","period":"1.","skill":"Kriterij","text":"Moj osvrt."}'),
          '', 'student shares a single entry');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb #>> '{items,0,text}', 'Moj osvrt.', 'teacher may read it');
SELECT is(pg_temp.step('ana','portfolio','feedback',1,'Ocjena.'), 'ZD403: forbidden', 'only a teacher may comment');
SELECT is(pg_temp.step('vesna','portfolio','feedback',1,'Dopuni.'), '', 'teacher sends feedback');
SELECT is(pg_temp.step('marko','portfolio','feedback',1,'Promjena.'), 'ZD409: conflict', 'no stale overwrite');
SELECT is(pg_temp.feed('ana','portfolio')::jsonb #>> '{items,0,feedback}', 'Dopuni.', 'owner receives the answer');
SELECT is(pg_temp.step('vesna','portfolio','revoke',2), 'ZD403: forbidden', 'teacher cannot revoke');
SELECT is(pg_temp.step('ana','portfolio','revoke',2), '', 'student withdraws the entry');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb->>'items', '[]', 'revoke withdraws access');
SELECT is((SELECT count(*)::text FROM collaboration.studio_exchange WHERE lane = 'portfolio'), '0',
          'revoke removes the entry and feedback together');

SELECT is(pg_temp.share('ana','private','{"op":"create","period":"1.","skill":"Kriterij","text":"Moj osvrt."}'),
          '', 'student saves a private reflection');
SELECT is(pg_temp.feed('ana','private')::jsonb #>> '{items,0,text}', 'Moj osvrt.', 'owner can reopen the draft');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb->>'items', '[]', 'a private draft is not shared');
SELECT is(pg_temp.feed(a,'private'), 'ZD403: forbidden', 'no teacher can open the private feed')
  FROM unnest(ARRAY['vesna','marko']) a;
SELECT is(pg_temp.step('vesna','private',op,1), 'ZD403: forbidden', 'teachers cannot change a draft')
  FROM unnest(ARRAY['share','revoke']) op;
SELECT is(pg_temp.step('ana','private','share',2), 'ZD409: conflict', 'stale share fails');
SELECT is(pg_temp.step('ana','private','share',1), '', 'owner shares an existing draft');
SELECT is(pg_temp.feed('ana','private')::jsonb->>'items', '[]', 'sharing moves the entry without a duplicate');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb #>> '{items,0,text}', 'Moj osvrt.', 'teacher may read it now');
SELECT is(pg_temp.step('vesna','portfolio','feedback',2,'Dopuni.'), '', 'teacher sends feedback');
SELECT is(pg_temp.step('vesna','portfolio','withdraw',3), 'ZD403: forbidden', 'a teacher cannot withdraw the reflection');
SELECT is(pg_temp.step('ana','portfolio','withdraw',2), 'ZD409: conflict', 'check the new feedback before withdrawing');
SELECT is(pg_temp.step('ana','portfolio','withdraw',3), '', 'owner withdraws the shared reflection');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb->>'items', '[]', 'withdrawal ends access');
SELECT ok((pg_temp.feed('ana','private')::jsonb #> '{items,0}') - 'id' =
          '{"revision":4,"lane":"private","period":"1.","skill":"Kriterij","text":"Moj osvrt."}'::jsonb,
          'private copy retains only the original reflection, without feedback');
SELECT is(pg_temp.step('ana','private','share',4), '', 'owner can share again');
SELECT is(pg_temp.feed('vesna','portfolio')::jsonb #>> '{items,0,feedback}', '', 'old feedback is not restored');
SELECT is(pg_temp.step('ana','portfolio','withdraw',5), '', 'owner withdraws again');
SELECT is(pg_temp.step('ana','private','revoke',6), '', 'owner deletes the private entry');
SELECT is(pg_temp.feed('ana','private')::jsonb->>'items', '[]', 'no copy remains');

INSERT INTO collaboration.studio_exchange (institution_id, document_id, assignment_id, owner_id, author_id, lane, payload)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('ana'), lane,
       jsonb_build_object('period','1.','skill','Kriterij','text',i::text)
  FROM unnest(ARRAY['portfolio','private']) lane CROSS JOIN generate_series(1,100) i;
SELECT is(pg_temp.step('ana','private','share',1), 'ZD409: conflict', 'share observes portfolio capacity');
SELECT is(pg_temp.step('ana','portfolio','withdraw',1), 'ZD409: conflict', 'withdraw observes private capacity');
SELECT is(pg_temp.share('ana','private','{"op":"create","period":"1.","skill":"Kriterij","text":"Prvi."}'),
          'ZD409: conflict', 'cannot create more than 100 drafts');
SELECT is((SELECT count(*)::text FROM collaboration.studio_exchange WHERE revision = 1), '200',
          'failed moves leave both collections unchanged');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_exchange('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.feed('ana','private')::jsonb->>'items', '[]', 'retention removes private entries too');

CREATE FUNCTION pg_temp.pair_with(b text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.share('vesna', 'mentors', jsonb_build_object(
    'op','create','otherId',pg_temp.id(b),'nodeId','a','quote','Prva.','topic','Odlomak','lead','Prijedlog.'))
$$;
SELECT is(pg_temp.pair_with(b), 'ZD403: forbidden', 'not an independent teacher of the work: ' || b)
  FROM unnest(ARRAY['vesna','ana','dora','petra','nina','iva']) b;
SELECT is(pg_temp.pair_with('marko'), '', 'create a pair on a work both teachers may read');
SELECT is(pg_temp.feed('marko','mentors')::jsonb #>> '{items,0,side}', 'second', 'partner has a distinct side');
SELECT is(pg_temp.feed('marko','mentors')::jsonb #>> '{items,0,lead}', 'Prijedlog.', 'partner sees the recommendation');
SELECT ok(NOT (pg_temp.feed('marko','mentors')::jsonb #> '{items,0}' ? 'otherId'), 'no third party or internal IDs');
SELECT is(pg_temp.step('vesna','mentors','second',1,'Odgovor.'), 'ZD409: conflict', 'cannot answer for the other teacher');
SELECT is(pg_temp.step('marko','mentors','propose',1,'Prerano.'), 'ZD409: conflict', 'no proposal before second opinion');
SELECT is(pg_temp.step('marko','mentors','second',1,'Preporuka.'), '', 'second teacher replies');
SELECT is(pg_temp.step('vesna','mentors','propose',2,'Prvi.'), '', 'lead proposes');
SELECT is(pg_temp.step('vesna','mentors','approve',3), 'ZD409: conflict', 'no self approval');
SELECT is(pg_temp.step('marko','mentors','return',3,'Proširiti.'), '', 'other teacher returns it');
SELECT is(pg_temp.feed('vesna','mentors')::jsonb #>> '{items,0,objection}', 'Proširiti.', 'lead sees the objection');
SELECT is(pg_temp.step('marko','mentors','propose',4,'Drugi.'), '', 'partner may propose replacement');
SELECT is(pg_temp.step('marko','mentors','approve',5), 'ZD409: conflict', 'partner cannot self approve either');
SELECT is(pg_temp.step('vesna','mentors','approve',4), 'ZD409: conflict', 'cannot approve outdated proposal');
SELECT is(pg_temp.step('vesna','mentors','approve',5), '', 'only the other teacher approves');
SELECT is(pg_temp.feed('marko','mentors')::jsonb #>> '{items,0,final}', 'Drugi.', 'both see the agreed text');
SELECT ok(pg_temp.feed(a,'mentors')::jsonb #> '{items,0,history}' =
          '[{"proposal":"Prvi.","proposedBy":"lead","objection":"Proširiti."}]'::jsonb,
          'both teachers retain proposal and return note after approval')
  FROM unnest(ARRAY['vesna','marko']) a;
SELECT is(pg_temp.step('marko','mentors','return',6,'Povrat.'), 'ZD409: conflict', 'final decision is closed');
SELECT is(pg_temp.feed('ana','mentors'), 'ZD403: forbidden', 'the student has no access to the private negotiation');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_exchange('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.pair_with('marko'), '', 'create a second discussion');
SELECT is(pg_temp.step('marko','mentors','second',1,'Preporuka.'), '', 'partner responds');
DO $$
BEGIN
  FOR i IN 1..50 LOOP
    IF pg_temp.step('marko','mentors','propose',2*i,'Prijedlog '||i) <> '' THEN
      RAISE EXCEPTION 'failed to propose %', i;
    END IF;
    IF pg_temp.step('vesna','mentors','return',2*i+1,'Napomena '||i) <> '' THEN
      RAISE EXCEPTION 'failed to return %', i;
    END IF;
  END LOOP;
END
$$;
SELECT is(pg_temp.step('marko','mentors','propose',102,'Završni.'), '', 'one more proposal for approval');
SELECT is(pg_temp.step('vesna','mentors','return',103,'Ponovi.'), 'ZD409: conflict', 'the 51st return fails');
SELECT is(pg_temp.step('vesna','mentors','approve',103), '', 'approval remains possible after the limit');
SELECT is(jsonb_array_length(pg_temp.feed('vesna','mentors')::jsonb #> '{items,0,history}')::text, '50',
          'the history holds exactly 50 returns');
SELECT is(pg_temp.feed('vesna','mentors')::jsonb #>> '{items,0,history,0,proposal}', 'Prijedlog 1',
          'the first proposal is preserved');
SELECT is(pg_temp.feed('marko','mentors')::jsonb #>> '{items,0,history,49,objection}', 'Napomena 50',
          'return history follows proposal order');
SELECT is(pg_temp.feed('marko','mentors')::jsonb #>> '{items,0,history,49,proposedBy}', 'second',
          'the proposer is always relative to the pair, not the current viewer');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko') AND member_to IS NULL;
SELECT is(pg_temp.feed('marko','mentors'), 'ZD403: forbidden', 'removal ends access');
SELECT is(pg_temp.feed('vesna','mentors')::jsonb->>'items', '[]', 'a pair requires both relations to be current');
SELECT is(pg_temp.feed('vesna','mentors')::jsonb->>'candidates', '[]', 'former teachers cannot be chosen');
SELECT is(pg_temp.pair_with('marko'), 'ZD403: forbidden', 'checking stale choice on write');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_exchange('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is((SELECT count(*)::text FROM collaboration.studio_exchange WHERE document_id = 'doc-a'), '1',
          'the wrong institution cannot delete the records');

INSERT INTO collaboration.studio_exchange (institution_id, document_id, assignment_id, owner_id, author_id, lane, payload)
VALUES (pg_temp.id('fak_a'), 'gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('ana'), 'portfolio', '{}'),
       (pg_temp.id('fak_a'), 'held', pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.id('dora'), 'portfolio', '{}');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'retention counts only the unheld orphan');
SELECT is((SELECT string_agg(document_id, ',' ORDER BY document_id) FROM collaboration.studio_exchange),
          'doc-a,held', 'the current and held exchanges remain');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'after release the held orphan is removed too');

SELECT * FROM finish();
ROLLBACK;
