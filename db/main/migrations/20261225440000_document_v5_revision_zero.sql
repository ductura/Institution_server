-- migrate:up
-- ED-OGL-POPISI-SRV-2 (docs/contracts/document-schema-v5.md §10 and §11 t. 2;
-- the same path as v4, 20261220920000): the database holds the v5 revision 0
-- beside v1 to v4.
--
--   evidence.revision_zero_document_v5()   the exact JCS bytes of the v5
--                                          revision 0 (§10): one empty
--                                          paragraph with the fixed id,
--                                          schemaVersion 5, no sources, no
--                                          cover. The v1 to v4 functions stay
--                                          as they are.
--
-- The same bytes and hash are fixed in server/domain/document/revision-zero.ts
-- (REVISION_ZERO_V5_JCS, REVISION_ZERO_V5_SHA256); a unit test
-- (server/database/document-v5-revision-zero-migration.test.ts) ties this
-- file to them and db/main/tests/412-document-v5-revision-zero.sql to the
-- written hex. The server names a work v5 by that hash
-- (server/database/evidence-work-version.ts).
--
-- app.open_student_work is not changed: every new text work is still v4. A
-- text work starts from this revision 0 only in the next step (§11 t. 3),
-- once the client writes v5. keep_document_schema_version (20261120150000)
-- already judges every later revision of such a work against schemaVersion
-- 5. No table, no grant to any role, no API field.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.revision_zero_document_v5() RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}'::text
$$;
REVOKE ALL ON FUNCTION evidence.revision_zero_document_v5() FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION evidence.revision_zero_document_v5();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
