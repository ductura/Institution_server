-- IP-17 step A (Ductus #2107): the receipts of one segment are found through an
-- index. The export of a work's evidence and the nightly chain read
-- (app.worker_package_signed_chain, 20261223610000) take the first signed
-- receipt of every segment of a package, and no index began with the segment,
-- so each segment read all the receipts of its package.
-- The key follows that read: the segment with its package and institution, then
-- the order in which the first receipt is chosen. Neither query, no right and no
-- row policy changes here.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- The migration runs in one transaction, so the index is not built concurrently.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX evidence_receipt_segment_idx
  ON evidence.receipt (segment_id, evidence_package_id, institution_id, created_at, id);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;

-- migrate:down

SET LOCAL ROLE ductus_evidence;
DROP INDEX evidence.evidence_receipt_segment_idx;
RESET ROLE;
