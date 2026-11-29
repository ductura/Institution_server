-- SRV-DEP-PGBOSS12 (Dependabot SRV#1065; D-71, D-74, D-91; docs/backend/baza-i-pogon.md
-- 4.8 t. 7): pg-boss 12.40.0 expects schema 48, and the worker runs it with
-- migrate: false, so dbmate moves the schema from 46 (20261108110100_pgboss_schema.sql,
-- pg-boss 12.38.0) to 48. Between the role lines the up section is the
-- transactional part of getMigrationPlans("pgboss", 46) of pg-boss 12.40.0,
-- verbatim, run as the owner ductus_queue: v47 adds schedule.sent_on, v48
-- adds queue.paused_on, both nullable without a default, so no row is
-- rewritten. Its first SELECT divides by zero when the schema already is 48.
-- getConstructionPlans("pgboss") of 12.40.0 differs from the 12.38.0 plan by
-- exactly these two columns and the version row.
--
-- No table, function, type or partition is added, so the owner needs no
-- CREATE right and nothing of 20261108110000_pgboss_owner.sql or
-- 20261108110200_pgboss_access.sql changes: the new columns belong to
-- ductus_queue with their tables, the worker's table-level row rights and
-- the forced RLS policies cover them, and no other role gains anything.
-- migrate:up
SET LOCAL ROLE ductus_queue;
    SET LOCAL lock_timeout = 30000;
    SET LOCAL idle_in_transaction_session_timeout = 30000;
    SELECT pg_advisory_xact_lock(('x' || encode(sha224((current_database() || '.pgboss.pgboss')::bytea), 'hex'))::bit(64)::bigint);
SELECT version::int/(version::int-48) from pgboss.version;
ALTER TABLE pgboss.schedule ADD COLUMN IF NOT EXISTS sent_on timestamp with time zone;
ALTER TABLE pgboss.queue ADD COLUMN IF NOT EXISTS paused_on timestamp with time zone;
UPDATE pgboss.version SET version = '48';
SET LOCAL ROLE ductus_migrator;

-- migrate:down
-- Local only: staging and production migrate forward (docs/BACKEND.md 6).
-- getRollbackPlans("pgboss", 48) and then ("pgboss", 47) of pg-boss 12.40.0.
SET LOCAL ROLE ductus_queue;
SELECT version::int/(version::int-47) from pgboss.version;
ALTER TABLE pgboss.queue DROP COLUMN paused_on;
UPDATE pgboss.version SET version = '47';
SELECT version::int/(version::int-46) from pgboss.version;
ALTER TABLE pgboss.schedule DROP COLUMN sent_on;
UPDATE pgboss.version SET version = '46';
SET LOCAL ROLE ductus_migrator;
