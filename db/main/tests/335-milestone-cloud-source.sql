-- PROC-DRIVE-SRV (20261221950000; contract docs/contracts/milestone-cloud-import-v1.md): a
-- version of a work imported from Google Drive, with the provider and the provider's time
-- beside it. Acceptance: only the student owner prepares it, against a milestone of the
-- assignment; the version and its source are written together or not at all; the provider
-- and the time are checked before the table; the owner reads the source before confirming,
-- a teacher of the assignment only for a version sent for review, with the same fields (C-4);
-- everybody else and a missing work get one answer; the table keeps no file id, file name,
-- account or token; nothing is ever rewritten or removed; no runtime role touches the table
-- directly. Every person, work and text below is invented; the documents are those of the
-- shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000f1', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Izmišljena etapa');
RESET ROLE;

CREATE TEMP TABLE ver (name text PRIMARY KEY, id text NOT NULL);
INSERT INTO ver VALUES
  ('m1', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000f1'),
  ('v1', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000b1'), ('v2', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000b2'),
  ('v3', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000b3'), ('v4', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000b4');
GRANT SELECT ON ver TO PUBLIC;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT id FROM ver WHERE name = p_name $$;
CREATE FUNCTION pg_temp.doc(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text
      || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.cloud(p_actor text, p_version text, p_document text DEFAULT 'doc-a',
  p_provider text DEFAULT 'google', p_saved text DEFAULT '2026-11-20T21:03:00Z',
  p_content text DEFAULT pg_temp.doc('Verzija iz oblaka')) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM collaboration.prepare_cloud_milestone_version(%L, %L, %L, %L, 4821, %L, %L, %L, %L)',
    p_document, pg_temp.v('m1'), pg_temp.v(p_version), 'docx', p_content, pg_temp.sha(p_content),
    p_provider, p_saved))
$$;
CREATE FUNCTION pg_temp.source(p_actor text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT coalesce(string_agg(provider || '|' || to_char(provider_saved_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI'), ','), '')
       FROM collaboration.read_milestone_version_cloud_source(%L, %L)$q$,
    p_document, pg_temp.v(p_version)))
$$;
CREATE FUNCTION pg_temp.versions() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM collaboration.milestone_version WHERE version_id::text IN (SELECT id FROM ver)
$$;
CREATE FUNCTION pg_temp.sources() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM collaboration.milestone_version_cloud_source
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy, no direct privilege, only the fields.
SELECT ok((SELECT relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity
             FROM pg_class WHERE oid = 'collaboration.milestone_version_cloud_source'::regclass),
  'the identity role owns the table and RLS is forced on it');
SELECT bag_eq(
  $$ SELECT policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename = 'milestone_version_cloud_source' $$,
  $$ VALUES ('milestone_version_cloud_source_owner', '{ductus_identity}', 'ALL') $$,
  'the table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_table_privilege(r, 'collaboration.milestone_version_cloud_source', p) $$,
  'no runtime role reads or writes a source directly');
SELECT bag_eq(
  $$ SELECT attname::text FROM pg_attribute
      WHERE attrelid = 'collaboration.milestone_version_cloud_source'::regclass AND attnum > 0 AND NOT attisdropped $$,
  $$ VALUES ('version_id'), ('institution_id'), ('document_id'), ('owner_id'), ('provider'),
            ('provider_saved_at'), ('recorded_at') $$,
  'the table keeps only the provider and its time (C-14 t. 5): no file id, file name, account or token');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.prepare_cloud_milestone_version(text,uuid,uuid,text,integer,text,text,text,timestamptz)'::regprocedure,
        'collaboration.read_milestone_version_cloud_source(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the two RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.prepare_cloud_milestone_version(text,uuid,uuid,text,integer,text,text,text,timestamptz)',
        'collaboration.read_milestone_version_cloud_source(text,uuid)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.prepare_cloud_milestone_version(text,uuid,uuid,text,integer,text,text,text,timestamptz)'),
            ('ductus_app collaboration.read_milestone_version_cloud_source(text,uuid)') $$,
  'only the web role executes the two entries');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- 2. Preparing: only the owner, the provider and its time checked first, both rows or none.
SELECT is(pg_temp.cloud(a.name, 'v1'), 'ZD403: forbidden', a.name || ' may not import into Ana''s work')
FROM (VALUES ('vesna'), ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT matches(pg_temp.cloud('anon', 'v1'), '^ZD401', 'importing needs a session');
SELECT is(pg_temp.cloud('ana', 'v1', p_document => 'doc-b'), 'ZD403: forbidden', 'Ana may not import into Tomo''s work');
SELECT is(pg_temp.cloud('ana', 'v1', p_provider => 'dropbox'), 'ZD422: invalid input', 'an unknown provider is refused');
SELECT is(pg_temp.cloud('ana', 'v1', p_provider => NULL), 'ZD422: invalid input', 'a missing provider is refused');
SELECT is(pg_temp.cloud('ana', 'v1', p_saved => '2026-11-20T21:03:17Z'), 'ZD422: invalid input',
  'a time not cut to the whole minute is refused');
SELECT is(pg_temp.cloud('ana', 'v1', p_saved => NULL), 'ZD422: invalid input', 'a missing time is refused');
SELECT is(pg_temp.cloud('ana', 'v1', p_saved => '2999-01-01T00:00:00Z'), 'ZD422: invalid input',
  'a time far in the future is refused');
SELECT is(pg_temp.cloud('ana', 'v1', p_content => '{"schemaVersion":2}'), 'ZD422: invalid input',
  'a content the version refuses is refused');
SELECT is(pg_temp.versions(), 0, 'no refused call left a version');
SELECT is(pg_temp.sources(), 0, 'and none left a source');
SELECT is(pg_temp.cloud('ana', 'v1'), 'prepared', 'Ana imports a version from Google Drive');
SELECT is(pg_temp.cloud('ana', 'v1'), 'ZD422: invalid input', 'the same version id is refused the second time');
SELECT is(pg_temp.versions(), 1, 'one version');
SELECT is(pg_temp.sources(), 1, 'with one source');
SELECT is((SELECT v.file_format || ' ' || c.provider FROM collaboration.milestone_version v
             JOIN collaboration.milestone_version_cloud_source c USING (version_id)
            WHERE v.version_id::text = pg_temp.v('v1')), 'docx google',
  'the source belongs to the version it was imported with');

-- 3. Reading: the owner before confirming, the teacher after sending, the same fields (C-4).
SELECT is(pg_temp.source('ana', 'v1'), 'google|2026-11-20T21:03', 'the owner reads the source before confirming');
SELECT is(pg_temp.source('vesna', 'v1'), '', 'the teacher reads nothing of a version not sent for review');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 4821, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v2'), 'docx', pg_temp.doc('Učitana'), pg_temp.sha(pg_temp.doc('Učitana')))),
  'prepared', 'Ana uploads a file version');
SELECT is(pg_temp.source('ana', 'v2'), '', 'a version not imported from a cloud has no source (the route answers 404)');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.confirm_milestone_version(%L, %L, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v1'), pg_temp.sha(pg_temp.doc('Verzija iz oblaka')))), 'confirmed',
  'Ana confirms the imported version with the version''s own RPC');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.share_milestone_version(%L, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v1'))), 'shared', 'and sends it for review');
SELECT is(pg_temp.source('vesna', 'v1'), 'google|2026-11-20T21:03', 'the teacher now reads exactly what the owner reads');
SELECT is(pg_temp.source(a.name, 'v1'), 'ZD403: forbidden', a.name || ' reads no source of Ana''s work')
FROM (VALUES ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT matches(pg_temp.source('anon', 'v1'), '^ZD401', 'reading needs a session');
SELECT is(pg_temp.source('ana', 'v1', 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as a forbidden one');
SELECT is(pg_temp.source('ana', 'v1', 'doc-b'), 'ZD403: forbidden', 'Ana sees nothing of Tomo''s work');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0, 'reading a source writes no log row');

-- 4. Append only: an imported version is not removed until Daniel decides (C-14).
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ UPDATE collaboration.milestone_version_cloud_source SET provider = 'microsoft' $$),
  'ZD409: append only', 'a source is never rewritten, by the owner role either');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ DELETE FROM collaboration.milestone_version_cloud_source $$),
  'ZD409: append only', 'a source is never removed');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ TRUNCATE collaboration.milestone_version_cloud_source $$),
  'ZD409: append only', 'and never truncated');

SELECT * FROM finish();
ROLLBACK;
