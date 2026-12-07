-- migrate:up
-- The roles of the legal texts database (S-1F-c a2, DAN-779). They are made
-- before the first migration (db/legal/local/migrator.sql locally, B0.1 in
-- staging and production); this migration makes none, it checks them and
-- opens the database to exactly them. The database shares its cluster with
-- the main database, so every main role exists here too and only these
-- grants keep it out. Tables (S-1N-a), their RLS and their grants come with
-- the migrations that create them.
DO $$
DECLARE
  legal_roles CONSTANT text[] := ARRAY['ductus_legal_migrator', 'ductus_legal_app'];
  role_name text;
BEGIN
  IF current_user <> 'ductus_legal_migrator' OR current_database() <> 'ductus_legal' THEN
    RAISE EXCEPTION 'legal migrations run only as ductus_legal_migrator in ductus_legal (current: % in %)',
      current_user, current_database();
  END IF;

  FOREACH role_name IN ARRAY legal_roles LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      RAISE EXCEPTION 'role % is missing; it is provisioned before the first migration', role_name;
    END IF;
  END LOOP;

  -- No role of this database may log in, act as a superuser, bypass RLS or
  -- make roles or databases. Only a superuser could take that away again, so
  -- the migration stops instead.
  SELECT rolname INTO role_name FROM pg_catalog.pg_roles
  WHERE rolname = ANY (legal_roles)
    AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'role % has LOGIN or an elevated attribute', role_name;
  END IF;
  -- A membership could hand on another role's rights, or SET ROLE to a
  -- superuser; these roles are members of nothing.
  SELECT m.member::regrole::text INTO role_name FROM pg_catalog.pg_auth_members m
  WHERE m.member::regrole::text = ANY (legal_roles)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'role % is a member of another role', role_name;
  END IF;
  -- Who may hold a legal role (owner exception to D-91, Daniel 7. 12. 2026.,
  -- Ductus#2064 c.7483077255). The migrator has at most one member: the
  -- owner of a managed instance (B0.1), a login with CREATEROLE that made
  -- ductus_legal_migrator itself with createrole_self_grant = 'set, inherit'
  -- and so may SET ROLE to it and run the migrations, as the main database
  -- does. Where a superuser
  -- provisions (locally, CI) the migrator has no member at all. ADMIN on a
  -- legal role only in the one form PostgreSQL 16 gives the creator of a role
  -- (granted by the bootstrap superuser, OID 10, without INHERIT and SET), and
  -- only to that member: so ductus_migrator, which may make roles too, never
  -- administers one. Only logins may join the app: a group role would hand
  -- the app's rights to all its members.
  SELECT m.roleid::regrole::text || ' by ' || m.member::regrole::text INTO role_name
  FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles r ON r.oid OPERATOR(pg_catalog.=) m.member
  LEFT JOIN (
    -- The owner is the login that made the migrator: it alone holds the
    -- creator's ADMIN on it, and it may make roles. Being a member is not
    -- enough; a login someone else let in is refused below.
    SELECT min(x.member) AS member FROM pg_catalog.pg_auth_members x
    JOIN pg_catalog.pg_roles l ON l.oid OPERATOR(pg_catalog.=) x.member
    WHERE x.roleid = 'ductus_legal_migrator'::regrole
      AND x.admin_option AND x.grantor = 10::oid AND NOT x.inherit_option AND NOT x.set_option
      AND l.rolcanlogin AND l.rolcreaterole AND NOT l.rolsuper
    HAVING count(DISTINCT x.member) = 1
  ) owner ON true
  WHERE m.roleid::regrole::text = ANY (legal_roles)
    AND CASE
      WHEN m.admin_option THEN
        owner.member IS NULL OR m.member <> owner.member OR m.grantor <> 10::oid
        OR m.inherit_option OR m.set_option
      WHEN m.roleid::regrole::text = 'ductus_legal_migrator' THEN
        owner.member IS NULL OR m.member <> owner.member
      ELSE NOT r.rolcanlogin
    END
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'grant of % is not allowed: ADMIN only as the creator gets it, one login in the migrator, only logins in the app', role_name;
  END IF;

  IF (SELECT datdba::regrole::text FROM pg_catalog.pg_database WHERE datname = current_database())
     <> 'ductus_legal_migrator' THEN
    RAISE EXCEPTION 'ductus_legal is not owned by ductus_legal_migrator';
  END IF;

  -- Nobody reaches the database or the public schema by default, no main role
  -- either: every grant to anyone but the owner is taken back, then the app
  -- connects. A grant made before this migration (B0.1, a stray hand) does
  -- not survive it.
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  FOR role_name IN
    -- The raw rolname: regrole::text is already quoted, and %I would quote it again.
    SELECT DISTINCT r.rolname
    FROM pg_catalog.pg_database d, aclexplode(d.datacl) a
    JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE d.datname = current_database() AND a.grantee <> d.datdba
  LOOP
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM %I', current_database(), role_name);
  END LOOP;
  REVOKE ALL ON SCHEMA public FROM PUBLIC;
  FOR role_name IN
    SELECT DISTINCT r.rolname
    FROM pg_catalog.pg_namespace n, aclexplode(n.nspacl) a
    JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE n.nspname = 'public' AND a.grantee <> n.nspowner
  LOOP
    EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', role_name);
  END LOOP;
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO ductus_legal_app',
    current_database()
  );
END
$$;

-- Only the migrator (the owner) creates in the public schema; the app may use
-- it, PUBLIC may not.
GRANT USAGE ON SCHEMA public TO ductus_legal_app;
-- Functions the migrator makes are not executable by PUBLIC.
ALTER DEFAULT PRIVILEGES FOR ROLE ductus_legal_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- migrate:down
ALTER DEFAULT PRIVILEGES FOR ROLE ductus_legal_migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
REVOKE USAGE ON SCHEMA public FROM ductus_legal_app;
GRANT USAGE ON SCHEMA public TO PUBLIC;
DO $$
BEGIN
  EXECUTE format(
    'REVOKE ALL ON DATABASE %I FROM ductus_legal_app',
    current_database()
  );
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO PUBLIC', current_database());
END
$$;
