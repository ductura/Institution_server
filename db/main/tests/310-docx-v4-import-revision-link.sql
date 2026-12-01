-- UVOZ-DOCX-POHRANA-V4-SRV: all actors and evidence below are synthetic.
-- The regular suite rolls back its fixture. On a disposable database only,
-- use psql -v docx_late_bind_disposable=true -f <this file> to commit one
-- signed fixture and test the refusal in a second transaction.
\if :{?docx_late_bind_disposable}
\else
  \set docx_late_bind_disposable false
\endif
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SELECT is(pg_temp.ask('dora', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('z1'))),
  'opened', 'owner opens a V4 work');
INSERT INTO ref SELECT 'docx-work', id FROM evidence.document WHERE principal_id = pg_temp.id('dora');
INSERT INTO ref SELECT 'docx-package', id FROM evidence.package WHERE document_id = (SELECT val FROM ref WHERE name = 'docx-work');
INSERT INTO ref VALUES
  ('docx-id', '00000000-0000-4000-8000-000000000310'),
  ('docx-fragment-sha', pg_temp.sha('synthetic imported V4 fragment')),
  ('docx-final', '{"nodes":[{"children":[{"marks":[],"text":"Izmišljeni uvoz.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}');

CREATE FUNCTION pg_temp.docx_ref(p_name text) RETURNS text LANGUAGE sql STABLE
AS $$ SELECT val FROM ref WHERE name = 'docx-' || p_name $$;

CREATE FUNCTION pg_temp.docx_request() RETURNS text LANGUAGE sql STABLE
AS $$ SELECT 'docx-import-v4-' || pg_temp.docx_ref('id') $$;

CREATE FUNCTION pg_temp.docx_manifest(p_schema integer DEFAULT 4) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'manifestSchema', 'ductus-import-manifest-v2', 'fileFormat', 'docx', 'importKind', 'file-upload',
    'documentId', pg_temp.docx_ref('work'), 'importId', pg_temp.docx_ref('id'),
    'contentSha256', pg_temp.docx_ref('fragment-sha'), 'contentSchemaVersion', p_schema,
    'fileName', 'Izmišljeni dokument.docx'
  )::text
$$;

CREATE FUNCTION pg_temp.docx_reserve() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dora', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L,%L,0,%L,%L,%L::jsonb,%L,%L,%L,%L::jsonb)',
    p.id, pg_temp.docx_request(), pg_temp.sha(evidence.revision_zero_document_v4()),
    pg_temp.sha(pg_temp.docx_ref('final')),
    (pg_temp.descriptor(p_package => p.id, p_document => p.document_id, p_segment => pg_temp.docx_request())
      || jsonb_build_object('evidenceSchema', 'ductus-evidence-segment-v4', 'evidenceProfileId', p.evidence_profile_id))::text,
    repeat('b', 64), 'synthetic://docx/import', pg_temp.docx_ref('final'), '[]'
  )) FROM evidence.package p WHERE p.id = pg_temp.docx_ref('package')
$$;

-- Only the DB signing protocol is exercised here. The receipt crypto is
-- verified with an actual Ed25519 signer by the server's receipt-v2 tests.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
SELECT 'docx-test', '1', p.evidence_domain_id, p.institution_id, 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day'
FROM evidence.package p WHERE p.id = pg_temp.docx_ref('package');
RESET ROLE;

CREATE FUNCTION pg_temp.docx_sign() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dora', format('SELECT outcome FROM app.attach_receipt_signature(%L::uuid,%L,%L::jsonb)',
    r.id, pg_temp.sha(r.receipt_payload), jsonb_build_object(
      'algorithm', 'Ed25519', 'keyId', 'docx-test', 'keyVersion', '1',
      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)
    )::text))
  FROM evidence.receipt r WHERE r.client_request_id = pg_temp.docx_request()
$$;

CREATE FUNCTION pg_temp.docx_link(
  p_actor text DEFAULT 'dora', p_match_only boolean DEFAULT false,
  p_manifest text DEFAULT NULL, p_manifest_sha text DEFAULT NULL, p_segment_hash text DEFAULT repeat('b',64),
  p_final_hash text DEFAULT NULL, p_role text DEFAULT 'ductus_evidence'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as(p_role, p_actor, format(
    'SELECT evidence.%I(%L::uuid,%L,0,%L,1,%L,%L,%L,%L,%L::uuid,%L,%L%s)',
    CASE WHEN p_match_only THEN 'matches_docx_v4_import_revision' ELSE 'bind_docx_v4_import_revision' END,
    pg_temp.docx_ref('id'), pg_temp.docx_ref('work'), pg_temp.sha(evidence.revision_zero_document_v4()),
    coalesce(p_final_hash, pg_temp.sha(pg_temp.docx_ref('final'))), pg_temp.docx_ref('package'),
    pg_temp.docx_request(), p_segment_hash,
    (SELECT id FROM evidence.receipt WHERE client_request_id = pg_temp.docx_request()),
    coalesce(p_manifest_sha, pg_temp.sha(coalesce(p_manifest, pg_temp.docx_manifest()))),
    pg_temp.docx_ref('fragment-sha'),
    CASE WHEN p_match_only THEN '' ELSE format(',%L', coalesce(p_manifest, pg_temp.docx_manifest())) END
  ))
$$;

\if :docx_late_bind_disposable
SELECT is(pg_temp.docx_reserve(), 'reserved', 'the original transaction reserves the receipt');
SELECT is(pg_temp.docx_sign(), 'signed', 'the original transaction signs its receipt');
COMMIT;
BEGIN;
SELECT is((SELECT status FROM evidence.receipt WHERE client_request_id = pg_temp.docx_request()),
  'signed', 'the second transaction can see the exact previously signed receipt');
SELECT is(pg_temp.docx_link(), 'false', 'the second transaction cannot bind that receipt');
SELECT is((SELECT count(*)::integer FROM evidence.docx_v4_import_revision_link), 0, 'there is no late link');
\else
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
  WHERE oid = 'evidence.docx_v4_import_revision_link'::regclass), 'RLS is forced');
SELECT is((SELECT count(*)::integer FROM pg_constraint WHERE contype = 'f'
  AND conrelid = 'evidence.docx_v4_import_revision_link'::regclass
  AND confdeltype = 'a' AND array_length(conkey, 1) >= 3), 5, 'all links are composite and do not cascade');
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_evidence',
    'ductus_identity','ductus_auth','ductus_test_stranger','public']) r
    WHERE has_table_privilege(r, 'evidence.docx_v4_import_revision_link', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') $$,
  ARRAY['ductus_evidence'], 'only the evidence owner has direct table privileges');
SELECT bag_eq(
  $$ SELECT r || ':' || p.proname FROM pg_proc p
    CROSS JOIN unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_evidence',
      'ductus_identity','ductus_auth','ductus_test_stranger','public']) r
    WHERE p.pronamespace = 'evidence'::regnamespace
      AND p.proname IN ('bind_docx_v4_import_revision', 'matches_docx_v4_import_revision')
      AND has_function_privilege(r, p.oid, 'EXECUTE') $$,
  ARRAY['ductus_evidence:bind_docx_v4_import_revision', 'ductus_evidence:matches_docx_v4_import_revision'],
  'only the evidence owner can execute either private link function');
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_evidence',
    'ductus_auth','ductus_test_stranger','public']) r
    WHERE has_function_privilege(r, 'app.docx_v4_import_allowed(text)', 'EXECUTE') $$,
  ARRAY['ductus_evidence'], 'only the evidence owner can use the private wrapper');
SELECT matches(pg_temp.docx_link(p_role => 'ductus_app'), '^42501:', 'web role cannot bind');
SELECT matches(pg_temp.docx_link(p_match_only => true, p_role => 'ductus_app'), '^42501:', 'web role cannot inspect links');
SELECT is(pg_temp.docx_link(), 'false', 'no accepted revision means no link');

-- A deliberately failed transaction branch rolls all three writes back.
CREATE FUNCTION pg_temp.docx_rollback() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_reserved text;
  v_signed text;
  v_bound text;
BEGIN
  v_reserved := pg_temp.docx_reserve();
  v_signed := pg_temp.docx_sign();
  v_bound := pg_temp.docx_link();
  RAISE EXCEPTION USING ERRCODE = 'ZX310', MESSAGE = concat_ws('|', v_reserved, v_signed, v_bound);
EXCEPTION WHEN SQLSTATE 'ZX310' THEN
  RETURN SQLERRM;
END
$$;
SELECT is(pg_temp.docx_rollback(), 'reserved|signed|true', 'the link is written inside the acceptance transaction');
SELECT is((SELECT count(*)::integer FROM evidence.docx_v4_import_revision_link), 0, 'rollback removes the link');
SELECT is((SELECT count(*)::integer FROM evidence.receipt WHERE client_request_id = pg_temp.docx_request()), 0,
  'rollback removes its signed receipt');
SELECT is((SELECT count(*)::integer FROM evidence.segment WHERE id = pg_temp.docx_request()), 0,
  'rollback removes its segment');
SELECT is((SELECT current_revision FROM evidence.document WHERE id = pg_temp.docx_ref('work')), 0::bigint,
  'rollback leaves the work at its prior revision');

SELECT is(pg_temp.docx_reserve(), 'reserved', 'the same import can retry after rollback');
SELECT is(pg_temp.docx_link(), 'false', 'a reservation without a signed receipt does not bind');
SELECT is(pg_temp.docx_sign(), 'signed', 'the existing signer attaches the receipt');
SELECT is(pg_temp.docx_link('ana'), 'false', 'another student in the same institution cannot bind');
SELECT is(pg_temp.docx_link('tomo'), 'false', 'a student in another institution cannot bind');
SELECT is(pg_temp.docx_link(p_manifest_sha => repeat('c', 64)), 'false', 'wrong manifest hash does not bind');
SELECT is(pg_temp.docx_link(p_manifest => pg_temp.docx_manifest(3)), 'false', 'legacy manifest does not bind');
SELECT is(pg_temp.docx_link(p_manifest => '[invalid'), 'false', 'malformed manifest does not bind');
SELECT is(pg_temp.docx_link(p_segment_hash => repeat('c', 64)), 'false', 'wrong segment hash does not bind');
SELECT is(pg_temp.docx_link(p_final_hash => repeat('c', 64)), 'false', 'wrong revision hash does not bind');
SAVEPOINT assignment_gate;
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
        'partially_allowed', '{proofreading}', 'extended', false, pg_temp.id('vesna'));
UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 3, pg_temp.id('dora'), pg_temp.id('fak_a'));
SELECT pg_temp.docx_link() AS closed_gate_result \gset
ROLLBACK TO assignment_gate;
RELEASE assignment_gate;
SELECT is(:'closed_gate_result'::text, 'false', 'the student import gate must still allow the exact work');
SELECT is(pg_temp.docx_link(), 'true', 'the exact V4 revision, manifest, segment and receipt bind');
SELECT is(pg_temp.docx_link(), 'false', 'physical append is not repeated');
SELECT is(pg_temp.docx_link(p_match_only => true), 'true', 'exact retry finds the original immutable link');
SELECT is(pg_temp.docx_link('ana', true), 'false', 'another student cannot match the original link');
SELECT is(pg_temp.docx_link('tomo', true), 'false', 'another tenant cannot match the original link');
SELECT is(pg_temp.docx_link(p_match_only => true, p_manifest_sha => repeat('c',64)), 'false',
  'retry with replacement manifest hash cannot match');
SELECT ok((SELECT to_jsonb(l)::text NOT LIKE '%Izmišljeni%' FROM evidence.docx_v4_import_revision_link l),
  'neither the manifest nor its filename is present');
SELECT is(pg_temp.ask_as('ductus_evidence', 'dora', 'DELETE FROM evidence.docx_v4_import_revision_link'),
  'ZD403: append-only row', 'the link cannot be deleted by its owner');
SELECT is(pg_temp.ask_as('ductus_evidence', 'dora', 'TRUNCATE evidence.docx_v4_import_revision_link'),
  'ZD403: append-only row', 'the link cannot be truncated by its owner');
\endif

SELECT * FROM finish();
ROLLBACK;
