-- DAN-825 (S-1J-d; scope on Ductus#1836, comment 6914563165): account kind x
-- action, one row per kind of server/roles/account-kinds.ts and action of
-- server/roles/permissions.ts. server/roles/account-kinds-matrix-db.test.ts
-- compares the rows with the code, so an action or kind without a row, or an
-- outcome against its scope, fails there.
--
-- Outcome of a row:
--   allowed    at least one probe of the action succeeds for a person of that kind
--   refused    every probe of the action answers ZD403, or "not_found" on a read
--   not_built  no RPC of the main database does the action yet, or the kind has
--              no person here (app_admin: its row is written only by a
--              superuser, so 350-app-admin-login.sql probes it); the row says why
-- A probe is an RPC called as the web role ductus_app with the session of the
-- person, never through an administrator connection. Every probe is rolled
-- back, so no probe sees what another wrote. A probe is allowed only when it
-- succeeds with the answer it expects; any other answer (another error, or an
-- outcome such as "not_accepting" or "unauthenticated") proves nothing and
-- fails the row. Every person below is invented
-- (fixtures/institution.inc).
BEGIN;
\ir fixtures/evidence-acceptance.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- One person of each kind that can sign in. Boris is in no course; Iva
-- appoints him network engineer through the RPC.
CREATE TEMP TABLE kind_person (kind text PRIMARY KEY, name text NOT NULL UNIQUE);
INSERT INTO kind_person VALUES
  ('student', 'ana'), ('teacher', 'vesna'), ('institution_admin', 'iva'), ('network_engineer', 'boris');
SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true', 'Boris is a network engineer');
-- Nina may be confirmed as a teacher; Dora's work in Z1 is the work of
-- another student (fak-a has its evidence domain, fixtures/evidence-acceptance.inc).
INSERT INTO identity.teacher_eligibility (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT ok(pg_temp.ask('dora', 'SELECT institution.acknowledge_notice({z1}, 2, 1)::text') ~ '^[0-9]{4}-',
  'Dora acknowledges the current notice of Z1');
SELECT is(pg_temp.ask('dora', 'SELECT outcome FROM app.open_student_work({z1}, true)'), 'opened', 'Dora opens her work in Z1');
INSERT INTO ref SELECT 'dora_work', d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
WHERE p.principal_id = pg_temp.id('dora') AND p.assignment_id = pg_temp.id('z1');
-- D-299: Ana submits doc-a; doc-a-draft is a draft of hers. Dora's deletion
-- request, pending before Iva, is written directly on a second document of
-- hers, so her work above stays as the other probes read it; 427 walks the
-- request through its RPCs.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-a-draft', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), pg_temp.h('a'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
SELECT 'doc-d-old', d.institution_id, d.project_id, d.principal_id, d.current_content_hash
  FROM evidence.document d WHERE d.id = (SELECT val FROM ref WHERE name = 'dora_work');
INSERT INTO evidence.work_deletion_request (institution_id, document_id, requester_id, reason)
VALUES (pg_temp.id('fak_a'), 'doc-d-old', pg_temp.id('dora'), 'Pogrešan rad');
RESET ROLE;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64)),
  'reserved', 'Ana commits revision 1');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.request_submission(''doc-a'', 1)'), 'requested',
  'Ana requests the submission');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT r.id FROM evidence.submission_request r WHERE r.document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'Ana''s submission is recorded');
INSERT INTO ref VALUES ('ana_draft', 'doc-a-draft'), ('ana_submitted', 'doc-a');
INSERT INTO ref SELECT 'pending_deletion', id FROM evidence.work_deletion_request WHERE document_id = 'doc-d-old';

-- Each person holds exactly the kind it stands for, read where 130 places it.
SELECT bag_eq(
  $$ SELECT k.kind, string_agg(x.kind, ',' ORDER BY x.kind) AS kinds FROM kind_person k
     JOIN person p ON p.name = k.name
     LEFT JOIN (
       SELECT user_id, 'student' FROM institution.course_member WHERE role = 'student' AND member_to IS NULL
       UNION SELECT user_id, 'teacher' FROM institution.institution_role
              WHERE role = 'teacher' AND confirmed_at IS NOT NULL AND revoked_at IS NULL
       UNION SELECT user_id, 'institution_admin' FROM institution.institution_role
              WHERE role = 'admin' AND confirmed_at IS NOT NULL AND revoked_at IS NULL
       UNION SELECT user_id, 'network_engineer' FROM identity.network_engineer_appointment WHERE revoked_at IS NULL
     ) AS x (user_id, kind) ON x.user_id = p.id
     GROUP BY k.kind $$,
  $$ SELECT kind, kind AS kinds FROM kind_person $$,
  'each person is of its kind and of no other');

-- The probes of each action and the whole answer each gives on success, as a
-- regular expression (a void function answers the empty text). A new probe
-- goes here; an action with a probe has allowed or refused rows, one without
-- has not_built rows.
CREATE TEMP TABLE probe (
  action text NOT NULL, n integer NOT NULL, sql text NOT NULL, success text NOT NULL, PRIMARY KEY (action, n)
);
INSERT INTO probe VALUES
  ('read_own_work', 1, 'SELECT outcome FROM app.open_student_work({z1}, true)', 'opened'),
  ('read_students_work', 1, 'SELECT outcome FROM app.read_replay_source({dora_work})', 'found'),
  ('read_students_work', 2, $$ SELECT outcome FROM collaboration.read_live_state({dora_work}, repeat('0', 64)) $$, 'empty'),
  ('manage_courses_and_members', 1, $$ SELECT institution.create_course('K9', '2026/2027', 'prohibited')::text $$, '[0-9a-f-]{36}'),
  ('manage_courses_and_members', 2, $$ SELECT institution.create_enrollment_code({k1}, now() + interval '1 day') $$, '[0-9A-F]{4}(-[0-9A-F]{4}){3}'),
  ('manage_courses_and_members', 3, 'SELECT institution.remove_student({k1}, {dora})::text', 'true'),
  ('manage_courses_and_members', 4, 'SELECT institution.hand_over_course({k1}, {vesna}, NULL)::text', '[0-9a-f-]{36}'),
  ('assign_student_teacher_roles', 1, 'SELECT institution.confirm_teacher_role({nina})::text', ''),
  ('assign_student_teacher_roles', 2, 'SELECT institution.revoke_teacher_role({marko})::text', 'true'),
  ('assign_admin_network_engineer_roles', 1, 'SELECT identity.appoint_network_engineer({marko})::text', 'true'),
  ('assign_admin_network_engineer_roles', 2, 'SELECT identity.revoke_network_engineer({boris})::text', 'true'),
  ('assign_admin_network_engineer_roles', 3, 'SELECT institution.admin_appoint_admin({marko})::text', 'true'),
  ('change_personal_settings', 1, $$ SELECT settings.set_value('personal', NULL, 'ui.size', '16')::text $$, '[1-9][0-9]*'),
  ('change_course_settings', 1, $$ SELECT settings.set_value('course', {k1}, 'ui.size', '16')::text $$, '[1-9][0-9]*'),
  ('change_institution_settings', 1, $$ SELECT settings.set_value('institution', NULL, 'ui.size', '16')::text $$, '[1-9][0-9]*'),
  ('change_system_settings', 1, $$ SELECT settings.set_value('system', NULL, 'ui.size', '16')::text $$, '[1-9][0-9]*'),
  ('delete_draft', 1, 'SELECT outcome FROM app.trash_draft({ana_draft})', 'trashed'),
  ('request_submitted_work_deletion', 1, $$ SELECT outcome FROM app.request_work_deletion({ana_submitted}, 'Pogrešan rad') $$, 'requested'),
  ('approve_submitted_work_deletion', 1, 'SELECT outcome FROM app.approve_work_deletion({pending_deletion}::uuid)', 'approved'),
  ('change_network_security_settings', 1,
   $$ SELECT settings.set_value('network_security', NULL, 'network.size', '16')::text $$, '[1-9][0-9]*');

-- account-kinds-matrix: kind, action, outcome, why not built.
CREATE TEMP TABLE matrix (
  kind text NOT NULL,
  action text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'refused', 'not_built')),
  reason text CHECK ((outcome = 'not_built') = (reason IS NOT NULL AND reason <> '')),
  PRIMARY KEY (kind, action)
);
INSERT INTO matrix VALUES
-- account-kinds-matrix:begin
  ('student', 'read_own_work', 'allowed', NULL),
  ('student', 'read_students_work', 'refused', NULL),
  ('student', 'manage_courses_and_members', 'refused', NULL),
  ('student', 'assign_student_teacher_roles', 'refused', NULL),
  ('student', 'assign_admin_network_engineer_roles', 'refused', NULL),
  ('student', 'change_personal_settings', 'allowed', NULL),
  ('student', 'change_course_settings', 'refused', NULL),
  ('student', 'change_institution_settings', 'refused', NULL),
  ('student', 'change_system_settings', 'refused', NULL),
  ('student', 'change_network_security_settings', 'refused', NULL),
  ('student', 'view_access_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('student', 'view_system_metrics', 'not_built', 'no RPC in the main database yet'),
  ('student', 'manage_ip_rules', 'not_built', 'no RPC in the main database yet'),
  ('student', 'export_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('student', 'backup_and_restore', 'not_built', 'no RPC in the main database yet'),
  ('student', 'edit_general_legal_texts', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('student', 'edit_institution_legal_addendum', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('student', 'delete_draft', 'allowed', NULL),
  ('student', 'request_submitted_work_deletion', 'allowed', NULL),
  ('student', 'approve_submitted_work_deletion', 'refused', NULL),
  ('student', 'request_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('student', 'execute_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('student', 'archive_course', 'not_built', 'no RPC yet (D-299)'),
  ('teacher', 'read_own_work', 'refused', NULL),
  ('teacher', 'read_students_work', 'allowed', NULL),
  ('teacher', 'manage_courses_and_members', 'allowed', NULL),
  ('teacher', 'assign_student_teacher_roles', 'refused', NULL),
  ('teacher', 'assign_admin_network_engineer_roles', 'refused', NULL),
  ('teacher', 'change_personal_settings', 'allowed', NULL),
  ('teacher', 'change_course_settings', 'allowed', NULL),
  ('teacher', 'change_institution_settings', 'refused', NULL),
  ('teacher', 'change_system_settings', 'refused', NULL),
  ('teacher', 'change_network_security_settings', 'refused', NULL),
  ('teacher', 'view_access_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('teacher', 'view_system_metrics', 'not_built', 'no RPC in the main database yet'),
  ('teacher', 'manage_ip_rules', 'not_built', 'no RPC in the main database yet'),
  ('teacher', 'export_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('teacher', 'backup_and_restore', 'not_built', 'no RPC in the main database yet'),
  ('teacher', 'edit_general_legal_texts', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('teacher', 'edit_institution_legal_addendum', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('teacher', 'delete_draft', 'refused', NULL),
  ('teacher', 'request_submitted_work_deletion', 'refused', NULL),
  ('teacher', 'approve_submitted_work_deletion', 'refused', NULL),
  ('teacher', 'request_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('teacher', 'execute_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('teacher', 'archive_course', 'not_built', 'no RPC yet (D-299)'),
  ('institution_admin', 'read_own_work', 'refused', NULL),
  ('institution_admin', 'read_students_work', 'refused', NULL),
  ('institution_admin', 'manage_courses_and_members', 'allowed', NULL),
  ('institution_admin', 'assign_student_teacher_roles', 'allowed', NULL),
  ('institution_admin', 'assign_admin_network_engineer_roles', 'allowed', NULL),
  ('institution_admin', 'change_personal_settings', 'allowed', NULL),
  ('institution_admin', 'change_course_settings', 'allowed', NULL),
  ('institution_admin', 'change_institution_settings', 'allowed', NULL),
  ('institution_admin', 'change_system_settings', 'refused', NULL),
  ('institution_admin', 'change_network_security_settings', 'refused', NULL),
  ('institution_admin', 'view_access_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('institution_admin', 'view_system_metrics', 'not_built', 'no RPC in the main database yet'),
  ('institution_admin', 'manage_ip_rules', 'not_built', 'no RPC in the main database yet'),
  ('institution_admin', 'export_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('institution_admin', 'backup_and_restore', 'not_built', 'no RPC in the main database yet'),
  ('institution_admin', 'edit_general_legal_texts', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('institution_admin', 'edit_institution_legal_addendum', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('institution_admin', 'delete_draft', 'refused', NULL),
  ('institution_admin', 'request_submitted_work_deletion', 'refused', NULL),
  ('institution_admin', 'approve_submitted_work_deletion', 'allowed', NULL),
  ('institution_admin', 'request_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('institution_admin', 'execute_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('institution_admin', 'archive_course', 'not_built', 'no RPC yet (D-299)'),
  ('app_admin', 'read_own_work', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'read_students_work', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'manage_courses_and_members', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'assign_student_teacher_roles', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'assign_admin_network_engineer_roles', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'change_personal_settings', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'change_course_settings', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'change_institution_settings', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'change_system_settings', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'change_network_security_settings', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'view_access_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('app_admin', 'view_system_metrics', 'not_built', 'no RPC in the main database yet'),
  ('app_admin', 'manage_ip_rules', 'not_built', 'no RPC in the main database yet'),
  ('app_admin', 'export_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('app_admin', 'backup_and_restore', 'not_built', 'no RPC in the main database yet'),
  ('app_admin', 'edit_general_legal_texts', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('app_admin', 'edit_institution_legal_addendum', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('app_admin', 'delete_draft', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'request_submitted_work_deletion', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'approve_submitted_work_deletion', 'not_built', 'probed in 350-app-admin-login'),
  ('app_admin', 'request_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('app_admin', 'execute_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('app_admin', 'archive_course', 'not_built', 'no RPC yet (D-299)'),
  ('network_engineer', 'read_own_work', 'refused', NULL),
  ('network_engineer', 'read_students_work', 'refused', NULL),
  ('network_engineer', 'manage_courses_and_members', 'refused', NULL),
  ('network_engineer', 'assign_student_teacher_roles', 'refused', NULL),
  ('network_engineer', 'assign_admin_network_engineer_roles', 'refused', NULL),
  ('network_engineer', 'change_personal_settings', 'allowed', NULL),
  ('network_engineer', 'change_course_settings', 'refused', NULL),
  ('network_engineer', 'change_institution_settings', 'refused', NULL),
  ('network_engineer', 'change_system_settings', 'refused', NULL),
  ('network_engineer', 'change_network_security_settings', 'refused', NULL),
  ('network_engineer', 'view_access_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('network_engineer', 'view_system_metrics', 'not_built', 'no RPC in the main database yet'),
  ('network_engineer', 'manage_ip_rules', 'not_built', 'no RPC in the main database yet'),
  ('network_engineer', 'export_logs', 'not_built', 'no RPC: the logs are in the logs database (S-1K)'),
  ('network_engineer', 'backup_and_restore', 'not_built', 'no RPC in the main database yet'),
  ('network_engineer', 'edit_general_legal_texts', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('network_engineer', 'edit_institution_legal_addendum', 'not_built', 'no RPC: legal texts are in the legal database (S-1N)'),
  ('network_engineer', 'delete_draft', 'refused', NULL),
  ('network_engineer', 'request_submitted_work_deletion', 'refused', NULL),
  ('network_engineer', 'approve_submitted_work_deletion', 'refused', NULL),
  ('network_engineer', 'request_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('network_engineer', 'execute_personal_data_erasure', 'not_built', 'no RPC yet (D-299)'),
  ('network_engineer', 'archive_course', 'not_built', 'no RPC yet (D-299)')

-- account-kinds-matrix:end
;

-- Every table of the database, outside the catalogues and this test's own
-- temporary tables, with a digest of all its rows: whatever a probe writes, an
-- audit row of a read included, changes the digest of its table.
CREATE FUNCTION pg_temp.print() RETURNS TABLE (tbl text, digest text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  t regclass;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast%' LOOP
    tbl := t::text;
    EXECUTE format('SELECT md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM %s x', t)
      INTO digest;
    RETURN NEXT;
  END LOOP;
END
$$;

-- One probe as ductus_app with the person's session, always rolled back:
-- "ok: <answer>" when it succeeded, "SQLSTATE: message" when it failed.
CREATE FUNCTION pg_temp.probe(p_actor text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_sql text := p_sql;
  v_token text;
  v_result text;
  r record;
BEGIN
  SELECT token INTO STRICT v_token FROM tok WHERE name = p_actor;
  FOR r IN SELECT name, val FROM ref LOOP
    v_sql := replace(v_sql, '{' || r.name || '}', quote_literal(r.val));
  END LOOP;
  BEGIN
    SET LOCAL ROLE ductus_app;
    PERFORM set_config('app.session_token', v_token, true);
    EXECUTE v_sql INTO v_result;
    RAISE EXCEPTION USING ERRCODE = 'ZT825', MESSAGE = coalesce(v_result, 'done');
  EXCEPTION
    WHEN SQLSTATE 'ZT825' THEN v_result := 'ok: ' || SQLERRM;
    WHEN OTHERS THEN v_result := SQLSTATE || ': ' || SQLERRM;
  END;
  RESET ROLE;
  PERFORM set_config('app.session_token', '', true);
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.verdict(p_answer text, p_success text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_answer ~ '^ZD403: ' OR p_answer = 'ok: not_found' THEN 'refused'
              WHEN p_answer ~ ('^ok: (' || p_success || ')$') THEN 'allowed' ELSE 'error' END
$$;
SELECT is(
  ARRAY[pg_temp.verdict('ok: opened', 'opened'), pg_temp.verdict('ok: not_accepting', 'opened'),
        pg_temp.verdict('ok: unauthenticated', 'opened'), pg_temp.verdict('ok: opened later', 'opened'),
        pg_temp.verdict('ok: not_found', 'opened'), pg_temp.verdict('ZD403: forbidden', 'true'),
        pg_temp.verdict('ZD422: invalid input', 'true'), pg_temp.verdict('ZD401: not authenticated', 'true')],
  ARRAY['allowed', 'error', 'error', 'error', 'refused', 'refused', 'error', 'error'],
  'only the expected answer is allowed; a failure given as an outcome is an error');

-- 1. The matrix is whole: every kind of the matrix with every action of it.
SELECT is_empty(
  $$ SELECT k.kind, a.action FROM (SELECT DISTINCT kind FROM matrix) k CROSS JOIN (SELECT DISTINCT action FROM matrix) a
     EXCEPT SELECT kind, action FROM matrix $$,
  'every kind has a row for every action');
SELECT is((SELECT count(*) FROM matrix), 115::bigint, 'five kinds times 23 actions');
SELECT is_empty($$ SELECT action FROM probe EXCEPT SELECT action FROM matrix $$, 'every probe is of an action of the matrix');
-- A kind with a person and an action with a probe: allowed or refused, else not_built.
SELECT is_empty(
  $$ SELECT m.kind, m.action, m.outcome FROM matrix m
     WHERE (m.outcome <> 'not_built') IS DISTINCT FROM
           (EXISTS (SELECT 1 FROM kind_person k WHERE k.kind = m.kind) AND EXISTS (SELECT 1 FROM probe p WHERE p.action = m.action)) $$,
  'a row is probed exactly when its kind has a person and its action a probe');

-- 2. Each probed row, as the person of its kind.
CREATE TEMP TABLE before AS SELECT * FROM pg_temp.print();
CREATE TEMP TABLE answer AS
SELECT x.kind, x.action, x.outcome, x.n, x.raw, pg_temp.verdict(x.raw, x.success) AS verdict FROM (
  SELECT m.kind, m.action, m.outcome, p.n, p.success, pg_temp.probe(k.name, p.sql) AS raw
  FROM matrix m JOIN kind_person k USING (kind) JOIN probe p USING (action)
) AS x;
SELECT is(
  (SELECT CASE WHEN bool_or(a.verdict = 'error') THEN 'error: ' || string_agg(a.n || ' ' || a.raw, '; ' ORDER BY a.n)
               WHEN bool_or(a.verdict = 'allowed') THEN 'allowed'
               ELSE 'refused' END
     FROM answer a WHERE a.kind = m.kind AND a.action = m.action),
  m.outcome, m.kind || ' x ' || m.action || ': ' || m.outcome)
FROM matrix m WHERE m.outcome <> 'not_built'
ORDER BY m.kind, m.action;
-- A refused row is refused by every probe, not only by most.
SELECT is_empty(
  $$ SELECT kind, action, n, raw FROM answer WHERE outcome = 'refused' AND verdict <> 'refused' $$,
  'every probe of a refused row is refused');

-- 3. The probes left nothing behind, in any table.
CREATE FUNCTION pg_temp.changed() RETURNS SETOF text
LANGUAGE sql AS $$
  SELECT tbl FROM (SELECT * FROM pg_temp.print() EXCEPT SELECT * FROM before
                   UNION SELECT * FROM before EXCEPT SELECT * FROM pg_temp.print()) AS d
$$;
SELECT ok(EXISTS (SELECT 1 FROM before WHERE tbl = 'audit.access_log'), 'the print covers the access log');
SELECT is_empty('SELECT * FROM pg_temp.changed()', 'no probe wrote anything, in any table');
-- Negative control: Vesna's read kept (not rolled back) writes an access log
-- row, and the print sees it there and nowhere else.
SELECT is(pg_temp.ask('vesna', 'SELECT outcome FROM app.read_replay_source({dora_work})'), 'not_found',
  'Vesna cannot replay Dora''s unsubmitted work');
SELECT is_empty('SELECT * FROM pg_temp.changed()', 'a refused draft replay writes no access log');
SELECT is(pg_temp.ask('vesna', 'SELECT outcome FROM app.read_replay_source({ana_submitted})'), 'found',
  'Vesna replays Ana''s recorded submission and keeps the read');
SELECT set_eq('SELECT * FROM pg_temp.changed()', ARRAY['audit.access_log'], 'the kept read changes the access log');
SELECT ok(EXISTS (SELECT 1 FROM audit.access_log WHERE reader_id = pg_temp.id('vesna')), 'with Vesna as the reader');

SELECT * FROM finish();
ROLLBACK;
