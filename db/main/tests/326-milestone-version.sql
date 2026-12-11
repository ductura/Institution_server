-- PROC-KT-SRV kontrolne-tocke-uvoz-verzije (20261221770000; contract
-- docs/contracts/milestone-versions-v1.md): versions of a work written outside
-- Ductura, uploaded against a milestone of its assignment. Acceptance: only
-- the student owner prepares, confirms and sends for review, only against a
-- milestone of the work's assignment; the teacher of the assignment sees only
-- the versions sent for review (C-19, D-202), the owner every confirmed one;
-- everybody else, a missing work and a milestone of another assignment get one
-- answer; the three tables are append only, no runtime role touches them
-- directly, and a milestone with a version is not removed. Every person, work
-- and text below is invented; the documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Two milestones of Z1 (Ana's doc-a) and one of Z3 (Tomo's doc-b, another faculty).
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000e1', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Izmišljena prva etapa'),
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000e2', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'Izmišljena druga etapa'),
  ('0c5c2a7e-3f1d-4c8e-9a6b-0000000000e3', pg_temp.id('fak_b'), pg_temp.id('z3'), 1, 'Izmišljena etapa Z3');
RESET ROLE;

CREATE TEMP TABLE ver (name text PRIMARY KEY, id text NOT NULL);
INSERT INTO ver VALUES
  ('m1', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000e1'), ('m2', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000e2'),
  ('m3', '0c5c2a7e-3f1d-4c8e-9a6b-0000000000e3'),
  ('v1', '0c5c2a7e-3f1d-4c8e-9a6b-000000000001'), ('v2', '0c5c2a7e-3f1d-4c8e-9a6b-000000000002'),
  ('v3', '0c5c2a7e-3f1d-4c8e-9a6b-000000000003'), ('v4', '0c5c2a7e-3f1d-4c8e-9a6b-000000000004'),
  ('v5', '0c5c2a7e-3f1d-4c8e-9a6b-000000000005');
GRANT SELECT ON ver TO PUBLIC;
CREATE FUNCTION pg_temp.v(p_name text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT id FROM ver WHERE name = p_name $$;
-- An invented document v2 in JCS key order with one paragraph.
CREATE FUNCTION pg_temp.doc(p_text text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text
      || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.prepare(p_actor text, p_milestone text, p_version text, p_text text DEFAULT 'Prva verzija',
  p_document text DEFAULT 'doc-a', p_format text DEFAULT 'docx', p_sha text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 4821, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version), p_format, pg_temp.doc(p_text),
    coalesce(p_sha, pg_temp.sha(pg_temp.doc(p_text)))))
$$;
CREATE FUNCTION pg_temp.confirm(p_actor text, p_milestone text, p_version text, p_text text DEFAULT 'Prva verzija',
  p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM collaboration.confirm_milestone_version(%L, %L, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version), pg_temp.sha(pg_temp.doc(p_text))))
$$;
CREATE FUNCTION pg_temp.share(p_actor text, p_milestone text, p_version text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM collaboration.share_milestone_version(%L, %L, %L)',
    p_document, pg_temp.v(p_milestone), pg_temp.v(p_version)))
$$;
CREATE FUNCTION pg_temp.list(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT coalesce(string_agg((SELECT name FROM ver WHERE id = version_id::text) || ':' || file_format
       || ':' || (shared_at IS NOT NULL)::text, ',' ORDER BY version_id), '') FROM collaboration.list_milestone_versions(%L)$q$,
    p_document))
$$;
CREATE FUNCTION pg_temp.pair(p_actor text, p_from text, p_to text, p_document text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$SELECT count(*)::text FROM collaboration.read_milestone_version_pair(%L, %L, %L)$q$,
    p_document, pg_temp.v(p_from), pg_temp.v(p_to)))
$$;

-- 1. Catalogue: owner, forced RLS, one owner policy each, no direct privilege.
SELECT bag_eq(
  $$ SELECT relname::text FROM pg_class WHERE relnamespace = 'collaboration'::regnamespace AND relkind = 'r'
      AND relname IN ('milestone_version', 'milestone_version_confirmation', 'milestone_version_share')
      AND relowner = 'ductus_identity'::regrole AND relrowsecurity AND relforcerowsecurity $$,
  $$ VALUES ('milestone_version'), ('milestone_version_confirmation'), ('milestone_version_share') $$,
  'the identity role owns the three tables and RLS is forced on each');
SELECT bag_eq(
  $$ SELECT tablename::text, policyname::text, roles::text, cmd FROM pg_policies
      WHERE schemaname = 'collaboration' AND tablename LIKE 'milestone\_version%' $$,
  $$ VALUES ('milestone_version', 'milestone_version_owner', '{ductus_identity}', 'ALL'),
            ('milestone_version_confirmation', 'milestone_version_confirmation_owner', '{ductus_identity}', 'ALL'),
            ('milestone_version_share', 'milestone_version_share_owner', '{ductus_identity}', 'ALL'),
            -- PROC-DRIVE-SRV: the cloud source of a version, tested in 336-milestone-cloud-source.sql.
            ('milestone_version_cloud_source', 'milestone_version_cloud_source_owner', '{ductus_identity}', 'ALL') $$,
  'each table has one policy, for its owner alone');
SELECT is_empty(
  $$ SELECT r || ' ' || t || ' ' || p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.milestone_version', 'collaboration.milestone_version_confirmation',
                              'collaboration.milestone_version_share']) AS t
      WHERE has_table_privilege(r, t, p) $$,
  'no runtime role reads or writes a version directly: only through the RPCs');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)'::regprocedure,
        'collaboration.confirm_milestone_version(text,uuid,uuid,text)'::regprocedure,
        'collaboration.share_milestone_version(text,uuid,uuid)'::regprocedure,
        'collaboration.list_milestone_versions(text)'::regprocedure,
        'collaboration.read_milestone_version_pair(text,uuid,uuid)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'the five RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)',
        'collaboration.confirm_milestone_version(text,uuid,uuid,text)', 'collaboration.share_milestone_version(text,uuid,uuid)',
        'collaboration.list_milestone_versions(text)', 'collaboration.read_milestone_version_pair(text,uuid,uuid)',
        'collaboration.milestone_version_owner_scope(text,uuid)', 'collaboration.milestone_version_reader(text)',
        'collaboration.refuse_milestone_with_version()']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)'),
            ('ductus_app collaboration.confirm_milestone_version(text,uuid,uuid,text)'),
            ('ductus_app collaboration.share_milestone_version(text,uuid,uuid)'),
            ('ductus_app collaboration.list_milestone_versions(text)'),
            ('ductus_app collaboration.read_milestone_version_pair(text,uuid,uuid)') $$,
  'only the web role executes the five entries; the helpers are nobody''s');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');
SELECT is((SELECT provolatile FROM pg_proc WHERE oid = 'collaboration.read_milestone_version_pair(text,uuid,uuid)'::regprocedure),
  'v', 'the read of the contents is volatile: it writes the access log');
SELECT is(pg_get_function_arguments('collaboration.prepare_milestone_version(text,uuid,uuid,text,integer,text,text)'::regprocedure),
  'p_document_id text, p_milestone_id uuid, p_version_id uuid, p_file_format text, p_raw_byte_length integer, p_content text, p_content_sha256 text',
  'preparing takes no actor, owner, file name or time: the session and the database decide');

-- 2. Preparing: only the student owner, only against a milestone of the work's assignment.
SELECT is(pg_temp.prepare('ana', 'm1', 'v1'), 'prepared', 'Ana prepares a version of her work for the first milestone');
SELECT is(pg_temp.prepare(a.name, 'm1', 'v5'), 'ZD403: forbidden', a.name || ' may not prepare a version of Ana''s work')
FROM (VALUES ('vesna'), ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT matches(pg_temp.prepare('anon', 'm1', 'v5'), '^ZD401', 'preparing needs a session');
SELECT is(pg_temp.prepare('ana', 'm3', 'v5'), 'ZD403: forbidden',
  'a milestone of another assignment reads as a missing work (the wrong milestone is 404)');
SELECT is(pg_temp.prepare('ana', 'm1', 'v5', p_document => 'doc-nema'), 'ZD403: forbidden', 'a missing work reads as a forbidden one');
SELECT is(pg_temp.prepare('ana', 'm1', 'v1'), 'ZD422: invalid input', 'a version id is used once');
SELECT is(pg_temp.prepare('ana', 'm1', 'v5', p_format => 'pdf'), 'ZD422: invalid input', 'only docx and odt');
SELECT is(pg_temp.prepare('ana', 'm1', 'v5', p_sha => repeat('0', 64)), 'ZD422: invalid input',
  'the hash must be the SHA-256 of the content');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 2097153, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v5'), 'docx', pg_temp.doc('x'), pg_temp.sha(pg_temp.doc('x')))),
  'ZD422: invalid input', 'a file above 2 MiB is refused');
SELECT is(pg_temp.ask('ana', format(
    'SELECT outcome FROM collaboration.prepare_milestone_version(%L, %L, %L, %L, 10, %L, %L)',
    'doc-a', pg_temp.v('m1'), pg_temp.v('v5'), 'docx', '{"schemaVersion":4,"nodes":[]}',
    pg_temp.sha('{"schemaVersion":4,"nodes":[]}'))),
  'ZD422: invalid input', 'only document v2 is kept');
SELECT is(pg_temp.prepare('tomo', 'm3', 'v5', p_document => 'doc-b', p_format => 'odt'), 'prepared',
  'Tomo prepares an ODT version of his own work at the other faculty');

-- 3. Confirming: the order of the import's confirmation.
SELECT is(pg_temp.list('ana'), '', 'a version that is only prepared is not in the list');
SELECT is(pg_temp.confirm('vesna', 'm1', 'v1'), 'NOT_FOUND', 'the teacher may not confirm a student''s version');
SELECT is(pg_temp.confirm('dora', 'm1', 'v1'), 'NOT_FOUND', 'another student may not confirm it');
SELECT is(pg_temp.confirm('ana', 'm2', 'v1'), 'NOT_FOUND', 'the version under another milestone is not found');
SELECT is(pg_temp.confirm('ana', 'm1', 'v1', 'Druga'), 'MANIFEST_MISMATCH', 'another reviewed hash is refused');
SELECT is(pg_temp.confirm('ana', 'm1', 'v1'), 'confirmed', 'Ana confirms the reviewed version');
SELECT is(pg_temp.confirm('ana', 'm1', 'v1'), 'already-confirmed', 'a retry reads the same confirmation');
SELECT is(pg_temp.confirm('ana', 'm1', 'v1', 'Druga'), 'MANIFEST_MISMATCH', 'a confirmed version keeps its hash');
SELECT is((SELECT count(*)::int FROM collaboration.milestone_version_confirmation), 1, 'one confirmation for one version');

-- An expired preview: prepared more than 60 minutes ago (written as the owner role).
SELECT is(pg_temp.prepare('ana', 'm2', 'v4', 'Stara'), 'prepared', 'Ana prepares another version');
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.milestone_version DISABLE TRIGGER milestone_version_append_only;
UPDATE collaboration.milestone_version SET prepared_at = prepared_at - interval '61 minutes'
 WHERE version_id = '0c5c2a7e-3f1d-4c8e-9a6b-000000000004';
ALTER TABLE collaboration.milestone_version ENABLE TRIGGER milestone_version_append_only;
RESET ROLE;
SELECT is(pg_temp.confirm('ana', 'm2', 'v4', 'Stara'), 'EXPIRED', 'after 60 minutes a preview is expired');

-- 4. Sending for review and who sees what (C-19, D-202, C-4).
SELECT is(pg_temp.prepare('ana', 'm2', 'v2', 'Druga verzija'), 'prepared', 'Ana prepares a second version');
SELECT is(pg_temp.confirm('ana', 'm2', 'v2', 'Druga verzija'), 'confirmed', 'and confirms it');
SELECT is(pg_temp.list('ana'), 'v1:docx:false,v2:docx:false', 'the owner sees both confirmed versions');
SELECT is(pg_temp.list('vesna'), '', 'the teacher sees no version that was not sent for review');
SELECT is(pg_temp.pair('ana', 'v1', 'v2'), '2', 'the owner reads both contents to compare');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0,
  'the owner''s read of her own versions writes no access log row');
SELECT is(pg_temp.pair('vesna', 'v1', 'v2'), '0', 'the teacher reads no content of a version not sent');
SELECT is(pg_temp.share('vesna', 'm1', 'v1'), 'NOT_FOUND', 'the teacher may not send a version');
SELECT is(pg_temp.share('dora', 'm1', 'v1'), 'NOT_FOUND', 'another student may not send it');
SELECT is(pg_temp.share('ana', 'm2', 'v1'), 'NOT_FOUND', 'a version is sent only under its milestone');
SELECT is(pg_temp.share('ana', 'm2', 'v4'), 'NOT_FOUND', 'an unconfirmed version is not sent');
SELECT is(pg_temp.share('ana', 'm1', 'v1'), 'shared', 'Ana sends the first version for review');
SELECT is(pg_temp.share('ana', 'm1', 'v1'), 'already-shared', 'sending again reads the same');
SELECT is(pg_temp.list('vesna'), 'v1:docx:true', 'the teacher now sees the sent version only');
SELECT is(pg_temp.list('ana'), 'v1:docx:true,v2:docx:false', 'the owner sees the same row for it, and her own');
SELECT is(pg_temp.pair('vesna', 'v1', 'v2'), '1', 'the teacher still reads only the sent one: the route answers 404');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 0,
  'a teacher''s read that gets no comparison (one version not sent) writes no access log row');
SELECT is(pg_temp.share('ana', 'm2', 'v2'), 'shared', 'Ana sends the second version');
SELECT is(pg_temp.pair('vesna', 'v1', 'v2'), '2', 'the teacher compares two sent versions');
SELECT results_eq(
  $$ SELECT reader_id, reader_role, surface, owner_id, assignment_id FROM audit.access_log WHERE document_id = 'doc-a' $$,
  $$ VALUES (pg_temp.id('vesna'), 'teacher'::text, 'replay'::text, pg_temp.id('ana'), pg_temp.id('z1')) $$,
  'the teacher''s read of the contents is logged once with the real reader, as the replay of SRV-9E (PRODUCT §5 rule 17)');
SELECT is(pg_temp.pair('vesna', 'v1', 'v2'), '2', 'the teacher compares again');
SELECT is((SELECT count(*)::int FROM audit.access_log WHERE document_id = 'doc-a'), 1,
  'a second read in the same five minutes adds no row');
SELECT is(pg_temp.list(a.name), 'ZD403: forbidden', a.name || ' sees no version of Ana''s work')
FROM (VALUES ('marko'), ('dora'), ('iva'), ('tomo'), ('petra'), ('boris')) AS a (name);
SELECT is(pg_temp.pair(a.name, 'v1', 'v2'), 'ZD403: forbidden', a.name || ' reads no content of Ana''s work')
FROM (VALUES ('marko'), ('dora'), ('tomo'), ('petra')) AS a (name);
SELECT matches(pg_temp.list('anon'), '^ZD401', 'the list needs a session');
SELECT is(pg_temp.list('ana', 'doc-b'), 'ZD403: forbidden', 'Ana sees nothing of Tomo''s work');
SELECT is(pg_temp.pair('ana', 'v1', 'v1'), 'ZD422: invalid input', 'a version is not compared with itself');
SELECT is(pg_temp.pair('ana', 'v1', 'v3'), '1', 'an unknown version is not returned');

-- 5. Append only, and a milestone with a version stays.
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ UPDATE collaboration.milestone_version SET file_format = 'odt' $$),
  'ZD409: append only', 'a version is never rewritten, by the owner role either');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ DELETE FROM collaboration.milestone_version_confirmation $$),
  'ZD409: append only', 'a confirmation is never removed');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ DELETE FROM collaboration.milestone_version_share $$),
  'ZD409: append only', 'a version sent for review stays sent');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ TRUNCATE collaboration.milestone_version_share $$),
  'ZD409: append only', 'and is never truncated');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana',
    $$ DELETE FROM institution.work_milestone WHERE id = '0c5c2a7e-3f1d-4c8e-9a6b-0000000000e2' $$),
  'ZD409: conflict', 'a milestone with a version is not removed');
SELECT is(pg_temp.ask('vesna', format($q$SELECT count(*)::text FROM app.replace_assignment_milestones(%L, '[]'::jsonb)$q$,
    pg_temp.id('z1'))),
  'ZD409: conflict', 'the teacher''s new list without a milestone that has a version is a conflict, nothing changes');

SELECT * FROM finish();
ROLLBACK;
