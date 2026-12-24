-- RITAM-ROK-SRV (D-338; the owner on 24. 12. 2026.: the teacher and the faculty decide, not the
-- student): a student no longer deletes the recorded rhythm of a work. The web role loses the only
-- way to it; work.input-rhythm.delete stays in the contract and refuses. The rhythm goes with the
-- work (20261227495000).
--
-- Unchanged: app.input_rhythm_remove, which no runtime role executes, for a request for the deletion
-- of personal data that the institution decides on; every recorded burst.
-- migrate:up
SET LOCAL ROLE ductus_identity;
REVOKE EXECUTE ON FUNCTION app.input_rhythm_delete(text) FROM ductus_app;
RESET ROLE;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
GRANT EXECUTE ON FUNCTION app.input_rhythm_delete(text) TO ductus_app;
RESET ROLE;
