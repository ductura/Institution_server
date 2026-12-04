-- EVID-ULOGE-BAZE (migration 20261221660000): the evidence owner stays apart
-- from the process logins, and the
-- nightly check (app.worker_record_chain_check) finds a broken separation and
-- a broken segment chain. Synthetic fixtures only; the file rolls back.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- 1. Catalogue.
SELECT is_empty(
  $$ SELECT c.relname || '.' || g.tgname FROM pg_trigger g
       JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'evidence' AND NOT g.tgisinternal AND g.tgenabled = 'D' $$,
  'no trigger on an evidence table is disabled');
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth']) r
      WHERE has_parameter_privilege(r, 'session_replication_role', 'SET') $$,
  'no process group may set session_replication_role, so none can skip the append-only triggers');
SELECT is_empty($$ SELECT * FROM evidence.owner_separation_problems() $$,
  'the separation holds on a migrated database');
SELECT results_eq(
  $$ SELECT p.oid::regprocedure::text COLLATE "default", p.prosecdef,
            p.proowner::regrole::text COLLATE "default", p.proconfig COLLATE "default"
       FROM pg_proc p
      WHERE p.oid IN ('evidence.owner_separation_problems()'::regprocedure,
                      'evidence.segment_chain_problems()'::regprocedure,
                      'app.worker_record_chain_check(timestamptz)'::regprocedure)
      ORDER BY 1 $$,
  $$ VALUES ('app.worker_record_chain_check(timestamp with time zone)', true, 'ductus_evidence', ARRAY['search_path=""']),
            ('evidence.owner_separation_problems()', false, 'ductus_evidence', ARRAY['search_path=""']),
            ('evidence.segment_chain_problems()', true, 'ductus_evidence', ARRAY['search_path=""']) $$,
  'the three functions belong to the evidence owner and pin an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                           'ductus_identity', 'ductus_test_stranger', 'public']) r,
       unnest(ARRAY['evidence.owner_separation_problems()', 'evidence.segment_chain_problems()',
                    'app.worker_record_chain_check(timestamptz)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_worker app.worker_record_chain_check(timestamptz)'],
  'only the worker executes the check, and only through its record');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole,
  'chain_check has forced RLS and the evidence owner')
  FROM pg_class c WHERE c.oid = 'evidence.chain_check'::regclass;
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                           'ductus_identity', 'ductus_test_stranger', 'public']) r,
       unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES']) p
      WHERE has_table_privilege(r, 'evidence.chain_check', p) $$,
  'no role but the owner holds any right on chain_check');
SELECT results_eq(
  $$ SELECT policyname::text COLLATE "default", cmd::text COLLATE "default", roles::text[] COLLATE "default" FROM pg_policies
      WHERE schemaname = 'evidence' AND tablename = 'chain_check' $$,
  $$ VALUES ('evidence_chain_check_owner', 'ALL', ARRAY['ductus_evidence']) $$,
  'chain_check has the owner policy only');

-- 2. Fixtures.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region)
VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64));
RESET ROLE;

-- A package of `n` segments, chained as the acceptance functions chain them.
CREATE FUNCTION pg_temp.chained_package(p_id text, p_n integer) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_prev uuid;
  v_receipt uuid;
  i integer;
BEGIN
  INSERT INTO evidence.package (
    id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
    max_payload_bytes
  ) VALUES (
    p_id, pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-a', 'project-a',
    pg_temp.id('ana'), 'standard-v1', 2097152
  );
  FOR i IN 1..p_n LOOP
    v_receipt := gen_random_uuid();
    INSERT INTO evidence.segment (
      id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from,
      sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at
    ) VALUES (
      'segment-' || i, p_id, pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'synthetic-session',
      2 * i - 1, 2 * i, 2,
      jsonb_build_object('segmentHash', repeat(to_hex(i), 64 / length(to_hex(i))), 'payloadBytes', 10),
      repeat(to_hex(i), 64 / length(to_hex(i))), 10, 'synthetic://' || p_id || '/' || i, now()
    );
    INSERT INTO evidence.receipt (
      id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
      client_request_id, previous_receipt_id, payload_sha256, descriptor, receipt_payload, status
    ) VALUES (
      v_receipt, p_id, pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'segment-' || i,
      pg_temp.id('ana'), 'synthetic-request-' || i, v_prev, repeat(to_hex(i), 64 / length(to_hex(i))),
      '{}', '{"receipt":"synthetic"}', 'pending_signature'
    );
    v_prev := v_receipt;
  END LOOP;
  IF p_n > 0 THEN
    UPDATE evidence.package
       SET head_segment_hash = repeat(to_hex(p_n), 64 / length(to_hex(p_n))), head_receipt_id = v_prev,
           last_sequence_to = 2 * p_n
     WHERE id = p_id;
  END IF;
END
$$;

-- What segment_chain_problems() counted before this file added anything.
CREATE TEMP TABLE chain_before AS SELECT * FROM evidence.segment_chain_problems();
CREATE FUNCTION pg_temp.chain_added() RETURNS TABLE (problem text, added bigint)
LANGUAGE sql AS $$
  SELECT a.problem, a.count - coalesce(b.count, 0)
    FROM evidence.segment_chain_problems() a LEFT JOIN chain_before b USING (problem)
   WHERE a.count - coalesce(b.count, 0) <> 0
   ORDER BY a.problem
$$;

SET LOCAL ROLE ductus_evidence;
SELECT pg_temp.chained_package('pkg-whole', 3);
SELECT pg_temp.chained_package('pkg-empty', 0);
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is_empty($$ SELECT * FROM pg_temp.chain_added() $$,
  'a whole chain and an empty package give no problem');


-- 3. Breaks of the chain, one kind per package.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
SELECT pg_temp.chained_package('pkg-gap', 2);
SELECT pg_temp.chained_package('pkg-link', 3);
SELECT pg_temp.chained_package('pkg-head', 2);
SELECT pg_temp.chained_package('pkg-hash', 1);
SELECT pg_temp.chained_package('pkg-norcpt', 0);
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
-- Fixtures written past the guards, as only a superuser in replica mode or the
-- owner with the triggers off could: what the nightly check is there to notice.
SET LOCAL session_replication_role = replica;
UPDATE evidence.segment SET sequence_from = 4, sequence_to = 5, event_count = 2
 WHERE evidence_package_id = 'pkg-gap' AND id = 'segment-2';
UPDATE evidence.package SET last_sequence_to = 5 WHERE id = 'pkg-gap';
UPDATE evidence.receipt SET previous_receipt_id = NULL
 WHERE evidence_package_id = 'pkg-link' AND segment_id = 'segment-3';
UPDATE evidence.receipt SET payload_sha256 = repeat('f', 64)
 WHERE evidence_package_id = 'pkg-hash' AND segment_id = 'segment-1';
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE ductus_evidence;
UPDATE evidence.package SET last_sequence_to = 3, head_segment_hash = repeat('1', 64) WHERE id = 'pkg-head';
INSERT INTO evidence.segment (
  id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from,
  sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at
) VALUES (
  'segment-1', 'pkg-norcpt', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'synthetic-session', 1, 1, 1,
  jsonb_build_object('segmentHash', repeat('9', 64), 'payloadBytes', 10), repeat('9', 64), 10,
  'synthetic://pkg-norcpt/1', now()
);
RESET ROLE;

SELECT results_eq($$ SELECT * FROM pg_temp.chain_added() $$,
  $$ VALUES ('package_head'::text, 2::bigint), ('receipt_count', 1), ('receipt_hash', 1),
            ('receipt_link', 1), ('sequence_gap', 1) $$,
  'each break is counted once by kind; the head of the rewritten and of the receipt-less package is off');

-- 4. Breaks of the separation, each made and taken back. The logins the local
-- stack provisions (db/main/local/*-login.sql) inherit what their group gets,
-- and are left out here so the expected rows do not depend on the stack.
CREATE FUNCTION pg_temp.problems() RETURNS TABLE (problem text, subject text)
LANGUAGE sql AS $f$
  SELECT o.problem, o.subject FROM evidence.owner_separation_problems() o
   WHERE split_part(o.subject, '.', 1) NOT IN ('ductus_app_local', 'ductus_worker_local', 'ductus_auth_local')
   ORDER BY 1, 2
$f$;
CREATE ROLE ductus_test_app_login LOGIN;
GRANT ductus_app TO ductus_test_app_login WITH INHERIT TRUE, SET FALSE;
SELECT is_empty($$ SELECT * FROM pg_temp.problems() $$,
  'a login of the web group alone is no problem');
GRANT ductus_evidence TO ductus_test_app_login WITH INHERIT FALSE, SET TRUE;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_app_login'::text) $$,
  'a web login that may become the evidence owner is found');
REVOKE ductus_evidence FROM ductus_test_app_login;

CREATE ROLE ductus_test_middle NOLOGIN;
CREATE ROLE ductus_test_worker_login LOGIN;
GRANT ductus_worker TO ductus_test_middle WITH INHERIT FALSE, SET TRUE;
GRANT ductus_test_middle TO ductus_test_worker_login WITH INHERIT TRUE, SET FALSE;
GRANT ductus_migrator TO ductus_test_worker_login WITH INHERIT FALSE, SET FALSE;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_worker_login'::text) $$,
  'a worker login through a middle role that is a member of the migrator is found');
REVOKE ductus_migrator FROM ductus_test_worker_login;

CREATE ROLE ductus_test_admin_only LOGIN;
GRANT ductus_auth TO ductus_test_admin_only WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
GRANT ductus_identity TO ductus_test_admin_only WITH INHERIT TRUE, SET FALSE;
SELECT is_empty($$ SELECT * FROM pg_temp.problems() $$,
  'an ADMIN-only membership of a group role (as the migrator holds) does not make a process');

ALTER ROLE ductus_test_app_login BYPASSRLS;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_app_login'::text) $$,
  'a web login that bypasses RLS is found');
ALTER ROLE ductus_test_app_login NOBYPASSRLS SUPERUSER;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_reaches_owner'::text, 'ductus_test_app_login'::text) $$,
  'a web login that is a superuser is found');
ALTER ROLE ductus_test_app_login NOSUPERUSER;

ALTER TABLE evidence.segment DISABLE TRIGGER evidence_segment_immutable;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('trigger_disabled'::text, 'segment.evidence_segment_immutable'::text) $$,
  'a disabled append-only trigger is found');
ALTER TABLE evidence.segment ENABLE TRIGGER evidence_segment_immutable;
ALTER TABLE evidence.receipt ENABLE REPLICA TRIGGER evidence_receipt_immutable;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('trigger_disabled'::text, 'receipt.evidence_receipt_immutable'::text) $$,
  'a trigger moved to REPLICA, which the processes never fire, is found');
ALTER TABLE evidence.receipt ENABLE TRIGGER evidence_receipt_immutable;

DROP TRIGGER evidence_segment_immutable ON evidence.segment;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('trigger_missing'::text, 'segment.evidence_segment_immutable'::text) $$,
  'a dropped append-only trigger is found');
CREATE TRIGGER evidence_segment_immutable AFTER INSERT ON evidence.segment
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('trigger_changed'::text, 'segment.evidence_segment_immutable'::text) $$,
  'an append-only trigger made again for other events is found');
DROP TRIGGER evidence_segment_immutable ON evidence.segment;
CREATE TRIGGER evidence_segment_immutable BEFORE UPDATE OR DELETE ON evidence.segment
  FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change();
SELECT is_empty($$ SELECT * FROM pg_temp.problems() $$,
  'the trigger made again as the migrations made it is no problem');

GRANT TRIGGER ON evidence.receipt TO ductus_app;
GRANT TRUNCATE ON evidence.segment TO ductus_retention;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_table_privilege'::text, 'ductus_app.receipt'::text),
            ('process_table_privilege', 'ductus_retention.segment'),
            ('process_table_privilege', 'ductus_test_app_login.receipt') $$,
  'TRIGGER or TRUNCATE of a process group on an evidence table is found, on its login too');
REVOKE TRIGGER ON evidence.receipt FROM ductus_app;
REVOKE TRUNCATE ON evidence.segment FROM ductus_retention;
GRANT TRUNCATE ON evidence.document_revision TO ductus_test_app_login;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_table_privilege'::text, 'ductus_test_app_login.document_revision'::text) $$,
  'TRUNCATE granted to a web login directly is found');
REVOKE TRUNCATE ON evidence.document_revision FROM ductus_test_app_login;

GRANT SET ON PARAMETER session_replication_role TO ductus_worker;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_replication_role'::text, 'ductus_worker'::text) $$,
  'a process group that may set session_replication_role is found');
REVOKE SET ON PARAMETER session_replication_role FROM ductus_worker;
GRANT SET ON PARAMETER session_replication_role TO ductus_test_app_login;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('process_replication_role'::text, 'ductus_test_app_login'::text) $$,
  'a web login that may set session_replication_role itself is found');
REVOKE SET ON PARAMETER session_replication_role FROM ductus_test_app_login;

ALTER TABLE evidence.chain_check OWNER TO ductus_identity;
SELECT results_eq($$ SELECT * FROM pg_temp.problems() $$,
  $$ VALUES ('owner'::text, 'chain_check'::text) $$,
  'an evidence table of another owner is found');
ALTER TABLE evidence.chain_check OWNER TO ductus_evidence;
SELECT is_empty($$ SELECT * FROM pg_temp.problems() $$,
  'the separation holds again once every break is taken back');

-- 5. The worker's record of a slot.
SELECT is(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check('2026-12-01T00:00:00Z') $$),
  ((SELECT coalesce(sum(count), 0) FROM chain_before) + 6)::text,
  'the worker checks a slot and gets the number of problems');
SELECT is(
  (SELECT problems FROM evidence.chain_check WHERE slot = '2026-12-01T00:00:00Z'),
  (SELECT jsonb_agg(jsonb_build_object('check', 'segment_chain', 'problem', problem, 'count', count)
                    ORDER BY problem)
     FROM evidence.segment_chain_problems()),
  'the slot keeps the counts by check and kind, nothing else');
SELECT is_empty(
  $$ SELECT k FROM evidence.chain_check, jsonb_array_elements(problems) e, jsonb_object_keys(e) k
      WHERE k NOT IN ('check', 'problem', 'count') $$,
  'no id, person or content is stored with a slot');

GRANT ductus_evidence TO ductus_test_app_login WITH INHERIT FALSE, SET TRUE;
SELECT is(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check('2026-12-01T00:00:00Z') $$),
  ((SELECT coalesce(sum(count), 0) FROM chain_before) + 6)::text,
  'a slot already checked answers its stored count');
SELECT is(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check('2026-12-02T00:00:00Z') $$),
  ((SELECT coalesce(sum(count), 0) FROM chain_before) + 7)::text,
  'the next slot counts the separation problem with the chain');
SELECT ok((SELECT problems @> '[{"check":"owner_separation","problem":"process_reaches_owner","count":1}]'
             FROM evidence.chain_check WHERE slot = '2026-12-02T00:00:00Z'),
  'the separation problem is stored by kind');
REVOKE ductus_evidence FROM ductus_test_app_login;

SELECT matches(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check(now() + interval '1 day') $$),
  '^ZD422:', 'a slot that has not started is refused');
SELECT matches(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check(NULL) $$), '^ZD422:', 'a NULL slot is refused');
SELECT matches(pg_temp.ask_as('ductus_worker', 'anon',
  $$ SELECT app.worker_record_chain_check('-infinity') $$), '^ZD422:', 'an infinite slot is refused');
SELECT matches(pg_temp.ask('ana', $$ SELECT app.worker_record_chain_check('2026-12-03T00:00:00Z') $$),
  '^42501:', 'the web role cannot run the check');
SELECT matches(pg_temp.ask('ana', $$ SELECT count(*) FROM evidence.chain_check $$),
  '^42501:', 'the web role cannot read the stored checks');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon',
  $$ UPDATE evidence.chain_check SET problem_count = 0 $$), '^ZD403:', 'a stored check cannot be rewritten');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon',
  $$ DELETE FROM evidence.chain_check $$), '^ZD403:', 'a stored check cannot be deleted');
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon',
  $$ TRUNCATE evidence.chain_check $$), '^ZD403:', 'stored checks cannot be truncated');

SELECT * FROM finish();
ROLLBACK;
