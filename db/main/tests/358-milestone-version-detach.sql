-- PROC-KT-SRV-NASTAVAK proc-kt-srv-nastavak (20261223530000; contract
-- docs/contracts/milestone-versions-v1.md, decisions of the review of SRV#1354):
-- (1) removing a milestone tells a teacher nothing about a version the teacher may not
-- see: a version only prepared, expired or confirmed but not sent leaves the milestone
-- removable and stays in the record without a milestone; only a version sent for review
-- or of a submitted work keeps it (ZD409, no detail), on all three paths that remove
-- milestones (app.replace_assignment_milestones, app.delete_work_milestone,
-- app.apply_milestone_template_to_work). (2) A teacher of the assignment sees the
-- confirmed versions sent for review or of a submitted work; the read of the contents
-- is logged as before. Every person, work and text below is invented; the documents are
-- those of the shared fixtures.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

CREATE TEMP TABLE ver (name text PRIMARY KEY, id text NOT NULL);
INSERT INTO ver SELECT 'm' || n, '0c5c2a7e-3f1d-4c8e-9a6b-0000000000' || lpad(to_hex(224 + n), 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ver SELECT 'v' || n, '0c5c2a7e-3f1d-4c8e-9a6b-0000000001' || lpad(to_hex(n), 2, '0')
  FROM generate_series(1, 20) n;
GRANT SELECT ON ver TO PUBLIC;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT id FROM ver WHERE name = p_name $$;
CREATE FUNCTION pg_temp.vname(p_id uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT name FROM ver WHERE id = p_id::text $$;
CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
CREATE FUNCTION pg_temp.doc(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text
      || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.milestone(p_name text, p_assignment text, p_position int) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
  VALUES (pg_temp.v(p_name)::uuid, pg_temp.id('fak_a'), pg_temp.id(p_assignment), p_position, 'Izmišljena etapa ' || p_name)
$$;
CREATE FUNCTION pg_temp.prepare(p_milestone text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 4821, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version), 'docx', pg_temp.doc(p_version),
    pg_temp.sha(pg_temp.doc(p_version))))
$$;
CREATE FUNCTION pg_temp.confirm(p_milestone text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM collaboration.confirm_milestone_version(%L, %L, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version), pg_temp.sha(pg_temp.doc(p_version))))
$$;
CREATE FUNCTION pg_temp.share(p_milestone text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM collaboration.share_milestone_version(%L, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version)))
$$;
CREATE FUNCTION pg_temp.list(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT coalesce(string_agg(pg_temp.vname(version_id), ',' ORDER BY pg_temp.vname(version_id)), '')
         FROM collaboration.list_milestone_versions(%L)$q$, p_document))
$$;
CREATE FUNCTION pg_temp.pair(p_actor text, p_from text, p_to text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT count(*)::text FROM collaboration.read_milestone_version_pair('doc-a', %L, %L)$q$,
    pg_temp.v(p_from), pg_temp.v(p_to)))
$$;
-- Back-dates a preview past its 60 minutes (as the owner role, the trigger off for it).
CREATE FUNCTION pg_temp.expire(p_version text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  ALTER TABLE collaboration.milestone_version DISABLE TRIGGER milestone_version_append_only;
  UPDATE collaboration.milestone_version SET prepared_at = prepared_at - interval '61 minutes'
   WHERE version_id = pg_temp.v(p_version)::uuid;
  ALTER TABLE collaboration.milestone_version ENABLE TRIGGER milestone_version_append_only;
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.milestones(p_assignment text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(string_agg(coalesce(pg_temp.vname(id), 'new'), ',' ORDER BY position), '')
    FROM institution.work_milestone WHERE assignment_id = pg_temp.id(p_assignment)
$$;
CREATE FUNCTION pg_temp.versions_kept() RETURNS int LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM collaboration.milestone_version
$$;

-- 0. Shape: the rule is one internal helper, nobody's to execute; the foreign key to the
-- milestone is gone, the record keeps its other keys and its append-only triggers.
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.milestone_version_seen_by_teacher(uuid,text)',
        'collaboration.refuse_milestone_with_version()']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ SELECT NULL::text WHERE false $$,
  'no runtime role executes the rule or the trigger function');
SELECT bag_eq(
  $$ SELECT conname::text FROM pg_constraint WHERE conrelid = 'collaboration.milestone_version'::regclass AND contype = 'f' $$,
  $$ VALUES ('milestone_version_assignment_id_institution_id_fkey'), ('milestone_version_owner_id_institution_id_fkey') $$,
  'a version no longer needs its milestone to exist; it keeps its assignment and owner');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.list_milestone_versions(text)'::regprocedure,
        'collaboration.read_milestone_version_pair(text,uuid,uuid)'::regprocedure,
        'collaboration.read_milestone_version_cloud_source(text,uuid)'::regprocedure,
        'collaboration.read_milestone_version_file_facts(text,uuid)'::regprocedure,
        'collaboration.refuse_milestone_with_version()'::regprocedure)
        AND p.prosrc NOT LIKE '%collaboration.milestone_version_seen_by_teacher(v.version_id, v.document_id)%' $$,
  'the four reads and the trigger decide by the same rule');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.confirm_milestone_version(text,uuid,uuid,text)'::regprocedure,
        'collaboration.share_milestone_version(text,uuid,uuid)'::regprocedure,
        'collaboration.list_milestone_versions(text)'::regprocedure,
        'collaboration.read_milestone_version_pair(text,uuid,uuid)'::regprocedure,
        'collaboration.read_milestone_version_cloud_source(text,uuid)'::regprocedure,
        'collaboration.read_milestone_version_file_facts(text,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)
             OR NOT has_function_privilege('ductus_app', p.oid, 'EXECUTE')) $$,
  'the six entries stay SECURITY DEFINER functions of the identity role, executed by the web role');

-- 1. A course assignment (Z1, Ana's doc-a, Vesna teaches it): versions the teacher does
-- not see never keep a milestone.
SET LOCAL ROLE ductus_identity;
SELECT pg_temp.milestone('m1', 'z1', 1), pg_temp.milestone('m2', 'z1', 2), pg_temp.milestone('m3', 'z1', 3);
RESET ROLE;
SELECT is(pg_temp.prepare('m1', 'v1'), 'prepared', 'Ana prepares a version for m1 and leaves it unconfirmed');
SELECT is(pg_temp.prepare('m2', 'v2'), 'prepared', 'Ana prepares a version for m2');
SELECT is(pg_temp.confirm('m2', 'v2'), 'confirmed', 'and confirms it, without sending it');
SELECT is(pg_temp.prepare('m3', 'v3'), 'prepared', 'Ana prepares a version for m3');
SELECT pg_temp.expire('v3');
SELECT is(pg_temp.confirm('m3', 'v3'), 'EXPIRED', 'whose preview expires');
SELECT is(pg_temp.list('vesna'), '', 'Vesna sees none of the three');
SELECT is(pg_temp.ask('vesna', format($q$SELECT count(*)::text FROM app.replace_assignment_milestones(%L, '[]'::jsonb)$q$,
    pg_temp.id('z1'))), '0',
  'Vesna removes all three milestones: an unconfirmed, an expired and an unsent version do not keep them');
SELECT is(pg_temp.milestones('z1'), '', 'the milestones are gone');
SELECT is(pg_temp.versions_kept(), 3, 'the append-only record keeps all three versions');
SELECT is((SELECT string_agg(pg_temp.vname(milestone_id), ',' ORDER BY milestone_id) FROM collaboration.milestone_version),
  'm1,m2,m3', 'each version keeps the id of the removed milestone, which points nowhere now');
SELECT is(pg_temp.list('ana'), 'v2', 'Ana still sees her confirmed version, now without a milestone');
SELECT is(pg_temp.confirm('m1', 'v1'), 'NOT_FOUND', 'a version left without a milestone is no longer confirmed');
SELECT is(pg_temp.share('m2', 'v2'), 'NOT_FOUND', 'nor sent for review');
SELECT is(pg_temp.prepare('m2', 'v9'), 'ZD403: forbidden', 'and nothing new is prepared against the removed milestone');
SELECT is(pg_temp.list('vesna'), '', 'Vesna still sees nothing of them');

-- A version sent for review keeps its milestone; the 409 carries nothing of the version.
SET LOCAL ROLE ductus_identity;
SELECT pg_temp.milestone('m4', 'z1', 1), pg_temp.milestone('m5', 'z1', 2);
RESET ROLE;
SELECT is(pg_temp.prepare('m4', 'v4'), 'prepared', 'Ana prepares a version for m4');
SELECT is(pg_temp.confirm('m4', 'v4'), 'confirmed', 'confirms it');
SELECT is(pg_temp.share('m4', 'v4'), 'shared', 'and sends it for review');
SELECT is(pg_temp.prepare('m5', 'v5'), 'prepared', 'Ana prepares a version for m5');
SELECT is(pg_temp.confirm('m5', 'v5'), 'confirmed', 'and confirms it, without sending it');
SELECT is(pg_temp.ask('vesna', format($q$SELECT count(*)::text FROM app.replace_assignment_milestones(%L, '[]'::jsonb)$q$,
    pg_temp.id('z1'))), 'ZD409: conflict',
  'removing the milestone of a version sent for review is a conflict, with no detail of the version');
SELECT is(pg_temp.milestones('z1'), 'm4,m5', 'and nothing changed');
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', format(
    'DELETE FROM institution.work_milestone WHERE id = %L RETURNING ''removed''', pg_temp.v('m5'))), 'removed',
  'm5, whose version is not sent, is still removed alone');
SELECT is(pg_temp.milestones('z1'), 'm4', 'only the milestone with the sent version stays');

-- 2. After the submission the teacher sees the confirmed versions of the work too, and
-- such a version keeps its milestone.
SET LOCAL ROLE ductus_identity;
SELECT pg_temp.milestone('m6', 'z1', 2);
RESET ROLE;
SELECT is(pg_temp.prepare('m6', 'v6'), 'prepared', 'Ana prepares a version for m6');
SELECT is(pg_temp.confirm('m6', 'v6'), 'confirmed', 'and confirms it, without sending it');
SELECT is(pg_temp.prepare('m6', 'v7'), 'prepared', 'Ana prepares one more version she never confirms');
SELECT is(pg_temp.list('vesna'), 'v4', 'before the submission Vesna sees only the version sent');
SELECT is(pg_temp.pair('vesna', 'v4', 'v6'), '1', 'and reads only its content: the route answers 404');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0,
  'a read without both versions writes no access log row');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests the submission of revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))),
  'recorded', 'fixture: Ana submits her work');
SELECT is(pg_temp.list('vesna'), 'v2,v4,v5,v6',
  'after the submission Vesna sees every confirmed version of the work, sent or not (PROC-KT: sent or submitted)');
SELECT is(pg_temp.list('ana'), 'v2,v4,v5,v6', 'the same rows Ana sees (C-4)');
SELECT is(pg_temp.pair('vesna', 'v4', 'v6'), '2', 'Vesna compares the sent version with the submitted one');
SELECT is(pg_temp.pair('vesna', 'v6', 'v7'), '1', 'never an unconfirmed version, also after the submission');
SELECT results_eq(
  $$ SELECT reader_id, reader_role, surface, owner_id, assignment_id FROM audit.access_log WHERE document_id = 'doc-a' $$,
  $$ VALUES (pg_temp.id('vesna'), 'teacher'::text, 'replay'::text, pg_temp.id('ana'), pg_temp.id('z1')) $$,
  'her read of the contents is logged once with the real reader (PRODUCT §5 rule 17)');
SELECT is(pg_temp.list(a.name), 'ZD403: forbidden', a.name || ' still sees no version of Ana''s work')
FROM (VALUES ('marko'), ('dora'), ('iva'), ('tomo'), ('petra')) AS a (name);
SELECT is(pg_temp.ask_as('ductus_identity', 'vesna', format(
    'DELETE FROM institution.work_milestone WHERE id = %L RETURNING ''removed''', pg_temp.v('m6'))), 'ZD409: conflict',
  'a confirmed version of a submitted work keeps its milestone, with no detail of the version');
SELECT is(pg_temp.milestones('z1'), 'm4,m6', 'and nothing changed');

-- 3. A mentored work (Ana's work in zm1, Marko mentors it): the mentor's removal of one
-- milestone and the application of the template follow the same rule.
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
SET LOCAL ROLE ductus_identity;
SELECT pg_temp.milestone('m7', 'zm1', 1), pg_temp.milestone('m8', 'zm1', 2);
RESET ROLE;
SELECT is(pg_temp.prepare('m7', 'v11', pg_temp.mdoc()), 'prepared', 'Ana prepares a version of the mentored work for m7');
SELECT is(pg_temp.confirm('m7', 'v11', pg_temp.mdoc()), 'confirmed', 'and confirms it, without sending it');
SELECT is(pg_temp.prepare('m7', 'v12', pg_temp.mdoc()), 'prepared', 'and leaves another one unconfirmed');
SELECT is(pg_temp.ask('marko', format('SELECT app.delete_work_milestone(%L, %L::uuid)::text', pg_temp.mdoc(), pg_temp.v('m7'))), '',
  'Marko deletes m7: its unsent versions do not keep it');
SELECT is(pg_temp.list('ana', pg_temp.mdoc()), 'v11', 'Ana keeps her confirmed version, without a milestone');
SELECT is(pg_temp.list('marko', pg_temp.mdoc()), '', 'Marko sees nothing of it');

SELECT is(pg_temp.prepare('m8', 'v13', pg_temp.mdoc()), 'prepared', 'Ana prepares a version for m8');
SELECT is(pg_temp.confirm('m8', 'v13', pg_temp.mdoc()), 'confirmed', 'and confirms it, without sending it');
SELECT is(pg_temp.ask('iva', format('SELECT app.publish_milestone_template(0, false, %L::jsonb)::text',
    '[{"title":"Izmišljena tema","submits":"topic_text","relativeDue":14}]')), '1', 'fixture: Iva publishes a template');
SELECT is(pg_temp.ask('marko', format('SELECT count(*)::text FROM app.apply_milestone_template_to_work(%L)', pg_temp.mdoc())), '1',
  'Marko applies the template over m8: its unsent version does not keep it');
SELECT is(pg_temp.milestones('zm1'), 'new', 'the template''s milestone replaced m8');
SELECT is(pg_temp.share('m8', 'v13', pg_temp.mdoc()), 'NOT_FOUND', 'the version of m8 is no longer sent for review');
SELECT is(pg_temp.list('ana', pg_temp.mdoc()), 'v11,v13', 'Ana keeps both her confirmed versions');

INSERT INTO ver SELECT 'm9t', id::text FROM institution.work_milestone WHERE assignment_id = pg_temp.id('zm1');
SELECT is(pg_temp.prepare('m9t', 'v14', pg_temp.mdoc()), 'prepared', 'Ana prepares a version for the template''s milestone');
SELECT is(pg_temp.confirm('m9t', 'v14', pg_temp.mdoc()), 'confirmed', 'confirms it');
SELECT is(pg_temp.share('m9t', 'v14', pg_temp.mdoc()), 'shared', 'and sends it for review');
SELECT is(pg_temp.list('marko', pg_temp.mdoc()), 'v14', 'Marko sees the sent version only');
SELECT is(pg_temp.ask('marko', format('SELECT count(*)::text FROM app.apply_milestone_template_to_work(%L)', pg_temp.mdoc())),
  'ZD409: conflict', 'applying the template again is a conflict: a sent version keeps its milestone');
SELECT is(pg_temp.ask('marko', format('SELECT app.delete_work_milestone(%L, %L::uuid)::text', pg_temp.mdoc(), pg_temp.v('m9t'))),
  'ZD409: conflict', 'and so is deleting that milestone');
SELECT is(pg_temp.milestones('zm1'), 'm9t', 'nothing changed');
SELECT is(pg_temp.versions_kept(), 11, 'no version was ever removed from the record');

SELECT * FROM finish();
ROLLBACK;
