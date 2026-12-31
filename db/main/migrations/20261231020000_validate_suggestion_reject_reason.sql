-- migrate:up
-- E27: scan the existing suggestions only after the transaction that added
-- the column and its check has released the exclusive table lock.
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.suggestion VALIDATE CONSTRAINT suggestion_reject_reason_check;
RESET ROLE;

-- migrate:down
-- Local only. The preceding migration drops the check with its column.
SELECT 1;
