-- migrate:up
-- FAK-15-SRV, part 1: every course names a unit that exists. Apart from 20261227490000, so that the
-- scan of the courses does not block reading them.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
ALTER TABLE institution.course VALIDATE CONSTRAINT course_unit_fkey;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6). A validated constraint
-- is not made NOT VALID again; 20261227490000 drops it with its column.
SELECT 1;
