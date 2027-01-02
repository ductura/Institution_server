-- R-117 (migration 20270102310000): while a student's objection is open, the records of that work
-- are not deleted because their period ended; the answer lets the period count again.
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana has doc-a on Z1 of
-- K1 (Vesna teaches K1, Iva is the administrator). Dora's accesses stand for a work without an objection.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.dry() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('iva', $q$ SELECT string_agg(class_key || '=' || coalesce(candidates::text, '-'), ' ' ORDER BY class_key)
    FROM app.retention_candidates() WHERE class_key <> 'sessions' $q$)
$$;
CREATE FUNCTION pg_temp.warned() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', $q$ SELECT coalesce(string_agg(document_id, ' '), '-') FROM institution.list_retention_warning_notifications(NULL) $q$)
$$;
-- Erases one access as the retention role: 'erased', 'skipped' or the error.
CREATE FUNCTION pg_temp.erase(p_id uuid, p_reason text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_retention', 'anon', format(
    $q$ SELECT CASE WHEN app.erasure_append('access_log', %L, %L) IS NULL THEN 'skipped' ELSE 'erased' END $q$, p_id, p_reason))
$$;
CREATE FUNCTION pg_temp.log(p_n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000607-0000-4000-8000-00000000000' || p_n)::uuid
$$;
CREATE FUNCTION pg_temp.left_over() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM audit.access_log) || ' accesses, ' || (SELECT count(*) FROM evidence.erasure) || ' tombstones'
$$;

-- 1. Who may ask.
SELECT is(
  ARRAY(SELECT r.rolname::text FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin
           AND has_function_privilege(r.rolname, f, 'EXECUTE') ORDER BY 1),
  ARRAY['ductus_evidence', 'ductus_identity'], f || ': the two owners only')
  FROM unnest(ARRAY['app.work_has_open_objection(text)', 'app.access_log_under_objection(uuid)']) f;
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = f::regprocedure AND a.grantee = 0), f || ': not PUBLIC')
  FROM unnest(ARRAY['app.work_has_open_objection(text)', 'app.access_log_under_objection(uuid)']) f;

-- 2. Ana submits doc-a; the work is read, and so is Dora's.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'fixture: requested');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded', 'fixture: recorded');
INSERT INTO audit.access_log (id, institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
SELECT pg_temp.log(v.n), pg_temp.id('fak_a'), v.doc, pg_temp.id('z1'), pg_temp.id(v.owner), pg_temp.id('vesna'), 'teacher',
       'live_view', date_bin('5 minutes', now() - v.n * interval '1 day', timestamptz '2000-01-01 00:00:00+00')
  FROM (VALUES (1, 'doc-a', 'ana'), (2, 'doc-a', 'ana'), (3, 'doc-a', 'ana'), (4, 'izmisljeni-rad-dora', 'dora')) AS v (n, doc, owner);
SET LOCAL session_replication_role = replica;
INSERT INTO collaboration.live_state (document_id, institution_id, assignment_id, owner_id, body, content_hash, write_token)
VALUES ('doc-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'Izmišljeni tekst.',
        encode(sha256(convert_to('Izmišljeni tekst.', 'UTF8')), 'hex'), gen_random_uuid());
SET LOCAL session_replication_role = DEFAULT;
CREATE TEMP TABLE versions AS SELECT substring(pg_temp.dry() FROM 'versions=(\d+)')::int AS n;
SELECT cmp_ok((SELECT n FROM versions), '>', 0, 'fixture: doc-a has a version besides the submitted one');

-- The days a work is kept are not decided (D-30); set for this transaction only.
CREATE OR REPLACE FUNCTION app.work_retention_days() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 29 $$;
SELECT is(pg_temp.dry(), 'access-log=4 change-times=- live-state=1 versions=' || (SELECT n FROM versions),
  'without an objection every record is a candidate');

-- 3. An open objection: nothing of the work goes by its period.
SET LOCAL session_replication_role = replica;
INSERT INTO collaboration.assessment_objection (id, institution_id, document_id, assignment_id, owner_id, publication_id, body)
SELECT v.id::uuid, pg_temp.id(v.fak), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), gen_random_uuid(), 'Izmišljeni prigovor.'
  FROM (VALUES ('00000607-0000-4000-8000-0000000000a1', 'fak_a')) AS v (id, fak);
SET LOCAL session_replication_role = DEFAULT;
SELECT is(pg_temp.dry(), 'access-log=1 change-times=- live-state=0 versions=0', 'an open objection: only Dora''s access is a candidate');
SELECT is(pg_temp.warned(), '-', 'the work has no date of deletion');
SELECT is(pg_temp.erase(pg_temp.log(1), 'retention_expired'), 'skipped', 'an access to the work is skipped');
SELECT is(pg_temp.left_over(), '4 accesses, 0 tombstones', 'it stays, without a tombstone');
SELECT is(pg_temp.erase(pg_temp.log(4), 'retention_expired'), 'erased', 'the access to another work is erased');
SELECT is(pg_temp.erase(pg_temp.log(2), 'erasure_request'), 'erased', 'a request for erasure is another basis');
SELECT is(pg_temp.left_over(), '2 accesses, 2 tombstones', 'two erased, two kept');
SELECT is(pg_temp.erase(gen_random_uuid(), 'retention_expired'), 'ZD404: not found', 'an unknown access is refused as before');

-- 4. One of two objections answered: still open.
SET LOCAL session_replication_role = replica;
INSERT INTO collaboration.assessment_objection (id, institution_id, document_id, assignment_id, owner_id, publication_id, body)
VALUES ('00000607-0000-4000-8000-0000000000a2', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), gen_random_uuid(), 'Drugi prigovor.');
INSERT INTO collaboration.assessment_objection_answer (institution_id, objection_id, document_id, author_id, outcome, body)
VALUES (pg_temp.id('fak_a'), '00000607-0000-4000-8000-0000000000a1', 'doc-a', pg_temp.id('vesna'), 'answered', 'Izmišljeni odgovor.');
SET LOCAL session_replication_role = DEFAULT;
SELECT is(pg_temp.erase(pg_temp.log(1), 'retention_expired'), 'skipped', 'one of two objections is open: still skipped');

-- 5. Both answered: the period counts again.
SET LOCAL session_replication_role = replica;
INSERT INTO collaboration.assessment_objection_answer (institution_id, objection_id, document_id, author_id, outcome, body)
VALUES (pg_temp.id('fak_a'), '00000607-0000-4000-8000-0000000000a2', 'doc-a', pg_temp.id('vesna'), 'answered', 'Izmišljeni odgovor.');
SET LOCAL session_replication_role = DEFAULT;
SELECT is(pg_temp.dry(), 'access-log=2 change-times=- live-state=1 versions=' || (SELECT n FROM versions), 'all answered: candidates again');
SELECT is(pg_temp.warned(), 'doc-a', 'the work has its date again');
SELECT is(pg_temp.erase(pg_temp.log(1), 'retention_expired'), 'erased', 'and its access is erased');

-- 6. A work id is one work in all institutions, so the objection on it needs no institution;
-- an objection on another work changes nothing here.
SELECT is((SELECT pg_get_constraintdef(oid) FROM pg_constraint
            WHERE conrelid = 'evidence.document'::regclass AND contype = 'p'), 'PRIMARY KEY (id)', 'one work, one id');
SET LOCAL session_replication_role = replica;
INSERT INTO collaboration.assessment_objection (institution_id, document_id, assignment_id, owner_id, publication_id, body)
VALUES (pg_temp.id('fak_b'), 'doc-b', pg_temp.id('z3'), pg_temp.id('tomo'), gen_random_uuid(), 'Prigovor s drugog fakulteta.');
SET LOCAL session_replication_role = DEFAULT;
SELECT is(pg_temp.erase(pg_temp.log(3), 'retention_expired'), 'erased', 'the objection counts only for its work');

SELECT * FROM finish();
ROLLBACK;
