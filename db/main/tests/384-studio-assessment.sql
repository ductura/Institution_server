-- Sealed Studio assessments (STUDIO-09-SRV). All people, documents and data are fictitious.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok((SELECT relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole
             FROM pg_class WHERE oid = 'collaboration.studio_assessment'::regclass),
  'the identity role owns the table and RLS is forced');
SELECT ok((SELECT count(*) = 1 AND bool_and(roles = '{ductus_identity}' AND cmd = 'ALL')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'studio_assessment'),
  'the only policy is for the owner');
SELECT ok(NOT has_table_privilege(r, 'collaboration.studio_assessment',
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND has_function_privilege(r, 'collaboration.list_studio_assessments(text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.write_studio_assessment(text,text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.delete_studio_assessments(text,uuid)', 'EXECUTE') = (r = 'ductus_retention')
      AND NOT has_function_privilege(r, 'collaboration.studio_assessment_scope(text)', 'EXECUTE'),
  r || ' has only the required RPCs and no direct table access')
FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger']) r;
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = f::regprocedure), 'protected function ' || f)
FROM unnest(ARRAY['collaboration.list_studio_assessments(text)','collaboration.write_studio_assessment(text,text)',
                  'collaboration.delete_studio_assessments(text,uuid)']) f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'), 'temporary privilege revoked');

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.feed(a text, d text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT collaboration.list_studio_assessments(%L)', d))
$$;
CREATE FUNCTION pg_temp.cmd(a text, c text, d text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT collaboration.write_studio_assessment(%L, %L)::text', d, c))
$$;
CREATE FUNCTION pg_temp.round(k text) RETURNS text LANGUAGE sql AS $$
  SELECT id::text FROM collaboration.studio_assessment WHERE kind = k ORDER BY created_at, id LIMIT 1
$$;
CREATE FUNCTION pg_temp.answer(a text, k text, note text, lvl text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.cmd(a, jsonb_strip_nulls(jsonb_build_object('op','answer','id',pg_temp.round(k),'note',note,'level',lvl))::text)
$$;

-- Relation before input; an unknown work answers as a forbidden one.
SELECT is(pg_temp.feed(a), 'ZD403: forbidden', a || ' reads no rounds')
  FROM unnest(ARRAY['dora','iva','nina','boris','petra','tomo','lea']) a;
SELECT is(pg_temp.cmd(a, '[]'), 'ZD403: forbidden', a || ' writes no rounds, before the input is checked')
  FROM unnest(ARRAY['dora','iva','nina','boris','petra','tomo','lea']) a;
SELECT ok(pg_temp.feed(a) LIKE 'ZD401:%' AND pg_temp.cmd(a, '{}') LIKE 'ZD401:%', a || ' has no active session')
  FROM unnest(ARRAY['anon','expired','closed','unknown']) a;
SELECT is(pg_temp.feed('vesna','doc-missing'), 'ZD403: forbidden', 'an unknown work opens nothing');
SELECT is(pg_temp.feed('vesna')::jsonb::text, '{"items": []}', 'no rounds yet');
SELECT is(pg_temp.feed('ana')::jsonb::text, '{"items": []}', 'the author has no rounds yet');

-- Only a teacher opens or withdraws a round.
SELECT is(pg_temp.cmd('ana', '{"op":"open","kind":"rubric","nodeId":"p1","topic":"Jasnoća"}'), 'ZD403: forbidden',
          'the author cannot open a round');
SELECT is(pg_temp.cmd('vesna', c), 'ZD422: invalid input', 'refused open: ' || c)
  FROM unnest(ARRAY[
    '{"op":"open","kind":"grade","nodeId":"p1","topic":"Jasnoća"}',
    '{"op":"open","kind":"rubric","nodeId":"","topic":"Jasnoća"}',
    '{"op":"open","kind":"rubric","nodeId":"p 1","topic":"Jasnoća"}',
    '{"op":"open","kind":"rubric","nodeId":"p1","topic":"   "}',
    '{"op":"open","kind":"rubric","nodeId":"p1","topic":"Jasnoća","level":"met"}',
    '{"op":"open","kind":"rubric","nodeId":"p1"}',
    '{"op":"open","kind":"rubric","nodeId":1,"topic":"Jasnoća"}',
    '{"op":"open","op":"open","kind":"rubric","nodeId":"p1","topic":"Jasnoća"}',
    '{"op":"publish"}', '{}', '[]', 'null', '', '{']) c;
SELECT is(pg_temp.cmd('vesna', NULL), 'ZD422: invalid input', 'a missing command is refused');
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"rubric","nodeId":"p1","topic":"' || repeat('a', 2001) || '"}'),
          'ZD422: invalid input', 'a topic over 2000 characters is refused');
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"rubric","nodeId":"p1","topic":"Jasnoća argumenta"}'), '', 'open a criterion round');
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"understanding","nodeId":"p2","topic":"Što tvrdi drugi odlomak?"}'), '',
          'open an understanding round');
SELECT is(pg_temp.feed('ana')::jsonb #>> '{items,0,kind}', 'understanding', 'the author sees the newest round first');
SELECT is(pg_temp.feed('marko')::jsonb::text, '{"items": []}', 'another teacher of the work does not see the pair');

-- Answers: level by kind, a valid note, one commit per side.
SELECT is(pg_temp.answer('ana','rubric','Mislim da je jasno.'), 'ZD422: invalid input', 'a criterion needs a level');
SELECT is(pg_temp.answer('ana','understanding','Tvrdi da A.','met'), 'ZD422: invalid input', 'understanding has no level');
SELECT is(pg_temp.answer('ana','rubric','Mislim da je jasno.','excellent'), 'ZD422: invalid input', 'unknown level refused');
SELECT is(pg_temp.answer('ana','rubric',n,'met'), 'ZD422: invalid input', 'invalid note refused')
  FROM unnest(ARRAY['', '  ', repeat('b', 2001), E'a\u202Eb', E'a\u0001b']) n;
SELECT is(pg_temp.cmd('ana', jsonb_build_object('op','answer','id',pg_temp.round('rubric'),'note','x','level','met','kind','method')::text),
          'ZD422: invalid input', 'an answer cannot change the round');
SELECT is(pg_temp.cmd('ana', '{"op":"answer","id":"not-a-uuid","note":"x","level":"met"}'), 'ZD422: invalid input',
          'a malformed id is refused');
SELECT is(pg_temp.cmd('ana', jsonb_build_object('op','answer','id',gen_random_uuid(),'note','x','level','met')::text),
          'ZD409: conflict', 'an unknown round reads as stale');
SELECT is(pg_temp.answer('marko','rubric','Ja bih rekao.','met'), 'ZD409: conflict',
          'another teacher cannot answer in the pair');

SELECT is(pg_temp.answer('ana','rubric','Teza je jasna u uvodu.','met'), '', 'the author commits a self-assessment');
SELECT is((pg_temp.feed('ana')::jsonb #> '{items,1}') - 'id',
          '{"own": {"note": "Teza je jasna u uvodu.", "level": "met"}, "kind": "rubric", "other": null, "topic": "Jasnoća argumenta", "nodeId": "p1", "otherAnswered": false}'::jsonb,
          'the author sees her answer and that the teacher has not answered');
SELECT is((pg_temp.feed('vesna')::jsonb #> '{items,1}') - 'id',
          '{"own": null, "kind": "rubric", "other": null, "topic": "Jasnoća argumenta", "nodeId": "p1", "otherAnswered": true}'::jsonb,
          'the seal: the teacher knows an answer exists but not what it says');
SELECT ok(strpos(pg_temp.feed('vesna'), 'Teza je jasna') = 0, 'the sealed answer appears nowhere in the teacher feed');
SELECT is(pg_temp.answer('ana','rubric','Ipak djelomično.','partial'), 'ZD409: conflict', 'a committed answer never changes');
SELECT is(pg_temp.cmd('vesna', jsonb_build_object('op','withdraw','id',pg_temp.round('rubric'))::text), 'ZD409: conflict',
          'a round with the author''s answer cannot be withdrawn');
SELECT is(pg_temp.answer('vesna','rubric','Teza se pojavljuje tek u trećem odlomku.','partial'), '', 'the teacher commits');
SELECT is(pg_temp.feed('vesna')::jsonb #> '{items,1,other}',
          '{"note": "Teza je jasna u uvodu.", "level": "met"}'::jsonb, 'after both commits the teacher sees the author');
SELECT is(pg_temp.feed('ana')::jsonb #> '{items,1,other}',
          '{"note": "Teza se pojavljuje tek u trećem odlomku.", "level": "partial"}'::jsonb, 'and the author sees the teacher');
SELECT is(pg_temp.answer('vesna','rubric','Drugo.','met'), 'ZD409: conflict', 'the teacher commits once too');

-- The teacher may commit first; the author then sees nothing until she commits.
SELECT is(pg_temp.answer('vesna','understanding','Odlomak tvrdi da B.'), '', 'teacher first on understanding');
SELECT is((pg_temp.feed('ana')::jsonb #> '{items,0}') - 'id' - 'topic' - 'nodeId' - 'kind',
          '{"own": null, "other": null, "otherAnswered": true}'::jsonb, 'the author does not see the teacher before her answer');
SELECT ok(strpos(pg_temp.feed('ana'), 'tvrdi da B') = 0, 'the teacher answer appears nowhere in the author feed');
SELECT is(pg_temp.answer('ana','understanding','Htjela sam reći A.'), '', 'the author commits');
SELECT is(pg_temp.feed('ana')::jsonb #> '{items,0,other}', '{"note": "Odlomak tvrdi da B.", "level": null}'::jsonb,
          'understanding compares words only');

-- Withdraw while the author has not answered; only the opener.
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"method","nodeId":"m1","topic":"Je li metoda primjerena pitanju?"}'), '',
          'open a method round');
SELECT is(pg_temp.cmd('ana', jsonb_build_object('op','withdraw','id',pg_temp.round('method'))::text), 'ZD403: forbidden',
          'the author cannot withdraw');
SELECT is(pg_temp.cmd('marko', jsonb_build_object('op','withdraw','id',pg_temp.round('method'))::text), 'ZD409: conflict',
          'another teacher cannot withdraw');
SELECT is(pg_temp.cmd('vesna', jsonb_build_object('op','withdraw','id',pg_temp.round('method'),'note','x')::text),
          'ZD422: invalid input', 'withdraw takes only the id');
SELECT is(pg_temp.answer('vesna','method','Metoda odgovara pitanju.','met'), '', 'the teacher commits first on the method');
SELECT is(pg_temp.cmd('vesna', jsonb_build_object('op','withdraw','id',pg_temp.round('method'))::text), '',
          'the teacher withdraws before the author answers');
SELECT is((SELECT count(*)::text FROM collaboration.studio_assessment WHERE kind = 'method'), '0', 'the round is gone');

-- One hundred rounds per work.
INSERT INTO collaboration.studio_assessment (institution_id, document_id, assignment_id, owner_id, teacher_id, kind, node_id, topic)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 'rubric', 'p' || i, 'Kriterij ' || i
  FROM generate_series(1, 98) i;
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"rubric","nodeId":"p9","topic":"Sto prvi"}'), 'ZD409: conflict',
          'the limit holds across teachers');
SELECT is(jsonb_array_length(pg_temp.feed('ana')::jsonb->'items')::text, '100', 'the author sees every round of her work');
SELECT is(jsonb_array_length(pg_temp.feed('marko')::jsonb->'items')::text, '98', 'each teacher sees only his rounds');

-- A lost relation ends access; retention deletes per work and institution.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.feed('vesna'), 'ZD403: forbidden', 'losing the relation ends reading');
SELECT is(pg_temp.cmd('vesna', '{"op":"open","kind":"rubric","nodeId":"p1","topic":"X"}'), 'ZD403: forbidden',
          'and writing');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_assessments('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is((SELECT count(*)::text FROM collaboration.studio_assessment), '100', 'the wrong institution deletes nothing');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_studio_assessments('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*)::text FROM collaboration.studio_assessment), '0', 'retention deletes the rounds of the work');

INSERT INTO collaboration.studio_assessment (institution_id, document_id, assignment_id, owner_id, teacher_id, kind, node_id, topic)
VALUES (pg_temp.id('fak_a'), 'gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'rubric', 'p1', 'Jasnoća'),
       (pg_temp.id('fak_a'), 'held', pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.id('vesna'), 'rubric', 'p1', 'Jasnoća');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'the retention sweep counts only the unheld orphan');
SELECT is((SELECT string_agg(document_id, ',') FROM collaboration.studio_assessment), 'held', 'the held round remains');

SELECT * FROM finish();
ROLLBACK;
