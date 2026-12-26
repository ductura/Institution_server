-- R-132: the segments of one document are found through an index. Every page
-- of a replay asks app.replay_arrival_flags (20261228090000) for the segments
-- of one document by hash, and no index of evidence.segment began with the
-- document, so each page read the segments of every work.
-- No query, right or row policy changes here.
-- migrate:up

SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence TO ductus_evidence;

SET LOCAL ROLE ductus_evidence;
-- The migration runs in one transaction, so the index is not built concurrently:
-- until it commits, new segments wait and reads go on. New writers also queue
-- behind the lock request while it waits, so the request gives up after 10 s;
-- the migration then changes nothing and can be run again.
SET LOCAL lock_timeout = 10000;
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX evidence_segment_document_idx
  ON evidence.segment (document_id, institution_id);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence FROM ductus_evidence;

-- migrate:down

SET LOCAL lock_timeout = 10000;
SET LOCAL ROLE ductus_evidence;
DROP INDEX evidence.evidence_segment_document_idx;
RESET ROLE;
