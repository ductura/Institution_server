-- PRAVO-IZVOZ-USTANOVA, plan M10.6-P02 (Ductus#2071 c.7641121757): the state
-- of an institution's exit and the one narrow reader of all data of one
-- institution (20261227203000_institution_exit.sql). Only the platform
-- operator (a row in identity.platform_operator in force; Lea below) records
-- the written request, starts and finishes the exit and, while it runs, reads
-- its institution's rows, source by source. All people are invented
-- (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue: the table, its owner, forced RLS, the owner's policy alone and
-- no right for any other role; who executes what.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole,
  'identity.institution_exit has forced RLS and the identity owner')
  FROM pg_class c WHERE c.oid = 'identity.institution_exit'::regclass;
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'identity' AND tablename = 'institution_exit'),
  'institution_exit_owner ALL ductus_identity', 'the owner''s policy is the only one');
SELECT is_empty($$ SELECT r.rolname || ' ' || p.priv
                     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                           UNION ALL SELECT 'public') r
                    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p (priv)
                    WHERE has_table_privilege(r.rolname, 'identity.institution_exit', p.priv) $$,
  'no role but the owner holds a right on the table');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM identity.institution_exit $$),
  '42501: permission denied for table institution_exit', 'the web role cannot read the exits');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE')
          AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration neither owner keeps CREATE on app or identity');
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f.fn
       FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus%' AND NOT rolsuper
               AND NOT pg_has_role(rolname, 'ductus_app', 'MEMBER') UNION ALL SELECT 'ductus_app' UNION ALL SELECT 'public') r
      CROSS JOIN unnest(ARRAY['app.operator_institution_exit_request(uuid,text,text)', 'app.operator_institution_exits(integer)',
        'app.operator_institution_exit_start(uuid)', 'app.operator_institution_exit_finish(uuid,timestamptz,text,text)',
        'app.operator_institution_exit_rows(uuid,text,jsonb,integer)', 'app.institution_exit_sources()',
        'app.institution_exit_query(uuid,regclass,text[],jsonb,integer)',
        'app.institution_exit_evidence_rows(uuid,text,jsonb,integer)',
        'identity.institution_exit_guard()', 'identity.institution_exit_refuse(uuid)']) f (fn)
      WHERE has_function_privilege(r.rolname, f.fn::regprocedure, 'EXECUTE') $$,
  ARRAY['ductus_app app.operator_institution_exit_request(uuid,text,text)', 'ductus_app app.operator_institution_exits(integer)',
        'ductus_app app.operator_institution_exit_start(uuid)', 'ductus_app app.operator_institution_exit_finish(uuid,timestamptz,text,text)',
        'ductus_app app.operator_institution_exit_rows(uuid,text,jsonb,integer)', 'ductus_app app.institution_exit_sources()',
        'ductus_identity app.operator_institution_exit_request(uuid,text,text)', 'ductus_identity app.operator_institution_exits(integer)',
        'ductus_identity app.operator_institution_exit_start(uuid)', 'ductus_identity app.operator_institution_exit_finish(uuid,timestamptz,text,text)',
        'ductus_identity app.operator_institution_exit_rows(uuid,text,jsonb,integer)', 'ductus_identity app.institution_exit_sources()',
        'ductus_identity app.institution_exit_query(uuid,regclass,text[],jsonb,integer)',
        'ductus_identity app.institution_exit_evidence_rows(uuid,text,jsonb,integer)',
        'ductus_identity identity.institution_exit_guard()', 'ductus_identity identity.institution_exit_refuse(uuid)',
        'ductus_evidence app.institution_exit_sources()',
        'ductus_evidence app.institution_exit_query(uuid,regclass,text[],jsonb,integer)',
        'ductus_evidence app.institution_exit_evidence_rows(uuid,text,jsonb,integer)'],
  'the web role executes the five RPCs and the source list only; the query and the evidence reader stay with the owners');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.pronamespace = 'app'::regnamespace AND p.proname LIKE 'operator\_institution\_exit%'
        AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'the five RPCs are SECURITY DEFINER of the identity role with an empty search_path');
SELECT ok(p.prosecdef AND p.proowner = 'ductus_evidence'::regrole AND p.proconfig = ARRAY['search_path=""']
          AND p.provolatile = 's',
  'the evidence reader is a STABLE SECURITY DEFINER of the evidence owner')
  FROM pg_proc p WHERE p.oid = 'app.institution_exit_evidence_rows(uuid,text,jsonb,integer)'::regprocedure;
SELECT ok(NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""'],
  'the query runs as its caller and is STABLE')
  FROM pg_proc p WHERE p.oid = 'app.institution_exit_query(uuid,regclass,text[],jsonb,integer)'::regprocedure;
SELECT is((SELECT provolatile::text FROM pg_proc WHERE oid = 'app.operator_institution_exit_rows(uuid,text,jsonb,integer)'::regprocedure),
  's', 'the reader is STABLE: PostgreSQL refuses any write inside it');

-- 2. The source list. Every table with an institution_id column is a source
-- or an exclusion below with its reason, never both and never neither; a new
-- table fails here until it is placed.
CREATE TEMP TABLE exit_excluded (tbl text PRIMARY KEY, reason text NOT NULL);
INSERT INTO exit_excluded VALUES
    ('audit.operator_action_log', 'actions of Ductura operators: operation of the platform'),
    ('audit.operator_problem_report_event', 'class 31, outside the 30 classes of ductura-institution-exit-v1'),
    ('collaboration.anonymous_grading_key', 'secrets of the labels of hidden student names: read by no runtime role, and a secret never leaves in an export'),
    ('collaboration.anonymous_work_label', 'labels that stand for works while student names are hidden: a pair of label and work is never given out'),
    ('collaboration.self_note_key', 'salts of the private notes key: with the ciphertext they allow guessing the phrase'),
    ('collaboration.student_studio', 'the student''s private Studio notebook: no operator reads it (student-studio-v1, S-2); it is in the student''s own export'),
    ('collaboration.version_note', 'the student''s own note with a named version, never given to the institution: no teacher or operator reads it (version-note-v1); it is in the student''s own export'),
    ('collaboration.named_review_share', 'the student authorizes only the named teacher to read the selected draft revision; the grant and its revocation history are outside the approved institutional exit sources'),
    ('collaboration.editing_place', 'where the student last edited, for the student''s own devices: no text, and no teacher or operator reads it (editing-place-v1)'),
    ('collaboration.work_sealed_hole_note', 'encrypted private notes of the student, unreadable to the institution'),
    ('collaboration.work_self_note', 'encrypted private notes of the student, unreadable to the institution'),
    ('evidence.domain', 'storage domain of the institution: operation, not data of the institution'),
    ('identity.app_admin', 'appointments of Ductura application administrators: operation of the platform'),
    ('identity.institution_exit', 'the state of the exit itself, kept by Ductura'),
    ('identity.institution_issuer', 'OIDC issuer address: configuration of the sign-in, not data'),
    ('identity.operator_aps_code', 'one-time sign-in codes of an operator: sign-in security, removed a day after they end'),
    ('identity.operator_problem_report', 'class 31, outside the 30 classes of ductura-institution-exit-v1'),
    ('identity.ops_incident', 'platform operation record'),
    ('identity.platform_operator', 'appointments of Ductura operators: operation of the platform'),
    ('identity.problem_report', 'class 31, outside the 30 classes of ductura-institution-exit-v1'),
    ('identity.problem_report_status_event', 'class 31, outside the 30 classes of ductura-institution-exit-v1'),
    ('identity.profile_photo', 'the owner reads only the session row (policy profile_photo_session_owner)'),
    ('identity.session_webauthn_confirmation', 'second factor of an operator session: sign-in security, like webauthn_credential'),
    ('identity.totp_credential', 'sign-in credentials of accounts, like webauthn_credential'),
    ('identity.totp_recovery_code', 'sign-in credentials of accounts, like webauthn_credential'),
    ('identity.user_pins', 'the owner reads only the session row (policy user_pins_session_owner)'),
    ('identity.user_presence', 'the owner reads only the session row (policy user_presence_session_owner)'),
    ('identity.user_appearance', 'the owner reads only the session row (policy user_appearance_session_owner)'),
    ('identity.webauthn_credential', 'sign-in credentials of accounts'),
    ('institution.lekta_faculty_request_quota', 'daily counter of requests to Ductura about Lekta: operation, not data of the institution'),
    ('institution.lti_launch', 'the single-use state of an LTI launch, removed after one day; its result is in lti_account_link and lti_resource_link'),
    ('institution.request_key', 'request keys against a repeated write: a technical record, removed after 24 hours'),
    ('institution.student_task_plan', 'the owner reads only the session row (policy student_task_plan_session_owner)'),
    ('institution.repository_details', 'the owner reads only the session row (policy repository_details_session_owner)');
CREATE TEMP VIEW institution_table AS
  SELECT c.oid::regclass::text AS tbl
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast', 'public', 'pgboss')
     AND n.nspname NOT LIKE 'pg\_temp%' AND n.nspname NOT LIKE 'test\_%'
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'institution_id'
                                                AND NOT a.attisdropped);
SELECT is_empty($$ SELECT tbl FROM institution_table
                    EXCEPT (SELECT source FROM app.institution_exit_sources() UNION ALL SELECT tbl FROM exit_excluded) $$,
  'every table with an institution_id is a source or an exclusion with its reason');
SELECT is_empty($$ SELECT source FROM app.institution_exit_sources() EXCEPT SELECT tbl FROM institution_table $$,
  'every source is a table with an institution_id');
SELECT is_empty($$ SELECT tbl FROM exit_excluded EXCEPT SELECT tbl FROM institution_table $$,
  'every exclusion is a table with an institution_id');
SELECT is_empty($$ SELECT source FROM app.institution_exit_sources() INTERSECT SELECT tbl FROM exit_excluded $$,
  'no table is both');
SELECT is((SELECT count(*)::int FROM exit_excluded), 34, 'the exclusions are a fixed number, so a new one shows in review');
SELECT is_empty($$ SELECT source FROM app.institution_exit_sources() GROUP BY source HAVING count(*) > 1 $$,
  'each source once');
SELECT is_empty($$ SELECT source FROM app.institution_exit_sources() WHERE data_class NOT BETWEEN 1 AND 30 $$,
  'each source has one of the 30 classes of the contract');
SELECT is_empty(
  $$ SELECT s.source || '.' || r.col FROM app.institution_exit_sources() s CROSS JOIN LATERAL unnest(s.redact) r (col)
      WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = s.source::regclass
                                                      AND a.attname = r.col AND NOT a.attisdropped) $$,
  'every redacted column exists');
SELECT set_eq(
  $$ SELECT s.source || ' ' || array_to_string(s.redact, ',') FROM app.institution_exit_sources() s
      WHERE cardinality(s.redact) > 0 $$,
  ARRAY['app.my_data_export token_hash', 'app.student_data_export self_token_hash,token_hash',
        'collaboration.comment_thread named_review_share_id', 'collaboration.live_state write_token',
        'collaboration.suggestion named_review_share_id', 'identity.session oidc_sid_hash,token_hash', 'institution.addin_link code_hash,token_hash',
        'institution.course_enrollment_code code_hash', 'institution.push_subscription auth,endpoint,p256dh',
        'institution.student_calendar_feed token_sha256'],
  'the export omits private keys and identifiers, including named review references');
SELECT set_eq(
  $$ SELECT source || ' ' || data_class FROM app.institution_exit_sources()
      WHERE source IN ('collaboration.comment_thread', 'collaboration.suggestion') $$,
  ARRAY['collaboration.comment_thread 18', 'collaboration.suggestion 18'],
  'redacting named review references preserves the class of discussions and suggestions');
-- A column whose name says token or hash leaves only if it is named here with
-- its reason; a new one fails here until it is redacted or placed.
CREATE TEMP TABLE exit_named_hash (col text PRIMARY KEY, reason text NOT NULL);
INSERT INTO exit_named_hash
SELECT v.tbl || '.' || c.col, v.reason
  FROM (VALUES
    ('collaboration.live_state', '{content_hash}'::text[], 'fingerprint of the text of the live view'),
    ('collaboration.revision_request_version', '{accepted_range_hash,observed_range_hash}', 'fingerprint of the passage a revision request is about'),
    ('collaboration.studio_import', '{package_hash}', 'fingerprint of the imported package'),
    ('collaboration.studio_import_block', '{block_hash,projection_hash}', 'fingerprint of an imported block'),
    ('collaboration.suggestion', '{base_hash}', 'fingerprint of the text a suggestion was made on'),
    ('collaboration.suggestion_application', '{base_hash,result_hash}', 'fingerprint of the text before and after a suggestion'),
    ('collaboration.teacher_edit', '{content_hash,previous_hash}', 'fingerprint of the text before and after an edit'),
    ('evidence.chain_part_check', '{document_hash,first_segment_hash,last_receipt_hash,last_segment_hash,previous_segment_hash}', 'fingerprints of the evidence chain'),
    ('evidence.document', '{current_content_hash}', 'fingerprint of the text, part of the evidence'),
    ('evidence.document_checkpoint', '{content_hash}', 'fingerprint of the text, part of the evidence'),
    ('evidence.document_revision', '{content_hash}', 'fingerprint of the text, part of the evidence'),
    ('evidence.docx_v4_import_revision_link', '{final_document_hash,initial_document_hash,segment_hash}', 'fingerprints of the evidence chain'),
    ('evidence.package', '{head_segment_hash}', 'fingerprint of the evidence chain'),
    ('evidence.reconstruction_checkpoint', '{content_hash,segment_hash}', 'fingerprints of the evidence chain'),
    ('evidence.segment', '{segment_hash}', 'fingerprint of the evidence chain'),
    ('evidence.submission', '{artifact_hash}', 'fingerprint of the submitted file, printed on the receipt'),
    ('evidence.submission_request', '{content_hash}', 'fingerprint of the submitted text'),
    ('institution.work_team_document_change', '{content_hash}', 'fingerprint of the text of a team document')
  ) AS v (tbl, cols, reason) CROSS JOIN LATERAL unnest(v.cols) AS c (col);
SELECT set_eq(
  $$ SELECT s.source || '.' || a.attname FROM app.institution_exit_sources() s
       JOIN pg_attribute a ON a.attrelid = s.source::regclass AND a.attnum > 0 AND NOT a.attisdropped
      WHERE a.attname ~* '(token|hash)' AND a.attname <> ALL (s.redact) $$,
  'SELECT col FROM exit_named_hash',
  'a column named token or hash is redacted or named above with its reason');
SELECT is_empty(
  $$ SELECT s.source FROM app.institution_exit_sources() s JOIN pg_class c ON c.oid = s.source::regclass
      WHERE c.relowner NOT IN ('ductus_identity'::regrole, 'ductus_evidence'::regrole)
         OR NOT c.relforcerowsecurity
         OR NOT EXISTS (SELECT 1 FROM pg_policy p
                         WHERE p.polrelid = c.oid AND p.polpermissive AND p.polroles = ARRAY[c.relowner]
                           AND p.polcmd IN ('r', '*') AND pg_get_expr(p.polqual, p.polrelid) = 'true') $$,
  'every source belongs to one of the two owners and its owner reads every row of it');
SELECT is_empty(
  $$ SELECT s.source FROM app.institution_exit_sources() s
      WHERE NOT EXISTS (SELECT 1 FROM pg_index i
                         WHERE i.indrelid = s.source::regclass AND i.indisunique AND i.indpred IS NULL
                           AND i.indexprs IS NULL
                           AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                                            WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
                                              AND NOT a.attnotnull)) $$,
  'every source has a key the reader pages by');

-- 3. Who may call: the operator only.
INSERT INTO identity.platform_operator (user_id, institution_id) VALUES (pg_temp.id('lea'), pg_temp.id('fak_b'));
SELECT is(pg_temp.ask(a.actor, format('SELECT count(*)::text FROM %s', q.call)), 'ZD403: forbidden',
  format('%s: %s is refused', a.actor, q.call))
FROM (VALUES ('vesna'), ('iva'), ('boris'), ('petra'), ('tomo')) AS a (actor)
CROSS JOIN (VALUES
  ($$ app.operator_institution_exit_request({fak_a}, 'KLASA 1', 'Primatelj') $$),
  ('app.operator_institution_exits(10)'),
  ('app.operator_institution_exit_start({nobody})'),
  ($$ app.operator_institution_exit_finish({nobody}, now(), NULL, 'read_failed') $$),
  ($$ app.operator_institution_exit_rows({nobody}, 'institution.course', NULL, 10) $$)
) AS q (call);
SELECT is(pg_temp.ask(a.actor, 'SELECT count(*)::text FROM app.operator_institution_exits(10)'),
  'ZD401: not authenticated', format('%s: no session', a.actor))
FROM (VALUES ('anon'), ('closed'), ('expired'), ('unknown')) AS a (actor);
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.institution_exit_evidence_rows({fak_a}, 'evidence.project', NULL, 10) $$),
  '42501: permission denied for function institution_exit_evidence_rows',
  'the web role, even with an operator''s session, cannot reach the evidence reader around the gate');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.institution_exit_query({fak_a}, 'institution.course', '{}', NULL, 10) $$),
  '42501: permission denied for function institution_exit_query', 'nor the query');

-- 4. The request.
SELECT is(pg_temp.ask('lea', 'SELECT count(*)::text FROM app.operator_institution_exits(10)'), '0', 'no exit yet');
SELECT is(pg_temp.ask('lea', format('SELECT state FROM app.operator_institution_exit_request({fak_a}, %L, %L)', r.ref, r.label)),
  'ZD422: invalid input', translate(format('invalid request %L / %L', r.ref, r.label), E'\n', ' '))
FROM (VALUES ('', 'Primatelj'), ('KLASA 1', ''), (repeat('x', 121), 'Primatelj'), ('KLASA 1', repeat('y', 121)),
             (E'KLASA\n1', 'Primatelj'), ('KLASA 1', E'Prima‮telj'), ('   ', 'Primatelj')) AS r (ref, label);
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request(NULL, 'KLASA 1', 'Primatelj') $$),
  'ZD422: invalid input', 'no institution is invalid');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({nobody}, 'KLASA 1', 'Primatelj') $$),
  'ZD404: not found', 'an unknown institution is not found');
SELECT is(pg_temp.ask('lea', $$ SELECT state || ' ' || (requested_by = {lea})::text || ' ' || (started_at IS NULL)::text
                                   FROM app.operator_institution_exit_request({fak_a}, 'KLASA: 602-04/26-01/1', 'Sveuciliste A, referada (test)') $$),
  'requested true true', 'the operator records the written request of fak-a');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({fak_a}, 'KLASA 2', 'Primatelj') $$),
  'ZD409: conflict', 'a second open exit of the same institution is refused');
CREATE TEMP TABLE ex AS SELECT id FROM identity.institution_exit;
INSERT INTO ref SELECT 'exit1', id::text FROM ex;

-- 5. Nothing is read before the exit runs.
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, 10) $$),
  'ZD409: conflict', 'a requested exit is not read');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({nobody}, 'institution.course', NULL, 10) $$),
  'ZD404: not found', 'an unknown exit is not found');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_finish({exit1}, now(), NULL, 'read_failed') $$),
  'ZD409: conflict', 'a requested exit cannot finish');

-- 6. The run and the reader.
SELECT is(pg_temp.ask('lea', $$ SELECT state || ' ' || (started_by = {lea})::text FROM app.operator_institution_exit_start({exit1}) $$),
  'running true', 'the operator starts the exit');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_start({exit1}) $$),
  'ZD409: conflict', 'a fresh running exit is not started again');
-- The run names itself by its start, in milliseconds as the server reads it;
-- the request is kept the same way, so a start in its millisecond is never before it.
SELECT is((SELECT requested_at = date_trunc('milliseconds', requested_at) FROM identity.institution_exit WHERE id = pg_temp.id('exit1')),
  true, 'the request is kept in milliseconds');
INSERT INTO ref SELECT 'run1', started_at::text FROM identity.institution_exit WHERE id = pg_temp.id('exit1');
SELECT is((SELECT started_at = date_trunc('milliseconds', started_at) FROM identity.institution_exit WHERE id = pg_temp.id('exit1')),
  true, 'the start is kept in milliseconds');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, 1000) $$),
  (SELECT count(*)::text FROM institution.course WHERE institution_id = pg_temp.id('fak_a')),
  'the reader gives every course of fak-a');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, 1000)
                                 WHERE row_data ->> 'institution_id' <> {fak_a} $$),
  '0', 'and none of fak-b');
SELECT ok((SELECT count(*) FROM institution.course WHERE institution_id = pg_temp.id('fak_a')) >= 2
          AND (SELECT count(*) FROM institution.course WHERE institution_id = pg_temp.id('fak_b')) >= 1,
  'the fixture has courses on both sides, so the two checks above mean something');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'identity.user_account', NULL, 1000) $$),
  (SELECT count(*)::text FROM identity.user_account WHERE institution_id = pg_temp.id('fak_a')),
  'every account of fak-a');
-- Paging: one row at a time, each page after the key of the last, gives the same rows in the same order.
CREATE FUNCTION pg_temp.paged(p_source text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_after jsonb;
  v_keys text := '';
  v_page text;
  i int := 0;
BEGIN
  LOOP
    v_page := pg_temp.ask('lea', format($q$ SELECT row_key::text FROM app.operator_institution_exit_rows({exit1}, %L, %L, 1) $q$,
                                        p_source, v_after::text));
    EXIT WHEN v_page IS NULL;
    v_keys := v_keys || v_page || ';';
    v_after := v_page::jsonb;
    i := i + 1;
    EXIT WHEN i > 100;
  END LOOP;
  RETURN v_keys;
END
$$;
SELECT is(pg_temp.paged('institution.course_member'),
  pg_temp.ask('lea', $$ SELECT string_agg(row_key::text || ';', '') FROM app.operator_institution_exit_rows({exit1}, 'institution.course_member', NULL, 1000) $$),
  'paging by the composite key of course_member gives the same rows in the same order');
SELECT is(pg_temp.paged('identity.session'),
  pg_temp.ask('lea', $$ SELECT string_agg(row_key::text || ';', '') FROM app.operator_institution_exit_rows({exit1}, 'identity.session', NULL, 1000) $$),
  'and by the key of the sessions');
SELECT ok(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'identity.session', NULL, 1000) $$)::int > 0,
  'fak-a has sessions to read');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'identity.session', NULL, 1000)
                                 WHERE row_data ? 'token_hash' OR row_data ? 'oidc_sid_hash' OR NOT row_data ? 'user_id' $$),
  '0', 'a session row leaves without its token hashes, with the rest of its columns');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course_enrollment_code', NULL, 1000)
                                 WHERE row_data ? 'code_hash' $$),
  '0', 'an enrolment code leaves without its hash');
INSERT INTO app.student_data_export (institution_id, student_id, status, requested_by, identity_check_ref, approved_at,
                                     job_ref, source, self_token_hash)
VALUES (pg_temp.id('fak_a'), pg_temp.id('ana'), 'approved', pg_temp.id('ana'), 'aai', now(), 'self', 'self',
        sha256('izmisljeni-345'::bytea));
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text || ' ' || count(*) FILTER (WHERE row_data ? 'self_token_hash' OR row_data ? 'token_hash')
                                       || ' ' || bool_and(row_data ? 'student_id' AND row_data ? 'job_ref')::text
                                  FROM app.operator_institution_exit_rows({exit1}, 'app.student_data_export', NULL, 1000)
                                 WHERE row_data ->> 'source' = 'self' $$),
  '1 0 true', 'a student''s own export leaves without its token hashes, with the rest of its columns');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'evidence.project', NULL, 1000) $$),
  (SELECT count(*)::text FROM evidence.project WHERE institution_id = pg_temp.id('fak_a')),
  'a source of the evidence owner is read through its reader');
SELECT is(pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, %L, NULL, 1)', s)),
  'ZD422: invalid input', format('%s is not a source', s))
FROM unnest(ARRAY['identity.webauthn_credential', 'identity.platform_operator', 'identity.institution_exit',
                  'identity.problem_report', 'collaboration.work_self_note', 'pg_catalog.pg_authid',
                  'institution.course; SELECT 1', 'INSTITUTION.COURSE', 'course', 'evidence.domain',
                  'identity.app_admin', 'audit.operator_action_log', 'identity.session_webauthn_confirmation',
                  'identity.totp_credential', 'identity.totp_recovery_code', 'identity.operator_aps_code',
                  'collaboration.student_studio', 'collaboration.version_note', 'collaboration.named_review_share', 'collaboration.editing_place', 'institution.student_task_plan', 'institution.repository_details', 'institution.lti_launch']) AS u (s);
-- Every source of the list is read by the reader (first page), so a table
-- placed on the list that the reader cannot page or reach fails here.
SELECT is_empty(
  $$ SELECT s.source || ': ' || r.answer FROM app.institution_exit_sources() s
      CROSS JOIN LATERAL (SELECT pg_temp.ask('lea', format('SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, %L, NULL, 1)',
                                                           s.source)) AS answer) r
      WHERE r.answer IS NULL OR r.answer !~ '^[01]$' $$,
  'the reader reads the first page of every source of the list');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', '["a", "b"]', 10) $$),
  'ZD422: invalid input', 'a key of another length is invalid');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', '{"a": 1}', 10) $$),
  'ZD422: invalid input', 'a key that is no array is invalid');
SELECT is(pg_temp.ask('lea', format($$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, %s) $$, n)),
  'ZD422: invalid input', format('a page of %s rows is invalid', n))
FROM unnest(ARRAY[0, -1, 1001]) AS n;
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, NULL) $$),
  'ZD422: invalid input', 'no page size is invalid');

-- 7. The end of a run.
SELECT is(pg_temp.ask('lea', format('SELECT state FROM app.operator_institution_exit_finish({exit1}, {run1}, %s, %s)', f.sha, f.code)),
  'ZD422: invalid input', format('finish with %s and %s is invalid', f.sha, f.code))
FROM (VALUES ('NULL', 'NULL'), (quote_literal(repeat('a', 64)), $$'read_failed'$$), ($$'abc'$$, 'NULL'),
             (quote_literal(repeat('A', 64)), 'NULL'), ('NULL', $$'deleted'$$)) AS f (sha, code);
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_finish({exit1}, NULL, NULL, 'read_failed') $$),
  'ZD422: invalid input', 'a finish that names no run is invalid');
SELECT is(pg_temp.ask('lea', format('SELECT state FROM app.operator_institution_exit_finish({exit1}, %L, %L, NULL)',
                                    (SELECT started_at - interval '1 millisecond' FROM identity.institution_exit WHERE id = pg_temp.id('exit1')),
                                    repeat('ab', 32))),
  'ZD409: conflict', 'another run cannot finish the exit');
SELECT is(pg_temp.ask('lea', format('SELECT state || %L || manifest_sha256 FROM app.operator_institution_exit_finish({exit1}, {run1}, %L, NULL)', ' ', repeat('ab', 32))),
  'ready ' || repeat('ab', 32), 'the run ends ready with the hash of its manifest');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit1}, 'institution.course', NULL, 10) $$),
  'ZD409: conflict', 'a ready exit is not read any more');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_start({exit1}) $$),
  'ZD409: conflict', 'a ready exit is not started again');
-- A failed run starts again; its time and code are cleared.
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({fak_b}, 'KLASA 3', 'Primatelj B') $$),
  'requested', 'an exit of fak-b');
INSERT INTO ref SELECT 'exit2', id::text FROM identity.institution_exit WHERE institution_id = pg_temp.id('fak_b');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_start({exit2}) $$), 'running', 'runs');
INSERT INTO ref SELECT 'run2', started_at::text FROM identity.institution_exit WHERE id = pg_temp.id('exit2');
SELECT is(pg_temp.ask('lea', $$ SELECT state || ' ' || failure_code FROM app.operator_institution_exit_finish({exit2}, {run2}, NULL, 'storage_failed') $$),
  'failed storage_failed', 'fails with its code');
SELECT is(pg_temp.ask('lea', $$ SELECT state || ' ' || (failure_code IS NULL AND finished_at IS NULL)::text FROM app.operator_institution_exit_start({exit2}) $$),
  'running true', 'and runs again');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exit_rows({exit2}, 'institution.course', NULL, 1000)
                                 WHERE row_data ->> 'institution_id' <> {fak_b} $$),
  '0', 'the exit of fak-b reads only fak-b');
-- A run left behind by a crash is taken over after 6 hours, not before.
SET LOCAL session_replication_role = replica;
UPDATE identity.institution_exit SET started_at = started_at - interval '7 hours', requested_at = requested_at - interval '7 hours'
 WHERE id = pg_temp.id('exit2');
SET LOCAL session_replication_role = origin;
UPDATE ref SET val = (SELECT started_at::text FROM identity.institution_exit WHERE id = pg_temp.id('exit2')) WHERE name = 'run2';
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_start({exit2}) $$), 'running',
  'a run older than 6 hours starts again');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_finish({exit2}, {run2}, NULL, 'read_failed') $$),
  'ZD409: conflict', 'the run left behind can no longer finish the exit the new run took over');
SELECT is(pg_temp.ask('lea', $$ SELECT count(*)::text FROM app.operator_institution_exits(10) $$), '2', 'the operator lists both');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(institution_id::text, ',' ORDER BY requested_at DESC) FROM app.operator_institution_exits(10) $$),
  pg_temp.id('fak_a')::text || ',' || pg_temp.id('fak_b')::text, 'newest first');
SELECT is(pg_temp.ask('lea', $$ SELECT state FROM app.operator_institution_exit_request({fak_a}, 'KLASA 4', 'Primatelj') $$),
  'requested', 'after a ready exit the institution may ask again');

-- 8. What an exit records never changes, and nothing is deleted.
SELECT is(pg_temp.ask_as('ductus_identity', 'lea', q.sql), 'ZD409: conflict', q.what)
FROM (VALUES
  ($$ UPDATE identity.institution_exit SET written_request_ref = 'drugo' WHERE id = {exit1} RETURNING 'x' $$,
   'the request reference never changes, for the owner too'),
  ($$ UPDATE identity.institution_exit SET recipient_label = 'drugi' WHERE id = {exit1} RETURNING 'x' $$,
   'nor the recipient'),
  ($$ UPDATE identity.institution_exit SET state = 'running', finished_at = NULL, manifest_sha256 = NULL
       WHERE id = {exit1} RETURNING 'x' $$, 'a ready exit does not run again'),
  ($$ UPDATE identity.institution_exit SET state = 'handed_over' WHERE id = {exit1} RETURNING 'x' $$,
   'no function here hands a package over (P03)'),
  ($$ DELETE FROM identity.institution_exit WHERE id = {exit1} RETURNING 'x' $$, 'an exit is never deleted')
) AS q (sql, what);
SELECT is(pg_temp.ask_as('ductus_identity', 'lea', 'TRUNCATE identity.institution_exit'), 'ZD409: conflict', 'nor truncated');

SELECT * FROM finish();
ROLLBACK;
