-- SRV-ED-ROKOVI (ED-CIJELI B103; Ductus#2063; 20261221550000): the student's own deadline of a
-- chapter, kept with the plan of the work (261-work-plan.sql). Personas of institution.inc and
-- evidence-acceptance.inc, all invented: Ana writes doc-a in Vesna's course K1, Tomo writes doc-b
-- in another institution; Dora, Petra and Boris have no part in Ana's work.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

-- 1. Catalogue: who calls what.
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.get_work_plan_state(text)',
        'collaboration.put_work_plan_dues_v(text,text,jsonb,jsonb,jsonb,bigint)',
        'collaboration.write_work_plan_dues(text,text,jsonb,jsonb,jsonb,bigint)',
        'collaboration.is_plan_dues(jsonb)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.get_work_plan_state(text)'),
            ('ductus_app collaboration.put_work_plan_dues_v(text,text,jsonb,jsonb,jsonb,bigint)') $$,
  'the web role calls the two new RPCs, nobody calls the one write or the check');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.get_work_plan_state(text)'::regprocedure,
                      'collaboration.put_work_plan_dues_v(text,text,jsonb,jsonb,jsonb,bigint)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the new RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT ok((SELECT NOT p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (p.proconfig)
             FROM pg_proc p WHERE p.oid = 'collaboration.write_work_plan_dues(text,text,jsonb,jsonb,jsonb,bigint)'::regprocedure),
  'the one write is a plain function of the identity role');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- The conditional write with deadlines; answers question|purposes|terms|dues|stateVersion|lastClearedVersion.
CREATE FUNCTION pg_temp.putd(p_actor text, p_doc text, p_args text, p_expected text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(question, '-') || '|' || jsonb_array_length(purposes) || '|'
                                          || jsonb_array_length(terms) || '|' || dues::text || '|' || state_version || '|' || last_cleared_version
                                          FROM collaboration.put_work_plan_dues_v(%L, %s, %s) $q$, p_doc, p_args, p_expected))
$$;
-- The plan with its deadlines as question|dues|stateVersion|lastClearedVersion, or the refusal.
CREATE FUNCTION pg_temp.getd(p_actor text, p_doc text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce((SELECT coalesce(question, '-') || '|' || dues::text || '|' || state_version || '|' || last_cleared_version
                                                           FROM collaboration.get_work_plan_state(%L)), 'none') $q$, p_doc))
$$;

-- 2. A deadline alone is a plan; read back in order.
SELECT is(pg_temp.getd('ana', 'doc-a'), 'none', 'a work never written has no row');
SELECT is(pg_temp.putd('ana', 'doc-a',
    $$NULL, '[]', '[]', '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-01-15"}, {"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111", "dueOn": "2028-02-29"}]'$$, '0'),
  '-|0|0|[{"dueOn": "2027-01-15", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}, {"dueOn": "2028-02-29", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111"}]|1|0',
  'Ana keeps two deadlines and nothing else, a leap day included');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 1::bigint, 'the deadlines alone keep the row');

-- 3. A write without dues keeps them: the new RPC with NULL and the conditional write (the old whole write is closed, 20261223200000).
SELECT is(pg_temp.putd('ana', 'doc-a', $$'Pitanje?', '[]', '[]', NULL$$, '1'),
  'Pitanje?|0|0|[{"dueOn": "2027-01-15", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}, {"dueOn": "2028-02-29", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111"}]|2|0',
  'a write without dues keeps the deadlines');
SELECT is(pg_temp.ask('ana', $$ SELECT question FROM collaboration.put_work_plan_v('doc-a', 'Drugo pitanje?', '[]', '[]', 2) $$),
  'Drugo pitanje?', 'the old conditional write goes through');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*) FROM collaboration.put_work_plan_v('doc-a', NULL, '[]', '[]', 3) $$), '1',
  'a conditional write of an empty plan still answers the plan kept: its deadlines keep it');
SELECT is(pg_temp.getd('ana', 'doc-a'),
  '-|[{"dueOn": "2027-01-15", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}, {"dueOn": "2028-02-29", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111"}]|4|0',
  'neither conditional write erased the deadlines, and neither cleared the plan');
SELECT is(pg_temp.ask('ana', $$ SELECT coalesce(question, '-') || '|' || jsonb_array_length(purposes) FROM collaboration.get_work_plan('doc-a') $$),
  '-|0', 'the old read answers as before');

-- 4. Nobody else reads or writes them: the teacher, other students, another institution, a missing work.
SELECT is(pg_temp.getd(a, 'doc-a'), 'ZD403: forbidden', a || ' reads nothing of Ana''s deadlines')
  FROM (VALUES ('vesna'), ('dora'), ('petra'), ('tomo'), ('boris')) AS t (a);
SELECT is(pg_temp.putd(a, 'doc-a', $$NULL, '[]', '[]', '[]'$$, '4'), 'ZD403: forbidden', a || ' cannot remove Ana''s deadlines')
  FROM (VALUES ('vesna'), ('dora'), ('petra'), ('tomo'), ('boris')) AS t (a);
SELECT is(pg_temp.getd('ana', 'doc-b'), 'ZD403: forbidden', 'Ana cannot read another institution''s work');
SELECT is(pg_temp.getd('ana', 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as another''s');
SELECT matches(pg_temp.getd('anon', 'doc-a'), '^ZD401', 'reading needs a session');
SELECT matches(pg_temp.putd('anon', 'doc-a', $$NULL, '[]', '[]', '[]'$$, '4'), '^ZD401', 'and so does writing');

-- 5. Deadlines that are not allowed are refused whole and write nothing.
SELECT is(pg_temp.putd('ana', 'doc-a', format($$NULL, '[]', '[]', %L$$, b.dues), '4'), 'ZD422: invalid input', 'deadlines ' || b.why || ' are refused')
  FROM (VALUES
    ('{}', 'that are not an array'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-02-30"}]', 'on a day that does not exist'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-02-29"}]', 'on a leap day of a common year'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-04-31"}]', 'on the 31st of a short month'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-13-01"}]', 'in a 13th month'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "1999-12-31"}]', 'before 2000'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2100-01-01"}]', 'after 2099'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-1-5"}]', 'in a short form'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-01-15T00:00:00.000Z"}]', 'with a time'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": 20270115}]', 'as a number'),
    ('[{"nodeId": "nije-uuid", "dueOn": "2027-01-15"}]', 'at a malformed block'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}]', 'missing the day'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-01-15", "note": "x"}]', 'with another key'),
    ('[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "dueOn": "2027-01-15"}, {"nodeId": "1F0E2D3C-4B5A-4968-8776-655443322110", "dueOn": "2027-01-16"}]', 'with one chapter twice, case aside'),
    ((SELECT jsonb_agg(jsonb_build_object('nodeId', gen_random_uuid(), 'dueOn', '2027-01-15'))::text FROM generate_series(1, 201)), 'with 201 chapters')
  ) AS b (dues, why);
SELECT is(pg_temp.getd('ana', 'doc-a'),
  '-|[{"dueOn": "2027-01-15", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110"}, {"dueOn": "2028-02-29", "nodeId": "1f0e2d3c-4b5a-4968-8776-655443322111"}]|4|0',
  'none of them changed the deadlines or the version');
SELECT is(pg_temp.putd('ana', 'doc-a', $$NULL, '[]', '[]', '[]'$$, '3'), 'ZD409: conflict', 'a stale version is refused');

-- 6. An empty list removes them; with nothing else the plan is emptied.
SELECT is(pg_temp.putd('ana', 'doc-a', $$NULL, '[]', '[]', '[]'$$, '4'), '-|0|0|[]|5|5', 'removing the last deadline empties the plan');
SELECT is((SELECT count(*) FROM collaboration.work_plan WHERE document_id = 'doc-a'), 0::bigint, 'and no row is kept');
SELECT is(pg_temp.getd('ana', 'doc-a'), '-|[]|5|5', 'an emptied plan reads with no deadline');
SELECT throws_ok($$ INSERT INTO collaboration.work_plan (institution_id, document_id, owner_id, dues)
                    SELECT institution_id, 'doc-a', owner_id, '[]' FROM collaboration.work_plan_version WHERE document_id = 'doc-a' $$,
  '23514', NULL, 'the table refuses a plan with nothing in it, deadlines included');

SELECT * FROM finish();
ROLLBACK;
