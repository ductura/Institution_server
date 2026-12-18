-- migrate:up
-- Validate separately after releasing the lock taken to add the column.
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.revision_plan_item VALIDATE CONSTRAINT revision_plan_item_thread_fk;
RESET ROLE;

-- migrate:down
-- Validation leaves the same constraint in place. The preceding migration drops it.
SELECT 1;
