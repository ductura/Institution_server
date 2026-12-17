-- STUDIO-07-SRV (Ductura Studio 60, functions 11, 12, 19): the teacher's own aids on a criterion
-- of a work, linked passages and reasoned examples (20261224020000). Personas and documents of the
-- shared fixture, all invented: Vesna teaches K1 and Ana's work doc-a belongs to its assignment z1;
-- Marko teaches K1 too in this test; Petra teaches K3 of fak-b where Tomo studies (doc-b).
-- Only the author reads a row, and only while a teacher of the work; the student of the work,
-- another teacher of it, a stranger and another institution never do. Nothing touches the
-- evidence schema or the access log.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

CREATE FUNCTION pg_temp.schema_print(p_schema text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  t text;
  part text;
  acc text := '';
BEGIN
  FOR t IN SELECT relname FROM pg_class WHERE relnamespace = p_schema::regnamespace AND relkind IN ('r', 'p') ORDER BY relname LOOP
    EXECUTE format('SELECT string_agg(row_to_json(x)::text, ''|'' ORDER BY row_to_json(x)::text) FROM %I.%I x', p_schema, t) INTO part;
    acc := acc || t || ':' || coalesce(part, '') || ';';
  END LOOP;
  RETURN md5(acc);
END
$$;
CREATE TEMP TABLE print_before AS SELECT pg_temp.schema_print('evidence') AS evidence, pg_temp.schema_print('audit') AS audit;

CREATE FUNCTION pg_temp.aids(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(rubric_version || ':' || criterion_id || '=' || passages::text || '/' || jsonb_array_length(examples), ' ') FROM collaboration.list_work_rubric_aid(%L) $q$, p_doc))
$$;
CREATE FUNCTION pg_temp.save(p_actor text, p_doc text, p_crit text, p_kind text, p_list text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT rubric_version || ':' || criterion_id || '=' || passages::text || '/' || examples::text FROM collaboration.save_work_rubric_aid(%L, %L, %L, %L::jsonb) $q$, p_doc, p_crit, p_kind, p_list))
$$;
CREATE FUNCTION pg_temp.ex(p_title text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('kind', 'good', 'title', p_title, 'text', 'Izmišljeni odlomak.', 'why', 'Pokazuje izmišljeni postupak.')::text
$$;

-- 1. Catalogue.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole, 'RLS is forced on work_rubric_aid, owned by the identity role')
  FROM pg_class c WHERE c.oid = 'collaboration.work_rubric_aid'::regclass;
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'work_rubric_aid' $$,
  $$ VALUES ('work_rubric_aid_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.work_rubric_aid', p) $$,
  'no runtime role reads or writes an aid directly');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.list_work_rubric_aid(text)'::regprocedure,
        'collaboration.save_work_rubric_aid(text,text,text,jsonb)'::regprocedure,
        'collaboration.delete_work_rubric_aid(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the three functions are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.list_work_rubric_aid(text)', 'collaboration.save_work_rubric_aid(text,text,text,jsonb)',
        'collaboration.delete_work_rubric_aid(text,uuid)', 'collaboration.is_work_rubric_passages(jsonb)', 'collaboration.is_work_rubric_examples(jsonb)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.list_work_rubric_aid(text)'),
            ('ductus_app collaboration.save_work_rubric_aid(text,text,text,jsonb)'),
            ('ductus_retention collaboration.delete_work_rubric_aid(text,uuid)') $$,
  'the web role reads and saves, the retention role alone deletes, the validators are for no runtime role');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'), 'the identity role keeps no CREATE on the schema');

-- 2. Nothing set: the six default criteria at version 0, empty lists.
SELECT is(pg_temp.aids('vesna', 'doc-a'),
  '0:topic=[]/0 0:structure=[]/0 0:sources=[]/0 0:method=[]/0 0:language=[]/0 0:formatting=[]/0',
  'while nothing is set the teacher reads empty lists for the six default criteria');
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'passages', '["b1","b2"]'), '0:sources=["b1", "b2"]/[]', 'passages are linked to a criterion (11)');
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'examples', '[' || pg_temp.ex('Dobar navod') || ']'),
  '0:sources=["b1", "b2"]/[{"why": "Pokazuje izmišljeni postupak.", "kind": "good", "text": "Izmišljeni odlomak.", "title": "Dobar navod"}]',
  'an example is saved and the linked passages stay (19)');
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'passages', '["b2"]'), '0:sources=["b2"]/' ||
  '[{"why": "Pokazuje izmišljeni postupak.", "kind": "good", "text": "Izmišljeni odlomak.", "title": "Dobar navod"}]',
  'replacing the passages leaves the examples as they were');
SELECT is(pg_temp.aids('vesna', 'doc-a'),
  '0:topic=[]/0 0:structure=[]/0 0:sources=["b2"]/1 0:method=[]/0 0:language=[]/0 0:formatting=[]/0',
  'the listing reads the saved aids in the rubric''s order (12)');
SELECT is(pg_temp.save('marko', 'doc-a', 'sources', 'passages', '["b9"]'), '0:sources=["b9"]/[]', 'a second teacher of the work saves her own aids');
SELECT is(pg_temp.ask('marko', $$ SELECT passages::text FROM collaboration.list_work_rubric_aid('doc-a') WHERE criterion_id = 'sources' $$), '["b9"]',
  'Marko reads only his own');

-- 3. Who may.
SELECT is(pg_temp.save(a.name, 'doc-a', 'topic', 'passages', '["b1"]'), 'ZD403: forbidden', a.name || ' cannot link passages of Ana''s work')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.aids(a.name, 'doc-a'), 'ZD403: forbidden', a.name || ' reads no aid on Ana''s work')
  FROM (VALUES ('ana'), ('dora'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea')) AS a (name);
SELECT is(pg_temp.aids('vesna', 'doc-nema'), 'ZD403: forbidden', 'an unknown work reads as a forbidden one');
SELECT matches(pg_temp.aids('anon', 'doc-a'), '^ZD401', 'reading needs a session');
SELECT matches(pg_temp.save(t.name, 'doc-a', 'topic', 'passages', '["b1"]'), '^ZD401', 'saving with session ' || t.name || ' is not signed in')
  FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- 4. Bad input.
SELECT is(pg_temp.save('vesna', 'doc-a', 'ocjena', 'passages', '[]'), 'ZD403: forbidden', 'a criterion that is not in the rubric reads like no relation (404)');
SELECT is(pg_temp.save('vesna', 'doc-a', 'topic', c.kind, c.list), 'ZD422: invalid input', 'a save with ' || c.why || ' is refused')
  FROM (VALUES ('passages', '["b1","b1"]', 'a repeated passage'),
               ('passages', '[""]', 'an empty passage id'),
               ('passages', '["a b"]', 'a passage id with a space'),
               ('passages', '[1]', 'a passage that is not a string'),
               ('passages', '{"a":1}', 'an object for the passages'),
               ('passages', (SELECT jsonb_agg('p' || n)::text FROM generate_series(1, 21) n), 'more than 20 passages'),
               ('examples', '[{"kind":"good","title":"a","text":"b"}]', 'an example without a reason'),
               ('examples', '[{"kind":"fine","title":"a","text":"b","why":"c"}]', 'an unknown kind'),
               ('examples', '[{"kind":"good","title":"a","text":"b","why":"c","score":3}]', 'an extra key'),
               ('examples', '[{"kind":"good","title":"   ","text":"b","why":"c"}]', 'a blank title'),
               ('examples', '[{"kind":"good","title":"a","text":"' || repeat('x', 1601) || '","why":"c"}]', 'a text over 1600 characters'),
               ('examples', (SELECT jsonb_agg(pg_temp.ex('e' || n)::jsonb)::text FROM generate_series(1, 9) n), 'more than 8 examples'),
               ('wrong', '[]', 'an unknown kind of aid')) AS c (kind, list, why);

-- 5. Row scope.
SELECT row_eq(
  $$ SELECT institution_id, document_id, assignment_id, owner_id, author_id, rubric_version FROM collaboration.work_rubric_aid
      WHERE author_id = pg_temp.id('vesna') AND criterion_id = 'sources' $$,
  ROW(pg_temp.id('fak_a'), 'doc-a'::text, pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 0),
  'the row takes its scope from the document and its author from the session');

-- 6. Clearing: both lists empty removes the row.
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'passages', '[]'), '0:sources=[]/' ||
  '[{"why": "Pokazuje izmišljeni postupak.", "kind": "good", "text": "Izmišljeni odlomak.", "title": "Dobar navod"}]',
  'clearing the passages keeps the example');
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'examples', '[]'), '0:sources=[]/[]', 'clearing the last list answers both empty');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE author_id = pg_temp.id('vesna')), 0::bigint, 'and removes the row');
SELECT is(pg_temp.save('vesna', 'doc-a', 'sources', 'examples', '[]'), '0:sources=[]/[]', 'clearing what is not set is no error');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE author_id = pg_temp.id('marko')), 1::bigint, 'clearing Vesna''s aids leaves Marko''s alone');

-- 7. A rubric of the teacher's own: the aids follow the latest version, earlier ones stay stored.
SELECT is(pg_temp.save('vesna', 'doc-a', 'topic', 'passages', '["b1"]'), '0:topic=["b1"]/[]', 'an aid against version 0');
SELECT is(pg_temp.ask('vesna', format($$ SELECT version FROM app.publish_assignment_rubric(%L::uuid, 0, %L::jsonb) $$,
  pg_temp.id('z1'), jsonb_build_array(
    jsonb_build_object('id', 'tema', 'title', 'Izmišljeni kriterij', 'levels', jsonb_build_array(
      jsonb_build_object('label', 'Niže', 'descriptor', ''), jsonb_build_object('label', 'Srednje', 'descriptor', ''), jsonb_build_object('label', 'Više', 'descriptor', ''))))::text)), '1',
  'Vesna publishes rubric version 1');
SELECT is(pg_temp.aids('vesna', 'doc-a'), '1:tema=[]/0', 'the teacher reads the criteria of version 1 without the earlier aids');
SELECT is(pg_temp.save('vesna', 'doc-a', 'topic', 'passages', '["b1"]'), 'ZD403: forbidden', 'a default criterion that is not in version 1 reads like no relation');
SELECT is(pg_temp.save('vesna', 'doc-a', 'tema', 'passages', '["b3"]'), '1:tema=["b3"]/[]', 'an aid against version 1');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE author_id = pg_temp.id('vesna') AND rubric_version = 0), 1::bigint, 'the version-0 aid is kept as it was');

-- 8. Nothing written in the evidence schema or the access log.
SELECT is(pg_temp.schema_print('evidence'), (SELECT evidence FROM print_before), 'no aid wrote anything in the evidence schema');
SELECT is(pg_temp.schema_print('audit'), (SELECT audit FROM print_before), 'reading and saving aids leaves no row in the access log');

-- 9. A teacher who leaves the course loses the aids at once; they stay for retention.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.aids('vesna', 'doc-a'), 'ZD403: forbidden', 'Vesna, no longer a teacher of K1, reads none of her aids');
SELECT is(pg_temp.save('vesna', 'doc-a', 'tema', 'passages', '[]'), 'ZD403: forbidden', 'nor saves one');
SELECT cmp_ok((SELECT count(*) FROM collaboration.work_rubric_aid WHERE author_id = pg_temp.id('vesna')), '>', 0::bigint, 'her aids are still stored, for the retention rule');

-- 10. The aids go with the document, only through the retention role.
SELECT matches(pg_temp.ask('marko', $$ SELECT collaboration.delete_work_rubric_aid('doc-a', {fak_a}) $$), '^42501', 'the web role cannot call the retention delete');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_work_rubric_aid('doc-a', pg_temp.id('fak_b'));
RESET ROLE;
SELECT cmp_ok((SELECT count(*) FROM collaboration.work_rubric_aid WHERE document_id = 'doc-a'), '>', 0::bigint, 'a delete with another institution leaves the aids alone');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_work_rubric_aid('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE document_id = 'doc-a'), 0::bigint, 'after the retention delete no aid of the document is left');

-- 11. The orphan sweep (extended by this migration) removes the aids of a work whose document is
-- gone, and leaves those of a work that exists.
INSERT INTO collaboration.work_rubric_aid (institution_id, document_id, assignment_id, owner_id, author_id, rubric_version, criterion_id, passages)
VALUES (pg_temp.id('fak_a'), 'doc-gone-aid', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 0, 'topic', '["b1"]'),
       (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('marko'), 0, 'topic', '["b1"]');
SELECT is(pg_temp.ask_as('ductus_retention', 'anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$), '1',
  'the sweep counts and removes the one aid of the gone work');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE document_id = 'doc-gone-aid'), 0::bigint, 'nothing of the gone work is left');
SELECT is((SELECT count(*) FROM collaboration.work_rubric_aid WHERE document_id = 'doc-a'), 1::bigint, 'the aids of a work that exists stay');

SELECT * FROM finish();
ROLLBACK;
