-- migrate:up
-- KR-V4-SRV (docs/contracts/document-schema-v4.md §10; the same path as v2,
-- 20261120150000, and v3, contract v3 §7): the database holds the v4
-- revision 0 beside v1 and v2.
--
--   evidence.revision_zero_document_v4()   the exact JCS bytes of the v4
--                                          revision 0 (§10): one empty
--                                          paragraph with the fixed id,
--                                          schemaVersion 4, no sources, no
--                                          cover. The v1 and v2 functions stay
--                                          as they are.
--
-- The same bytes and hash are fixed in server/domain/document/revision-zero.ts
-- (REVISION_ZERO_V4_JCS, REVISION_ZERO_V4_SHA256); a unit test
-- (server/database/document-v4-revision-zero-migration.test.ts) ties this
-- file to them and db/main/tests/295-document-v4-revision-zero.sql to the
-- written hex. The server names a work v4 by that hash
-- (server/database/evidence-work-version.ts).
--
-- app.open_student_work is not changed: every new text work is still v1. A
-- text work starts from this revision 0 only in a later step, once the server
-- reads ductus-edit-steps-v4 (contract §11 t. 5 and 6): until then every
-- segment of a v4 work is refused (server/evidence/service.ts), so a work
-- opened as v4 now could keep no evidence. keep_document_schema_version
-- (20261120150000) already judges every later revision of such a work
-- against schemaVersion 4. No table, no grant to any role, no API field.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;
SET LOCAL ROLE ductus_evidence;

CREATE FUNCTION evidence.revision_zero_document_v4() RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}'::text
$$;
REVOKE ALL ON FUNCTION evidence.revision_zero_document_v4() FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;
RESET ROLE;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
DROP FUNCTION evidence.revision_zero_document_v4();
RESET ROLE;
SET LOCAL ROLE ductus_migrator;
