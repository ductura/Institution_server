-- KR-V4-SRV (F4-V18-22-R03-SRV, Ductus#2063; docs/contracts/document-schema-v4.md
-- §10), migration 20261221170000: app.open_student_work makes a new text work
-- as document v4. Dora starts a new work on Z1 through the RPC; Ana's work on
-- Z1 already exists at the v1 revision 0 and stays v1. A revision of the other
-- version is refused (ZD422, read by server/database/commit-evidence.ts as
-- 422). Every person, course and text below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

INSERT INTO ref VALUES
  ('rev0_hash', 'a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b'),
  ('rev0_v4', '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}'),
  ('rev0_v4_hash', '52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5'),
  ('text_v1', '{"nodes":[{"children":[{"text":"Izmišljena rečenica.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":1}'),
  ('text_v3', '{"nodes":[{"children":[{"marks":[],"text":"Izmišljena rečenica.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":3,"sources":[]}'),
  ('text_v4', '{"nodes":[{"children":[{"marks":[{"lang":"en","type":"lang"}],"text":"Izmišljena rečenica.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.sha(p_body text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_body, 'UTF8')), 'hex')
$$;
-- Outcome, document hash and snapshot of one open, as one line.
CREATE FUNCTION pg_temp.open(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT format('%%s|%%s|%%s', outcome, document_hash, snapshot)
          FROM app.open_student_work(%L::uuid) $q$, pg_temp.id('z1')))
$$;
CREATE FUNCTION pg_temp.doc(p_student text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id(p_student) AND p.assignment_id = pg_temp.id('z1')
$$;
CREATE FUNCTION pg_temp.pkg(p_student text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT id FROM evidence.package WHERE document_id = pg_temp.doc(p_student) $$;
-- The outcome and the version of the commit context, as one line; NULL prints as nothing.
CREATE FUNCTION pg_temp.version(p_actor text, p_document text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT format('%%s|%%s', outcome, document_schema_version)
          FROM app.evidence_commit_context(%L, 'tx-version') $q$, p_document))
$$;
-- One segment of p_student's work from revision 0 to p_final, which is also the snapshot.
CREATE FUNCTION pg_temp.commit(p_student text, p_request text, p_initial_hash text, p_final text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_student, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L)',
    pg_temp.pkg(p_student), p_request, p_initial_hash, pg_temp.sha(p_final),
    jsonb_build_object(
      'evidencePackageId', pg_temp.pkg(p_student), 'documentId', pg_temp.doc(p_student),
      'sessionId', 'capture-session-' || p_student, 'segmentId', 'segment-' || p_request,
      'evidenceSchema', 'ductus-evidence-segment-v2', 'canonicalization', 'RFC8785-JCS',
      'hashAlgorithm', 'sha256', 'evidenceProfileId', 'standard-v1', 'sequenceFrom', 1,
      'sequenceTo', 1, 'eventCount', 1, 'observedStartedAt', '2026-10-14T10:00:00.000Z',
      'observedEndedAt', '2026-10-14T10:00:00.000Z', 'segmentHash', repeat('b', 64),
      'predecessorSegmentHash', NULL, 'payloadBytes', 123)::text,
    repeat('b', 64), 'synthetic://' || p_student || '/' || p_request, p_final))
$$;
-- Everything the evidence schema holds, as one value.
CREATE FUNCTION pg_temp.evidence_print() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT md5(string_agg(r, '|' ORDER BY r)) FROM (
    SELECT 'd' || row_to_json(x)::text FROM evidence.document x UNION ALL
    SELECT 'r' || row_to_json(x)::text FROM evidence.document_revision x UNION ALL
    SELECT 'k' || row_to_json(x)::text FROM evidence.document_checkpoint x UNION ALL
    SELECT 'p' || row_to_json(x)::text FROM evidence.package x UNION ALL
    SELECT 's' || row_to_json(x)::text FROM evidence.segment x UNION ALL
    SELECT 'c' || row_to_json(x)::text FROM evidence.receipt x
  ) AS t (r)
$$;

-- Ana's work on Z1 exists from before, at the v1 revision 0, as the RPC wrote
-- it before 20261221170000. Dora acknowledges the current version of Z1.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), pg_temp.val('rev0_hash'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.val('rev0_hash'));
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES
  ('doc-a', pg_temp.id('fak_a'), 0, evidence.revision_zero_document());
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
  evidence_profile_id, max_payload_bytes
) VALUES
  ('pkg-a', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-a', 'project-a',
   pg_temp.id('ana'), 'standard-v1', 2097152);
SET CONSTRAINTS ALL IMMEDIATE;
-- As fixtures/evidence-acceptance.inc: the RPCs write a document before its
-- revision, and this file is one transaction.
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));

-- 1. A new text work starts at the v4 revision 0.
SELECT is(pg_temp.open('dora'), concat_ws('|', 'opened', pg_temp.val('rev0_v4_hash'), pg_temp.val('rev0_v4')),
  'a new work opens at the v4 revision 0, its hash and its bytes');
SELECT is(evidence.revision_zero_document_v4(), pg_temp.val('rev0_v4'), 'the v4 revision 0 bytes are the contract''s');
SELECT is(pg_temp.sha(pg_temp.val('rev0_v4')), pg_temp.val('rev0_v4_hash'), 'and hash to the written hex');
SELECT row_eq(
  format($$ SELECT d.document_kind, d.current_revision, d.current_content_hash, r.content_hash, c.body
              FROM evidence.document d
              JOIN evidence.document_revision r ON r.document_id = d.id AND r.institution_id = d.institution_id
              JOIN evidence.document_checkpoint c ON c.document_id = d.id AND c.revision = 0
             WHERE d.id = %L AND r.revision = 0 $$, pg_temp.doc('dora')),
  ROW('text'::text, 0::bigint, pg_temp.val('rev0_v4_hash'), pg_temp.val('rev0_v4_hash'), pg_temp.val('rev0_v4')),
  'document, revision 0 and its checkpoint are the v4 revision 0 of a text work');
SELECT is(pg_temp.open('dora'), concat_ws('|', 'opened', pg_temp.val('rev0_v4_hash'), pg_temp.val('rev0_v4')),
  'a second open returns the same v4 work');
-- The server names the version by the hash of revision 0
-- (server/database/evidence-work-version.ts); the context's own column knows
-- 1 to 3 and is not read for it, so only the outcome is checked here.
SELECT matches(pg_temp.version('dora', pg_temp.doc('dora')), '^ok\|', 'the commit context opens for the new work');

-- 2. A work that exists is not touched: it opens as before, at v1.
SELECT is(pg_temp.open('ana'),
  concat_ws('|', 'opened', pg_temp.val('rev0_hash'), evidence.revision_zero_document()),
  'an existing v1 work opens at its own v1 revision 0');
SELECT is(pg_temp.version('ana', 'doc-a'), 'ok|1', 'and its commit context still names version 1');

-- 3. Nobody else opens the new work.
SELECT is(pg_temp.version(p.name, pg_temp.doc('dora')), 'not_found|', p.why)
FROM (VALUES ('ana', 'another student of the course gets not_found'),
             ('vesna', 'the teacher of the assignment gets not_found'),
             ('tomo', 'a student of another institution gets not_found')) AS p (name, why);

-- 4. A v1 or v3 snapshot on the new v4 work is refused with ZD422 and writes
-- nothing; the same segment with a v4 snapshot is accepted.
CREATE TEMP TABLE print_before AS SELECT pg_temp.evidence_print() AS v;
SELECT is(pg_temp.commit('dora', 'dora-v1', pg_temp.val('rev0_v4_hash'), pg_temp.val('text_v1')),
  'ZD422: revision of another document version', 'a v1 snapshot on a v4 work is refused (ZD422, 422 on the route)');
SELECT is(pg_temp.commit('dora', 'dora-v3', pg_temp.val('rev0_v4_hash'), pg_temp.val('text_v3')),
  'ZD422: revision of another document version', 'a v3 snapshot on a v4 work is refused');
SELECT is(pg_temp.evidence_print(), (SELECT v FROM print_before), 'and the refusals write nothing');
SELECT is(pg_temp.commit('dora', 'dora-v4', pg_temp.val('rev0_v4_hash'), pg_temp.val('text_v4')),
  'reserved', 'a v4 snapshot on the same work is accepted');

-- 5. The old work keeps its own version the other way round.
SELECT is(pg_temp.commit('ana', 'ana-v4', pg_temp.val('rev0_hash'), pg_temp.val('text_v4')),
  'ZD422: revision of another document version', 'a v4 snapshot on an existing v1 work is refused');
SELECT is(pg_temp.commit('ana', 'ana-v1', pg_temp.val('rev0_hash'), pg_temp.val('text_v1')),
  'reserved', 'and a v1 snapshot on it is still accepted');

SELECT * FROM finish();
ROLLBACK;
