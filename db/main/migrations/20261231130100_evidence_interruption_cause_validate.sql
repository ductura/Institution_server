-- migrate:up
-- R-143: scan the existing rows only after the transaction that added the
-- column and its check has released the exclusive table lock.
SET LOCAL ROLE ductus_evidence;
ALTER TABLE evidence.steps_not_received
  VALIDATE CONSTRAINT steps_not_received_interruption_cause_check;
RESET ROLE;

-- migrate:down
-- Local only. The preceding migration drops the check with its column.
SELECT 1;
