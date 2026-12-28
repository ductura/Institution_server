-- KR-V4-SRV (docs/contracts/document-schema-v4.md §10; migration
-- 20261220920000): the v4 revision 0 in the database, its bytes and hash, its
-- owner and rights, and that no work starts from it yet. Nothing here is a
-- person or a text.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

INSERT INTO ref VALUES
  ('rev0_v4', '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}'),
  -- The written hex of contract v4 §10 (sha256sum), never recomputed here.
  ('rev0_v4_hash', '52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5'),
  ('rev0_hash', 'a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b'),
  ('rev0_v2_hash', '8f8aa5047daa07e8d68f4952aa70ab3c671eccdf6191bfaf6dcba591735f2618');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.sha(p_body text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_body, 'UTF8')), 'hex')
$$;

-- 1. The bytes and the hash of the contract; v1 and v2 unchanged.
SELECT is(evidence.revision_zero_document_v4(), pg_temp.val('rev0_v4'),
  'the v4 revision 0 is the empty paragraph with the fixed id, schemaVersion 4 and no sources');
SELECT is(pg_temp.sha(evidence.revision_zero_document_v4()), pg_temp.val('rev0_v4_hash'),
  'its SHA-256 is the hex the contract writes');
SELECT is(evidence.document_object(evidence.revision_zero_document_v4()) -> 'schemaVersion', '4'::jsonb,
  'the version rule reads it as schemaVersion 4');
SELECT is(pg_temp.sha(evidence.revision_zero_document()), pg_temp.val('rev0_hash'), 'the v1 revision 0 is unchanged');
SELECT is(pg_temp.sha(evidence.revision_zero_document_v2()), pg_temp.val('rev0_v2_hash'),
  'the v2 revision 0 is unchanged');

-- 2. The evidence role's, immutable, not a definer, empty search path; no
-- right for the web role or PUBLIC.
SELECT is(
  (SELECT format('%s %s %s %s %s', p.oid::regprocedure, pg_get_userbyid(p.proowner), p.provolatile,
                 p.prosecdef, 'search_path=""' = ANY(p.proconfig))
     FROM pg_proc p WHERE p.oid = 'evidence.revision_zero_document_v4()'::regprocedure),
  'evidence.revision_zero_document_v4() ductus_evidence i f t',
  'the function belongs to the evidence role, with an empty search path');
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
   WHERE p.oid = 'evidence.revision_zero_document_v4()'::regprocedure
     AND acl.privilege_type = 'EXECUTE' AND acl.grantee <> p.proowner $$,
  'no role but the owner, nor PUBLIC, may execute it');
SELECT ok(NOT has_function_privilege('ductus_app', 'evidence.revision_zero_document_v4()', 'EXECUTE'),
  'the web role cannot call the v4 revision 0');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'the evidence role keeps no CREATE on its schema after the migration');

-- 3. KR-V4-SRV (20261221230000, contract §10 "a later step of the
-- database"): the opener writes this revision 0 for a new text work; no work
-- of the fixture is v4 before it is opened (db/main/tests/302-open-work-v4.sql).
SELECT ok(
  (SELECT p.prosrc FROM pg_proc p
    WHERE p.oid = 'app.open_student_work(uuid, boolean, integer)'::regprocedure) LIKE '%revision_zero_document_v4()%',
  'app.open_student_work opens a new text work from the v4 revision 0');
SELECT is_empty($$
  SELECT 1 FROM evidence.document_revision WHERE revision = 0 AND content_hash = '52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5' $$,
  'no work in the fixture has a v4 revision 0');

SELECT * FROM finish();
ROLLBACK;
