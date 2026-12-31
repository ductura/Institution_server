-- migrate:up
-- DAN-1634: the profile Lekta 2.2.95 adds to the served catalogue. As in server/domain/faculty-profiles,
-- it is not applied by itself until its source has been read for the whole faculty: applied_to is empty,
-- so it is only offered. The profiles that were here before keep their rows.

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('efst-doktorski', 'efst', '{doctoral_thesis}', '{}', false);
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DELETE FROM institution.rules_profile WHERE id = 'efst-doktorski';
RESET ROLE;
