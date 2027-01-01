-- migrate:up
-- OC-22: scan the existing threads only after the transaction that added the check
-- (20270102030000) has released the exclusive table lock.
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.comment_thread VALIDATE CONSTRAINT comment_thread_criterion_check;
RESET ROLE;

-- migrate:down
-- Local only. The preceding migration drops the check.
SELECT 1;
