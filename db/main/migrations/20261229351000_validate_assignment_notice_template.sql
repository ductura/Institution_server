-- migrate:up
-- D-342: scan existing assignments only after the transaction adding the
-- column and constraint has released its exclusive table lock.
SET LOCAL ROLE ductus_identity;
ALTER TABLE institution.assignment VALIDATE CONSTRAINT assignment_notice_template_check;
RESET ROLE;

-- migrate:down
-- Local only. Validation leaves the check in place. The preceding migration
-- drops it together with its column.
SELECT 1;
