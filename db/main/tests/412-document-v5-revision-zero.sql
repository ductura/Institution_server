-- ED-OGL-POPISI-SRV-2 (docs/contracts/document-schema-v5.md §10; migration
-- 20261225440000): the v5 revision 0 in the database, its bytes and hash, its
-- owner and rights, and that a work starts from it only when asked. Nothing here is a
-- person or a text.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

INSERT INTO ref VALUES
  ('rev0_v5', '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}'),
  -- The written hex of contract v5 §10 (sha256sum), never recomputed here.
  ('rev0_v5_hash', 'f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba'),
  ('rev0_v4_hash', '52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5'),
  ('rev0_hash', 'a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b'),
  ('rev0_v2_hash', '8f8aa5047daa07e8d68f4952aa70ab3c671eccdf6191bfaf6dcba591735f2618');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.sha(p_body text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_body, 'UTF8')), 'hex')
$$;

-- 1. The bytes and the hash of the contract; v1, v2 and v4 unchanged.
SELECT is(evidence.revision_zero_document_v5(), pg_temp.val('rev0_v5'),
  'the v5 revision 0 is the empty paragraph with the fixed id, schemaVersion 5 and no sources');
SELECT is(pg_temp.sha(evidence.revision_zero_document_v5()), pg_temp.val('rev0_v5_hash'),
  'its SHA-256 is the hex the contract writes');
SELECT is(evidence.document_object(evidence.revision_zero_document_v5()) -> 'schemaVersion', '5'::jsonb,
  'the version rule reads it as schemaVersion 5');
SELECT is(pg_temp.sha(evidence.revision_zero_document()), pg_temp.val('rev0_hash'), 'the v1 revision 0 is unchanged');
SELECT is(pg_temp.sha(evidence.revision_zero_document_v2()), pg_temp.val('rev0_v2_hash'),
  'the v2 revision 0 is unchanged');
SELECT is(pg_temp.sha(evidence.revision_zero_document_v4()), pg_temp.val('rev0_v4_hash'),
  'the v4 revision 0 is unchanged');

-- 2. The evidence role's, immutable, not a definer, empty search path; no
-- right for the web role or PUBLIC.
SELECT is(
  (SELECT format('%s %s %s %s %s', p.oid::regprocedure, pg_get_userbyid(p.proowner), p.provolatile,
                 p.prosecdef, 'search_path=""' = ANY(p.proconfig))
     FROM pg_proc p WHERE p.oid = 'evidence.revision_zero_document_v5()'::regprocedure),
  'evidence.revision_zero_document_v5() ductus_evidence i f t',
  'the function belongs to the evidence role, with an empty search path');
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
   WHERE p.oid = 'evidence.revision_zero_document_v5()'::regprocedure
     AND acl.privilege_type = 'EXECUTE' AND acl.grantee <> p.proowner $$,
  'no role but the owner, nor PUBLIC, may execute it');
SELECT ok(NOT has_function_privilege('ductus_app', 'evidence.revision_zero_document_v5()', 'EXECUTE'),
  'the web role cannot call the v5 revision 0');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'the evidence role keeps no CREATE on its schema after the migration');

-- 3. §11 t. 3 (20261228210000): the opener writes the v5 revision 0 only for a
-- caller that says it can write v5 (519-open-work-max-version.sql); no work of the fixture is v5.
SELECT ok(
  (SELECT p.prosrc FROM pg_proc p
    WHERE p.oid = 'app.open_student_work(uuid, boolean, integer)'::regprocedure)
    LIKE '%WHEN p_max_schema_version >= 5 THEN evidence.revision_zero_document_v5()%',
  'app.open_student_work begins a work from the v5 revision 0 only when asked for version 5');
SELECT is_empty($$
  SELECT 1 FROM evidence.document_revision WHERE revision = 0 AND content_hash = 'f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba' $$,
  'no work in the fixture has a v5 revision 0');

SELECT * FROM finish();
ROLLBACK;
