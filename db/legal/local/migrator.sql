-- `pnpm db:migrate:legal` runs it in ductus_legal, after create-database.sql
-- and before dbmate, locally and in CI (compose.yaml, service postgres-main)
-- as the compose superuser. On a managed instance without a superuser
-- (staging, production: B0.1) the instance owner runs it, after it has made
-- ductus_legal_migrator itself with createrole_self_grant = 'set, inherit',
-- exactly as for ductus_migrator and ductus_logs_migrator (docs/STAGING.md
-- step 4; S-1F-c a2, DAN-779; PROD-PRAVNA-MIGR). The roles of the legal
-- database exist before the first migration and the migrator owns the
-- database. Run it again at any time: a role that is already right stays.
--
-- Unlike ductus_migrator, no role here has CREATEROLE: the roles are made
-- only here (B0.1), and the migrations only check them. No role has LOGIN;
-- logins join a group role later, so no password lives in this file.
--
-- It runs as a superuser or as the instance owner in a database the migrator
-- owns, and an owner can set the database's search_path and put functions in
-- public. So nothing here resolves through search_path: it is pg_catalog only
-- for this one transaction (SET LOCAL, so the session keeps its own), and
-- every call is qualified.
BEGIN;
SET LOCAL search_path = pg_catalog;
DO $$
DECLARE
  legal_roles CONSTANT text[] := ARRAY[
    'ductus_legal_migrator', -- the one role with DDL; owns ductus_legal
    'ductus_legal_app'       -- the web process reads and records legal texts
  ];
  role_name text;
BEGIN
  IF pg_catalog.current_database() <> 'ductus_legal' THEN
    RAISE EXCEPTION 'db/legal/local/migrator.sql runs only in ductus_legal (current: %)', pg_catalog.current_database();
  END IF;

  FOREACH role_name IN ARRAY legal_roles LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE pg_catalog.format(
        'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
        role_name
      );
    END IF;
  END LOOP;

  -- A role left over with LOGIN or an elevated attribute, or one that is a
  -- member of another role, is not repaired: B0.1 stops the same way.
  SELECT rolname INTO role_name FROM pg_catalog.pg_roles
  WHERE rolname = ANY (legal_roles)
    AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'role % already exists with LOGIN or an elevated attribute', role_name;
  END IF;
  SELECT m.member::regrole::text INTO role_name FROM pg_catalog.pg_auth_members m
  WHERE m.member::regrole::text = ANY (legal_roles)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'role % is a member of another role', role_name;
  END IF;
  -- Who may hold a legal role: the rule of the roles migration
  -- (db/legal/migrations/20261115130000_roles.sql; owner exception to D-91,
  -- Ductus#2064 c.7483077255). The migrator has at most one member: the
  -- instance owner, the login with CREATEROLE that made it (it holds the
  -- creator's ADMIN on it) and may SET ROLE to it. ADMIN only in the
  -- form PostgreSQL 16 gives the creator of a role (granted by the bootstrap
  -- superuser, OID 10, without INHERIT and SET), and only to that member, so
  -- ductus_migrator never administers a legal role. Only logins in the app.
  SELECT m.roleid::regrole::text || ' by ' || m.member::regrole::text INTO role_name
  FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles r ON r.oid OPERATOR(pg_catalog.=) m.member
  LEFT JOIN (
    -- The owner is the login that made the migrator (the creator's ADMIN on
    -- it, CREATEROLE); being a member is not enough.
    SELECT pg_catalog.min(x.member) AS member FROM pg_catalog.pg_auth_members x
    JOIN pg_catalog.pg_roles l ON l.oid OPERATOR(pg_catalog.=) x.member
    WHERE x.roleid OPERATOR(pg_catalog.=) 'ductus_legal_migrator'::pg_catalog.regrole
      AND x.admin_option AND x.grantor OPERATOR(pg_catalog.=) 10::pg_catalog.oid
      AND NOT x.inherit_option AND NOT x.set_option
      AND l.rolcanlogin AND l.rolcreaterole AND NOT l.rolsuper
    HAVING pg_catalog.count(DISTINCT x.member) OPERATOR(pg_catalog.=) 1
  ) owner ON true
  WHERE m.roleid::regrole::text OPERATOR(pg_catalog.=) ANY (legal_roles)
    AND CASE
      WHEN m.admin_option THEN
        owner.member IS NULL OR m.member OPERATOR(pg_catalog.<>) owner.member
        OR m.grantor OPERATOR(pg_catalog.<>) 10::pg_catalog.oid OR m.inherit_option OR m.set_option
      WHEN m.roleid::regrole::text OPERATOR(pg_catalog.=) 'ductus_legal_migrator' THEN
        owner.member IS NULL OR m.member OPERATOR(pg_catalog.<>) owner.member
      ELSE NOT r.rolcanlogin
    END
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'grant of % is not allowed: ADMIN only as the creator gets it, one login in the migrator, only logins in the app', role_name;
  END IF;

  EXECUTE pg_catalog.format('ALTER DATABASE %I OWNER TO ductus_legal_migrator', pg_catalog.current_database());
  -- A database migrated before this file ran keeps its ledger.
  IF pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL THEN
    ALTER TABLE public.schema_migrations OWNER TO ductus_legal_migrator;
  END IF;
END
$$;
COMMIT;
