-- SRV-ED-1 (Ductus#2071): what the teacher editor kept only in the browser goes
-- to the server (20261223420000): the use count of comment templates, the
-- revision plan with its steps (NAST-4) and the kind and deadline of an agreed
-- task (NAST-5). Access: the template's author only; the plan and the task
-- details by the relation to the work (teacher of the work, owning student,
-- C-23). Every person, work and text below is invented; the documents are
-- those of 163.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-b', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 'project-b', pg_temp.id('tomo'), repeat('c', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-a', pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-b', pg_temp.id('fak_b'), 0, NULL, pg_temp.id('tomo'), repeat('c', 64)),
  ('doc-b', pg_temp.id('fak_b'), 1, 0, pg_temp.id('tomo'), repeat('c', 64));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

INSERT INTO ref VALUES
  ('n1', '11111111-1111-4111-8111-111111111111'),
  ('n2', '22222222-2222-4222-9222-222222222222'),
  ('nobody_obj', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');

-- 1. Catalogue.
SELECT bag_eq(
  $$ SELECT c.relname::text FROM pg_class c
      WHERE c.relnamespace = 'collaboration'::regnamespace
        AND c.relname IN ('revision_plan', 'revision_plan_item', 'revision_plan_step', 'consultation_task_detail')
        AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole $$,
  $$ VALUES ('revision_plan'), ('revision_plan_item'), ('revision_plan_step'), ('consultation_task_detail') $$,
  'the four new tables belong to the owner role with ENABLE and FORCE ROW LEVEL SECURITY');
SELECT is_empty(
  $$ SELECT r || ' ' || t FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'public']) r
      CROSS JOIN unnest(ARRAY['collaboration.revision_plan', 'collaboration.revision_plan_item',
                              'collaboration.revision_plan_step', 'collaboration.consultation_task_detail']) t
      WHERE has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') $$,
  'no runtime role reads or writes the new tables directly');
SELECT is_empty(
  $$ SELECT r.rolname || ' may use ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['collaboration.record_comment_template_use(uuid)',
                             'collaboration.list_comment_template_usage()',
                             'collaboration.list_revision_plans(text)',
                             'collaboration.create_revision_plan(text,bigint,jsonb)',
                             'collaboration.add_revision_plan_step(text,uuid,uuid,text,text,text)',
                             'collaboration.add_consultation_task_v2(text,uuid,text,text,date)',
                             'collaboration.list_consultation_task_details(text)',
                             'collaboration.refuse_revision_plan_change()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owner execute the new functions');
SELECT is((SELECT count(*)::integer FROM unnest(ARRAY[
    'collaboration.record_comment_template_use(uuid)', 'collaboration.list_comment_template_usage()',
    'collaboration.list_revision_plans(text)', 'collaboration.create_revision_plan(text,bigint,jsonb)',
    'collaboration.add_revision_plan_step(text,uuid,uuid,text,text,text)',
    'collaboration.add_consultation_task_v2(text,uuid,text,text,date)',
    'collaboration.list_consultation_task_details(text)']) f
    WHERE has_function_privilege('ductus_app', f, 'EXECUTE')), 7, 'the web role executes the seven functions');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'collaboration'::regnamespace
        AND p.proname IN ('record_comment_template_use', 'list_comment_template_usage', 'list_revision_plans',
                          'create_revision_plan', 'add_revision_plan_step', 'add_consultation_task_v2',
                          'list_consultation_task_details')
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the seven functions are SECURITY DEFINER of the owner with an empty search_path');

-- 2. (a) Template usage: the author's own template only.
INSERT INTO ref SELECT 'b1', pg_temp.ask('vesna', $$ SELECT template_id FROM collaboration.create_comment_template('Navedite izvor.', 'must') $$);
INSERT INTO ref SELECT 'b2', pg_temp.ask('vesna', $$ SELECT template_id FROM collaboration.create_comment_template('Dodajte primjer.', 'sugg') $$);
INSERT INTO ref SELECT 'b3', pg_temp.ask('marko', $$ SELECT template_id FROM collaboration.create_comment_template('Tuđi predložak.', 'must') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s|%s', template_id = {b1}, uses, last_used_minute IS NULL)
    FROM collaboration.list_comment_template_usage() ORDER BY template_id <> {b1}::uuid LIMIT 1 $$),
  't|0|t', 'a template never used has 0 and no time');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_comment_template_usage() $$), '2',
  'Vesna lists only her two templates');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s', uses, last_used_minute = date_trunc('minute', last_used_minute))
    FROM collaboration.record_comment_template_use({b2}) $$),
  '1|t', 'the first use counts 1 at a whole UTC minute');
SELECT is(pg_temp.ask('vesna', $$ SELECT uses FROM collaboration.record_comment_template_use({b2}) $$), '2', 'the second use counts 2');
SELECT is(pg_temp.ask('vesna', $$ SELECT uses FROM collaboration.record_comment_template_use({b2}) $$), '3', 'the third use counts 3');
SELECT is(pg_temp.ask('vesna', $$ SELECT uses FROM collaboration.record_comment_template_use({b1}) $$), '1', 'the other template counts alone');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(template_id::text || ':' || uses, ',' ORDER BY ord)
    FROM collaboration.list_comment_template_usage() WITH ORDINALITY AS l (template_id, uses, last_used_minute, ord) $$),
  (SELECT val || ':3,' || (SELECT val FROM ref WHERE name = 'b1') || ':1' FROM ref WHERE name = 'b2'),
  'the most used template comes first');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || '|' || min(uses) FROM collaboration.list_comment_template_usage() $$), '1|0',
  'Marko lists only his own template, never used');
SELECT is(pg_temp.ask(c.actor, format($$ SELECT uses FROM collaboration.record_comment_template_use(%s) $$, c.tpl)),
  c.result, c.label)
FROM (VALUES
  ('marko', '{b1}', 'ZD403: forbidden', 'another teacher''s template reads as missing'),
  ('vesna', '{b3}', 'ZD403: forbidden', 'Vesna counts no use of Marko''s template'),
  ('petra', '{b1}', 'ZD403: forbidden', 'a teacher of another institution counts none'),
  ('ana', '{b1}', 'ZD403: forbidden', 'a student counts none'),
  ('vesna', '{nobody_obj}', 'ZD403: forbidden', 'an unknown template reads as missing')
) AS c (actor, tpl, result, label);
SELECT matches(pg_temp.ask('anon', $$ SELECT uses FROM collaboration.record_comment_template_use({b1}) $$), '^ZD401', 'no session counts no use');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_comment_template_usage() $$), '^ZD401', 'no session lists no usage');
SELECT is(pg_temp.ask('marko', $$ SELECT use_count FROM collaboration.comment_template WHERE id = {b3} $$) ~ '^42501', true,
  'the web role reads no template table directly');
SELECT is((SELECT use_count FROM collaboration.comment_template WHERE id = pg_temp.id('b3')), 0,
  'the refused attempts changed no count of Marko''s template');
SELECT is((SELECT use_count FROM collaboration.comment_template WHERE id = pg_temp.id('b1')), 1,
  'the refused attempts changed no count of Vesna''s template');
UPDATE collaboration.comment_template SET use_count = 2147483647 WHERE id = pg_temp.id('b1');
SELECT is(pg_temp.ask('vesna', $$ SELECT uses FROM collaboration.record_comment_template_use({b1}) $$), '2147483647',
  'the count stops at the largest integer');

-- 3. (b) Revision plans: the teacher of the work confirms, the student answers.
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_revision_plans('doc-a') $$), '0', 'a work with no plan lists none');
INSERT INTO ref SELECT 'p1', pg_temp.ask('vesna', $$ SELECT string_agg(plan_id::text || ',' || item_id::text, ';' ORDER BY item_position)
  FROM collaboration.create_revision_plan('doc-a', 1,
    '[{"text": "Dopuniti uvod.", "nodeId": "11111111-1111-4111-8111-111111111111"}, {"text": "Navesti izvor.", "nodeId": null}, {"text": "Skratiti zaključak."}]'::jsonb) $$);
SELECT matches((SELECT val FROM ref WHERE name = 'p1'), '^([0-9a-f-]{36},[0-9a-f-]{36};){2}[0-9a-f-]{36},[0-9a-f-]{36}$',
  'the teacher confirms a plan of three items for revision 1');
INSERT INTO ref SELECT 'plan', split_part(split_part(val, ';', 1), ',', 1) FROM ref WHERE name = 'p1';
INSERT INTO ref SELECT 'i1', split_part(split_part(val, ';', 1), ',', 2) FROM ref WHERE name = 'p1';
INSERT INTO ref SELECT 'i2', split_part(split_part(val, ';', 2), ',', 2) FROM ref WHERE name = 'p1';
INSERT INTO ref SELECT 'i3', split_part(split_part(val, ';', 3), ',', 2) FROM ref WHERE name = 'p1';
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(format('%s:%s:%s:%s', item_position, item_body, coalesce(item_node, '-'), coalesce(step_seq::text, '-')),
      '|' ORDER BY item_position) FROM collaboration.list_revision_plans('doc-a') $$),
  '1:Dopuniti uvod.:11111111-1111-4111-8111-111111111111:-|2:Navesti izvor.:-:-|3:Skratiti zaključak.:-:-',
  a.name || ' reads the same three items with no step')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s|%s', plan_revision, plan_minute = date_trunc('minute', plan_minute)) FROM collaboration.list_revision_plans('doc-a') LIMIT 1 $$),
  '1|t', 'the plan names its revision and a whole minute');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_revision_plans('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no plan of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('boris'), ('petra'), ('tomo'), ('iva'), ('nina')) AS a (name);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_revision_plans('doc-b') $$), 'ZD403: forbidden',
  'a work of another institution reads as missing');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_revision_plans('doc-none') $$), 'ZD403: forbidden', 'an unknown work reads as missing');
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.list_revision_plans(%L) $$, repeat('x', 300))), 'ZD403: forbidden',
  'a malformed work reads as missing');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_revision_plans('doc-a') $$), '^ZD401', 'no session lists no plan');

-- Creating: who and what.
SELECT is(pg_temp.ask(c.actor, format($$ SELECT count(*) FROM collaboration.create_revision_plan(%L, %s, %L::jsonb) $$, c.doc, c.rev, c.items)),
  c.result, c.label)
FROM (VALUES
  ('ana', 'doc-a', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'the student confirms no plan'),
  ('dora', 'doc-a', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'another student confirms none'),
  ('marko', 'doc-a', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'a teacher of another course confirms none'),
  ('petra', 'doc-a', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'a teacher of another institution confirms none'),
  ('vesna', 'doc-b', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'a work of another institution reads as missing'),
  ('vesna', 'doc-none', '1', '[{"text": "Zadatak."}]', 'ZD403: forbidden', 'an unknown work reads as missing'),
  ('vesna', 'doc-a', '9', '[{"text": "Zadatak."}]', 'ZD422: invalid input', 'a revision the work does not have'),
  ('vesna', 'doc-a', '0', '[{"text": "Zadatak."}]', 'ZD422: invalid input', 'revision 0 is refused'),
  ('vesna', 'doc-a', 'NULL', '[{"text": "Zadatak."}]', 'ZD422: invalid input', 'no revision is refused'),
  ('vesna', 'doc-a', '1', '{"text": "Zadatak."}', 'ZD422: invalid input', 'items that are no array'),
  ('vesna', 'doc-a', '1', '"Zadatak"', 'ZD422: invalid input', 'items that are a string'),
  ('vesna', 'doc-a', '1', '[]', 'ZD422: invalid input', 'no item is refused'),
  ('vesna', 'doc-a', '1', '["Zadatak."]', 'ZD422: invalid input', 'an item that is no object'),
  ('vesna', 'doc-a', '1', '[{"text": "Zadatak.", "extra": 1}]', 'ZD422: invalid input', 'an extra key is refused'),
  ('vesna', 'doc-a', '1', '[{"nodeId": null}]', 'ZD422: invalid input', 'an item without text'),
  ('vesna', 'doc-a', '1', '[{"text": 5}]', 'ZD422: invalid input', 'a text that is no string'),
  ('vesna', 'doc-a', '1', '[{"text": "   "}]', 'ZD422: invalid input', 'a blank text is refused'),
  ('vesna', 'doc-a', '1', '[{"text": ""}]', 'ZD422: invalid input', 'an empty text is refused'),
  ('vesna', 'doc-a', '1', E'[{"text": "a\\u0007b"}]', 'ZD422: invalid input', 'a control character is refused'),
  ('vesna', 'doc-a', '1', '[{"text": "Zadatak.", "nodeId": "nije-uuid"}]', 'ZD422: invalid input', 'a bad block id'),
  ('vesna', 'doc-a', '1', '[{"text": "Zadatak.", "nodeId": 7}]', 'ZD422: invalid input', 'a block id that is no string'),
  ('vesna', 'doc-a', '1', '[{"text": "Zadatak.", "nodeId": "11111111-1111-9111-8111-111111111111"}]', 'ZD422: invalid input', 'a block id of a wrong version')
) AS c (actor, doc, rev, items, result, label);
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 1, %L::jsonb) $$, (SELECT jsonb_agg(jsonb_build_object('text', 'T' || g)) FROM generate_series(1, 31) g)::text)),
  'ZD422: invalid input', '31 items are refused');
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 1, %L::jsonb) $$, (SELECT jsonb_agg(jsonb_build_object('text', repeat('t', 1000 + g))) FROM generate_series(1, 1) g)::text)),
  'ZD422: invalid input', 'a text over 1000 characters is refused');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 1, '[{"text": "Z."}]'::jsonb) $$), '^ZD401',
  'no session confirms no plan');
SELECT is(pg_temp.ask('vesna', format($$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 2, %L::jsonb) $$, (SELECT jsonb_agg(jsonb_build_object('text', 'T' || g)) FROM generate_series(1, 30) g)::text)),
  '30', '30 items are allowed');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_plan), 2, 'none of the refusals wrote a plan');
SELECT is(pg_temp.ask('ana', $$ SELECT count(DISTINCT plan_id) FROM collaboration.list_revision_plans('doc-a') $$), '2', 'Ana reads both plans');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(plan_revision::text, ',' ORDER BY plan_id) FROM (SELECT DISTINCT plan_id, plan_revision FROM collaboration.list_revision_plans('doc-a')) x $$) IN ('1,2', '2,1'), true,
  'the plans keep their revisions');
-- The limit of 100 plans a work.
INSERT INTO collaboration.revision_plan (institution_id, document_id, assignment_id, owner_id, revision, author_id)
SELECT pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), 1, pg_temp.id('vesna') FROM generate_series(1, 98);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.create_revision_plan('doc-a', 1, '[{"text": "Sto prvi."}]'::jsonb) $$),
  'ZD422: invalid input', 'a work holds 100 plans, not 101');

-- Steps: the order of an item.
SELECT is(pg_temp.ask(c.actor, format($$ SELECT step_seq FROM collaboration.add_revision_plan_step(%L, %s, %s, %L, %L, %L) $$,
    c.doc, c.plan, c.item, c.kind, c.state, c.body)), c.result, c.label)
FROM (VALUES
  ('vesna', 'doc-a', '{plan}', '{i1}', 'decision', 'accepted', NULL, 'ZD409: out of order', 'a decision before any response'),
  ('vesna', 'doc-a', '{plan}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'the teacher answers no item (reads as missing)'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'decision', 'accepted', NULL, 'ZD403: forbidden', 'the student decides nothing'),
  ('dora', 'doc-a', '{plan}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'another student answers nothing'),
  ('marko', 'doc-a', '{plan}', '{i1}', 'decision', 'accepted', NULL, 'ZD403: forbidden', 'a teacher of another course decides nothing'),
  ('petra', 'doc-a', '{plan}', '{i1}', 'decision', 'accepted', NULL, 'ZD403: forbidden', 'a teacher of another institution decides nothing'),
  ('tomo', 'doc-a', '{plan}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'a student of another institution answers nothing'),
  ('ana', 'doc-b', '{plan}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'a work that is not hers reads as missing'),
  ('ana', 'doc-none', '{plan}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'an unknown work reads as missing'),
  ('ana', 'doc-a', '{nobody_obj}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'an unknown plan reads as missing'),
  ('ana', 'doc-a', '{plan}', '{nobody_obj}', 'response', 'revised', NULL, 'ZD403: forbidden', 'an unknown item reads as missing'),
  ('ana', 'doc-a', '{i1}', '{i1}', 'response', 'revised', NULL, 'ZD403: forbidden', 'an item of another plan id reads as missing'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'note', 'revised', NULL, 'ZD422: invalid input', 'a bad kind is refused'),
  ('ana', 'doc-a', '{plan}', '{i1}', NULL, 'revised', NULL, 'ZD422: invalid input', 'no kind is refused'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'response', 'accepted', NULL, 'ZD422: invalid input', 'a response cannot be accepted'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'response', NULL, NULL, 'ZD422: invalid input', 'no state is refused'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'response', 'revised', '  ', 'ZD422: invalid input', 'a blank body is refused'),
  ('ana', 'doc-a', '{plan}', '{i1}', 'response', 'revised', repeat('r', 2001), 'ZD422: invalid input', 'a body over 2000 characters'),
  ('vesna', 'doc-a', '{plan}', '{i1}', 'decision', 'returned', NULL, 'ZD422: invalid input', 'returned without a reason'),
  ('vesna', 'doc-a', '{plan}', '{i1}', 'decision', 'revised', NULL, 'ZD422: invalid input', 'a decision cannot be revised'),
  ('vesna', 'doc-a', '{plan}', '{i1}', 'decision', 'accepted', 'Razlog.', 'ZD422: invalid input', 'accepted with a body')
) AS c (actor, doc, plan, item, kind, state, body, result, label);
SELECT matches(pg_temp.ask('anon', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'response', 'revised', NULL) $$), '^ZD401',
  'no session adds no step');
SELECT is((SELECT count(*)::integer FROM collaboration.revision_plan_step), 0, 'none of the refusals wrote a step');

SELECT is(pg_temp.ask('ana', $$ SELECT format('%s|%s', step_seq, step_minute = date_trunc('minute', step_minute))
   FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'response', 'revised', NULL) $$), '1|t',
  'Ana answers item 1: revised, with no reason');
SELECT is(pg_temp.ask('ana', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'response', 'kept', NULL) $$),
  'ZD409: out of order', 'a second response without a return');
SELECT is(pg_temp.ask('vesna', $$ SELECT format('%s', step_seq) FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'decision', 'returned', 'Nedovoljno.') $$), '2',
  'the teacher returns item 1 with a reason');
SELECT is(pg_temp.ask('vesna', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'decision', 'accepted', NULL) $$),
  'ZD409: out of order', 'a decision after a decision');
SELECT is(pg_temp.ask('ana', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'response', 'kept', 'Ostavljeno zbog izvora.') $$), '3',
  'after the return Ana answers again: kept, with a reason');
SELECT is(pg_temp.ask('vesna', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, 'decision', 'accepted', NULL) $$), '4',
  'the teacher accepts');
SELECT is(pg_temp.ask(c.actor, format($$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i1}, %L, %L, %L) $$, c.kind, c.state, c.body)),
  c.result, c.label)
FROM (VALUES
  ('ana', 'response', 'revised', NULL, 'ZD409: out of order', 'no response after an acceptance'),
  ('vesna', 'decision', 'accepted', NULL, 'ZD409: out of order', 'no decision after an acceptance'),
  ('vesna', 'decision', 'returned', 'Ipak ne.', 'ZD409: out of order', 'no return after an acceptance')
) AS c (actor, kind, state, body, result, label);
SELECT is(pg_temp.ask('ana', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i2}, 'response', 'revised', 'Dodano.') $$), '1',
  'item 2 has its own chain');
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(format('%s/%s/%s/%s', item_position, coalesce(step_seq::text, '-'), coalesce(step_state, '-'), coalesce(step_body, '-')), ',' ORDER BY item_position, step_seq)
    FROM collaboration.list_revision_plans('doc-a') WHERE plan_id = {plan}::uuid $$),
  '1/1/revised/-,1/2/returned/Nedovoljno.,1/3/kept/Ostavljeno zbog izvora.,1/4/accepted/-,2/1/revised/Dodano.,3/-/-/-',
  a.name || ' reads the steps of the plan in order')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(step_kind, ',' ORDER BY item_position, step_seq) FROM collaboration.list_revision_plans('doc-a') WHERE plan_id = {plan}::uuid AND step_seq IS NOT NULL $$),
  'response,decision,response,decision,response', 'the kinds alternate');
-- A step reaches only its own plan and work.
SELECT is(pg_temp.ask('ana', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan}, {i3}, 'response', 'revised', NULL) $$), '1',
  'item 3 gets its first response');
INSERT INTO ref SELECT 'plan2', pg_temp.ask('ana', $$ SELECT plan_id FROM collaboration.list_revision_plans('doc-a') WHERE plan_id <> {plan}::uuid LIMIT 1 $$);
SELECT is(pg_temp.ask('ana', $$ SELECT step_seq FROM collaboration.add_revision_plan_step('doc-a', {plan2}, {i3}, 'response', 'revised', NULL) $$),
  'ZD403: forbidden', 'an item is not reachable through another plan');

-- Tables: nothing is changed or removed.
SELECT throws_ok($$ UPDATE collaboration.revision_plan SET revision = 2 $$, 'ZD403', NULL, 'a plan is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.revision_plan $$, 'ZD403', NULL, 'a plan is never deleted');
SELECT throws_ok($$ TRUNCATE collaboration.revision_plan CASCADE $$, 'ZD403', NULL, 'a plan table is never truncated');
SELECT throws_ok($$ UPDATE collaboration.revision_plan_item SET body = 'Drugo' $$, 'ZD403', NULL, 'an item is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.revision_plan_item $$, 'ZD403', NULL, 'an item is never deleted');
SELECT throws_ok($$ TRUNCATE collaboration.revision_plan_item CASCADE $$, 'ZD403', NULL, 'an item table is never truncated');
SELECT throws_ok($$ UPDATE collaboration.revision_plan_step SET state = 'kept' $$, 'ZD403', NULL, 'a step is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.revision_plan_step $$, 'ZD403', NULL, 'a step is never deleted');
SELECT throws_ok($$ TRUNCATE collaboration.revision_plan_step CASCADE $$, 'ZD403', NULL, 'a step table is never truncated');
SELECT throws_ok($$ INSERT INTO collaboration.revision_plan_step (item_id, institution_id, seq, kind, state, body, author_id)
    VALUES (pg_temp.id('i3'), pg_temp.id('fak_a'), 9, 'decision', 'accepted', 'Tijelo.', pg_temp.id('vesna')) $$, '23514', NULL,
  'the table refuses an acceptance with a body');

-- 4. (c) Agreed tasks with kind and deadline.
INSERT INTO ref SELECT 'r1', pg_temp.ask('vesna', $$ SELECT collaboration.create_consultation_record('doc-a', '2026-11-20', 1, 'Prvi sastanak', 'Izmišljeni dogovor.') $$);
INSERT INTO ref SELECT 'r2', pg_temp.ask('vesna', $$ SELECT collaboration.create_consultation_record('doc-a', '2026-11-27', 1, 'Drugi sastanak', 'Izmišljeni dogovor.') $$);
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_consultation_task_details('doc-a') $$), '0', 'no task has a detail yet');
INSERT INTO ref SELECT 'td1', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Dopuniti popis izvora', 'student_task', '2026-12-04') $$);
INSERT INTO ref SELECT 'td2', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Pročitati poglavlje', 'teacher_task', NULL) $$);
INSERT INTO ref SELECT 'td3', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Rok bez vrste', NULL, '2031-11-20') $$);
INSERT INTO ref SELECT 'td4', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Bez pojedinosti', NULL, NULL) $$);
INSERT INTO ref SELECT 'td5', pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r2}, 'Otvoreno pitanje', 'open_question', '2026-11-27') $$);
SELECT matches((SELECT val FROM ref WHERE name = 'td1'), '^[0-9a-f-]{36}$', 'the teacher adds a task with a kind and a deadline');
SELECT is(pg_temp.ask(a.name, $$ SELECT string_agg(format('%s/%s', coalesce(kind, '-'), coalesce(due_on::text, '-')), ',' ORDER BY task_id::text)
      FROM collaboration.list_consultation_task_details('doc-a') $$),
  (SELECT string_agg(v, ',' ORDER BY id) FROM (VALUES
     ((SELECT val FROM ref WHERE name = 'td1'), 'student_task/2026-12-04'),
     ((SELECT val FROM ref WHERE name = 'td2'), 'teacher_task/-'),
     ((SELECT val FROM ref WHERE name = 'td3'), '-/2031-11-20'),
     ((SELECT val FROM ref WHERE name = 'td5'), 'open_question/2026-11-27')) AS x (id, v)),
  a.name || ' reads the details; a task with neither has none')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(task_id::text, ',' ORDER BY ord) FROM collaboration.list_consultation_task_details('doc-a') WITH ORDINALITY AS l (task_id, kind, due_on, ord) $$),
  (SELECT format('%s,%s,%s,%s', (SELECT val FROM ref WHERE name = 'td1'), (SELECT val FROM ref WHERE name = 'td2'),
                 (SELECT val FROM ref WHERE name = 'td3'), (SELECT val FROM ref WHERE name = 'td5'))),
  'the details follow the record date and the task position');
SELECT is((SELECT count(*)::integer FROM collaboration.consultation_task WHERE record_id IN (pg_temp.id('r1'), pg_temp.id('r2'))), 5,
  'each task is written with its text');
SELECT is(pg_temp.ask(c.actor, format($$ SELECT collaboration.add_consultation_task_v2(%L, %s, %L, %L, %L) $$, c.doc, c.record, c.body, c.kind, c.due)),
  c.result, c.label)
FROM (VALUES
  ('ana', 'doc-a', '{r1}', 'Zadatak', 'student_task', NULL, 'ZD403: forbidden', 'the student writes no task'),
  ('dora', 'doc-a', '{r1}', 'Zadatak', 'student_task', NULL, 'ZD403: forbidden', 'another student writes none'),
  ('marko', 'doc-a', '{r1}', 'Zadatak', NULL, NULL, 'ZD403: forbidden', 'a teacher of another course writes none'),
  ('petra', 'doc-a', '{r1}', 'Zadatak', NULL, NULL, 'ZD403: forbidden', 'a teacher of another institution writes none'),
  ('vesna', 'doc-b', '{r1}', 'Zadatak', NULL, NULL, 'ZD403: forbidden', 'a record is not reachable through another work'),
  ('vesna', 'doc-none', '{r1}', 'Zadatak', NULL, NULL, 'ZD403: forbidden', 'an unknown work reads as missing'),
  ('vesna', 'doc-a', '{nobody_obj}', 'Zadatak', NULL, NULL, 'ZD403: forbidden', 'an unknown record reads as missing'),
  ('vesna', 'doc-a', '{r1}', '  ', NULL, NULL, 'ZD422: invalid input', 'a blank task is refused'),
  ('vesna', 'doc-a', '{r1}', 'Zadatak', 'wish', NULL, 'ZD422: invalid input', 'a kind that does not exist'),
  ('vesna', 'doc-a', '{r1}', 'Zadatak', 'agreement', '2026-11-19', 'ZD422: invalid input', 'a deadline before the meeting'),
  ('vesna', 'doc-a', '{r1}', 'Zadatak', NULL, '2031-11-21', 'ZD422: invalid input', 'a deadline over five years after the meeting')
) AS c (actor, doc, record, body, kind, due, result, label);
SELECT matches(pg_temp.ask('anon', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Zadatak', NULL, NULL) $$), '^ZD401',
  'no session writes no task');
SELECT is((SELECT count(*)::integer FROM collaboration.consultation_task WHERE record_id IN (pg_temp.id('r1'), pg_temp.id('r2'))), 5,
  'the refusals left no task without its detail check behind');
SELECT is((SELECT count(*)::integer FROM collaboration.consultation_task_detail), 4, 'and no detail');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Rub', 'agreement', '2026-11-20') IS NOT NULL $$), 'true',
  'a deadline on the day of the meeting is allowed');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.add_consultation_task_v2('doc-a', {r1}, 'Rub', 'agreement', '2031-11-20') IS NOT NULL $$), 'true',
  'a deadline five years after the meeting is allowed');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*) FROM collaboration.list_consultation_task_details('doc-b') $$), 'ZD403: forbidden', 'another institution''s work reads as missing');
SELECT is(pg_temp.ask(a.name, $$ SELECT count(*) FROM collaboration.list_consultation_task_details('doc-a') $$), 'ZD403: forbidden',
  a.name || ' reads no task detail of Ana''s work')
FROM (VALUES ('dora'), ('marko'), ('petra'), ('tomo'), ('boris')) AS a (name);
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*) FROM collaboration.list_consultation_task_details('doc-a') $$), '^ZD401', 'no session reads no detail');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(collaboration.add_consultation_task_v2('doc-a', {r2}, 'Zadatak ' || g, NULL, NULL)) FROM generate_series(1, 20) g $$),
  'ZD422: invalid input', 'the limit of 20 tasks a record holds for the new function too (the first function counts)');
SELECT throws_ok($$ UPDATE collaboration.consultation_task_detail SET kind = 'agreement' $$, 'ZD403', NULL, 'a detail is never changed');
SELECT throws_ok($$ DELETE FROM collaboration.consultation_task_detail $$, 'ZD403', NULL, 'a detail is never deleted');
SELECT throws_ok($$ TRUNCATE collaboration.consultation_task_detail $$, 'ZD403', NULL, 'the detail table is never truncated');
SELECT throws_ok($$ INSERT INTO collaboration.consultation_task_detail (task_id, institution_id, kind, due_on)
    VALUES (pg_temp.id('td4'), pg_temp.id('fak_a'), NULL, NULL) $$, '23514', NULL, 'the table refuses a detail with neither kind nor deadline');

SELECT * FROM finish();
ROLLBACK;
