-- R-203 (20270102130000): of a record that cannot be read nothing is shown, and
-- it takes nothing away from the rest of the class. The student and the reader
-- of the work learn its state; nobody else learns even that. Synthetic rows only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
VALUES ('doc-a', pg_temp.id('fak_a'), 0, repeat('a', 64));

CREATE FUNCTION pg_temp.state(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws(' ', state, affected_from IS NOT NULL, affected_to IS NOT NULL)
          FROM app.read_work_record_state(%L) $q$, p_document))
$$;
-- What the replay and the summary answer, by their own readers.
CREATE FUNCTION pg_temp.shown(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ',
    pg_temp.ask(p_actor, $q$ SELECT outcome || coalesce(':' || cardinality(segment_hashes), '') FROM app.read_replay_source('doc-a') $q$),
    pg_temp.ask(p_actor, $q$ SELECT outcome || coalesce(':' || cardinality(segment_hashes), '') FROM app.read_process_summary_source('doc-a') $q$))
$$;
-- The list of the teacher: work, submitted, revision, package, segments and the first letter of the text.
CREATE FUNCTION pg_temp.class() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format($q$
    SELECT string_agg(concat_ws('|', document_id, submitted, revision, coalesce(evidence_package_id, '-'),
             coalesce(left(head_segment_hash, 1), '-'), coalesce(cardinality(segment_hashes)::text, '-'), left(body, 1)),
             '; ' ORDER BY document_id)
      FROM app.fast_path_works(%L) $q$, pg_temp.id('z1')))
$$;
CREATE FUNCTION pg_temp.expire() RETURNS void LANGUAGE sql AS $$
  UPDATE evidence.fast_path_window SET opened_at = opened_at - interval '5 minutes'
$$;
CREATE FUNCTION pg_temp.request(p_revision integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format($q$ SELECT outcome FROM app.request_submission('doc-a', %s) $q$, p_revision))
$$;
CREATE FUNCTION pg_temp.submit(p_revision integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_requested_submission(%L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = p_revision)))
$$;
CREATE FUNCTION pg_temp.sid(p_revision integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT s.id FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
   WHERE q.document_id = 'doc-a' AND s.revision = p_revision
$$;
CREATE FUNCTION pg_temp.keep(p_revision integer, p_state text, p_hash text DEFAULT NULL, p_from text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
    'SELECT app.worker_keep_submission_record_check(%L::uuid, %L::uuid, %L, %L, %L, NULL)',
    '00000000-0000-4000-8000-0000000000d1', pg_temp.sid(p_revision), p_state, p_hash, p_from))
$$;
-- A signed withdrawal, as its own rows; the signature is invented.
CREATE FUNCTION pg_temp.withdraw(p_revision integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
    withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
  SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), s.due_at, 'key-a', '1', now(),
         '{}', encode(sha256('{}'), 'hex')
    FROM evidence.submission s WHERE s.id = pg_temp.sid(p_revision);
  INSERT INTO evidence.submission_withdrawal_receipt (withdrawal_id, institution_id, principal_id, key_id, key_version,
    payload_digest_sha256, signature, bound_at)
  SELECT w.id, w.institution_id, w.principal_id, w.key_id, w.key_version, w.payload_digest_sha256,
         '{"keyId": "key-a", "keyVersion": "1", "value": "izmisljeni-potpis"}', now()
    FROM evidence.submission_withdrawal w WHERE w.submission_id = pg_temp.sid(p_revision);
  SET LOCAL session_replication_role = origin;
END
$$;

-- Catalogue.
SELECT is(
  (SELECT string_agg(format('%s %s %s %s %s', proname, proowner::regrole, prosecdef, provolatile,
            'search_path=""' = ANY (proconfig)), '; ' ORDER BY proname)
     FROM pg_proc WHERE proname IN ('document_record_state', 'read_work_record_state')),
  'document_record_state ductus_evidence t s t; read_work_record_state ductus_identity t s t',
  'both functions are STABLE SECURITY DEFINER with an empty search_path');
SELECT bag_eq(
  $$ SELECT f || ' ' || r
       FROM unnest(ARRAY['app.document_record_state(text)', 'app.read_work_record_state(text)']) AS f,
            unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                         'ductus_evidence', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('app.document_record_state(text) ductus_identity'), ('app.document_record_state(text) ductus_evidence'),
            ('app.read_work_record_state(text) ductus_app'), ('app.read_work_record_state(text) ductus_identity') $$,
  'the web role reaches the state only through the relation to the work');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- Ana commits revisions 1 and 2; Dora has a work of her own at revision 0.
SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.request(1), 'requested', 'fixture: Ana asks to submit it');
SELECT is(pg_temp.call('ana','pkg-a','request-2',
    pg_temp.descriptor(p_segment=>'segment-a-2',p_sequence_from=>2,p_sequence_to=>2,p_hash=>repeat('c',64),
      p_predecessor=>repeat('b',64)),1,repeat('d',64),repeat('e',64),repeat('c',64)),
  'reserved', 'fixture: Ana commits revision 2');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('f'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('f'));
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes
) VALUES ('pkg-d', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-d', 'project-d',
  pg_temp.id('dora'), 'standard-v1', 2097152);
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
VALUES ('doc-d', pg_temp.id('fak_a'), 0, repeat('f', 64));
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
RESET ROLE;

-- Who learns the state: the student of the work and its reader.
SELECT is(pg_temp.state(a.name), a.answer, a.why)
  FROM (VALUES ('ana', 'not_submitted f f', 'Ana reads the state of her own work'),
               ('vesna', 'not_submitted f f', 'and so does the teacher of the assignment'),
               ('dora', 'ZD403: forbidden', 'a classmate does not'),
               ('marko', 'ZD403: forbidden', 'nor a teacher of another course'),
               ('iva', 'ZD403: forbidden', 'nor the administrator'),
               ('petra', 'ZD403: forbidden', 'nor a teacher of another institution'),
               ('tomo', 'ZD403: forbidden', 'nor a student of another institution')) AS a (name, answer, why);
SELECT matches(pg_temp.state(a.name), '^ZD401', a.name || ' is not signed in')
  FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS a (name);
SELECT is(pg_temp.state('ana', 'no-such-work'), 'ZD403: forbidden', 'a work that does not exist reads the same');
SELECT is(pg_temp.shown('ana'), 'found:2 found:2', 'while writing the record is shown');
SELECT is(pg_temp.class(), 'doc-a|f|2|pkg-a|c|2|e; doc-d|f|0|pkg-d|-|0|f', 'and the teacher lists both works');

-- Submitted: the check is still going on, then the record is found complete.
SELECT is(pg_temp.submit(1), 'recorded', 'fixture: Ana submits revision 1');
SELECT is(pg_temp.state('vesna'), 'checking f f', 'before the check nothing is said about the record');
SELECT is(pg_temp.keep(1, 'unavailable'), 'unavailable', 'a check that could not be made');
SELECT is(pg_temp.state('vesna'), 'checking f f', 'is not a finding either');
SELECT is(pg_temp.shown('vesna'), 'found:1 found:1', 'and meanwhile the record is shown, up to the submission');
SAVEPOINT submitted;
SELECT is(pg_temp.keep(1, 'complete', pg_temp.h('d')), 'complete', 'the record gives the submitted text');
SELECT is(pg_temp.state('ana'), 'complete f f', 'so it is complete');
ROLLBACK TO SAVEPOINT submitted;

-- Incomplete: from when to when, for the student and the teacher alike; the record is still shown.
SELECT is(pg_temp.keep(1, 'incomplete', pg_temp.h('d'), repeat('b', 64)), 'incomplete', 'a record with a break');
SELECT is(pg_temp.state(a.name), 'incomplete t t', a.name || ' learns from when to when it is not confirmed')
  FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.shown('vesna'), 'found:1 found:1', 'the rest of it is still shown');
SELECT pg_temp.withdraw(1);
SELECT is(pg_temp.state('ana'), 'not_submitted f f', 'after the withdrawal the range of the old submission is not repeated');
ROLLBACK TO SAVEPOINT submitted;

-- Unreadable: nothing of it is shown to anyone, at once and not only in the
-- next window; the text of Ana and the work of Dora stay on the list.
SELECT pg_temp.expire();
SELECT is(pg_temp.class(), 'doc-a|t|1|pkg-a|b|1|d; doc-d|f|0|pkg-d|-|0|f', 'the window opens before the finding');
SELECT is(pg_temp.keep(1, 'unreadable'), 'unreadable', 'the record cannot be read');
SELECT is(pg_temp.state(a.name), 'unreadable f f', a.name || ' learns that')
  FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.state('dora'), 'ZD403: forbidden', 'a classmate still learns nothing');
SELECT is(pg_temp.shown(a.name), 'unavailable unavailable', a.name || ' is shown neither the replay nor the summary')
  FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.class(), 'doc-a|t|1|-|-|-|d; doc-d|f|0|pkg-d|-|0|f',
  'in the open window the record of Ana is gone, her submitted text and the work of Dora are not');
SELECT pg_temp.expire();
SELECT is(pg_temp.class(), 'doc-a|t|1|-|-|-|d; doc-d|f|0|pkg-d|-|0|f', 'and the next window says the same');
SELECT is((SELECT count(*) FROM audit.access_log WHERE surface = 'fast_path' AND document_id = 'doc-a'
             AND reader_id = pg_temp.id('vesna') AND owner_id = pg_temp.id('ana')) > 0, true,
  'the opening of the text is still logged');
SAVEPOINT unreadable;

-- The segments are the same after a withdrawal, so it stays so until a later
-- submission has a record that is read in order.
SELECT pg_temp.withdraw(1);
SELECT is(pg_temp.state('vesna'), 'unreadable f f', 'a withdrawal does not make the record readable');
SELECT is(pg_temp.shown('vesna'), 'unavailable unavailable', 'and nothing of it is shown');
SELECT pg_temp.expire();
SELECT is(pg_temp.class(), 'doc-a|f|2|-|-|-|e; doc-d|f|0|pkg-d|-|0|f', 'the teacher has the text as it is now');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission SET requested_at = requested_at - interval '1 hour';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.request(2), 'requested', 'fixture: Ana asks to submit revision 2');
SELECT is(pg_temp.submit(2), 'recorded', 'Ana can submit again');
SELECT is(pg_temp.state('ana'), 'unreadable f f', 'until the new check the record stays hidden');
SELECT is(pg_temp.keep(2, 'complete', pg_temp.h('e')), 'complete', 'the new check reads the whole record');
SELECT is(pg_temp.state('ana') || ' ' || pg_temp.shown('vesna'), 'complete f f found:2 found:2', 'and it is shown again');
ROLLBACK TO SAVEPOINT submitted;

-- Submissions checked before this state existed have only the old verdict.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_reconstruction (submission_id, institution_id, status)
VALUES (pg_temp.sid(1), pg_temp.id('fak_a'), 'mismatch');
RESET ROLE;
SELECT is(pg_temp.state('vesna') || ' ' || pg_temp.shown('vesna'), 'unreadable f f unavailable unavailable',
  'a record that gave another text than the submitted one is not shown');
ROLLBACK TO SAVEPOINT submitted;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_reconstruction (submission_id, institution_id, status)
VALUES (pg_temp.sid(1), pg_temp.id('fak_a'), 'verified');
RESET ROLE;
SELECT is(pg_temp.state('vesna'), 'complete f f', 'one that gave the submitted text is complete');
ROLLBACK TO SAVEPOINT submitted;

-- Rows that do not add up, before any check: only that work loses its record.
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.receipt WHERE evidence_package_id = 'pkg-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.class(), 'doc-a|f|2|-|-|-|e; doc-d|f|0|pkg-d|-|0|f',
  'receipts that are gone within the window take away only the record of Ana');
SELECT pg_temp.expire();
SELECT is(pg_temp.class(), 'doc-a|t|1|-|-|-|d; doc-d|f|0|pkg-d|-|0|f',
  'and a new window opens with the submitted text of Ana and the work of Dora');
ROLLBACK TO SAVEPOINT submitted;
SELECT is(pg_temp.state('vesna') || ' ' || pg_temp.shown('vesna'), 'checking f f found:1 found:1',
  'the submission is as it was');
SELECT * FROM finish();
ROLLBACK;
