-- migrate:up
-- DAN-1634: the profiles Lekta 2.2.70 adds to the served catalogue. As in server/domain/faculty-profiles,
-- none is applied by itself until its source has been read for the whole faculty: applied_to is empty,
-- so they are only offered. The profiles that were here before keep their rows.

SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.rules_profile (id, unit_id, work_types, applied_to, confirmed) VALUES
  ('efzg-integrirani-diplomski', 'efzg', '{master_thesis}', '{}', false),
  ('efzg-integrirani-seminarski', 'efzg', '{seminar_paper}', '{}', false),
  ('fizos-zavrsni', 'fizos', '{bachelor_thesis}', '{}', false),
  ('foozos-zavrsni', 'foozos', '{bachelor_thesis}', '{}', false),
  ('kbfst-zavrsni', 'kbfst', '{bachelor_thesis}', '{}', false),
  ('kifst-zavrsni', 'kifst', '{bachelor_thesis}', '{}', false),
  ('medri-mld-zavrsni', 'medri', '{bachelor_thesis}', '{}', false),
  ('pbf-zavrsni', 'pbf', '{bachelor_thesis}', '{}', false),
  ('ptfos-zavrsni', 'ptfos', '{bachelor_thesis}', '{}', false),
  ('tvz-diplomski', 'tvz', '{master_thesis}', '{}', false),
  ('tvz-zavrsni', 'tvz', '{bachelor_thesis}', '{}', false);
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DELETE FROM institution.rules_profile WHERE id IN (
  'efzg-integrirani-diplomski', 'efzg-integrirani-seminarski', 'fizos-zavrsni', 'foozos-zavrsni', 'kbfst-zavrsni', 'kifst-zavrsni',
  'medri-mld-zavrsni', 'pbf-zavrsni', 'ptfos-zavrsni', 'tvz-diplomski', 'tvz-zavrsni');
RESET ROLE;
