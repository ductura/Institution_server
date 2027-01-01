-- ED-NOV-05-SRV (20261231100000): the two records a student's work and an own earlier submitted work are compared
-- from. Only the student both works belong to reads them: a teacher, an administrator and another student read what
-- is read for a work that does not exist (C-23). Every person, document, text and hash is invented
-- (fixtures/institution.inc); everything is rolled back.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- outcome, then package and first letters of the segment hashes of each side.
CREATE FUNCTION pg_temp.pair(p_actor text, p_document text DEFAULT 'doc-a', p_earlier text DEFAULT 'doc-e') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws(' ', outcome, evidence_package_id, (SELECT string_agg(left(h, 1), '') FROM unnest(segment_hashes) h),
               earlier_package_id, (SELECT string_agg(left(h, 1), '') FROM unnest(earlier_segment_hashes) h))
          FROM app.read_own_reuse_sources(%L, %L) $q$, p_document, p_earlier))
$$;
-- When the submission of a document was asked for; the triggers that keep it as recorded are off for this one write.
CREATE FUNCTION pg_temp.asked(p_document text, p_when timestamptz) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = 'replica';
  UPDATE evidence.submission s SET requested_at = p_when
    FROM evidence.submission_request q WHERE q.id = s.submission_request_id AND q.document_id = p_document;
  UPDATE evidence.submission_request SET requested_at = p_when WHERE document_id = p_document;
  SET LOCAL session_replication_role = 'origin';
END
$$;
CREATE FUNCTION pg_temp.submit(p_actor text, p_document text, p_revision integer, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ',
    pg_temp.ask(p_actor, format('SELECT outcome FROM app.request_submission(%L, %s)', p_document, p_revision)),
    pg_temp.ask(p_actor, format('SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request WHERE document_id = %L), %L)',
      p_document, pg_temp.h(p_text))))
$$;

-- Grants and shape: the application alone, no input that names a person or an institution.
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_identity', 'public']) r
      WHERE has_function_privilege(r, 'app.read_own_reuse_sources(text,text)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$, 'only the application calls it');
SELECT is(pg_get_function_arguments('app.read_own_reuse_sources(text,text)'::regprocedure),
  'p_document_id text, p_earlier_document_id text', 'it takes the two works and nothing about the caller');
SELECT ok((SELECT prosecdef AND provolatile = 's' AND proconfig = ARRAY['search_path=""'] FROM pg_proc
            WHERE oid = 'app.read_own_reuse_sources(text,text)'::regprocedure), 'a stable definer function with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');

-- Ana studies K2 too and has the work doc-e there; Dora has doc-d on Z1.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('ana'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z2'), 1, pg_temp.id('ana'), pg_temp.id('fak_a')), (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-e', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana')),
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-e', pg_temp.id('fak_a'), 'project-e', pg_temp.id('ana'), pg_temp.h('a')),
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('a'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-e', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('a')),
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('a'));
INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes)
VALUES ('pkg-e', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-e', 'project-e', pg_temp.id('ana'), 'standard-v1', 2097152),
       ('pkg-d', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-d', 'project-d', pg_temp.id('dora'), 'standard-v1', 2097152);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
RESET ROLE;

SELECT is(pg_temp.call(w.who, w.pkg, w.pkg || '-1',
    pg_temp.descriptor(p_package => w.pkg, p_document => w.doc, p_segment => 'segment-' || w.pkg || '-1', p_hash => repeat(w.hash, 64)),
    0, repeat('a', 64), repeat('d', 64), repeat(w.hash, 64)), 'reserved', 'fixture: ' || w.who || ' commits revision 1 of ' || w.doc)
FROM (VALUES ('ana', 'pkg-a', 'doc-a', '1'), ('ana', 'pkg-e', 'doc-e', '5'), ('dora', 'pkg-d', 'doc-d', '8')) AS w (who, pkg, doc, hash);
SELECT is(pg_temp.call('ana', 'pkg-a', 'pkg-a-2',
    pg_temp.descriptor(p_segment => 'segment-pkg-a-2', p_sequence_from => 2, p_sequence_to => 2, p_hash => repeat('2', 64),
                       p_predecessor => repeat('1', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('2', 64)), 'reserved', 'fixture: Ana commits revision 2 of doc-a');

SELECT is(pg_temp.pair('ana'), 'not_found', 'an own work never submitted is no earlier submission');
SELECT is(pg_temp.submit('ana', 'doc-e', 1, 'd'), 'requested recorded', 'fixture: Ana submits doc-e');
SELECT is(pg_temp.submit('dora', 'doc-d', 1, 'd'), 'requested recorded', 'fixture: Dora submits doc-d');
SELECT pg_temp.asked('doc-e', now() - interval '20 days');
SELECT pg_temp.asked('doc-d', now() - interval '20 days');

SELECT is(pg_temp.pair('ana'), 'found pkg-a 12 pkg-e 5', 'Ana reads her work up to its head and her earlier one as submitted');
SELECT is(pg_temp.pair('ana', 'doc-e', 'doc-a'), 'not_found', 'not the other way: doc-a was not submitted');
SELECT is(pg_temp.pair('ana', d.a, d.b), 'not_found', format('Ana reads nothing for %s with %s', d.a, d.b))
FROM (VALUES ('doc-a', 'doc-d'), ('doc-d', 'doc-e'), ('doc-a', 'doc-b'), ('doc-a', 'doc-nema'), ('doc-nema', 'doc-e'),
             ('doc-e', 'doc-e'), ('', ''), ('doc-a', NULL), (NULL, NULL)) AS d (a, b);
SELECT is(pg_temp.pair(who), 'not_found', who || ' reads what is read for a work that does not exist')
FROM unnest(ARRAY['dora', 'vesna', 'marko', 'nina', 'boris', 'iva', 'petra', 'tomo']) AS who;
SELECT is(pg_temp.pair(who, 'doc-nema', 'doc-nema'), pg_temp.pair(who), 'and ' || who || ' the same for two unknown works')
FROM unnest(ARRAY['vesna', 'dora']) AS who;
SELECT is(pg_temp.pair('dora', 'doc-a', 'doc-d'), 'not_found', 'Dora cannot compare the work of Ana with her own');
SELECT is(pg_temp.pair(who), 'ZD401: not authenticated', who || ' is not signed in')
FROM unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) AS who;
SELECT is((SELECT count(*)::integer FROM audit.access_log WHERE owner_id = pg_temp.id('ana')), 0, 'the student''s own read leaves no access log row');

-- Once doc-a is submitted too, only what was submitted before it is earlier.
SELECT is(pg_temp.submit('ana', 'doc-a', 2, 'e'), 'requested recorded', 'fixture: Ana submits doc-a');
SELECT is(pg_temp.pair('ana'), 'found pkg-a 12 pkg-e 5', 'both records end at what was submitted');
SELECT is(pg_temp.pair('ana', 'doc-e', 'doc-a'), 'not_found', 'the later work is not an earlier one of doc-e');
SELECT pg_temp.asked('doc-a', now() - interval '20 days');
SELECT is(pg_temp.pair('ana'), 'not_found', 'nor is one submitted at the same moment');
SELECT pg_temp.asked('doc-a', now() - interval '30 days');
SELECT is(pg_temp.pair('ana'), 'not_found', 'nor one submitted after it');
SELECT is(pg_temp.pair('ana', 'doc-e', 'doc-a'), 'found pkg-e 5 pkg-a 12', 'the other direction holds then');
SELECT pg_temp.asked('doc-a', now());

-- Slides, said to the owner only.
SET LOCAL session_replication_role = 'replica';
UPDATE evidence.document SET document_kind = 'slides' WHERE id = 'doc-e';
SET LOCAL session_replication_role = 'origin';
SELECT is(pg_temp.pair('ana'), 'not_text', 'a presentation has no text to compare');
SELECT is(pg_temp.pair('vesna'), 'not_found', 'and nobody else learns that');
SET LOCAL session_replication_role = 'replica';
UPDATE evidence.document SET document_kind = 'text' WHERE id = 'doc-e';
-- A record that does not reach its head.
UPDATE evidence.package SET head_segment_hash = repeat('7', 64) WHERE id = 'pkg-e';
DELETE FROM evidence.receipt WHERE evidence_package_id = 'pkg-e';
SET LOCAL session_replication_role = 'origin';
SELECT is(pg_temp.pair('ana'), 'unavailable', 'a record that does not end at its head is not compared');

-- A work a team writes holds the words of others.
SET LOCAL session_replication_role = 'replica';
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), '00000000-0000-4000-8000-0000000003c9', pg_temp.id('ana'));
SET LOCAL session_replication_role = 'origin';
SELECT is(pg_temp.pair('ana'), 'not_found', 'a work a team writes is not compared');
SET LOCAL session_replication_role = 'replica';
DELETE FROM evidence.team_document;
INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
VALUES ('doc-e', pg_temp.id('fak_a'), pg_temp.id('z2'), '00000000-0000-4000-8000-0000000003c9', pg_temp.id('ana'));
SET LOCAL session_replication_role = 'origin';
SELECT is(pg_temp.pair('ana'), 'not_found', 'nor compared with');
SET LOCAL session_replication_role = 'replica';
DELETE FROM evidence.team_document;
SET LOCAL session_replication_role = 'origin';
SELECT is(pg_temp.pair('ana'), 'unavailable', 'without the team the works are hers again');

-- A returned submission no longer stands.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment, returned_at)
SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-e', pg_temp.id('marko'), 'Izmišljeni komentar.', now()
  FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id WHERE q.document_id = 'doc-e';
RESET ROLE;
SELECT is(pg_temp.pair('ana'), 'not_found', 'a returned submission is no earlier submission');

SELECT * FROM finish();
ROLLBACK;
