-- migrate:up
-- OC-8: scan the existing publications only after the transaction that replaced the checks
-- (20270102010000) has released the exclusive table lock.
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.assessment_publication VALIDATE CONSTRAINT assessment_publication_content_check;
ALTER TABLE collaboration.assessment_publication VALIDATE CONSTRAINT assessment_publication_explanations_check;
RESET ROLE;

-- migrate:down
-- Local only. The preceding migration drops the checks.
SELECT 1;
