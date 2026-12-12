-- SRV-F4-PM2-R15 (Ductus#2059; plan M5.14b, D-234, D-250): the plan of a work
-- behind the panel "Struktura" (20261220380000): the question of the work, the
-- purpose of each chapter and the glossary, kept per work for the student who
-- owns it. Personas of institution.inc and evidence-acceptance.inc, all
-- invented: Ana writes doc-a in Vesna's course K1, Tomo writes doc-b in
-- another institution; Dora, Petra and Boris have no part in Ana's work; Marko
-- mentors Ana's thesis zm1 (mentorship.inc). SRV-PLAN-VERZIJA (20261221240000):
-- the version of the plan, its conditional write and the conditional write that replaced the old one (closed in 20261223260000).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege.
SELECT ok(c.relowner = 'ductus_identity'::regrole AND c.relrowsecurity AND c.relforcerowsecurity,
  'the identity role owns collaboration.' || c.relname || ' and RLS is forced on it')
  FROM pg_class c WHERE c.oid IN ('collaboration.work_plan'::regclass, 'collaboration.work_plan_version'::regclass);
SELECT is((SELECT array_agg(p.policyname::text || ' ' || p.roles::text || ' ' || p.cmd ORDER BY p.policyname)
             FROM pg_policies p WHERE p.schemaname = 'collaboration' AND p.tablename IN ('work_plan', 'work_plan_version')),
  ARRAY['work_plan_owner {ductus_identity} ALL', 'work_plan_version_owner {ductus_identity} ALL'],
  'each table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.work_plan', 'collaboration.work_plan_version']) AS t
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role reads or writes either table directly');
SELECT is((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
            WHERE c.conrelid = 'collaboration.work_plan'::regclass AND c.contype = 'f'
              AND c.confrelid = 'collaboration.work_plan_version'::regclass),
  'FOREIGN KEY (document_id, institution_id) REFERENCES collaboration.work_plan_version(document_id, institution_id)',
  'every plan row has its version row');
SELECT is((SELECT count(*) FROM collaboration.work_plan p
            LEFT JOIN collaboration.work_plan_version v USING (document_id, institution_id)
           WHERE v.document_id IS NULL OR v.owner_id <> p.owner_id), 0::bigint,
  'and the version row of every plan is of the same owner');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.get_work_plan(text)', 'collaboration.put_work_plan(text,text,jsonb,jsonb)',
        'collaboration.delete_work_plans(text,uuid)', 'collaboration.is_plan_line(text,integer)',
        'collaboration.is_plan_purposes(jsonb)', 'collaboration.is_plan_terms(jsonb)',
        'collaboration.put_work_plan_v(text,text,jsonb,jsonb,bigint)', 'collaboration.write_work_plan(text,text,jsonb,jsonb,bigint)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.get_work_plan(text)'),
            ('ductus_app collaboration.put_work_plan_v(text,text,jsonb,jsonb,bigint)'),
            ('ductus_retention collaboration.delete_work_plans(text,uuid)') $$,
  'the web role calls the two live RPCs (the old unconditional write is closed), the retention role alone deletes, nobody calls the helpers');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.get_work_plan(text)'::regprocedure, 'collaboration.put_work_plan(text,text,jsonb,jsonb)'::regprocedure,
                      'collaboration.put_work_plan_v(text,text,jsonb,jsonb,bigint)'::regprocedure,
                      'collaboration.delete_work_plans(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT ok((SELECT NOT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (p.proconfig)
             FROM pg_proc p WHERE p.oid = 'collaboration.write_work_plan(text,text,jsonb,jsonb,bigint)'::regprocedure),
  'the one write is a plain function of the identity role, reached only through the RPCs');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

CREATE FUNCTION pg_temp.put(p_actor text, p_doc text, p_args text) RETURNS text LANGUAGE sql AS $$
  -- The unconditional write is closed (20261223260000): a write is the conditional one at the
  -- version the work has now (0 for a work never written), read here with the test's own rights.
  SELECT pg_temp.ask(p_actor, format($q$ SELECT count(*) FROM collaboration.put_work_plan_v(%L, %s, %s) $q$, p_doc, p_args,
    coalesce((SELECT v.state_version FROM collaboration.work_plan_version v WHERE v.document_id = p_doc), 0)))
$$;
CREATE FUNCTION pg_temp.get(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(question, '-') || '|' || jsonb_array_length(purposes) || '|' || jsonb_array_length(terms)
                                          FROM collaboration.get_work_plan(%L) $q$, p_doc))
$$;
-- Both versions of a plan as stateVersion|lastClearedVersion, or the refusal.
CREATE FUNCTION pg_temp.ver(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce((SELECT state_version || '|' || last_cleared_version
                                                           FROM collaboration.get_work_plan(%L)), '0|0') $q$, p_doc))
$$;
-- The conditional write at a version; answers question|purposes|terms|stateVersion|lastClearedVersion.
CREATE FUNCTION pg_temp.putv(p_actor text, p_doc text, p_args text, p_expected text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(question, '-') || '|' || jsonb_array_length(purposes) || '|'
                                          || jsonb_array_length(terms) || '|' || state_version || '|' || last_cleared_version
                                          FROM collaboration.put_work_plan_v(%L, %s, %s) $q$, p_doc, p_args, p_expected))
$$;
-- 2. Nothing is kept until Ana writes a plan.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.get_work_plan('doc-a') $$), '0', 'no plan is kept until Ana writes one');
SELECT is(pg_temp.ver('ana', 'doc-a'), '0|0', 'a work never written reads as version 0, nothing cleared');

-- 3. The owner writes the whole plan and reads it back.
SELECT is(pg_temp.ask('ana', $$ SELECT question || '|' || jsonb_array_length(purposes) || '|' || jsonb_array_length(terms)
    FROM collaboration.put_work_plan_v('doc-a', 'Kako se izmišljeni primjer mijenja?',
      '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "purpose": "Uvesti pitanje."}, {"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111", "purpose": "Opisati metodu."}]',
      '[{"term": "Primjer", "definition": "Izmišljeni pojam.", "kind": "term"}, {"term": "IP", "definition": "Izmišljena kratica.", "kind": "abbreviation"}]', 0) $$),
  'Kako se izmišljeni primjer mijenja?|2|2', 'Ana writes the question, two purposes and two terms');
SELECT is(pg_temp.get('ana', 'doc-a'), 'Kako se izmišljeni primjer mijenja?|2|2', 'and reads them back');
SELECT is(pg_temp.ask('ana', $$ SELECT purposes->0->>'purpose' FROM collaboration.get_work_plan('doc-a') $$), 'Uvesti pitanje.', 'in the order she wrote them');
SELECT is(pg_temp.put('ana', 'doc-a', $$NULL, '[]', '[{"term": "Novi", "definition": "Izmišljeni novi pojam.", "kind": "term"}]'$$), '1',
  'a second write replaces the whole plan');
SELECT is(pg_temp.get('ana', 'doc-a'), '-|0|1', 'with no question, no purpose and one term left');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 1::bigint, 'still one row per work');
SELECT is(pg_temp.ver('ana', 'doc-a'), '2|0', 'each write raised the version once');

-- 4. Nobody else reads or writes it: another student of the course, the teacher, a stranger,
-- another institution and a missing work are the same refusal.
SELECT is(pg_temp.get(a, 'doc-a'), 'ZD403: forbidden', a || ' reads nothing of Ana''s plan')
  FROM (VALUES ('vesna'), ('dora'), ('petra'), ('tomo'), ('boris')) AS t (a);
SELECT is(pg_temp.put(a, 'doc-a', $$'Tuđe pitanje', '[]', '[]'$$), 'ZD403: forbidden', a || ' cannot write on Ana''s plan')
  FROM (VALUES ('vesna'), ('dora'), ('petra'), ('tomo'), ('boris')) AS t (a);
SELECT is(pg_temp.get('ana', 'doc-b'), 'ZD403: forbidden', 'Ana cannot read the plan of another institution''s work');
SELECT is(pg_temp.get('ana', 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as another''s');
SELECT is(pg_temp.put('ana', 'doc-nema', $$'Pitanje', '[]', '[]'$$), 'ZD403: forbidden', 'and cannot be written');
SELECT matches(pg_temp.get('anon', 'doc-a'), '^ZD401', 'reading a plan needs a session');
SELECT matches(pg_temp.put('anon', 'doc-a', $$'Pitanje', '[]', '[]'$$), '^ZD401', 'and so does writing one');
SELECT is(pg_temp.get('ana', 'doc-a'), '-|0|1', 'the refused writes changed nothing');
SELECT is(pg_temp.ver('ana', 'doc-a'), '2|0', 'not even the version');

-- 5. A plan that is not allowed is refused whole and writes nothing.
SELECT is(pg_temp.put('ana', 'doc-a', b.args), 'ZD422: invalid input', 'a plan ' || b.why || ' is refused')
  FROM (VALUES
    ($$'  Pitanje s razmakom', '[]', '[]'$$, 'with a question that has a space at its end'),
    ($$'', '[]', '[]'$$, 'with an empty question'),
    ($$repeat('a', 301), '[]', '[]'$$, 'with a question over 300 characters'),
    ($$E'Dva\nretka', '[]', '[]'$$, 'with a question of two lines'),
    ($$NULL, '{}', '[]'$$, 'whose purposes are not an array'),
    ($$NULL, NULL, '[]'$$, 'with no purposes at all'),
    ($$NULL, '[]', NULL$$, 'with no terms at all'),
    ($$NULL, '[{"nodeId": "nije-uuid", "purpose": "Svrha."}]', '[]'$$, 'with a purpose at a malformed block'),
    ($$NULL, '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "purpose": ""}]', '[]'$$, 'with an empty purpose'),
    ($$NULL, '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "purpose": "Svrha.", "quote": "x"}]', '[]'$$, 'with a purpose that quotes the text'),
    ($$NULL, '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}]', '[]'$$, 'with a purpose missing its text'),
    ($$NULL, '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "purpose": "Jedna."}, {"nodeId": "1F0E2D3C-4B5A-4968-8776-655443322110", "purpose": "Druga."}]', '[]'$$, 'with two purposes of one block'),
    ($$NULL, '[]', '[{"term": "A", "definition": "B", "kind": "other"}]'$$, 'with a term of an unknown kind'),
    ($$NULL, '[]', '[{"term": "A", "definition": "B"}]'$$, 'with a term missing its kind'),
    ($$NULL, '[]', '[{"term": "Pojam", "definition": "Prva.", "kind": "term"}, {"term": "pojam", "definition": "Druga.", "kind": "term"}]'$$, 'with a term twice, case aside'),
    ($$NULL, '[]', '[{"term": "", "definition": "Prva.", "kind": "term"}]'$$, 'with an empty term'),
    ($$NULL, '[]', jsonb_build_array(jsonb_build_object('term', repeat('t', 81), 'definition', 'D.', 'kind', 'term'))$$, 'with a term over 80 characters'),
    ($$NULL, '[]', jsonb_build_array(jsonb_build_object('term', 'T', 'definition', repeat('d', 501), 'kind', 'term'))$$, 'with a definition over 500 characters'),
    ($$NULL, (SELECT jsonb_agg(jsonb_build_object('nodeId', gen_random_uuid(), 'purpose', 'S.')) FROM generate_series(1, 201)), '[]'$$, 'with 201 purposes'),
    ($$NULL, '[]', (SELECT jsonb_agg(jsonb_build_object('term', 't' || g, 'definition', 'D.', 'kind', 'term')) FROM generate_series(1, 201) g)$$, 'with 201 terms')
  ) AS b (args, why);
SELECT is(pg_temp.get('ana', 'doc-a'), '-|0|1', 'none of them changed the plan');
SELECT is(pg_temp.ver('ana', 'doc-a'), '2|0', 'nor its version');
SELECT is(pg_temp.put('ana', 'doc-a', $$NULL, '[]', (SELECT jsonb_agg(jsonb_build_object('term', 't' || g, 'definition', 'D.', 'kind', 'term')) FROM generate_series(1, 200) g)$$), '1',
  'exactly 200 terms are allowed');

-- 6. A plan with nothing in it is deleted, never kept; deleting what is not there changes nothing.
SELECT is(pg_temp.put('ana', 'doc-a', $$NULL, '[]', '[]'$$), '1', 'an empty plan answers the cleared state (the conditional write always answers its versions)');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 0::bigint, 'and no row is kept');
SELECT is(pg_temp.ver('ana', 'doc-a'), '4|4', 'the emptying is a write: the version moved and the plan was cleared at it');
SELECT is(pg_temp.put('ana', 'doc-a', $$NULL, '[]', '[]'$$), '1', 'writing an empty plan again answers the cleared state, keeping nothing');
SELECT is(pg_temp.ver('ana', 'doc-a'), '5|5', 'but is a write too, clearing again');
SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(question, '-') || '|' || purposes || '|' || terms || '|' || coalesce(updated_at::text, '-')
    FROM collaboration.get_work_plan('doc-a') $$), '-|[]|[]|-', 'and Ana reads an empty plan with no time');

-- 7. The plan is not the document: no document, revision, segment, receipt or hash moves.
CREATE FUNCTION pg_temp.evidence_of(p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT md5(concat_ws('#',
    (SELECT string_agg(to_jsonb(d)::text, ',') FROM evidence.document d WHERE d.id = p_doc),
    (SELECT string_agg(to_jsonb(r)::text, ',' ORDER BY r.revision) FROM evidence.document_revision r WHERE r.document_id = p_doc),
    (SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY s.id) FROM evidence.segment s WHERE s.document_id = p_doc),
    (SELECT string_agg(to_jsonb(c)::text, ',' ORDER BY c.id) FROM evidence.receipt c
      WHERE c.segment_id IN (SELECT s.id FROM evidence.segment s WHERE s.document_id = p_doc))))
$$;
CREATE TEMP TABLE evidence_before AS SELECT pg_temp.evidence_of('doc-a') AS digest,
  (SELECT count(*) FROM evidence.document_revision WHERE document_id = 'doc-a') AS revisions;
SELECT is(pg_temp.put('ana', 'doc-a', $$'Pitanje rada?', '[]', '[]'$$), '1', 'Ana writes a question again');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Drugo pitanje rada?', '[]', '[]'$$, '6'), 'Drugo pitanje rada?|0|0|7|5',
  'and once more at the version she read');
SELECT is((SELECT count(*) FROM evidence.document_revision WHERE document_id = 'doc-a'), (SELECT revisions FROM evidence_before),
  'the revisions of the document are untouched');
SELECT is(pg_temp.evidence_of('doc-a'), (SELECT digest FROM evidence_before),
  'the document, its revisions, segments, receipts and hashes are the same before and after');

-- 7a. The conditional write (put_work_plan_v): accepted only at the version the device read.
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Zakašnjelo pitanje?', '[]', '[]'$$, '6'), 'ZD409: conflict',
  'a write at a version already passed is refused');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Prerano pitanje?', '[]', '[]'$$, '8'), 'ZD409: conflict',
  'and so is one at a version not reached yet');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Novo pitanje?', '[]', '[]'$$, '0'), 'ZD409: conflict',
  'and a first write on a plan that exists');
SELECT is(pg_temp.ask('ana', $$ SELECT question || '|' || state_version FROM collaboration.get_work_plan('doc-a') $$),
  'Drugo pitanje rada?|7', 'the refused writes left the plan and its version as they were');
SELECT is(pg_temp.putv('ana', 'doc-a', $$NULL, '[]', '[]'$$, '7'), '-|0|0|8|8', 'an emptying at the right version clears');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Iza pražnjenja?', '[]', '[]'$$, '7'), 'ZD409: conflict',
  'a late write from before the emptying is refused');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 0::bigint, 'and keeps nothing');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Ponovno stvoren?', '[]', '[]'$$, '8'), 'Ponovno stvoren?|0|0|9|8',
  'a new plan after the emptying');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Iza ponovnog stvaranja?', '[]', '[]'$$, '7'), 'ZD409: conflict',
  'the late write from before the emptying is still refused behind the new plan');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Iza ponovnog stvaranja?', '[]', '[]'$$, '0'), 'ZD409: conflict',
  'and so is a first write behind it');
SELECT is(pg_temp.putv('ana', 'doc-a', b.args, b.expected), b.want, 'the conditional write ' || b.why)
  FROM (VALUES
    ($$'Pitanje', '[]', '[]'$$, 'NULL', 'ZD422: invalid input', 'needs a version'),
    ($$'Pitanje', '[]', '[]'$$, '-1', 'ZD422: invalid input', 'refuses a negative version'),
    ($$'  Pitanje', '[]', '[]'$$, '9', 'ZD422: invalid input', 'refuses an invalid plan at the right version'),
    ($$'  Pitanje', '[]', '[]'$$, '3', 'ZD422: invalid input', 'checks the plan before the version')
  ) AS b (args, expected, want, why);
SELECT is(pg_temp.putv(a, 'doc-a', $$'Tuđe pitanje', '[]', '[]'$$, '9'), 'ZD403: forbidden', a || ' cannot write on Ana''s plan at its version')
  FROM (VALUES ('vesna'), ('dora'), ('petra'), ('tomo'), ('boris'), ('marko')) AS t (a);
SELECT is(pg_temp.putv(a, 'doc-a', $$'Tuđe pitanje', '[]', '[]'$$, '1'), 'ZD403: forbidden', a || ' is refused before the version is looked at')
  FROM (VALUES ('vesna'), ('tomo')) AS t (a);
SELECT matches(pg_temp.putv('anon', 'doc-a', $$'Pitanje', '[]', '[]'$$, '9'), '^ZD401', 'the conditional write needs a session');
SELECT is(pg_temp.putv('ana', 'doc-nema', $$'Pitanje', '[]', '[]'$$, '0'), 'ZD403: forbidden', 'a missing work is another''s');
SELECT is(pg_temp.putv('ana', 'doc-b', $$'Pitanje', '[]', '[]'$$, '0'), 'ZD403: forbidden', 'and so is a work of another institution');
SELECT is(pg_temp.ask('ana', $$ SELECT question || '|' || state_version || '|' || last_cleared_version FROM collaboration.get_work_plan('doc-a') $$),
  'Ponovno stvoren?|9|8', 'none of the refusals changed the plan or its versions');
SELECT is(pg_temp.ver('tomo', 'doc-b'), '0|0', 'and none made a version for another work');

-- 7b. The mentor of a work reads and writes none of its plan (D-234 point 2).
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 6),
  'opened', 'Ana opens her mentored work');
CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(pg_temp.putv('ana', pg_temp.mdoc(), $$'Pitanje diplomskog?', '[]', '[]'$$, '0'), 'Pitanje diplomskog?|0|0|1|0',
  'Ana writes the plan of her mentored work from version 0');
SELECT is(pg_temp.ver('marko', pg_temp.mdoc()), 'ZD403: forbidden', 'her mentor reads nothing of it');
SELECT is(pg_temp.putv('marko', pg_temp.mdoc(), $$'Mentorovo pitanje?', '[]', '[]'$$, '1'), 'ZD403: forbidden', 'nor writes on it');
SELECT is(pg_temp.put('marko', pg_temp.mdoc(), $$'Mentorovo pitanje?', '[]', '[]'$$), 'ZD403: forbidden', 'not even through the helper that writes at the current version');
SELECT is(pg_temp.ver('ana', pg_temp.mdoc()), '1|0', 'and the plan stays at Ana''s version');

-- 7c. A version past 2^53 is kept and compared exactly; every write raises it.
SET LOCAL ROLE ductus_identity;
UPDATE collaboration.work_plan_version SET state_version = 9007199254740993, last_cleared_version = 9007199254740992
 WHERE document_id = 'doc-a';
RESET ROLE;
SELECT is(pg_temp.ver('ana', 'doc-a'), '9007199254740993|9007199254740992', 'a version past 2^53 reads exactly');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Veliko pitanje?', '[]', '[]'$$, '9007199254740992'), 'ZD409: conflict',
  'a version one below it is refused');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Veliko pitanje?', '[]', '[]'$$, '9007199254740993'), 'Veliko pitanje?|0|0|9007199254740994|9007199254740992',
  'the exact version is accepted and raised by one');
SELECT is(pg_temp.put('ana', 'doc-a', $$'Pitanje rada?', '[]', '[]'$$), '1', 'a write at the exact current version is accepted');
SELECT is(pg_temp.ver('ana', 'doc-a'), '9007199254740995|9007199254740992', 'and raises the version as well');
SELECT is(pg_temp.evidence_of('doc-a'), (SELECT digest FROM evidence_before), 'the evidence of the work is still the same');
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana', $$ UPDATE collaboration.work_plan_version SET last_cleared_version = state_version + 1
    WHERE document_id = 'doc-a' RETURNING 'changed' $$), '^23514', 'a work cannot be cleared past its version');
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana', $$ UPDATE collaboration.work_plan_version SET state_version = -1, last_cleared_version = -1
    WHERE document_id = 'doc-a' RETURNING 'changed' $$), '^23514', 'nor be at a negative version');
SELECT matches(pg_temp.ask_as('ductus_identity', 'ana', $$ DELETE FROM collaboration.work_plan_version WHERE document_id = 'doc-a' RETURNING 'gone' $$),
  '^23503', 'and the version of a kept plan cannot go before the plan');

-- 8. Retention: the plan goes with the work, and only the retention role deletes it.
SELECT is(pg_temp.ask('ana', format($$ SELECT collaboration.delete_work_plans('doc-a', %L::uuid) $$, pg_temp.id('fak_a'))), '42501: permission denied for function delete_work_plans',
  'the web role cannot delete a plan');
SELECT is(pg_temp.ask_as('ductus_retention', 'ana', format('SELECT ''done'' FROM (SELECT collaboration.delete_work_plans(%L, %L::uuid)) x', 'doc-b', pg_temp.id('fak_a'))), 'done',
  'the retention role deletes the plan of a work in another institution without effect');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 1::bigint, 'and the plan of Ana''s work stays');
SELECT is(pg_temp.ask_as('ductus_retention', 'ana', format('SELECT ''done'' FROM (SELECT collaboration.delete_work_plans(%L, %L::uuid)) x', 'doc-a', pg_temp.id('fak_a'))), 'done',
  'the retention role deletes the plan of the work');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 0::bigint, 'no plan of the work is left');
SELECT is((SELECT count(*) FROM collaboration.work_plan_version WHERE document_id = 'doc-a'), 0::bigint, 'and no version of it');
SELECT is(pg_temp.putv('ana', pg_temp.mdoc(), $$NULL, '[]', '[]'$$, '1'), '-|0|0|2|2', 'Ana empties the plan of her mentored work');
SELECT is(pg_temp.ask_as('ductus_retention', 'ana', format('SELECT ''done'' FROM (SELECT collaboration.delete_work_plans(%L, %L::uuid)) x', pg_temp.mdoc(), pg_temp.id('fak_a'))), 'done',
  'the retention role deletes a work whose plan was emptied');
SELECT is((SELECT count(*) FROM collaboration.work_plan_version WHERE document_id = pg_temp.mdoc()), 0::bigint, 'and its version row goes too');

-- 9. The orphan sweep removes the plan of a work that no longer exists, and only that one.
-- A work that is gone with a plan, one with only the version of an emptied plan, and one of
-- each under a legal hold of the work and of its student.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_plan_version (institution_id, document_id, owner_id, state_version, last_cleared_version)
VALUES (pg_temp.id('fak_a'), 'doc-gone', pg_temp.id('ana'), 3, 1),
       (pg_temp.id('fak_a'), 'doc-gone-empty', pg_temp.id('ana'), 2, 2),
       (pg_temp.id('fak_a'), 'doc-gone-held', pg_temp.id('ana'), 1, 0),
       (pg_temp.id('fak_a'), 'doc-gone-dora', pg_temp.id('dora'), 2, 2);
INSERT INTO collaboration.work_plan (institution_id, document_id, owner_id, question)
VALUES (pg_temp.id('fak_a'), 'doc-gone', pg_temp.id('ana'), 'Pitanje izbrisanog rada?'),
       (pg_temp.id('fak_a'), 'doc-gone-held', pg_temp.id('ana'), 'Pitanje zadržanog rada?');
RESET ROLE;
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'work', 'doc-gone-held', 'Predmet 1/2026', pg_temp.id('vesna')),
       (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 2/2026', pg_temp.id('vesna'));
SELECT is(pg_temp.put('ana', 'doc-a', $$'Pitanje rada?', '[]', '[]'$$), '1', 'Ana''s plan exists again');
SELECT is(pg_temp.ask_as('ductus_retention', 'ana', 'SELECT collaboration.purge_orphan_work_data()::text'), '3',
  'the sweep counts the plan and the version of a work that is gone and the version of an emptied plan');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id IN ('doc-gone', 'doc-gone-empty')), 0::bigint, 'and removes the plan');
SELECT is((SELECT count(*) FROM collaboration.work_plan_version WHERE document_id IN ('doc-gone', 'doc-gone-empty')), 0::bigint, 'and both versions');
SELECT is((SELECT count(*) FROM collaboration.work_plan_version WHERE document_id IN ('doc-gone-held', 'doc-gone-dora')), 2::bigint,
  'a version under a legal hold of the work or of its student stays');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-gone-held'), 1::bigint, 'and so does the plan under it');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 1::bigint, 'the plan of a work that exists stays');
SELECT is(pg_temp.ver('ana', 'doc-a'), '1|0', 'with its version');

-- 10. The old unconditional write is closed (20261223260000): nobody can execute it, and the
-- conditional write and the read are what is left.
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, 'collaboration.put_work_plan(text,text,jsonb,jsonb)'::regprocedure, 'EXECUTE') $$,
  'neither ductus_app, the other runtime roles nor PUBLIC can execute put_work_plan(text,text,jsonb,jsonb)');
SELECT ok(NOT has_function_privilege('ductus_app', 'collaboration.put_work_plan(text,text,jsonb,jsonb)', 'EXECUTE'),
  'ductus_app has no EXECUTE on the old write');
CREATE TEMP TABLE closed_before AS SELECT pg_temp.ver('ana', 'doc-a') AS ver,
  (SELECT string_agg(to_jsonb(p)::text, ',' ORDER BY p.document_id) FROM collaboration.work_plan p WHERE p.document_id = 'doc-a') AS plan,
  (SELECT string_agg(to_jsonb(v)::text, ',' ORDER BY v.document_id) FROM collaboration.work_plan_version v WHERE v.document_id = 'doc-a') AS version_row;
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.put_work_plan('doc-a', 'Zatvoreno pitanje?', '[]', '[]') $$),
  '^42501', 'the owner calling the old write is refused with permission denied');
SELECT is((SELECT string_agg(to_jsonb(p)::text, ',' ORDER BY p.document_id) FROM collaboration.work_plan p WHERE p.document_id = 'doc-a'),
  (SELECT plan FROM closed_before), 'and the plan is as it was');
SELECT is((SELECT string_agg(to_jsonb(v)::text, ',' ORDER BY v.document_id) FROM collaboration.work_plan_version v WHERE v.document_id = 'doc-a'),
  (SELECT version_row FROM closed_before), 'and so is its version row');
SELECT is(pg_temp.ver('ana', 'doc-a'), (SELECT ver FROM closed_before), 'and its version as Ana reads it');
SELECT is(pg_temp.get('ana', 'doc-a'), 'Pitanje rada?|0|0', 'the plan is still read through get_work_plan');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Nakon zatvaranja?', '[]', '[]'$$, split_part((SELECT ver FROM closed_before), '|', 1)),
  'Nakon zatvaranja?|0|0|' || (split_part((SELECT ver FROM closed_before), '|', 1)::bigint + 1) || '|' || split_part((SELECT ver FROM closed_before), '|', 2),
  'and put_work_plan_v writes at the expected version, raising it by one');
SELECT is(pg_temp.putv('ana', 'doc-a', $$'Zastarjelo?', '[]', '[]'$$, split_part((SELECT ver FROM closed_before), '|', 1)), 'ZD409: conflict',
  'and refuses the same version once it is stale');

SELECT * FROM finish();
ROLLBACK;
