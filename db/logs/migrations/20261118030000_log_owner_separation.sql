-- migrate:up
-- EVID-ULOGE-BAZE: the owner of the logs database (ductus_logs_migrator, the
-- one role with DDL) stays apart from the writer, reader and retention roles
-- the processes log in as, and the nightly check of the worker says so,
-- together with log_chain_verify(). Only the owner (or a superuser) can switch
-- the append-only and chain triggers off; every one of them is ALWAYS already
-- (20261116160000 to 20261118010000).
--
-- public.log_owner_separation_problems(): what is wrong with that separation
-- now, read from the catalogue, one row per problem and catalogue name, never
-- a log row:
-- - owner: a relation of the public schema, but an extension's, not owned by
--   ductus_logs_migrator;
-- - trigger_not_always: a trigger that a session in replica mode would skip;
-- - process_reaches_owner: a role that is one of the three process roles, or
--   holds one through a membership with INHERIT or SET, and is a member of
--   the migrator or of the database owner, is either, is a superuser or
--   bypasses RLS;
-- - process_table_privilege: a process role with TRIGGER or TRUNCATE on a
--   table;
-- - process_replication_role: a process role that may set
--   session_replication_role.
-- The reader executes it (the worker's nightly check logs in as the reader).
DO $$
BEGIN
  IF current_user <> 'ductus_logs_migrator' OR current_database() <> 'ductus_logs' THEN
    RAISE EXCEPTION 'logs migrations run only as ductus_logs_migrator in ductus_logs (current: % in %)',
      current_user, current_database();
  END IF;
END
$$;

CREATE FUNCTION public.log_owner_separation_problems() RETURNS TABLE (problem text, subject text)
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE process_group(rolname) AS (
    VALUES ('ductus_logs_writer'), ('ductus_logs_reader'), ('ductus_logs_retention')
  ), owner_role(oid) AS (
    SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = 'ductus_logs_migrator'
    UNION
    SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()
  ), process_member(oid) AS (
    -- Read from pg_auth_members, because pg_has_role answers true for a
    -- superuser on every role.
    SELECT r.oid FROM pg_catalog.pg_roles r JOIN process_group g ON g.rolname = r.rolname
    UNION
    SELECT m.member FROM pg_catalog.pg_auth_members m
      JOIN process_member p ON p.oid = m.roleid
     WHERE m.inherit_option OR m.set_option
  ), process_role AS (
    SELECT r.oid, r.rolname, r.rolsuper, r.rolbypassrls
      FROM pg_catalog.pg_roles r JOIN process_member p ON p.oid = r.oid
  ), log_relation AS (
    SELECT c.oid, c.relname, c.relowner, c.relkind
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
       -- An extension's own objects (pgTAP's views in the test database) are
       -- the extension's, not the log's.
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid
            AND d.deptype = 'e'
       )
  )
  SELECT x.problem COLLATE "default", x.subject COLLATE "default" FROM (
    SELECT 'owner'::text AS problem, l.relname::text AS subject
      FROM log_relation l
     WHERE l.relowner <> 'ductus_logs_migrator'::regrole
    UNION ALL
    SELECT 'trigger_not_always', l.relname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) g.tgname
      FROM log_relation l
      JOIN pg_catalog.pg_trigger g ON g.tgrelid = l.oid
     WHERE NOT g.tgisinternal AND g.tgenabled <> 'A'
    UNION ALL
    SELECT 'process_reaches_owner', p.rolname::text
      FROM process_role p
     WHERE p.rolsuper OR p.rolbypassrls
        OR EXISTS (
          SELECT 1 FROM owner_role o
           WHERE p.oid = o.oid OR pg_catalog.pg_has_role(p.oid, o.oid, 'MEMBER')
        )
    UNION ALL
    SELECT 'process_table_privilege', g.rolname OPERATOR(pg_catalog.||) '.' OPERATOR(pg_catalog.||) l.relname
      FROM process_group g, log_relation l
     WHERE l.relkind IN ('r', 'p')
       AND (pg_catalog.has_table_privilege(g.rolname, l.oid, 'TRIGGER')
            OR pg_catalog.has_table_privilege(g.rolname, l.oid, 'TRUNCATE'))
    UNION ALL
    SELECT 'process_replication_role', g.rolname
      FROM process_group g
     WHERE pg_catalog.has_parameter_privilege(g.rolname, 'session_replication_role', 'SET')
  ) x
  ORDER BY x.problem, x.subject
$$;

REVOKE ALL ON FUNCTION public.log_owner_separation_problems() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_owner_separation_problems() TO ductus_logs_reader;

-- The separation holds when this migration ends, or it does not apply.
DO $$
DECLARE
  v_problem record;
BEGIN
  SELECT o.problem, o.subject INTO v_problem FROM public.log_owner_separation_problems() o LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'logs owner separation: % (%)', v_problem.problem, v_problem.subject;
  END IF;
END
$$;

-- migrate:down
DROP FUNCTION public.log_owner_separation_problems();
