-- migrate:up
-- LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671): checks the submissions made before
-- 20261227500000 against its two constraints, in a migration of its own, so
-- the scan runs under a lock that does not block submitting.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;
ALTER TABLE evidence.submission_request VALIDATE CONSTRAINT submission_request_lekta_release;
ALTER TABLE evidence.submission_request VALIDATE CONSTRAINT submission_request_rules_recorded;
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only; a validated constraint stays valid.
SELECT 1;
