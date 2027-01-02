-- R-98. An opening records access to a work. It has no revision key.
-- Requests for submission do carry a revision and a content hash.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.read_versions(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT outcome FROM app.read_work_versions('doc-a', NULL) LIMIT 1 $q$)
$$;

SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64),
  repeat('d', 64), repeat('b', 64)), 'reserved', 'owner creates the first revision');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$),
  'requested', 'a submission request references the committed revision');

CREATE TEMP TABLE saved AS
  SELECT institution_id, document_id, revision, base_revision, principal_id, content_hash
    FROM evidence.document_revision WHERE document_id = 'doc-a';
SELECT is((SELECT count(*) FROM saved), 2::bigint, 'revision zero and the committed revision');
SELECT is((SELECT count(*) FROM evidence.submission_request s
  JOIN saved v USING (institution_id, document_id, revision, content_hash)
  WHERE s.document_id = 'doc-a'), 1::bigint, 'submission matches an exact revision and digest');

CREATE TEMP VIEW openings AS SELECT * FROM audit.access_log WHERE document_id = 'doc-a';
SELECT is((SELECT count(*) FROM openings), 0::bigint, 'a version and a request are not reader openings');
SELECT is(pg_temp.read_versions('ana'), 'found', 'owner reads the version');
SELECT is(pg_temp.read_versions('petra'), 'not_found', 'teacher of another assignment is refused');
SELECT is((SELECT count(*) FROM openings), 0::bigint, 'neither action creates an opening');
-- A legacy metadata opening cannot take the audit slot of the positive
-- check below. Capture its response and roll back just this opening.
CREATE FUNCTION pg_temp.probe_draft_versions() RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  result text;
BEGIN
  BEGIN
    result := pg_temp.ask('vesna', $q$ SELECT concat_ws('|', outcome, kind, revision, saved_minute, after_deadline, restored_from_revision)
      FROM app.read_work_versions('doc-a', NULL) $q$);
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN result;
END
$$;
SELECT is(pg_temp.probe_draft_versions(), 'empty', 'a pending request gives the teacher no private version data');
SELECT is(pg_temp.ask('ana', format($$ SELECT outcome FROM app.record_submission(%L::uuid,%L) $$,
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'the student records the requested submission');
SELECT is(pg_temp.read_versions('vesna'), 'found', 'authorized teacher opens the work');
SELECT is(pg_temp.read_versions('vesna'), 'found', 'teacher opens it again');
SELECT is((SELECT count(*) FROM openings), 1::bigint, 'the two readings of the submitted revision record one opening');
SELECT ok(EXISTS (
  SELECT FROM openings a JOIN evidence.document d
    ON (a.institution_id,a.document_id) = (d.institution_id,d.id)
    JOIN evidence.project p ON (p.institution_id,p.id) = (d.institution_id,d.project_id)
    JOIN saved v ON (v.institution_id,v.document_id,v.revision,v.content_hash) =
                   (d.institution_id,d.id,d.current_revision,d.current_content_hash)
    WHERE a.owner_id = d.principal_id AND a.assignment_id = p.assignment_id
      AND a.reader_id = (SELECT val::uuid FROM ref WHERE name = 'vesna') AND a.surface = 'replay'
), 'teacher opening identifies the same work, not the revision she read');
SELECT set_eq(
  $$ SELECT * FROM saved $$,
  $$ SELECT institution_id, document_id, revision, base_revision, principal_id, content_hash
       FROM evidence.document_revision WHERE document_id = 'doc-a' $$,
  'allowed, repeated and denied reads leave every revision unchanged');
SELECT * FROM finish();
ROLLBACK;
