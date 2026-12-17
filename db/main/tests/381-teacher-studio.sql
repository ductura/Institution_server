-- Private teacher Studio. All people, documents and data are fictitious.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok((SELECT relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole
             FROM pg_class WHERE oid = 'collaboration.teacher_studio'::regclass),
  'the identity role owns the table and RLS is forced');
SELECT ok((SELECT count(*) = 1 AND bool_and(roles = '{ductus_identity}' AND cmd = 'ALL')
             FROM pg_policies WHERE schemaname = 'collaboration' AND tablename = 'teacher_studio'),
  'the only policy is for the owner');
SELECT ok(NOT has_table_privilege(r, 'collaboration.teacher_studio',
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND has_function_privilege(r, 'collaboration.get_teacher_studio(text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.save_teacher_studio(text,bigint,text)', 'EXECUTE') = (r = 'ductus_app')
      AND has_function_privilege(r, 'collaboration.delete_teacher_studio(text,uuid)', 'EXECUTE') = (r = 'ductus_retention'),
  r || ' has only the required RPCs and no direct table access')
FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger']) r;
SELECT ok((SELECT prosecdef AND proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (proconfig)
             FROM pg_proc WHERE oid = f::regprocedure), 'protected function ' || f)
FROM unnest(ARRAY['collaboration.get_teacher_studio(text)','collaboration.save_teacher_studio(text,bigint,text)',
                  'collaboration.delete_teacher_studio(text,uuid)']) f;
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'), 'temporary privilege revoked');

INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');
CREATE FUNCTION pg_temp.studio(a text, d text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision || '':'' || state FROM collaboration.get_teacher_studio(%L)', d))
$$;
CREATE FUNCTION pg_temp.save_studio(a text, d text, v bigint, s text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(a, format('SELECT revision::text FROM collaboration.save_teacher_studio(%L,%L,%L)', d, v, s))
$$;

SELECT is(pg_temp.studio('vesna','doc-a'), '0:{}', 'reading the empty Studio starts at revision zero');
SELECT is(pg_temp.save_studio('vesna','doc-a',1,'{}'), 'ZD409: conflict', 'cannot update an absent row');
SELECT is(pg_temp.save_studio('vesna','doc-a',0,'{"note":"Čitati"}'), '1', 'first save');
SELECT is(pg_temp.save_studio('vesna','doc-a',0,'{}'), 'ZD409: conflict', 'a second create loses the race');
SELECT is(pg_temp.save_studio('vesna','doc-a',1,'{ "note": "Drugo" }'), '2', 'save at current revision');
SELECT is(pg_temp.save_studio('vesna','doc-a',1,'{}'), 'ZD409: conflict', 'stale edit refused');
SELECT is(pg_temp.studio('vesna','doc-a'), '2:{ "note": "Drugo" }', 'the original encoding survives unchanged');
SELECT is(pg_temp.studio('marko','doc-a'), '0:{}', 'a second teacher starts with a separate Studio');
SELECT is(pg_temp.save_studio('marko','doc-a',0,'{"notes":[]}'), '1', 'second teacher writes independently');
SELECT is(pg_temp.save_studio('petra','doc-b',0,'{}'), '1', 'a teacher of another institution can save on her own work');
SELECT is(pg_temp.studio('vesna','doc-a'), '2:{ "note": "Drugo" }', 'another teacher cannot overwrite this workspace');

SELECT is(pg_temp.studio(a,'doc-a'), 'ZD403: forbidden', a || ' cannot read the Studio')
FROM unnest(ARRAY['ana','dora','iva','boris','nina','petra','tomo','lea']) a;
SELECT is(pg_temp.save_studio(a,'doc-a',0,'{}'), 'ZD403: forbidden', a || ' cannot write the Studio')
FROM unnest(ARRAY['ana','dora','iva','boris','nina','petra','tomo','lea']) a;
SELECT is(pg_temp.studio('vesna','doc-missing'), 'ZD403: forbidden', 'unknown work has the same response');
SELECT is(pg_temp.save_studio('vesna','doc-missing',-1,'[]'), 'ZD403: forbidden', 'check the relation before the input');
SELECT ok(pg_temp.studio(a,'doc-a') LIKE 'ZD401:%' AND pg_temp.save_studio(a,'doc-a',0,'{}') LIKE 'ZD401:%',
          a || ' has no active session')
FROM unnest(ARRAY['anon','expired','closed','unknown']) a;

-- 8 bytes of JSON syntax and two bytes per letter.
SELECT is(pg_temp.save_studio('vesna','doc-a',2,'{"a":"' || repeat('č',131068) || '"}'), '3', 'exactly 256 KiB accepted');
SELECT is(pg_temp.save_studio('vesna','doc-a',3,'{"a":"' || repeat('č',131068) || 'x"}'), 'ZD422: invalid input',
          'one byte too many, even though the character count is smaller');
SELECT is(pg_temp.save_studio('vesna','doc-a',3,s), 'ZD422: invalid input', 'JSON object required')
FROM unnest(ARRAY['[]','null','"x"','3','{}{}','{','',NULL]) s;
SELECT is(pg_temp.save_studio('vesna','doc-a',v,'{}'), 'ZD422: invalid input', 'invalid expected revision')
FROM unnest(ARRAY[-1,9007199254740991,NULL]::bigint[]) v;
SELECT is(pg_temp.save_studio('vesna','doc-a',3,'{}'), '4', 'clearing preserves revision history');

UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND member_to IS NULL;
SELECT is(pg_temp.studio('vesna','doc-a'), 'ZD403: forbidden', 'losing the relation ends access');
SELECT is(pg_temp.save_studio('vesna','doc-a',4,'{}'), 'ZD403: forbidden', 'no writes after removal');
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_teacher_studio('doc-a', pg_temp.id('fak_b'));
SELECT collaboration.delete_teacher_studio('doc-b', pg_temp.id('fak_b'));
RESET ROLE;
SELECT is((SELECT count(*)::text FROM collaboration.teacher_studio WHERE document_id = 'doc-b'), '0',
  'retention deletes the specified work');
SELECT is((SELECT count(*)::text FROM collaboration.teacher_studio WHERE document_id = 'doc-a'), '2',
  'the wrong institution cannot delete the records');

INSERT INTO collaboration.teacher_studio (institution_id, document_id, assignment_id, owner_id, author_id, revision, state)
VALUES (pg_temp.id('fak_a'), 'gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 1, '{}'),
       (pg_temp.id('fak_a'), 'held', pg_temp.id('z1'), pg_temp.id('dora'), pg_temp.id('vesna'), 1, '{}');
INSERT INTO evidence.legal_hold (institution_id, subject_type, subject_id, case_reference, placed_by)
VALUES (pg_temp.id('fak_a'), 'student', pg_temp.id('dora')::text, 'Predmet 1/2026', pg_temp.id('iva'));
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'the retention sweep counts only the unheld orphan');
SELECT is((SELECT string_agg(document_id, ',' ORDER BY document_id) FROM collaboration.teacher_studio),
          'doc-a,doc-a,held', 'the current and held workspaces remain');
UPDATE evidence.legal_hold SET released_at = now(), release_request_ref = 'Zahtjev 9/2026', release_reason = 'Predmet zatvoren.'
 WHERE released_at IS NULL;
SELECT is(pg_temp.ask_as('ductus_retention','anon', $$ SELECT collaboration.purge_orphan_work_data()::text $$),
          '1', 'after release the held orphan is removed too');

SELECT * FROM finish();
ROLLBACK;
