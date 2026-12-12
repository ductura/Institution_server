-- migrate:up
-- SRV-PLAN-V1-ZATVORI (DAN-622; owner's decision 1. 12. 2026, released 12. 12. 2026 once no supported
-- client writes through it): the old whole write of a plan, collaboration.put_work_plan with four
-- parameters (20261220380000, raising the version since 20261221240000), is no longer callable by the
-- application. work.plan.put answers 410 route_retired at the HTTP edge after its 401 and 404, and the
-- only write of a plan left is the conditional one at the version read (put_work_plan_v and
-- put_work_plan_dues_v, work.plan.state.put).
--
-- Only the grant goes: the function, its body and every other plan function stay as they are, so the
-- read (get_work_plan, work.plan.get and work.plan.state.get), the conditional write, the deletion
-- with the document and the orphan sweep are unchanged. Nobody else held EXECUTE: PUBLIC was revoked
-- when it was made. Nothing is written to a table.
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

REVOKE ALL ON FUNCTION collaboration.put_work_plan(text, text, jsonb, jsonb) FROM PUBLIC, ductus_app;

RESET ROLE;

-- migrate:down
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
GRANT EXECUTE ON FUNCTION collaboration.put_work_plan(text, text, jsonb, jsonb) TO ductus_app;
RESET ROLE;
