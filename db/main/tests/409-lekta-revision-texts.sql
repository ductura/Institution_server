-- PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV (20261225290000): the saved text the
-- server checks the Lekta changes of a revision against. Only the student who
-- owns the work reads the checkpoint bodies of the revision and of the one
-- before it; a reader of the work (the teacher), another student, another
-- institution, an unknown document and no session get ZD403 or ZD401. All
-- people and texts are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Saved revisions 1 to 3 of Ana's work; revisions 1 and 2 have their text.
CREATE TEMP TABLE body (revision bigint, text text);
INSERT INTO body VALUES
  (1, '{"nodes":[{"children":[{"marks":[],"text":"Kuca je bijela.","type":"text"}],"id":"1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51","type":"paragraph"}],"schemaVersion":1}'),
  (2, '{"nodes":[{"children":[{"marks":[],"text":"Kuća je bijela.","type":"text"}],"id":"1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51","type":"paragraph"}],"schemaVersion":1}'),
  (3, 'tekst-bez-zapisa');
GRANT SELECT ON body TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), b.revision, b.revision - 1, pg_temp.id('ana'), pg_temp.sha(b.text) FROM body b;
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
SELECT 'doc-a', pg_temp.id('fak_a'), b.revision, b.text FROM body b WHERE b.revision IN (1, 2);
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION pg_temp.texts(p_actor text, p_revision text, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(t.revision || ':' || md5(t.body), ',' ORDER BY t.revision DESC), '-')
      FROM app.work_lekta_revision_texts(%L, %s) t $q$, p_doc, p_revision))
$$;
CREATE FUNCTION pg_temp.expect(VARIADIC p_revisions bigint[]) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(b.revision || ':' || md5(b.text), ',' ORDER BY b.revision DESC)
    FROM body b WHERE b.revision = ANY (p_revisions)
$$;

-- 1. Catalogue: only the web role calls the RPC; the worker belongs to the identity role.
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.work_lekta_revision_texts'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.work_lekta_revision_texts(text,bigint)', 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPC');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute app.lekta_revision_texts_of'
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'app.lekta_revision_texts_of(text,bigint)', 'EXECUTE') $$,
  'the worker belongs to the evidence and identity roles only');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration no role keeps CREATE on the schema');
SELECT ok(p.provolatile = 's' AND p.prosecdef, 'the RPC reads only, as its owner')
  FROM pg_proc p WHERE p.oid = 'app.work_lekta_revision_texts(text,bigint)'::regprocedure;

-- 2. The owner reads the text of the revision and of the one before it, exactly as saved.
SELECT is(pg_temp.texts('ana', '2'), pg_temp.expect(2, 1), 'Ana reads the text of revision 2 and of revision 1');
SELECT is(pg_temp.texts('ana', '1'), pg_temp.expect(1), 'revision 0 has no text here, so only revision 1');
SELECT is(pg_temp.texts('ana', '3'), pg_temp.expect(2), 'a revision without its text gives only the one before');
SELECT is(pg_temp.texts('ana', '9'), '-', 'a revision that is not saved gives nothing');
SELECT matches(pg_temp.texts('ana', '-1'), '^ZD422', 'a negative revision is refused');
SELECT matches(pg_temp.texts('ana', 'NULL'), '^ZD422', 'no revision is refused');

-- 3. Who else: nothing but ZD403 (ZD401 without a session); the teacher reads the
-- work elsewhere, but not through the writer's check.
SELECT matches(pg_temp.texts(a.name, '2'), '^ZD403', a.name || ' does not read Ana''s text here')
FROM (VALUES ('vesna'), ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.texts('ana', '2', 'doc-nema'), '^ZD403', 'an unknown document: ZD403');
SELECT matches(pg_temp.texts('ana', '2', 'doc-b'), '^ZD403', 'another institution''s document: ZD403');
SELECT matches(pg_temp.texts(t.name, '2'), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

SELECT * FROM finish();
ROLLBACK;
