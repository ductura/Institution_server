-- EVID-ULOGE-BAZE (logs migration 20261118030000): the owner of the logs
-- database stays apart from the process roles, and
-- public.log_owner_separation_problems() finds every break of that, each
-- made and taken back inside this transaction. The search path and the guard
-- against planted functions are those of 000-rls-everywhere.sql. The file
-- rolls back, so nothing stays.
BEGIN;
-- Nothing below resolves through the caller's search path: "$user" or any
-- schema before pgTAP's could hold a planted is_empty, ok or operator. The
-- path is pg_catalog, pg_temp (so the helper views below, which are also
-- named with pg_temp., come before anything in pgTAP's schema), then the
-- schema pgTAP lives in, and nothing else. pg_temp is never searched for
-- functions or operators.
SET LOCAL search_path TO pg_catalog, pg_temp;
CREATE EXTENSION IF NOT EXISTS pgtap SCHEMA public;
SET LOCAL lc_messages TO 'C';
-- pgTAP's schema can also hold objects that are not pgTAP's (the migrator
-- owns each database and may create in public): a function there that is not
-- part of an extension and carries the name of a pgTAP or pg_catalog
-- function, or any such operator, could change what the assertions compute.
-- This raises rather than asserts, as a planted object could bend the
-- assertion itself.
DO $$
DECLARE
  tap_schema name;
  planted text;
BEGIN
  SELECT n.nspname INTO STRICT tap_schema
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
  WHERE e.extname OPERATOR(pg_catalog.=) 'pgtap';
  PERFORM pg_catalog.set_config('search_path', pg_catalog.format('pg_catalog, pg_temp, %I', tap_schema), true);

  SELECT pg_catalog.string_agg(x.found, ', ') INTO planted FROM (
    SELECT p.oid::pg_catalog.regprocedure::text AS found FROM pg_catalog.pg_proc p
    WHERE p.pronamespace OPERATOR(pg_catalog.=) ANY (pg_catalog.current_schemas(false)::pg_catalog.regnamespace[])
      AND p.pronamespace OPERATOR(pg_catalog.<>) 'pg_catalog'::pg_catalog.regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) p.oid AND d.deptype OPERATOR(pg_catalog.=) 'e')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc q
                  WHERE q.proname OPERATOR(pg_catalog.=) p.proname
                    AND (q.pronamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
                         OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                                    WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                                      AND d.objid OPERATOR(pg_catalog.=) q.oid
                                      AND d.deptype OPERATOR(pg_catalog.=) 'e')))
    UNION ALL
    SELECT o.oid::pg_catalog.regoperator::text FROM pg_catalog.pg_operator o
    WHERE o.oprnamespace OPERATOR(pg_catalog.=) ANY (pg_catalog.current_schemas(false)::pg_catalog.regnamespace[])
      AND o.oprnamespace OPERATOR(pg_catalog.<>) 'pg_catalog'::pg_catalog.regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
                        AND d.objid OPERATOR(pg_catalog.=) o.oid AND d.deptype OPERATOR(pg_catalog.=) 'e')
  ) x;
  IF planted IS NOT NULL THEN
    RAISE EXCEPTION 'a function or operator beside pgTAP shadows pgTAP or pg_catalog: %', planted;
  END IF;
END
$$;



SELECT plan(19);

SELECT is_empty($$ SELECT * FROM public.log_owner_separation_problems() $$,
  'the separation holds on a migrated database');
SELECT ok(p.prosecdef IS FALSE AND p.proowner = 'ductus_logs_migrator'::regrole
    AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'],
  'the check is an invoker function of the migrator with a pinned search_path')
  FROM pg_proc p WHERE p.oid = 'public.log_owner_separation_problems()'::regprocedure;
SELECT is(
  (SELECT array_agg(r ORDER BY r) FROM unnest(ARRAY['ductus_logs_writer', 'ductus_logs_reader',
     'ductus_logs_retention', 'public']) r
    WHERE has_function_privilege(r, 'public.log_owner_separation_problems()', 'EXECUTE')),
  ARRAY['ductus_logs_reader'::text], 'only the reader (the nightly check) executes it');
SELECT is((SELECT count(*)::integer FROM (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname IN ('log_entry', 'log_chain_head', 'log_chain_base', 'metric_sample')) x),
  4, 'the checked tables are there');

CREATE ROLE ductus_test_logs_login LOGIN;
GRANT ductus_logs_writer TO ductus_test_logs_login WITH INHERIT TRUE, SET FALSE;
SELECT is_empty($$ SELECT * FROM public.log_owner_separation_problems() $$,
  'a login of the writer alone is no problem');
GRANT ductus_logs_migrator TO ductus_test_logs_login WITH INHERIT FALSE, SET TRUE;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_logs_login'::text) $$,
  'a writer login that may become the owner is found');
REVOKE ductus_logs_migrator FROM ductus_test_logs_login;

CREATE ROLE ductus_test_logs_middle NOLOGIN;
CREATE ROLE ductus_test_logs_reader_login LOGIN;
GRANT ductus_logs_reader TO ductus_test_logs_middle WITH INHERIT FALSE, SET TRUE;
GRANT ductus_test_logs_middle TO ductus_test_logs_reader_login WITH INHERIT TRUE, SET FALSE;
ALTER ROLE ductus_test_logs_reader_login BYPASSRLS;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_logs_reader_login'::text) $$,
  'a reader login through a middle role that bypasses RLS is found');
ALTER ROLE ductus_test_logs_reader_login NOBYPASSRLS;

CREATE ROLE ductus_test_logs_admin LOGIN;
GRANT ductus_logs_retention TO ductus_test_logs_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
GRANT ductus_logs_migrator TO ductus_test_logs_admin WITH INHERIT TRUE, SET FALSE;
SELECT is_empty($$ SELECT * FROM public.log_owner_separation_problems() $$,
  'an ADMIN-only membership of a process role does not make a process');

ALTER TABLE public.log_entry ENABLE TRIGGER log_entry_no_change;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('trigger_not_always'::text, 'log_entry.log_entry_no_change'::text) $$,
  'a trigger back on ORIGIN is found');
ALTER TABLE public.log_entry ENABLE ALWAYS TRIGGER log_entry_no_change;

DROP TRIGGER log_entry_no_change ON public.log_entry;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('trigger_missing'::text, 'log_entry.log_entry_no_change'::text) $$,
  'a dropped append-only trigger is found');
CREATE TRIGGER log_entry_no_change AFTER INSERT ON public.log_entry
  FOR EACH ROW EXECUTE FUNCTION public.log_entry_refuse_change();
ALTER TABLE public.log_entry ENABLE ALWAYS TRIGGER log_entry_no_change;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('trigger_changed'::text, 'log_entry.log_entry_no_change'::text) $$,
  'an append-only trigger made again for other events is found');
DROP TRIGGER log_entry_no_change ON public.log_entry;
CREATE TRIGGER log_entry_no_change BEFORE UPDATE OR DELETE ON public.log_entry
  FOR EACH ROW EXECUTE FUNCTION public.log_entry_refuse_change();
ALTER TABLE public.log_entry ENABLE ALWAYS TRIGGER log_entry_no_change;
SELECT is_empty($$ SELECT * FROM public.log_owner_separation_problems() $$,
  'the trigger made again as the migrations made it is no problem');

GRANT TRIGGER ON public.log_entry TO ductus_logs_writer;
GRANT TRUNCATE ON public.metric_sample TO ductus_logs_retention;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_table_privilege'::text, 'ductus_logs_retention.metric_sample'::text),
            ('process_table_privilege', 'ductus_logs_writer.log_entry'),
            ('process_table_privilege', 'ductus_test_logs_login.log_entry') $$,
  'TRIGGER or TRUNCATE of a process role is found, on its login too');
REVOKE TRIGGER ON public.log_entry FROM ductus_logs_writer;
REVOKE TRUNCATE ON public.metric_sample FROM ductus_logs_retention;
GRANT TRIGGER ON public.log_chain_head TO ductus_test_logs_login;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_table_privilege'::text, 'ductus_test_logs_login.log_chain_head'::text) $$,
  'TRIGGER granted to a writer login directly is found');
REVOKE TRIGGER ON public.log_chain_head FROM ductus_test_logs_login;

GRANT SET ON PARAMETER session_replication_role TO ductus_logs_writer;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_replication_role'::text, 'ductus_logs_writer'::text),
            ('process_replication_role', 'ductus_test_logs_login') $$,
  'a process role that may set session_replication_role is found, with its login');
REVOKE SET ON PARAMETER session_replication_role FROM ductus_logs_writer;
GRANT SET ON PARAMETER session_replication_role TO ductus_test_logs_login;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('process_replication_role'::text, 'ductus_test_logs_login'::text) $$,
  'a writer login that may set session_replication_role itself is found');
REVOKE SET ON PARAMETER session_replication_role FROM ductus_test_logs_login;

ALTER TABLE public.metric_sample OWNER TO ductus_logs_reader;
SELECT results_eq($$ SELECT * FROM public.log_owner_separation_problems() $$,
  $$ VALUES ('owner'::text, 'metric_sample'::text), ('owner', 'metric_sample_id_seq'),
            ('process_table_privilege', 'ductus_logs_reader.metric_sample') $$,
  'a table of another owner is found, with its sequence and the owner''s own rights');
ALTER TABLE public.metric_sample OWNER TO ductus_logs_migrator;

SELECT is_empty($$ SELECT * FROM public.log_owner_separation_problems() $$,
  'the separation holds again once every break is taken back');
SELECT is(
  (SELECT pg_catalog.count(*)::integer FROM public.log_owner_separation_problems()), 0,
  'the nightly check reads zero');

SELECT * FROM finish();
ROLLBACK;
