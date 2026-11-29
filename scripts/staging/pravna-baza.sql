-- Staging (Render): the legal texts database ductus_legal on a managed PostgreSQL
-- WITHOUT a superuser, no migration changed (D-91). Driven by
-- scripts/staging/pravna-baza.sh; read that file first. Four phases, chosen
-- with -v faza=...:
--
--   a        owner: helper role, the legal roles, the app login, the database
--   b        owner: the migrator stops being able to log in; the helper is dropped
--   provjera owner: the catalogue holds exactly what the roles migration and the
--            pgTAP tests of db/legal accept (the same predicates, plain SQL, because
--            pgTAP and a superuser are not available on a managed instance)
--   app      the app login, connected to ductus_legal: what it may and may not do
--
-- Why a helper. In PostgreSQL 16+ whoever creates a role with CREATEROLE gets
-- ADMIN on it, as a grant made by the bootstrap superuser, and a non-superuser
-- cannot revoke it (REVOKE only warns). The roles migration refuses every ADMIN
-- on ductus_legal_migrator and ductus_legal_app. So the owner does not create
-- the roles: a throwaway helper role does, and DROP ROLE of the helper removes
-- its ADMIN rows. Grants the helper made would block DROP ROLE, and
-- DROP OWNED BY removes them, so the owner makes the one grant that must stay
-- (the app login in ductus_legal_app) itself, under an ADMIN the helper gave it
-- for the time of the run: that grant survives the helper's death, the owner's
-- ADMIN does not.
--
-- No password lives in this file: \getenv reads PRAVNA_MIGRATOR_PW (generated
-- by the script, one use) and PRAVNA_APP_PW.
\set ON_ERROR_STOP on
SET search_path = pg_catalog;
SELECT :'faza' = 'a' AS faza_a, :'faza' = 'b' AS faza_b, :'faza' = 'provjera' AS faza_provjera, :'faza' = 'app' AS faza_app \gset

\if :faza_a
\getenv migrator_pw PRAVNA_MIGRATOR_PW
\getenv app_pw PRAVNA_APP_PW
\getenv app_login PRAVNA_APP_LOGIN
SELECT session_user AS owner \gset
-- 1. The helper: CREATEROLE only. The owner administers it (ADMIN from creating it)
--    and may SET ROLE to it.
SELECT 'CREATE ROLE ductus_legal_helper CREATEROLE NOLOGIN NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname OPERATOR(pg_catalog.=) 'ductus_legal_helper')
\gexec
GRANT ductus_legal_helper TO :"owner" WITH SET TRUE, INHERIT FALSE;
-- 2. As the helper: the legal roles (the helper, not the owner, gets ADMIN on
--    them), the owner's SET on the migrator (to hand the database over) and its
--    ADMIN on the app (to grant the app login), and the one-time LOGIN of the migrator.
SET ROLE ductus_legal_helper;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['ductus_legal_migrator', 'ductus_legal_app'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname OPERATOR(pg_catalog.=) role_name) THEN
      EXECUTE pg_catalog.format(
        'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', role_name);
    END IF;
  END LOOP;
END
$$;
GRANT ductus_legal_migrator TO :"owner" WITH SET TRUE, INHERIT FALSE;
GRANT ductus_legal_app TO :"owner" WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
SELECT pg_catalog.format('ALTER ROLE ductus_legal_migrator LOGIN PASSWORD %L', :'migrator_pw') \gexec
RESET ROLE;
-- 3. The app login joins ductus_legal_app (INHERIT, no SET, as the logs logins do).
--    The grantor is the owner.
SELECT pg_catalog.format('CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_login')
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname OPERATOR(pg_catalog.=) :'app_login')
\gexec
SELECT pg_catalog.format('ALTER ROLE %I PASSWORD %L', :'app_login', :'app_pw') \gexec
GRANT ductus_legal_app TO :"app_login" WITH INHERIT TRUE, SET FALSE;
-- 4. The database, handed to the migrator (the owner may, having SET on it and CREATEDB).
SELECT 'CREATE DATABASE ductus_legal'
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname OPERATOR(pg_catalog.=) 'ductus_legal')
\gexec
SELECT 'ALTER DATABASE ductus_legal OWNER TO ductus_legal_migrator'
WHERE (SELECT datdba::pg_catalog.regrole::text FROM pg_catalog.pg_database WHERE datname OPERATOR(pg_catalog.=) 'ductus_legal')
      OPERATOR(pg_catalog.<>) 'ductus_legal_migrator'
\gexec
\endif

\if :faza_b
-- The migrator session is already open (the script waits for it): LOGIN is
-- only read when a connection starts, so that session goes on. From here no
-- role may log in as the migrator and nobody administers a legal role.
SET ROLE ductus_legal_helper;
ALTER ROLE ductus_legal_migrator NOLOGIN;
DROP OWNED BY ductus_legal_helper;
RESET ROLE;
DROP ROLE ductus_legal_helper;
\endif

\if :faza_provjera
\getenv app_login PRAVNA_APP_LOGIN
CREATE TEMP TABLE chk (name text, ok boolean);
INSERT INTO chk SELECT 'owner is no superuser and has no BYPASSRLS',
  NOT rolsuper AND NOT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = session_user;
INSERT INTO chk SELECT 'both legal roles exist, no LOGIN, no elevated attribute',
  (SELECT count(*) FROM pg_roles WHERE rolname IN ('ductus_legal_migrator', 'ductus_legal_app')
     AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) = 2;
INSERT INTO chk SELECT 'the legal roles are members of nothing',
  NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member::regrole::text IN ('ductus_legal_migrator', 'ductus_legal_app'));
INSERT INTO chk SELECT 'no ADMIN on a legal role, nobody in the migrator, only logins in the app',
  NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
              WHERE m.roleid::regrole::text IN ('ductus_legal_migrator', 'ductus_legal_app')
                AND (m.admin_option OR m.roleid::regrole::text = 'ductus_legal_migrator' OR NOT r.rolcanlogin));
INSERT INTO chk SELECT 'the app login is a member of ductus_legal_app (and of nothing else legal)',
  (SELECT count(*) FROM pg_auth_members m WHERE m.roleid = 'ductus_legal_app'::regrole AND m.member::regrole::text = :'app_login') = 1;
INSERT INTO chk SELECT 'the helper role is gone',
  NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ductus_legal_helper');
INSERT INTO chk SELECT 'ductus_legal is owned by the migrator',
  (SELECT datdba::regrole::text FROM pg_database WHERE datname = 'ductus_legal') = 'ductus_legal_migrator';
INSERT INTO chk SELECT 'ductus_legal grants only CONNECT to the app, nothing to PUBLIC or anyone else',
  (SELECT coalesce(array_agg(a.grantee::regrole::text || ':' || a.privilege_type || ':' || a.is_grantable ORDER BY 1), '{}')
     FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
     WHERE d.datname = 'ductus_legal' AND a.grantee <> d.datdba AND a.grantee <> 0)
  = ARRAY['ductus_legal_app:CONNECT:false']
  AND NOT EXISTS (SELECT 1 FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
                  WHERE d.datname = 'ductus_legal' AND a.grantee = 0);
SELECT CASE WHEN ok THEN 'ok      ' ELSE 'NOT OK  ' END || name AS provjera FROM chk;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM chk WHERE NOT ok OR ok IS NULL) THEN RAISE EXCEPTION 'provjera (owner): a check failed'; END IF;
END $$;
\endif

\if :faza_app
\getenv app_login PRAVNA_APP_LOGIN
-- No temporary table: the app has no TEMPORARY right (that is one of the checks).
SELECT pg_catalog.set_config('app.login', :'app_login', false) AS x \gset
DO $$
DECLARE
  denied_select boolean := false;
  denied_create boolean := false;
  denied_setrole boolean := false;
  public_acl text[];
  r record;
  failed boolean := false;
BEGIN
  BEGIN PERFORM 1 FROM legal.text_version; EXCEPTION WHEN insufficient_privilege THEN denied_select := true; END;
  BEGIN CREATE TABLE public.pravna_proba (x int); EXCEPTION WHEN insufficient_privilege THEN denied_create := true; END;
  BEGIN SET ROLE ductus_legal_migrator; EXCEPTION WHEN insufficient_privilege THEN denied_setrole := true; END;
  -- The public schema: owner pg_database_owner, USAGE for the app, as 000-roles.sql expects.
  SELECT coalesce(array_agg(entry ORDER BY entry), '{}') INTO public_acl FROM (
    SELECT a.grantee::regrole::text || ': ' || a.privilege_type || CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END AS entry
    FROM pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a WHERE n.nspname = 'public'
    UNION ALL SELECT n.nspowner::regrole::text || ': OWNER' FROM pg_namespace n WHERE n.nspname = 'public') s;
  FOR r IN SELECT * FROM (VALUES
    ('connected as the app login to ductus_legal', session_user = current_setting('app.login') AND current_database() = 'ductus_legal'),
    ('the login reaches ductus_legal_app by membership', pg_has_role(session_user, 'ductus_legal_app', 'USAGE')),
    ('the login is not a member of the migrator, has no CREATE or TEMPORARY on the database',
      NOT pg_has_role(session_user, 'ductus_legal_migrator', 'MEMBER') AND NOT has_database_privilege('ductus_legal', 'CREATE')
      AND NOT has_database_privilege('ductus_legal', 'TEMPORARY')),
    ('public schema: exactly pg_database_owner and USAGE for the app',
      public_acl = ARRAY['ductus_legal_app: USAGE', 'pg_database_owner: CREATE', 'pg_database_owner: OWNER', 'pg_database_owner: USAGE']),
    ('legal.text_version: RLS enabled and forced, owned by the migrator',
      (SELECT c.relrowsecurity AND c.relforcerowsecurity AND c.relowner::regrole::text = 'ductus_legal_migrator'
       FROM pg_class c WHERE c.oid = 'legal.text_version'::regclass)),
    ('the app may resolve names in schema legal', has_schema_privilege('legal', 'USAGE')),
    ('SELECT on legal.text_version is refused to the app (the RPC of DAN-848 comes later)', denied_select),
    ('CREATE TABLE in public is refused to the app', denied_create),
    ('SET ROLE ductus_legal_migrator is refused to the app login', denied_setrole)
  ) AS t(name, ok) LOOP
    RAISE NOTICE '% %', CASE WHEN r.ok THEN 'ok     ' ELSE 'NOT OK ' END, r.name;
    IF NOT coalesce(r.ok, false) THEN failed := true; END IF;
  END LOOP;
  IF failed THEN RAISE EXCEPTION 'provjera (app): a check failed'; END IF;
END $$;
\endif
