-- KONZ-ZAPIS-SRV: public.action_record, the one record form of the operator
-- console (20261118040000), and its chain head. This file holds their rows of
-- the access matrix (role x right, read from the catalogue: the writer only
-- INSERTs its columns, the reader holds nothing but EXECUTE on the two read
-- functions, nobody else holds a right), the closed lists (a code outside a
-- list, text where an id goes, an account action without its request, a
-- login or access event without its session: refused), the refusals of
-- UPDATE, DELETE and TRUNCATE for every role and a superuser, the chain (a
-- changed row is reported by action_record_chain_verify) and the operator's
-- windowed read. Section 8 is KONZ-UREDJAJ-SRV (20261118050000): the device
-- label next to the session, its rule and its place in the digest. Rows other runs left may be there: the rows of this file are
-- those after the last seq found.
--
-- The search path and the guard against planted functions are those of
-- 000-rls-everywhere.sql. The file rolls back, so nothing stays.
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



SELECT plan(80);

CREATE TABLE pg_temp.found_before AS SELECT coalesce(max(seq), 0) AS seq FROM public.action_record;
GRANT SELECT ON pg_temp.found_before TO PUBLIC;

CREATE FUNCTION pg_temp.try_as(who text, sql text, replica boolean DEFAULT false) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    IF replica THEN SET LOCAL session_replication_role = replica; END IF;
    IF who IS NOT NULL THEN EXECUTE pg_catalog.format('SET LOCAL ROLE %I', who); END IF;
    EXECUTE sql;
    RESET ROLE;
    SET LOCAL session_replication_role = origin;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
  END;
END
$$;

CREATE VIEW pg_temp.record_right AS
  SELECT DISTINCT r.rolname || ': ' || t.relname || ' ' || p.privilege
         || CASE WHEN g.rolname = r.rolname THEN '' ELSE ' via ' || g.rolname END AS found
  FROM (SELECT x.oid, x.rolname::text FROM pg_catalog.pg_roles x
        WHERE NOT x.rolsuper AND x.rolname NOT LIKE 'pg\_%'
        UNION ALL SELECT 0, 'public') AS r (oid, rolname)
  JOIN LATERAL (SELECT y.rolname::text FROM pg_catalog.pg_roles y
                WHERE r.oid = 0 AND y.oid = 0
                   OR r.oid <> 0 AND pg_has_role(r.oid, y.oid, 'MEMBER')
                UNION ALL SELECT 'public' WHERE r.oid = 0) AS g (rolname) ON true
  CROSS JOIN unnest(ARRAY['action_record', 'action_record_chain_head']) AS t (relname)
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
              || CASE WHEN current_setting('server_version_num')::int >= 170000
                      THEN ARRAY['MAINTAIN'] ELSE '{}'::text[] END) AS p (privilege)
  WHERE has_table_privilege(g.rolname, ('public.' || t.relname)::regclass, p.privilege)
     OR (p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
         AND has_any_column_privilege(g.rolname, ('public.' || t.relname)::regclass, p.privilege));

CREATE TABLE pg_temp.expected_record_right (found text PRIMARY KEY);
INSERT INTO pg_temp.expected_record_right VALUES
  ('ductus_logs_migrator: action_record SELECT'), ('ductus_logs_migrator: action_record INSERT'),
  ('ductus_logs_migrator: action_record REFERENCES'), ('ductus_logs_migrator: action_record TRIGGER'),
  ('ductus_logs_writer: action_record INSERT'),
  ('ductus_logs_migrator: action_record_chain_head SELECT'), ('ductus_logs_migrator: action_record_chain_head UPDATE'),
  ('ductus_logs_migrator: action_record_chain_head REFERENCES'), ('ductus_logs_migrator: action_record_chain_head TRIGGER');
INSERT INTO pg_temp.expected_record_right
  SELECT 'ductus_logs_migrator: ' || t || ' MAINTAIN'
  FROM unnest(ARRAY['action_record', 'action_record_chain_head']) t
  WHERE current_setting('server_version_num')::int >= 170000;
CREATE VIEW pg_temp.record_drift AS
  (SELECT '+' || x.found AS found FROM (
     SELECT found FROM pg_temp.record_right EXCEPT SELECT found FROM pg_temp.expected_record_right) x)
  UNION ALL
  (SELECT '-' || x.found FROM (
     SELECT found FROM pg_temp.expected_record_right EXCEPT SELECT found FROM pg_temp.record_right) x);

-- 1. Shape, owner, RLS, policies, rights, triggers.
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118040000'),
  'the action record migration is in the ledger');
SELECT is(
  (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                     || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END, ', ' ORDER BY a.attnum)
   FROM pg_attribute a WHERE a.attrelid = 'public.action_record'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
  'id bigint not null, at timestamp with time zone not null, actor_kind text not null, actor_id uuid, '
  || 'actor_role text, system_job text, action text not null, subject_kind text not null, subject_id text, '
  || 'request_id uuid, session_id uuid, seq bigint not null, prev_hash bytea not null, hash bytea not null, '
  || 'device_label uuid',
  'action_record: who, what, to what, when and from where, as ids, codes and a time only, and the chain');
SELECT is((SELECT string_agg(relowner::regrole::text, ',' ORDER BY relname) FROM pg_class
           WHERE oid IN ('public.action_record'::regclass, 'public.action_record_chain_head'::regclass)),
  'ductus_logs_migrator,ductus_logs_migrator', 'the migrator owns both tables');
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
           WHERE oid IN ('public.action_record'::regclass, 'public.action_record_chain_head'::regclass)),
  'RLS is enabled and forced on both tables');
SELECT set_eq(
  $$ SELECT polname || ' ' || polcmd::text || ' '
            || array_to_string(ARRAY(SELECT r::regrole::text FROM unnest(polroles) r ORDER BY 1), ',')
     FROM pg_policy WHERE polrelid IN ('public.action_record'::regclass, 'public.action_record_chain_head'::regclass) $$,
  ARRAY['action_record_append a ductus_logs_writer', 'action_record_owner_read r ductus_logs_migrator',
        'action_record_chain_head_chain_read r ductus_logs_migrator',
        'action_record_chain_head_chain_move w ductus_logs_migrator'],
  'policies: INSERT for the writer, SELECT for the owner; the head moves only as the owner (the insert trigger)');
SELECT is_empty('SELECT found FROM pg_temp.record_drift',
  'the access matrix: the writer only INSERTs, the reader and the retention role hold nothing on either table, the owner has no UPDATE, DELETE or TRUNCATE of a record, nobody else holds a right');
SELECT set_eq(
  $$ SELECT a.attname::text FROM pg_attribute a
     WHERE a.attrelid = 'public.action_record'::regclass AND a.attnum > 0
       AND has_column_privilege('ductus_logs_writer', 'public.action_record'::regclass, a.attnum, 'INSERT') $$,
  ARRAY['actor_kind', 'actor_id', 'actor_role', 'system_job', 'action', 'subject_kind', 'subject_id',
        'request_id', 'session_id', 'device_label'],
  'the writer may INSERT only the columns of the record, never id, at or the chain');
SELECT set_eq(
  $$ SELECT c.relname || '.' || t.tgname || ' ' || t.tgenabled::text || ' ' || t.tgtype::text
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE t.tgrelid IN ('public.action_record'::regclass, 'public.action_record_chain_head'::regclass)
       AND NOT t.tgisinternal $$,
  ARRAY['action_record.action_record_no_change A 27', 'action_record.action_record_no_truncate A 34',
        'action_record.action_record_chain A 7',
        'action_record_chain_head.action_record_chain_head_guard A 31',
        'action_record_chain_head.action_record_chain_head_no_truncate A 34'],
  'every trigger fires ALWAYS: the refusals, the chain and the guard of the head');
SELECT set_eq(
  $$ SELECT p.proname || ' ' || has_function_privilege('ductus_logs_reader', p.oid, 'EXECUTE')::text
            || ' ' || has_function_privilege('ductus_logs_writer', p.oid, 'EXECUTE')::text
            || ' ' || has_function_privilege('ductus_logs_retention', p.oid, 'EXECUTE')::text
            || ' ' || p.prosecdef::text
     FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE '%action_record%' $$,
  ARRAY['action_record_refuse_change false false false false', 'action_record_digest false false false false',
        'action_record_body false false false false', 'action_record_chain false false false true',
        'action_record_chain_head_guard false false false false',
        'action_record_chain_verify true false false true', 'operator_action_records true false false true',
        -- KONZ-CITANJE-SRV (20261118110000): the scoped read, held in 080-action-record-scoped-read.sql.
        'scoped_action_records true false false true'],
  'only the reader executes, and only the three reads; the chain trigger and the reads run as the owner');

-- 2. The writer appends; the database gives the time and the chain.
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id, session_id)
  VALUES ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'app_state_changed', 'app_state_change',
          '7', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1'),
         ('account', '00000000-0000-4000-8000-0000000000a2', 'student', 'login_succeeded', 'session',
          '00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000d2');
  INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind)
  VALUES ('system', 'chain_check', 'job_completed', 'none') $$),
  'ok', 'the writer appends an operator action, a login and a job of the system');
SELECT is((SELECT array_agg(action ORDER BY seq) FROM public.action_record WHERE seq > (SELECT seq FROM pg_temp.found_before)),
  ARRAY['app_state_changed', 'login_succeeded', 'job_completed'], 'the three rows are there, in seq order');
SELECT ok((SELECT bool_and(at <= clock_timestamp()) AND count(DISTINCT seq) = 3 FROM public.action_record
           WHERE seq > (SELECT seq FROM pg_temp.found_before)),
  'the database gives each row its time and place in the chain');
SELECT is(pg_temp.try_as('ductus_logs_reader',
  $$ DO $d$ BEGIN
       IF EXISTS (SELECT 1 FROM public.action_record_chain_verify()) THEN
         RAISE EXCEPTION 'chain broken' USING ERRCODE = 'P0001';
       END IF;
     END $d$ $$), 'ok', 'the reader verifies the chain and finds no break');

-- 3. What the writer cannot give.
SELECT is(pg_temp.try_as('ductus_logs_writer', w.sql), w.code, 'the writer is refused: ' || w.sql)
FROM (VALUES
  ('SELECT 1 FROM public.action_record', '42501'),
  ('SELECT * FROM public.action_record_chain_head', '42501'),
  ('SELECT * FROM public.action_record_chain_verify()', '42501'),
  ('INSERT INTO public.action_record (at, actor_kind, system_job, action, subject_kind) VALUES (''1999-01-01'', ''system'', ''backup'', ''job_completed'', ''none'')', '42501'),
  ('INSERT INTO public.action_record (seq, actor_kind, system_job, action, subject_kind) VALUES (1, ''system'', ''backup'', ''job_completed'', ''none'')', '42501'),
  ('INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind) VALUES (''system'', ''backup'', ''job_completed'', ''none'') RETURNING seq', '42501'),
  ('UPDATE public.action_record_chain_head SET seq = seq + 1', '42501')
) w (sql, code);

-- 4. The closed lists and the rules of a record: no free text has a place.
CREATE TABLE pg_temp.bad (why text, sql text, code text);
INSERT INTO pg_temp.bad VALUES
  ('free text as the action',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'promijenio stanje aplikacije', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a role outside the list',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'superuser', 'log_read', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a subject kind outside the list',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'log_read', 'oib', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an e-mail where the account id goes',
   $$ ('account', 'ana.izmisljena@primjer.invalid', 'operator', 'log_read', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '22P02'),
  ('an OIB where the account id goes',
   $$ ('account', '12345678903', 'operator', 'log_read', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '22P02'),
  ('a number as the id of an account',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'sessions_viewed', 'account', '12345678903', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a name as the subject id',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'sessions_viewed', 'account', 'Ana Izmišljena', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an upper-case uuid as the subject id',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'sessions_viewed', 'account', '00000000-0000-4000-8000-0000000000B1', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a uuid as the id of a change of the application state',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'app_state_changed', 'app_state_change', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a login without its session',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'student', 'login_succeeded', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an access event without its session',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'teacher', 'access_denied', 'work', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an account action without its request',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'log_read', 'none', NULL, NULL, NULL) $$, '23514'),
  ('an account without its role',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', NULL, 'log_read', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an account completing a job',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'job_completed', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('a subject kind without its id',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'sessions_viewed', 'institution', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an id with the subject none',
   $$ ('account', '00000000-0000-4000-8000-0000000000a1', 'operator', 'log_read', 'none', '00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514'),
  ('an actor kind outside the list',
   $$ ('person', '00000000-0000-4000-8000-0000000000a1', 'operator', 'log_read', 'none', NULL, '00000000-0000-4000-8000-0000000000c1', NULL) $$, '23514');
SELECT is(pg_temp.try_as('ductus_logs_writer',
  'INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id, session_id) VALUES '
  || b.sql), b.code, 'refused: ' || b.why)
FROM pg_temp.bad b;
SELECT is(pg_temp.try_as('ductus_logs_writer', s.sql), '23514', 'refused: ' || s.why)
FROM (VALUES
  ('a job outside the list', $$ INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind) VALUES ('system', 'cleanup', 'job_completed', 'none') $$),
  ('a system job with an account', $$ INSERT INTO public.action_record (actor_kind, actor_id, system_job, action, subject_kind) VALUES ('system', '00000000-0000-4000-8000-0000000000a1', 'backup', 'job_completed', 'none') $$),
  ('a system job with a session', $$ INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind, session_id) VALUES ('system', 'backup', 'job_completed', 'none', '00000000-0000-4000-8000-0000000000d1') $$),
  ('a system job without its name', $$ INSERT INTO public.action_record (actor_kind, action, subject_kind) VALUES ('system', 'job_completed', 'none') $$)
) s (why, sql);
SELECT is((SELECT count(*)::int FROM public.action_record WHERE seq > (SELECT seq FROM pg_temp.found_before)), 3,
  'no refused record reached the table');
SELECT is((SELECT seq FROM public.action_record_chain_head), (SELECT max(seq) FROM public.action_record),
  'a refused record leaves the head where it was');

-- 5. Append-only for everyone.
CREATE TABLE pg_temp.attempt (who text, sql text, replica boolean, expected text);
INSERT INTO pg_temp.attempt
  SELECT w.who, s.sql, false, '42501'
  FROM unnest(ARRAY['ductus_logs_migrator', 'ductus_logs_writer', 'ductus_logs_reader', 'ductus_logs_retention']) w (who)
  CROSS JOIN unnest(ARRAY['UPDATE public.action_record SET action = ''log_read''',
                          'DELETE FROM public.action_record',
                          'TRUNCATE public.action_record']) s (sql);
INSERT INTO pg_temp.attempt
  SELECT NULL, s.sql, r.replica, '55000'
  FROM unnest(ARRAY['UPDATE public.action_record SET action = ''log_read''',
                    'DELETE FROM public.action_record',
                    'TRUNCATE public.action_record',
                    'UPDATE public.action_record_chain_head SET seq = seq + 1',
                    'DELETE FROM public.action_record_chain_head']) s (sql)
  CROSS JOIN unnest(ARRAY[false, true]) r (replica);
SELECT is(pg_temp.try_as(who, sql, replica), expected,
  coalesce(who, 'the superuser') || CASE WHEN replica THEN ' with session_replication_role = replica' ELSE '' END
  || ' is refused: ' || sql)
FROM pg_temp.attempt ORDER BY who NULLS LAST, replica, sql;

-- 6. The operator's read.
SELECT is(pg_temp.try_as('ductus_logs_reader', w.sql), '22023', 'the read refuses: ' || w.why)
FROM (VALUES
  ('a window of more than 24 hours', $$ SELECT * FROM public.operator_action_records(now() - interval '25 hours', now()) $$),
  ('an empty window', $$ SELECT * FROM public.operator_action_records(now(), now()) $$),
  ('an endless window', $$ SELECT * FROM public.operator_action_records('-infinity', now()) $$),
  ('no window', $$ SELECT * FROM public.operator_action_records(NULL, now()) $$)
) w (why, sql);
SELECT is(pg_temp.try_as('ductus_logs_reader',
  $$ DO $d$ BEGIN
       IF (SELECT array_agg(r.action ORDER BY r.seq) FROM public.operator_action_records(
             clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 minute',
             (SELECT seq FROM pg_temp.found_before)) r)
          IS DISTINCT FROM ARRAY['app_state_changed', 'login_succeeded', 'job_completed'] THEN
         RAISE EXCEPTION 'unexpected rows' USING ERRCODE = 'P0001';
       END IF;
       IF (SELECT count(*) FROM public.operator_action_records(
             clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 minute',
             (SELECT seq FROM pg_temp.found_before) + 2)) <> 1 THEN
         RAISE EXCEPTION 'p_after_seq not honoured' USING ERRCODE = 'P0001';
       END IF;
     END $d$ $$), 'ok', 'the reader reads the window in seq order and goes on after the last seq');
SELECT is((SELECT r.session_id::text || ' ' || r.actor_role FROM public.operator_action_records(
             clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 minute') r
           WHERE r.action = 'login_succeeded' AND r.seq > (SELECT seq FROM pg_temp.found_before)),
  '00000000-0000-4000-8000-0000000000d2 student', 'a login comes out with its account role and session');

-- 7. A change behind the triggers is found by the verification.
ALTER TABLE public.action_record DISABLE TRIGGER action_record_no_change;
UPDATE public.action_record SET subject_id = '8'
 WHERE seq = (SELECT seq FROM pg_temp.found_before) + 1;
ALTER TABLE public.action_record ENABLE ALWAYS TRIGGER action_record_no_change;
SELECT is((SELECT array_agg(v.problem) FROM public.action_record_chain_verify() v),
  ARRAY['hash'], 'a changed subject breaks the digest of its row, and the verification says where');
SELECT is((SELECT v.seq FROM public.action_record_chain_verify() v), (SELECT seq FROM pg_temp.found_before) + 1,
  'the verification names the changed row');

-- 8. KONZ-UREDJAJ-SRV: the device label (20261118050000), issued by the server.
SELECT ok(EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '20261118050000'),
  'the device label migration is in the ledger');
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id,
                                    session_id, device_label)
  VALUES ('account', '00000000-0000-4000-8000-0000000000a3', 'student', 'logout', 'session',
          '00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000c3',
          '00000000-0000-4000-8000-0000000000d3', '00000000-0000-8000-8000-0000000000e3') $$),
  'ok', 'the writer appends a logout with its session and the device label');
CREATE TABLE pg_temp.labelled AS SELECT max(seq) AS seq FROM public.action_record;
GRANT SELECT ON pg_temp.labelled TO PUBLIC;
SELECT is((SELECT r.session_id::text || ' ' || r.device_label::text FROM public.operator_action_records(
             clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 minute',
             (SELECT seq FROM pg_temp.labelled) - 1) r),
  '00000000-0000-4000-8000-0000000000d3 00000000-0000-8000-8000-0000000000e3',
  'the operator reads the device next to the session, as the last column');
SELECT ok(NOT EXISTS (SELECT 1 FROM public.action_record_chain_verify() v WHERE v.seq = (SELECT seq FROM pg_temp.labelled)),
  'the labelled row verifies in the chain');
SELECT is((SELECT array_agg(public.action_record_body(r) ? 'deviceLabel' ORDER BY r.seq) FROM public.action_record r
           WHERE r.seq > (SELECT seq FROM pg_temp.found_before)),
  ARRAY[false, false, false, true],
  'the digest covers the label only where there is one, so rows written before it keep their digest');
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind, device_label)
  VALUES ('system', 'backup', 'job_completed', 'none', '00000000-0000-8000-8000-0000000000e4') $$),
  '23514', 'refused: a job of the system with a device label (only an account acts from a device)');
ALTER TABLE public.action_record DISABLE TRIGGER action_record_no_change;
UPDATE public.action_record SET device_label = '00000000-0000-8000-8000-0000000000e5'
 WHERE seq = (SELECT seq FROM pg_temp.labelled);
ALTER TABLE public.action_record ENABLE ALWAYS TRIGGER action_record_no_change;
SELECT is((SELECT array_agg(v.problem) FROM public.action_record_chain_verify() v WHERE v.seq = (SELECT seq FROM pg_temp.labelled)),
  ARRAY['hash'], 'a swapped device label breaks the digest of its row');

SELECT * FROM finish();
ROLLBACK;
