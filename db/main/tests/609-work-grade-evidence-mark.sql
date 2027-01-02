-- OC-241: a published grade carries the mark of the evidence package as it was then: the
-- package, the hash of the last confirmed segment and how many confirmed segments it had. A
-- draft carries none, a segment without a signed receipt does not count, a later segment does
-- not change what was marked, nobody sets the mark from outside, and only the student who owns
-- the work reads the marks of the own published grades (C-23).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.put(p_grade text, p_reason text, p_publish boolean)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format(
    $q$ SELECT collaboration.put_work_grade('doc-a', %L, %L, %L)::text $q$,
    p_grade, p_reason, p_publish));
$$;
-- package/hash/count of every mark the actor reads, oldest first.
CREATE FUNCTION pg_temp.marks(p_actor text, p_doc text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT string_agg(evidence_package_id || '/' || left(segment_hash, 2) || '/' || segment_count,
                          ' ' ORDER BY segment_count, grade_id)
          FROM collaboration.read_work_grade_marks(%L) $q$, p_doc));
$$;

-- Two segments of Ana's work, only the first with a signed receipt.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-a-1', pg_temp.descriptor(), 0,
    repeat('a', 64), repeat('d', 64), repeat('b', 64)),
  'reserved', 'the first segment is accepted');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'request-a-1'), 'signed', 'its receipt is signed');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-a-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)),
  'reserved', 'the second segment is accepted');

CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;

-- The work is submitted and the teacher has published a justification.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
SELECT '00000000-0000-4000-8000-000000609e01', r.institution_id, pg_temp.id('z1'), 2, 'project-a',
       'doc-a', pg_temp.id('ana'), r.revision, r.content_hash, now() - interval '1 hour'
  FROM evidence.document_revision r WHERE r.document_id = 'doc-a' AND r.revision = 1;
INSERT INTO evidence.submission (
  submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
       q.content_hash, q.requested_at, (SELECT z1_due FROM due), q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000609e01';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a', 0, '[]', 'Izmišljeno obrazloženje.') $$),
  'true', 'the teacher publishes the justification');

-- A draft has no mark; the publication has the one of the confirmed part of the record.
SELECT is(pg_temp.put('4', NULL, false), 'true', 'the teacher writes a draft');
SELECT is((SELECT count(*) FROM collaboration.work_grade WHERE evidence_package_id IS NOT NULL), 0::bigint,
  'a draft carries no mark');
SELECT is(pg_temp.put('4', NULL, true), 'true', 'the teacher publishes the grade');
SELECT is(pg_temp.marks('ana'), 'pkg-a/bb/1',
  'the mark names the last segment with a signed receipt, not the one still waiting');

-- A later confirmed segment leaves the mark as it was; the next publication takes its own.
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'request-a-2'), 'signed', 'the second receipt is signed');
SELECT is(pg_temp.marks('ana'), 'pkg-a/bb/1', 'the published mark does not move with the record');
SELECT is(pg_temp.put('5', 'Ispravak nakon pregleda.', false), 'true', 'the teacher drafts another grade');
SELECT is(pg_temp.marks('ana'), 'pkg-a/bb/1', 'a draft adds nothing the student reads');

-- Nobody sets a mark from outside, and a mark cannot be changed afterwards.
SET LOCAL ROLE ductus_identity;
INSERT INTO collaboration.work_grade (institution_id, document_id, assignment_id, owner_id, author_id,
  grade, reason, published, assessment_publication_id, replaces_id, evidence_package_id,
  evidence_segment_hash, evidence_segment_count)
SELECT g.institution_id, g.document_id, g.assignment_id, g.owner_id, g.author_id, '5', 'Izmišljeno.', true,
       (SELECT x.assessment_publication_id FROM collaboration.work_grade x WHERE x.published LIMIT 1),
       g.id, 'pkg-b', repeat('f', 64), 9
  FROM collaboration.work_grade g
 WHERE NOT EXISTS (SELECT 1 FROM collaboration.work_grade n WHERE n.replaces_id = g.id);
RESET ROLE;
SELECT is(pg_temp.marks('ana'), 'pkg-a/bb/1 pkg-a/cc/2',
  'the mark a row brings is replaced by the one of the record');
SELECT throws_ok(
  $$ UPDATE collaboration.work_grade SET evidence_segment_count = 1 WHERE document_id = 'doc-a' $$,
  'ZD409', 'work grade is append-only', 'a mark is not changed afterwards');

-- Only the owner of the work reads the marks; no one else learns that there are any.
SELECT is(pg_temp.marks(actor), NULL, actor || ' reads no marks')
  FROM (VALUES ('vesna'), ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo'), ('lea'))
       AS actors(actor);
SELECT is(pg_temp.marks('ana', 'doc-missing'), NULL, 'an unknown work has none');
SELECT matches(pg_temp.marks('anon'), '^ZD401', 'reading needs an active session');

-- A work without a confirmed segment is published without a mark.
SELECT is((SELECT count(*) FROM app.evidence_package_mark('doc-b')), 0::bigint,
  'a package without a confirmed segment gives no mark');

SELECT bag_eq(
  $$ SELECT r || ':' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention',
       'ductus_auth', 'ductus_evidence', 'ductus_identity', 'ductus_test_stranger']) r
       CROSS JOIN unnest(ARRAY['app.evidence_package_mark(text)', 'collaboration.work_grade_mark()',
         'collaboration.read_work_grade_marks(text)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_evidence:app.evidence_package_mark(text)'),
            ('ductus_identity:app.evidence_package_mark(text)'),
            ('ductus_identity:collaboration.work_grade_mark()'),
            ('ductus_identity:collaboration.read_work_grade_marks(text)'),
            ('ductus_app:collaboration.read_work_grade_marks(text)') $$,
  'the application role only reads the marks; the mark itself is taken by the owners');

SELECT * FROM finish();
ROLLBACK;
