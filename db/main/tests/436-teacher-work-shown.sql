-- ARH-S8c (20261227440000): app.teacher_work_shown, one work as its teacher is shown it. With the
-- names shown it is teacher_work_get, row for row; with the names hidden it gives no name; with the
-- labels in use it gives labels, in the order of the labels, and does not tell a late work. The
-- access matrix is that of teacher_work_get. All people and documents are the invented ones of the
-- shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Marko teaches K1 too, so a second teacher of the same course is there.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher', now() - interval '1 day');

-- A second work in the same assignment (Dora's), so the neighbours exist.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
VALUES ('project-dora', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
VALUES ('doc-dora', pg_temp.id('fak_a'), 'project-dora', pg_temp.id('dora'), pg_temp.h('d'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-dora', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
       ('doc-dora', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('e')),
       ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT p.id, p.institution_id, n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Anić'), ('dora', 'Dora', 'Dorić')) AS n(who, given, family)
  JOIN person p ON p.name = n.who
ON CONFLICT (user_id) DO UPDATE SET given_name = excluded.given_name, family_name = excluded.family_name;

CREATE FUNCTION pg_temp.set(p_on boolean) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format('SELECT collaboration.set_anonymous_grading(%L::uuid, %L)::text',
    pg_temp.id('z1'), p_on))
$$;
CREATE FUNCTION pg_temp.shown(p_actor text, p_document text, p_what text DEFAULT 'w') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (%s)::text FROM app.teacher_work_shown(%L) w', p_what, p_document))
$$;
CREATE FUNCTION pg_temp.kept(p_actor text, p_document text, p_what text DEFAULT 'w') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT (%s)::text FROM app.teacher_work_get(%L) w', p_what, p_document))
$$;
-- The labels of the latest time the names were hidden.
CREATE FUNCTION pg_temp.label(p_document text) RETURNS text
LANGUAGE sql AS $$
  SELECT label::text FROM collaboration.anonymous_work_label WHERE document_id = p_document
   ORDER BY event_id DESC LIMIT 1
$$;

-- 1. Catalogue.
SELECT ok(p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (p.proconfig),
  'app.teacher_work_shown is a SECURITY DEFINER function of the identity role with an empty search_path')
FROM pg_proc p WHERE p.oid = 'app.teacher_work_shown(text)'::regprocedure;
SELECT bag_eq(
  $$ SELECT r::text FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, 'app.teacher_work_shown(text)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$,
  'only the web role executes it');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- 2. The names are shown: teacher_work_get, row for row.
SELECT is(pg_temp.shown(a, d), pg_temp.kept(a, d), 'names shown, ' || a || ' is shown ' || d || ' as it is')
  FROM (VALUES ('vesna'), ('marko')) AS t(a), (VALUES ('doc-a'), ('doc-dora')) AS u(d);
SELECT is(pg_temp.shown('vesna', 'doc-a', 'w.document_id || '' '' || w.given_name || '' '' || w.family_name'),
  'doc-a Ana Anić', 'with the permanent id and the name');

-- 3. The names are hidden and the labels turned off here: the same row without the name.
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT false $$;
SELECT is(pg_temp.set(true), 'true', 'Vesna hides the names of Z1');
SELECT is(pg_temp.shown('vesna', d, 'to_jsonb(w) - ARRAY[''given_name'', ''family_name'']'),
          pg_temp.kept('vesna', d, 'to_jsonb(w) - ARRAY[''given_name'', ''family_name'']'),
          'names hidden, ' || d || ' keeps the rest')
  FROM (VALUES ('doc-a'), ('doc-dora')) AS u(d);
SELECT is(pg_temp.shown(a, d, 'w.given_name IS NULL AND w.family_name IS NULL'), 'true',
          'names hidden, ' || a || ' gets no name of ' || d)
  FROM (VALUES ('vesna'), ('marko')) AS t(a), (VALUES ('doc-a'), ('doc-dora')) AS u(d);

-- Both hand in after the deadline: Ana's waits for its receipt, Dora's has it.
SET CONSTRAINTS ALL DEFERRED;
CREATE TEMP TABLE due AS
SELECT pg_temp.id('z1') AS z1, due_at FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
SELECT r.id::uuid, pg_temp.id('fak_a'), due.z1, 2, r.project, r.doc, pg_temp.id(r.who), 1,
       pg_temp.h(r.letter), due.due_at + interval '30 seconds'
  FROM due, (VALUES
    ('00000000-0000-4000-8000-0000000000e1', 'project-a', 'doc-a', 'ana', 'g'),
    ('00000000-0000-4000-8000-0000000000e2', 'project-dora', 'doc-dora', 'dora', 'e')
  ) AS r (id, project, doc, who, letter);
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, due.due_at, q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q, due;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from, valid_to)
VALUES ('key-o', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('77', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day', NULL);
WITH p AS (
  SELECT s.id, s.institution_id, s.principal_id,
         '{"evidenceRecord":"with_gaps","receiptSchema":"ductus-submission-receipt-v2"}'::text AS payload
    FROM evidence.submission s WHERE s.principal_id = pg_temp.id('dora')
), i AS (
  INSERT INTO evidence.submission_receipt_issuance
    (submission_id, institution_id, principal_id, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  SELECT p.id, p.institution_id, p.principal_id, 'key-o', '1', now(), p.payload,
         encode(sha256(convert_to(p.payload, 'UTF8')), 'hex') FROM p
  RETURNING *
)
INSERT INTO evidence.submission_receipt (submission_id, institution_id, principal_id, issuance_id, key_id, key_version,
                                         signed_at, receipt_payload, payload_digest_sha256, signature)
SELECT i.submission_id, i.institution_id, i.principal_id, i.id, i.key_id, i.key_version, i.signed_at,
       i.receipt_payload, i.payload_digest_sha256,
       jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-o', 'keyVersion', '1', 'signatureEncoding', 'raw',
                          'signatureBase64Url', repeat('A', 86))
  FROM i;
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.kept('vesna', d, 'w.state'), 'nakon_roka', d || ' came after the deadline')
  FROM (VALUES ('doc-a'), ('doc-dora')) AS u(d);

-- 4. The labels are in use, as migrated.
CREATE OR REPLACE FUNCTION collaboration.work_refs_use_labels() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT true $$;

SELECT is(pg_temp.shown(a, d, 'w.document_id'), pg_temp.label(d), a || ' is shown the label of ' || d)
  FROM (VALUES ('vesna'), ('marko')) AS t(a), (VALUES ('doc-a'), ('doc-dora')) AS u(d);
SELECT is(pg_temp.shown('vesna', 'doc-a', 'w.student_id'),
          pg_temp.ask('vesna', format('SELECT shown_id::text FROM collaboration.shown_student_refs(%L::uuid, ARRAY[%L::uuid])',
            pg_temp.id('z1'), pg_temp.id('ana'))), 'the student is a label too');
SELECT isnt(pg_temp.shown('vesna', 'doc-a', 'w.student_id'), pg_temp.id('ana')::text, 'and not the permanent id');
SELECT is(pg_temp.shown('vesna', 'doc-a', 'w.given_name IS NULL AND w.family_name IS NULL'), 'true', 'without the name');
SELECT is(pg_temp.shown('vesna', 'doc-a', 'w.assignment_id'), pg_temp.id('z1')::text, 'in its assignment');
SELECT is(pg_temp.shown('vesna', 'doc-a', 'w.state'), 'ceka', 'a late work that waits only waits');
SELECT is(pg_temp.shown('vesna', 'doc-dora', 'w.state'), 'predano', 'a late work with a receipt is handed in');
SELECT is(pg_temp.shown('vesna', d, 'coalesce(w.prev_document_id, ''-'') || '' '' || coalesce(w.next_document_id, ''-'')'),
          CASE WHEN pg_temp.label(d) COLLATE "C" < pg_temp.label(o) COLLATE "C"
               THEN '- ' || pg_temp.label(o) ELSE pg_temp.label(o) || ' -' END,
          'the neighbour of ' || d || ' is a label, in the order of the labels')
  FROM (VALUES ('doc-a', 'doc-dora'), ('doc-dora', 'doc-a')) AS u(d, o);

-- 5. The access matrix, with the names hidden: no row and nothing of the labels.
SELECT is(pg_temp.ask(a, $$ SELECT count(*) FROM app.teacher_work_shown('doc-a') $$), '0',
  a || ' is shown nothing of Ana''s work')
FROM (VALUES ('ana'), ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS t(a);
SELECT is(pg_temp.ask('vesna', format('SELECT count(*) FROM app.teacher_work_shown(%L)', d)), '0', what || ' gives nothing')
FROM (VALUES ('doc-nema', 'an unknown document'), ('doc-b', 'another institution''s document')) AS t(d, what);
SELECT is(pg_temp.ask('vesna', format('SELECT count(*) FROM app.teacher_work_shown(%L)', pg_temp.label('doc-a'))), '0',
  'a label is not a document id here');
SELECT matches(pg_temp.ask(s, $$ SELECT count(*) FROM app.teacher_work_shown('doc-a') $$), '^ZD401',
  'session ' || s || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t(s);

-- 6. After the reveal it is teacher_work_get again, the late state included.
SELECT is(pg_temp.ask('vesna', format($$ SELECT created::text
    FROM collaboration.publish_assessment(%L, 0, '[]', 'Izmišljeno obrazloženje.') $$, d)),
  'true', 'Vesna publishes the justification of ' || d)
  FROM (VALUES ('doc-a'), ('doc-dora')) AS u(d);
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.put_work_grade(%L, ''4'', NULL, true)::text', d)),
  'true', 'and the grade of ' || d)
  FROM (VALUES ('doc-a'), ('doc-dora')) AS u(d);
SELECT is(pg_temp.ask('vesna', format('SELECT collaboration.reveal_anonymous_grading(%L::uuid)::text', pg_temp.id('z1'))),
  'true', 'Vesna reveals the names of Z1');
SELECT is(pg_temp.shown('vesna', d), pg_temp.kept('vesna', d), 'revealed, ' || d || ' is shown as it is')
  FROM (VALUES ('doc-a'), ('doc-dora')) AS u(d);

SELECT * FROM finish();
ROLLBACK;
