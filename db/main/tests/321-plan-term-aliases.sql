-- ED-D-POJMOVNIK-SRV (Ductus#2064; 20261221690000): a term of the glossary of the plan of a work
-- (261-work-plan.sql) may keep other names, aliases: up to 10 lines of 1 to 80, and every term
-- and every alias is in the glossary once, case aside. The check is only more lenient: a term
-- without aliases is valid as before. Personas of institution.inc and evidence-acceptance.inc,
-- all invented: Ana writes doc-a in Vesna's course K1; Dora has no part in Ana's work.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. The check stays what it was: a plain function of the identity role, called by nobody.
SELECT ok((SELECT NOT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.provolatile = 'i'
                  AND 'search_path=""' = ANY (p.proconfig)
             FROM pg_proc p WHERE p.oid = 'collaboration.is_plan_terms(jsonb)'::regprocedure),
  'the check is an immutable plain function of the identity role with an empty search_path');
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, 'collaboration.is_plan_terms(jsonb)', 'EXECUTE') $$,
  'nobody calls the check directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- 2. What was valid stays valid; aliases are allowed.
SELECT ok(collaboration.is_plan_terms('[]'), 'an empty glossary');
SELECT ok(collaboration.is_plan_terms('[{"term": "Primjer", "definition": "Izmišljeni pojam.", "kind": "term"}]'),
  'a term without aliases, as before');
SELECT ok(collaboration.is_plan_terms('[{"term": "Primjer", "definition": "Izmišljeni pojam.", "kind": "term", "aliases": []}]'),
  'an empty list of aliases');
SELECT ok(collaboration.is_plan_terms('[{"term": "Primjer", "definition": "Izmišljeni pojam.", "kind": "term", "aliases": ["Ogledni primjer", "Uzorak"]},
                                         {"term": "IP", "definition": "Izmišljena kratica.", "kind": "abbreviation", "aliases": ["I. P."]}]'),
  'two terms with aliases');
SELECT ok(collaboration.is_plan_terms(jsonb_build_array(jsonb_build_object('term', 'Primjer', 'definition', 'Izmišljeni pojam.', 'kind', 'term',
            'aliases', (SELECT jsonb_agg('Naziv ' || i) FROM generate_series(1, 10) i)))),
  'ten aliases');
SELECT ok(collaboration.is_plan_terms(jsonb_build_array(jsonb_build_object('term', 'Primjer', 'definition', 'Izmišljeni pojam.', 'kind', 'term',
            'aliases', jsonb_build_array(repeat('a', 80))))),
  'an alias of 80 characters');

-- 3. What is refused.
SELECT ok(NOT collaboration.is_plan_terms(b.terms::jsonb), 'refused: ' || b.why)
  FROM (VALUES
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": "Uzorak"}]', 'aliases not a list'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": null}]', 'aliases null'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": [1]}]', 'an alias not a string'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": [""]}]', 'an empty alias'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": [" Uzorak"]}]', 'an alias with a space at its start'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["Uzo\u0007rak"]}]', 'an alias with a control character'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["primjer"]}]', 'an alias equal to its own term, case aside'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term"}, {"term": "IP", "definition": "D.", "kind": "abbreviation", "aliases": ["PRIMJER"]}]', 'an alias equal to an earlier term'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["IP"]}, {"term": "ip", "definition": "D.", "kind": "abbreviation"}]', 'a later term equal to an alias'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["Uzorak", "uzorak"]}]', 'the same alias twice in a term'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["Uzorak"]}, {"term": "IP", "definition": "D.", "kind": "abbreviation", "aliases": ["UZORAK"]}]', 'the same alias in two terms'),
    ('[{"term": "Primjer", "definition": "D.", "kind": "term", "alias": ["Uzorak"]}]', 'another key')
  ) AS b(terms, why);
SELECT ok(NOT collaboration.is_plan_terms(jsonb_build_array(jsonb_build_object('term', 'Primjer', 'definition', 'D.', 'kind', 'term',
            'aliases', (SELECT jsonb_agg('Naziv ' || i) FROM generate_series(1, 11) i)))),
  'refused: eleven aliases');
SELECT ok(NOT collaboration.is_plan_terms(jsonb_build_array(jsonb_build_object('term', 'Primjer', 'definition', 'D.', 'kind', 'term',
            'aliases', jsonb_build_array(repeat('a', 81))))),
  'refused: an alias of 81 characters');

-- 4. Through the RPCs: the owner keeps them, a clash is ZD422, nobody else writes them.
SELECT is(pg_temp.ask('ana', $$ SELECT terms::text FROM collaboration.put_work_plan_v('doc-a', NULL, '[]',
      '[{"term": "Primjer", "definition": "Izmišljeni pojam.", "kind": "term", "aliases": ["Uzorak"]}]', 0) $$),
  '[{"kind": "term", "term": "Primjer", "aliases": ["Uzorak"], "definition": "Izmišljeni pojam."}]',
  'Ana writes a term with an alias and it is kept');
SELECT is(pg_temp.ask('ana', $$ SELECT terms->0->'aliases'->>0 FROM collaboration.get_work_plan('doc-a') $$), 'Uzorak',
  'and reads it back');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.put_work_plan_v('doc-a', NULL, '[]',
      '[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["Uzorak"]}, {"term": "uzorak", "definition": "D.", "kind": "term"}]', 1) $$),
  'ZD422: invalid input', 'a term equal to an alias is refused through the versioned write too');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.put_work_plan_v('doc-a', NULL, '[]',
      '[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["primjer"]}]', 1) $$),
  'ZD422: invalid input', 'an alias equal to its term is refused through the versioned write');
SELECT is(pg_temp.ask('ana', $$ SELECT terms->0->'aliases'->>0 FROM collaboration.get_work_plan('doc-a') $$), 'Uzorak',
  'a refused write changes nothing');
SELECT is(pg_temp.ask('dora', $$ SELECT count(*) FROM collaboration.put_work_plan_v('doc-a', NULL, '[]',
      '[{"term": "Primjer", "definition": "D.", "kind": "term", "aliases": ["Uzorak"]}]', 1) $$),
  'ZD403: forbidden', 'another student of the course does not write Ana''s glossary');
SELECT throws_ok($$ UPDATE collaboration.work_plan SET terms = '[{"term": "A", "definition": "D.", "kind": "term", "aliases": ["a"]}]'
                    WHERE document_id = 'doc-a' $$,
  '23514', NULL, 'the table refuses an alias equal to its term');

SELECT * FROM finish();
ROLLBACK;
