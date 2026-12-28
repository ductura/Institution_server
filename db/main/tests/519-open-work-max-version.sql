-- ED-POB-63-SRV (docs/contracts/document-schema-v5.md §11 t. 3), migration 20261228210000: the
-- caller of app.open_student_work says the newest document version it writes. 5 begins a new text
-- work from the v5 revision 0, everything else from v4; a work that exists keeps its version, and a
-- v4 snapshot on a v5 work is refused (ZD422) and writes nothing. Personas of institution.inc on Z1
-- of K1. Every person, course and text is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

INSERT INTO ref VALUES
  ('rev0_v4_hash', '52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5'),
  ('rev0_v5_hash', 'f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba'),
  ('text_v4', '{"nodes":[{"children":[{"marks":[],"text":"Izmišljena rečenica.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}'),
  ('text_v5', '{"nodes":[{"children":[{"marks":[],"text":"Izmišljena rečenica.","type":"text"}],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}');
CREATE FUNCTION pg_temp.val(p_name text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT val FROM ref WHERE name = p_name $$;
CREATE FUNCTION pg_temp.sha(p_body text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_body, 'UTF8')), 'hex')
$$;
-- The outcome and the hash of revision 0 of one open; p_args is what follows the assignment.
CREATE FUNCTION pg_temp.open(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws('|', outcome, document_hash) FROM app.open_student_work(%L::uuid%s) $q$, pg_temp.id('z1'), p_args))
$$;
-- The same, taken back, so that each case begins with no work.
CREATE FUNCTION pg_temp.tried(p_actor text, p_args text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  BEGIN
    v := pg_temp.open(p_actor, p_args);
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.doc(p_student text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id(p_student) AND p.assignment_id = pg_temp.id('z1')
$$;
CREATE FUNCTION pg_temp.pkg(p_student text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT id FROM evidence.package WHERE document_id = pg_temp.doc(p_student) $$;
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

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
RESET ROLE;
-- The RPCs write a document before its revision, and this file is one transaction.
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));

-- 1. The version a new text work begins in.
SELECT is(pg_temp.tried('dora', c.args), 'opened|' || pg_temp.val(c.hash), c.why)
FROM (VALUES (', true, 5', 'rev0_v5_hash', 'a caller that writes v5 begins a v5 work'),
             (', true, 4', 'rev0_v4_hash', 'one that writes v4 begins a v4 work'),
             (', true, NULL', 'rev0_v4_hash', 'no version is v4'),
             (', true, 0', 'rev0_v4_hash', 'nothing below 5 is v5'),
             (', true', 'rev0_v4_hash', 'a call with two arguments, as an older server sends it, is v4'),
             ('', 'rev0_v4_hash', 'and so is one with one')) AS c (args, hash, why);
SELECT is(pg_temp.tried('dora', ', false, 5'), 'not_started', 'the version alone begins nothing');
SELECT is(pg_temp.tried(c.who, ', true, 5'), c.answer, format('%s gets %s, as without the version', c.who, c.answer))
FROM (VALUES ('vesna', 'not_found'), ('tomo', 'not_found'), ('anon', 'unauthenticated')) AS c (who, answer);

-- 2. The other kinds have one version and do not read it.
SAVEPOINT kind;
UPDATE institution.assignment SET document_kind = 'slides' WHERE id = pg_temp.id('z1');
SELECT is(pg_temp.open('dora', ', true, 5'), 'opened|' || pg_temp.sha(evidence.slides_revision_zero_document()),
  'a slides work begins from its own revision 0');
ROLLBACK TO SAVEPOINT kind;

-- 3. A work that exists keeps its version, both ways.
SELECT is(pg_temp.open('ana', ', true, 4'), 'opened|' || pg_temp.val('rev0_v4_hash'), 'Ana begins a v4 work');
SELECT is(pg_temp.open('ana', ', true, 5'), 'opened|' || pg_temp.val('rev0_v4_hash'), 'it stays v4 for a newer client');
SELECT is(pg_temp.open('dora', ', true, 5'), 'opened|' || pg_temp.val('rev0_v5_hash'), 'Dora begins a v5 work');
SELECT is(pg_temp.open('dora', ', true, 4'), 'opened|' || pg_temp.val('rev0_v5_hash'), 'it stays v5 for an older client');

-- 4. A client that knows only v4 writes nothing over the v5 work.
CREATE TEMP TABLE print_before AS SELECT pg_temp.evidence_print() AS v;
SELECT is(pg_temp.commit('dora', 'dora-v4', pg_temp.val('rev0_v5_hash'), pg_temp.val('text_v4')),
  'ZD422: revision of another document version', 'a v4 snapshot on a v5 work is refused');
SELECT is(pg_temp.evidence_print(), (SELECT v FROM print_before), 'and nothing is written');
SELECT is(pg_temp.commit('dora', 'dora-v5', pg_temp.val('rev0_v5_hash'), pg_temp.val('text_v5')),
  'reserved', 'the v5 snapshot after it is accepted');

SELECT * FROM finish();
ROLLBACK;
