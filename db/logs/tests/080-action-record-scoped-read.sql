-- KONZ-CITANJE-SRV: public.scoped_action_records (20261118110000), the
-- reads of the action record over a scope the main database gives
-- (app.action_log_scope). This file holds who may execute it (the reader
-- only), what it refuses (an unknown view, a missing scope, a NULL in a
-- scope, a window that is not finite, empty or longer than 31 days), and
-- what each view shows and masks over one invented set of rows:
--   institution: staff of the institution and the system, never an action
--     taken as a student, never another institution's staff or a job on
--     another institution;
--   course: staff and system on the course, its assignments and works, no student, no
--     refusal, no request or session id;
--   own: the reader's own logins and sessions and what others did to its
--     account, sessions and works; another student unnamed, no refusal, no
--     request id, a session id only for its own events.
-- It also holds the subject kind `course` in the closed list, and that the
-- institution's view leaves out sessions_viewed on an account (20261118120000). Rows other
-- runs left may be there: the rows of this file are those after the last seq
-- found. The file rolls back, so nothing stays.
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

SELECT plan(22);

CREATE TABLE pg_temp.found_before AS SELECT coalesce(max(seq), 0) AS seq FROM public.action_record;
GRANT SELECT ON pg_temp.found_before TO PUBLIC;

CREATE FUNCTION pg_temp.try_as(who text, sql text) RETURNS text
  LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE pg_catalog.format('SET LOCAL ROLE %I', who);
    EXECUTE sql;
    RESET ROLE;
    RETURN 'ok';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLSTATE;
  END;
END
$$;

-- Invented ids. Accounts: b1 the student who reads her own view, b2 another
-- student (a peer reviewer), b3 a teacher, b4 an administrator, b5 staff of
-- another institution. e1 the institution, e2 another. f1 the course, f2 a
-- work of b1 in it, f3 a work outside, a1 an assignment of f1. d1 a session of b1, d3 of b3, d4 of b4.
CREATE FUNCTION pg_temp.id(suffix text) RETURNS uuid
  LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-4000-8000-0000000000' || suffix)::uuid $$;

-- 1. Only the reader executes it.
SELECT set_eq(
  $$ SELECT r || ' ' || has_function_privilege(r,
       'public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)', 'EXECUTE')::text
     FROM unnest(ARRAY['ductus_logs_reader', 'ductus_logs_writer', 'ductus_logs_retention']) r $$,
  ARRAY['ductus_logs_reader true', 'ductus_logs_writer false', 'ductus_logs_retention false'],
  'only the reader executes the scoped read');
SELECT is((SELECT p.prosecdef FROM pg_proc p WHERE p.oid =
  'public.scoped_action_records(text, uuid, uuid[], text[], timestamptz, timestamptz, bigint)'::regprocedure),
  true, 'the scoped read runs as the owner');

-- 2. The rows, appended by the writer (course is now a subject kind).
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id, session_id)
  VALUES
   ('account', pg_temp.id('b1'), 'student', 'login_succeeded', 'session', pg_temp.id('d1')::text, pg_temp.id('c1'), pg_temp.id('d1')),
   ('account', pg_temp.id('b1'), 'student', 'access_denied', 'work', pg_temp.id('f2')::text, pg_temp.id('c2'), pg_temp.id('d1')),
   ('account', pg_temp.id('b3'), 'teacher', 'work_read', 'work', pg_temp.id('f2')::text, pg_temp.id('c3'), pg_temp.id('d3')),
   ('account', pg_temp.id('b2'), 'student', 'work_read', 'work', pg_temp.id('f2')::text, pg_temp.id('c4'), pg_temp.id('d2')),
   ('account', pg_temp.id('b4'), 'institution_admin', 'session_revoked', 'session', pg_temp.id('d1')::text, pg_temp.id('c5'), pg_temp.id('d4')),
   ('account', pg_temp.id('b3'), 'teacher', 'log_read', 'course', pg_temp.id('f1')::text, pg_temp.id('c6'), NULL),
   ('account', pg_temp.id('b4'), 'institution_admin', 'log_read', 'institution', pg_temp.id('e1')::text, pg_temp.id('c7'), NULL),
   ('account', pg_temp.id('b5'), 'institution_admin', 'log_read', 'institution', pg_temp.id('e2')::text, pg_temp.id('c8'), NULL),
   ('account', pg_temp.id('b3'), 'teacher', 'work_read', 'work', pg_temp.id('f3')::text, pg_temp.id('c9'), pg_temp.id('d3')),
   ('account', pg_temp.id('b1'), 'student', 'work_read', 'work', pg_temp.id('f2')::text, pg_temp.id('ca'), pg_temp.id('d1'));
  INSERT INTO public.action_record (actor_kind, system_job, action, subject_kind, subject_id)
  VALUES ('system', 'chain_check', 'job_completed', 'none', NULL),
         ('system', 'backup', 'job_completed', 'institution', pg_temp.id('e2')::text);
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id)
  VALUES ('account', pg_temp.id('b3'), 'teacher', 'log_read', 'assignment', pg_temp.id('a1')::text, pg_temp.id('cc')) $$),
  'ok', 'the writer appends thirteen invented rows, on a course and on an assignment too');
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id)
  VALUES ('account', pg_temp.id('b3'), 'teacher', 'log_read', 'kolegij', pg_temp.id('f1')::text, pg_temp.id('cb')) $$),
  '23514', 'a subject kind outside the list is still refused');

CREATE TABLE pg_temp.window_args AS SELECT clock_timestamp() - interval '1 hour' AS f,
  clock_timestamp() + interval '1 minute' AS t, (SELECT seq FROM pg_temp.found_before) AS after;

-- What a view returns, one text per row in seq order:
-- action actor role subject request? session.
CREATE FUNCTION pg_temp.seen(p_view text, p_viewer uuid, p_accounts uuid[], p_subjects text[]) RETURNS text[]
  LANGUAGE sql AS $$
  SELECT coalesce(array_agg(r.action || ' ' || coalesce(pg_catalog.right(r.actor_id::text, 2), '-')
                            || ' ' || coalesce(r.actor_role, r.system_job)
                            || ' ' || r.subject_kind || ':' || coalesce(pg_catalog.right(r.subject_id, 2), '-')
                            || ' r' || CASE WHEN r.request_id IS NULL THEN '-' ELSE '+' END
                            || ' s' || coalesce(pg_catalog.right(r.session_id::text, 2), '-')
                            ORDER BY r.seq), '{}')
  FROM pg_temp.window_args w,
       public.scoped_action_records(p_view, p_viewer, p_accounts, p_subjects, w.f, w.t, w.after) r
$$;

-- 3. The institution's view.
SELECT is(pg_temp.seen('institution', pg_temp.id('b4'),
            ARRAY[pg_temp.id('b1'), pg_temp.id('b2'), pg_temp.id('b3'), pg_temp.id('b4')], ARRAY[pg_temp.id('e1')::text]),
  ARRAY['work_read b3 teacher work:f2 r+ sd3', 'session_revoked b4 institution_admin session:d1 r+ sd4',
        'log_read b3 teacher course:f1 r+ s-', 'log_read b4 institution_admin institution:e1 r+ s-',
        'work_read b3 teacher work:f3 r+ sd3', 'job_completed - chain_check none:- r- s-',
        'log_read b3 teacher assignment:a1 r+ s-'],
  'the institution sees its staff and the system, never a student''s action, another institution''s staff or job');

-- 4. The course's view.
SELECT is(pg_temp.seen('course', pg_temp.id('b3'), '{}',
            ARRAY[pg_temp.id('f1')::text, pg_temp.id('a1')::text, pg_temp.id('f2')::text]),
  ARRAY['work_read b3 teacher work:f2 r- s-', 'log_read b3 teacher course:f1 r- s-',
        'log_read b3 teacher assignment:a1 r- s-'],
  'the course sees staff on the course and its works, no student, no refusal, no request or session id');

-- 5. The own view.
SELECT is(pg_temp.seen('own', pg_temp.id('b1'), ARRAY[pg_temp.id('b1')],
            ARRAY[pg_temp.id('d1')::text, pg_temp.id('f2')::text]),
  ARRAY['login_succeeded b1 student session:d1 r- sd1', 'work_read b3 teacher work:f2 r- s-',
        'work_read - student work:f2 r- s-', 'session_revoked b4 institution_admin session:d1 r- s-'],
  'the own view: own login with its session, who opened the work (another student unnamed), who revoked a session; no refusal, no own read');
SELECT is(pg_temp.seen('own', pg_temp.id('b2'), ARRAY[pg_temp.id('b2')], '{}'),
  '{}'::text[], 'another student sees nothing of the first one''s work, nor its own read of it');
SELECT is(pg_temp.seen('course', pg_temp.id('b3'), '{}', '{}'),
  '{}'::text[], 'an empty scope shows nothing');

-- 6. The page goes on after the last seq.
SELECT is((SELECT count(*)::int FROM pg_temp.window_args w, public.scoped_action_records('institution', pg_temp.id('b4'),
            ARRAY[pg_temp.id('b3'), pg_temp.id('b4')], ARRAY[pg_temp.id('e1')::text], w.f, w.t, w.after + 5) r),
  5, 'p_after_seq is honoured');

-- 7. What it refuses.
SELECT is(pg_temp.try_as('ductus_logs_reader', w.sql), '22023', 'the read refuses: ' || w.why)
FROM (VALUES
  ('an unknown view', $$ SELECT * FROM public.scoped_action_records('all', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', now() - interval '1 hour', now()) $$),
  ('no reader', $$ SELECT * FROM public.scoped_action_records('own', NULL, '{}', '{}', now() - interval '1 hour', now()) $$),
  ('no scope', $$ SELECT * FROM public.scoped_action_records('course', '00000000-0000-4000-8000-0000000000b1', '{}', NULL, now() - interval '1 hour', now()) $$),
  ('a NULL in the scope', $$ SELECT * FROM public.scoped_action_records('institution', '00000000-0000-4000-8000-0000000000b1', ARRAY[NULL::uuid], '{}', now() - interval '1 hour', now()) $$),
  ('a window of more than 31 days', $$ SELECT * FROM public.scoped_action_records('own', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', now() - interval '31 days 1 second', now()) $$),
  ('an empty window', $$ SELECT * FROM public.scoped_action_records('own', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', now(), now()) $$),
  ('an endless window', $$ SELECT * FROM public.scoped_action_records('own', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', '-infinity', now()) $$)
) w (why, sql);
SELECT is(pg_temp.try_as('ductus_logs_reader',
  $$ SELECT * FROM public.scoped_action_records('own', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', now() - interval '31 days', now()) $$),
  'ok', 'a window of exactly 31 days is read');
SELECT is(pg_temp.try_as('ductus_logs_writer',
  $$ SELECT * FROM public.scoped_action_records('own', '00000000-0000-4000-8000-0000000000b1', '{}', '{}', now() - interval '1 hour', now()) $$),
  '42501', 'the writer may not read');

-- 8. KONZ-PREGLED-VIDLJIV-SRV (logs 20261118120000, owner decision of 11 Dec
-- 2026): a live sessions read leaves sessions_viewed on the institution and on
-- each account it showed. The institution's view keeps the read and never the
-- rows on an account; the account still sees the row about it in its own view.
CREATE TABLE pg_temp.read_before AS SELECT max(seq) AS seq FROM public.action_record;
SELECT is(pg_temp.try_as('ductus_logs_writer', $$
  INSERT INTO public.action_record (actor_kind, actor_id, actor_role, action, subject_kind, subject_id, request_id)
  VALUES ('account', pg_temp.id('b4'), 'institution_admin', 'sessions_viewed', 'institution', pg_temp.id('e1')::text, pg_temp.id('cd')),
         ('account', pg_temp.id('b4'), 'institution_admin', 'sessions_viewed', 'account', pg_temp.id('b1')::text, pg_temp.id('cd')),
         ('account', pg_temp.id('b4'), 'institution_admin', 'sessions_viewed', 'account', pg_temp.id('b3')::text, pg_temp.id('cd')) $$),
  'ok', 'the writer appends one live sessions read and its rows on two accounts');
SELECT is((SELECT array_agg(r.action || ' ' || r.subject_kind || ':' || pg_catalog.right(r.subject_id, 2) ORDER BY r.seq)
             FROM pg_temp.window_args w, pg_temp.read_before b,
                  public.scoped_action_records('institution', pg_temp.id('b4'),
                    ARRAY[pg_temp.id('b1'), pg_temp.id('b3'), pg_temp.id('b4')], ARRAY[pg_temp.id('e1')::text],
                    w.f, w.t, b.seq) r),
  ARRAY['sessions_viewed institution:e1'],
  'the institution''s view shows the read, never sessions_viewed on an account');
SELECT is((SELECT array_agg(r.action || ' ' || r.subject_kind || ':' || pg_catalog.right(r.subject_id, 2) ORDER BY r.seq)
             FROM pg_temp.window_args w, pg_temp.read_before b,
                  public.scoped_action_records('own', pg_temp.id('b1'), ARRAY[pg_temp.id('b1')], '{}', w.f, w.t, b.seq) r),
  ARRAY['sessions_viewed account:b1'],
  'the account still sees, in its own view, the read of its sessions');

SELECT * FROM finish();ROLLBACK;
