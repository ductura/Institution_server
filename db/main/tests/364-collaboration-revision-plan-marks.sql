-- SRV-PLAN-DORADE (Ductus#2071): the revision plan with marked comments and
-- the student's request for a new review (20261223670000). The two tables and
-- their grants; who confirms a marked plan, who reads the marks, who asks for
-- a review; the label, priority and request rules; the review that is
-- send_revision itself; and that nothing is changed afterwards. Personas of
-- institution.inc and evidence-acceptance.inc, all invented: Ana writes doc-a
-- in Vesna's course K1 (fak-a), Dora is another student of K1, Marko teaches
-- K2, Petra teaches and Tomo writes doc-b in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), n, n - 1, pg_temp.id('ana'), pg_temp.h('a') FROM generate_series(1, 3) AS n;
UPDATE evidence.document SET current_revision = 3 WHERE id = 'doc-a';
-- A second work in the same course, taught by the same teacher: Dora's doc-d in
-- K1. Its requests and plans must never reach Ana's work, nor the reverse.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
  ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('d'));
UPDATE evidence.document SET current_revision = 1 WHERE id = 'doc-d';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('nobody_obj', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');

-- A new request of Vesna on Ana's document; its id.
CREATE FUNCTION pg_temp.open_request(p_text text) RETURNS uuid LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format($q$ SELECT request_id::text FROM collaboration.create_revision_request('doc-a', {anchor},
    %L, 0) $q$, p_text))::uuid
$$;
-- A marked plan as one line: the number of items, or the error.
CREATE FUNCTION pg_temp.confirm(p_actor text, p_document text, p_items text, p_revision text DEFAULT '1') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT count(*)::text FROM collaboration.create_marked_revision_plan(%L, %s, %L::jsonb) $q$,
    p_document, p_revision, p_items))
$$;
CREATE FUNCTION pg_temp.review(p_actor text, p_plan text, p_message text DEFAULT NULL, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT round::text FROM collaboration.request_revision_plan_review(%L, %L::uuid, %L) $q$,
    p_document, p_plan, p_message))
$$;

-- 1. Catalogue.
SELECT bag_eq(
  $$ SELECT c.relname::text FROM pg_class c
      WHERE c.relnamespace = 'collaboration'::regnamespace
        AND c.relname IN ('revision_plan_mark', 'revision_plan_review')
        AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole $$,
  $$ VALUES ('revision_plan_mark'), ('revision_plan_review') $$,
  'revision_plan_mark and revision_plan_review belong to the owner role with ENABLE and FORCE ROW LEVEL SECURITY');
SELECT bag_eq(
  $$ SELECT tablename::text || ':' || policyname::text FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename IN ('revision_plan_mark', 'revision_plan_review')
        AND roles = ARRAY['ductus_identity'::name] AND cmd = 'ALL' $$,
  $$ VALUES ('revision_plan_mark:revision_plan_mark_owner'), ('revision_plan_review:revision_plan_review_owner') $$,
  'each table has only the owner''s policy');
SELECT is_empty(
  $$ SELECT r || ' ' || t FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'public']) r
      CROSS JOIN unnest(ARRAY['collaboration.revision_plan_mark', 'collaboration.revision_plan_review']) t
      WHERE has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') $$,
  'no runtime role reads or writes the new tables directly');
SELECT is_empty(
  $$ SELECT r.rolname || ' may use ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['collaboration.create_marked_revision_plan(text,bigint,jsonb)',
                             'collaboration.list_revision_plan_marks(text)',
                             'collaboration.list_revision_plan_reviews(text)',
                             'collaboration.request_revision_plan_review(text,uuid,text)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the new functions');
SELECT is((SELECT count(*)::integer FROM unnest(ARRAY[
    'collaboration.create_marked_revision_plan(text,bigint,jsonb)', 'collaboration.list_revision_plan_marks(text)',
    'collaboration.list_revision_plan_reviews(text)', 'collaboration.request_revision_plan_review(text,uuid,text)']) f
    WHERE has_function_privilege('ductus_app', f, 'EXECUTE')), 4, 'the web role executes the four functions');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace
        AND p.proname IN ('create_marked_revision_plan', 'list_revision_plan_marks', 'list_revision_plan_reviews',
                          'request_revision_plan_review')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the four functions are SECURITY DEFINER of the owner with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT throws_ok($$ SET LOCAL ROLE ductus_app; INSERT INTO collaboration.revision_plan_review
    (plan_id, institution_id, document_id, round, author_id)
    VALUES (gen_random_uuid(), gen_random_uuid(), 'doc-a', 1, gen_random_uuid()) $$,
  '42501', NULL, 'the application cannot write a review directly');
SELECT throws_ok($$ SET LOCAL ROLE ductus_app; SELECT * FROM collaboration.revision_plan_mark $$,
  '42501', NULL, 'the application cannot read a mark directly');

-- 2. The teacher confirms a marked plan; the input rules.
INSERT INTO ref SELECT 'r1', pg_temp.open_request('Ovdje nedostaje izvor.');
INSERT INTO ref SELECT 'r2', pg_temp.open_request('Preoblikujte uvod.');
INSERT INTO ref SELECT 'r3', pg_temp.open_request('Ujednačite navode.');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM collaboration.list_revision_plan_marks('doc-a') $$), '0',
  'a work with no plan has no marks');

SELECT is(pg_temp.confirm(c.actor, c.doc, c.items), c.result, c.label)
  FROM (VALUES
  ('ana', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'the student confirms no plan'),
  ('dora', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'another student confirms none'),
  ('marko', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'a teacher of another course confirms none'),
  ('petra', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'a teacher of another institution confirms none'),
  ('vesna', 'doc-b', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'a work of another institution reads as missing'),
  ('vesna', 'doc-none', '[{"text": "Z.", "label": "content", "priority": "required"}]', 'ZD403: forbidden', 'an unknown work reads as missing'),
  ('vesna', 'doc-a', '[{"text": "Z.", "priority": "required"}]', 'ZD422: invalid input', 'an item without a label'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content"}]', 'ZD422: invalid input', 'an item without a priority'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "style", "priority": "required"}]', 'ZD422: invalid input', 'a label outside the set'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "urgent"}]', 'ZD422: invalid input', 'a priority outside the set'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": 1, "priority": "required"}]', 'ZD422: invalid input', 'a label that is no string'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required", "extra": 1}]', 'ZD422: invalid input', 'an extra key is refused'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required", "requestId": "nije-uuid"}]', 'ZD422: invalid input', 'a malformed request id'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required", "requestId": 5}]', 'ZD422: invalid input', 'a request id that is no string'),
  ('vesna', 'doc-a', '[{"text": "Z.", "label": "content", "priority": "required", "requestId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}]', 'ZD422: invalid input', 'an unknown request is refused'),
  ('vesna', 'doc-a', '[]', 'ZD422: invalid input', 'no item is refused'),
  ('vesna', 'doc-a', '{"text": "Z."}', 'ZD422: invalid input', 'items that are no array'),
  ('vesna', 'doc-a', '[{"text": "   ", "label": "content", "priority": "required"}]', 'ZD422: invalid input', 'a blank text is refused by the plan itself')
  ) AS c(actor, doc, items, result, label);
SELECT is(pg_temp.confirm('vesna', 'doc-a', format('[{"text": "A", "label": "content", "priority": "required", "requestId": %s},
    {"text": "B", "label": "sources", "priority": "optional", "requestId": %s}]',
    to_json((SELECT val FROM ref WHERE name = 'r1')), to_json((SELECT val FROM ref WHERE name = 'r1')))),
  'ZD422: invalid input', 'the same request twice in a plan is refused');
SELECT is(pg_temp.confirm('vesna', 'doc-a', format('[{"text": "A", "label": "content", "priority": "required"}]'), '9'),
  'ZD422: invalid input', 'a revision the work does not have is refused by the plan itself');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.create_marked_revision_plan('doc-a', 1,
    '[{"text": "Z.", "label": "content", "priority": "required"}]'::jsonb) $$), '^ZD401', 'no session confirms no plan');
-- A withdrawn request is not part of a plan.
SELECT is(pg_temp.ask('vesna', format($$ SELECT outcome FROM collaboration.withdraw_revision_request(%L::uuid, %s) $$,
    (SELECT val FROM ref WHERE name = 'r3'), (SELECT row_seq FROM collaboration.revision_request WHERE id = (SELECT val::uuid FROM ref WHERE name = 'r3')))),
  'applied', 'fixture: Vesna withdraws the third request');
SELECT is(pg_temp.confirm('vesna', 'doc-a', format('[{"text": "C", "label": "language", "priority": "optional", "requestId": %s}]',
    to_json((SELECT val FROM ref WHERE name = 'r3')))),
  'ZD422: invalid input', 'a withdrawn request is refused');
-- The boundary of the work: an open request of Dora's work, by the same teacher, is not one of Ana's.
INSERT INTO ref SELECT 'r_dora', pg_temp.ask('vesna', $q$ SELECT request_id::text FROM collaboration.create_revision_request('doc-d', {anchor},
    'Zahtjev na drugom radu.', 0) $q$);
SELECT ok((SELECT val FROM ref WHERE name = 'r_dora') ~ '^[0-9a-f-]{36}$', 'fixture: Vesna opens a request on Dora''s work');
SELECT is(pg_temp.confirm('vesna', 'doc-a', format('[{"text": "D", "label": "content", "priority": "required", "requestId": %s}]',
    to_json((SELECT val FROM ref WHERE name = 'r_dora')))),
  'ZD422: invalid input', 'an open request of another work of the same teacher is refused');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_plan WHERE document_id = 'doc-a'), 0,
  'none of the refusals wrote a plan');

SELECT is(pg_temp.confirm('vesna', 'doc-a', format('[
    {"text": "Dodajte izvor.", "label": "sources", "priority": "required", "requestId": %s},
    {"text": "Preoblikujte uvod.", "label": "structure", "priority": "recommended", "requestId": %s, "nodeId": null},
    {"text": "Pazite na zareze.", "label": "language", "priority": "optional"}]',
    to_json((SELECT val FROM ref WHERE name = 'r1')), to_json((SELECT val FROM ref WHERE name = 'r2')))),
  '3', 'the teacher confirms a plan of three marked items, two from requests');
INSERT INTO ref SELECT 'plan1', (SELECT id::text FROM collaboration.revision_plan WHERE document_id = 'doc-a');

-- 3. Both sides read the plan and its marks; nobody else.
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(concat_ws(',', i.item_position, m.label, m.priority, m.request_id IS NOT NULL), '|' ORDER BY i.item_position)
    FROM collaboration.list_revision_plan_marks('doc-a') m
    JOIN collaboration.list_revision_plans('doc-a') i ON i.item_id = m.item_id $$),
  '1,sources,required,t|2,structure,recommended,t|3,language,optional,f', a.name || ' reads the marks of each item')
  FROM (VALUES ('vesna'), ('ana')) AS a(name);
SELECT is(pg_temp.ask('ana', format($$ SELECT count(*)::text FROM collaboration.list_revision_plan_marks('doc-a') WHERE request_id = %L $$,
    (SELECT val FROM ref WHERE name = 'r1'))), '1', 'the mark names the request it comes from');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_revision_plan_marks('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no mark of Ana''s work')
  FROM (VALUES ('dora'), ('marko'), ('petra'), ('tomo')) AS a(name);
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_revision_plan_reviews('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no review of Ana''s work')
  FROM (VALUES ('dora'), ('marko'), ('petra'), ('tomo')) AS a(name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_revision_plan_marks('doc-a') $$), '^ZD401', 'no session reads no marks');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_revision_plan_marks('doc-none') $$), 'ZD403: forbidden', 'an unknown work reads as missing');

-- 4. The student asks for a new review: send_revision itself.
-- A plan of Dora's work, with her open request, for the boundary of the work.
SELECT is(pg_temp.confirm('vesna', 'doc-d', format('[{"text": "Dorin plan.", "label": "content", "priority": "required", "requestId": %s}]',
    to_json((SELECT val FROM ref WHERE name = 'r_dora')))),
  '1', 'fixture: Vesna confirms a plan on Dora''s work');
INSERT INTO ref SELECT 'plan_dora', (SELECT id::text FROM collaboration.revision_plan WHERE document_id = 'doc-d');
SELECT is(pg_temp.review(c.actor, (SELECT val FROM ref WHERE name = c.plan), c.message, c.doc), c.result, c.label)
  FROM (VALUES
  ('vesna', 'plan1', NULL, 'doc-a', 'ZD403: forbidden', 'the teacher asks for no review'),
  ('dora', 'plan1', NULL, 'doc-a', 'ZD403: forbidden', 'another student asks for none'),
  ('tomo', 'plan1', NULL, 'doc-a', 'ZD403: forbidden', 'a student of another institution asks for none'),
  ('ana', 'plan1', NULL, 'doc-b', 'ZD403: forbidden', 'a work that is not hers reads as missing'),
  ('ana', 'nobody_obj', NULL, 'doc-a', 'ZD403: forbidden', 'an unknown plan reads as missing'),
  ('ana', 'plan_dora', NULL, 'doc-a', 'ZD403: forbidden', 'a plan of another work in the same course reads as missing'),
  ('dora', 'plan1', NULL, 'doc-d', 'ZD403: forbidden', 'Ana''s plan does not count for Dora''s work'),
  ('ana', 'plan1', '   ', 'doc-a', 'ZD422: invalid input', 'a blank message is refused'),
  ('ana', 'plan1', E'a\u0007b', 'doc-a', 'ZD422: invalid input', 'a control character is refused')
  ) AS c(actor, plan, message, doc, result, label);
SELECT matches(pg_temp.ask('anon', $$ SELECT round FROM collaboration.request_revision_plan_review('doc-a', gen_random_uuid(), NULL) $$),
  '^ZD401', 'no session asks for no review');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_send WHERE document_id IN ('doc-a', 'doc-d')), 0, 'no refusal sent a round');
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan1'), 'Dodala sam izvore.'), '1',
  'Ana asks for a new review of the plan: round 1');
SELECT is((SELECT string_agg(round || '|' || message, ';') FROM collaboration.revision_send WHERE document_id = 'doc-a'),
  '1|Dodala sam izvore.', 'the review is the send of the revision itself, with the message');
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(plan_id || '|' || round || '|' || (review_minute = date_trunc('minute', review_minute)), ';')
    FROM collaboration.list_revision_plan_reviews('doc-a') $$),
  (SELECT val FROM ref WHERE name = 'plan1') || '|1|true', a.name || ' reads the review of the plan, a whole minute')
  FROM (VALUES ('vesna'), ('ana')) AS a(name);
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan1')), 'ZD409: not allowed',
  'a plan is reviewed once');

-- 5. A newer plan: the older one takes no review; a new round needs a new request.
SELECT is(pg_temp.confirm('vesna', 'doc-a', '[{"text": "Još jednom uvod.", "label": "structure", "priority": "required"}]', '2'),
  '1', 'the teacher confirms a second plan, without a request');
INSERT INTO ref SELECT 'plan2', (SELECT id::text FROM collaboration.revision_plan WHERE document_id = 'doc-a' AND id <> (SELECT val::uuid FROM ref WHERE name = 'plan1'));
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan2')), 'ZD409: not allowed',
  'without a request opened since round 1 the review is refused, as the send');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_plan_review), 1, 'the refused review wrote nothing');
INSERT INTO ref SELECT 'r4', pg_temp.open_request('Novi zahtjev.');
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan1')), 'ZD409: not allowed',
  'the older plan takes no review once a newer one exists');
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan2')), '2',
  'with a new request the newest plan is reviewed: round 2');

-- 5b. A submitted work takes no review, even with a confirmed plan and a new request.
INSERT INTO ref SELECT 'r5', pg_temp.open_request('Zahtjev prije predaje.');
SELECT is(pg_temp.confirm('vesna', 'doc-a', '[{"text": "Zadnja dorada.", "label": "formatting", "priority": "optional"}]', '3'),
  '1', 'the teacher confirms a third plan');
INSERT INTO ref SELECT 'plan3', (SELECT id::text FROM collaboration.revision_plan WHERE document_id = 'doc-a'
  ORDER BY created_at DESC, id DESC LIMIT 1);
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 3, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 4');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 4) $$), 'requested', 'fixture: Ana requests revision 4');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded',
  'fixture: the submission is recorded');
SELECT is(pg_temp.review('ana', (SELECT val FROM ref WHERE name = 'plan3')), 'ZD409: not allowed',
  'a submitted work takes no review');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_plan_review), 2, 'the refused review wrote nothing');

-- 6. Only added to.
SELECT throws_ok($$ UPDATE collaboration.revision_plan_mark SET priority = 'optional' $$,
  'ZD403', NULL, 'a mark is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.revision_plan_review $$,
  'ZD403', NULL, 'a review is never removed');

SELECT * FROM finish();
ROLLBACK;
