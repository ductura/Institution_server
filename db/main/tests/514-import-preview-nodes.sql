-- R-48. Invented M8 v1 imports and documents only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

SELECT ok(relrowsecurity AND relforcerowsecurity AND relowner = 'ductus_identity'::regrole,
  'the identity role owns the ordered IDs with forced RLS')
FROM pg_class WHERE oid = 'collaboration.import_preview_nodes'::regclass;
SELECT is_empty(
  $$ SELECT r FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_auth','ductus_evidence',
      'ductus_retention','ductus_test_stranger']) r
      WHERE has_table_privilege(r, 'collaboration.import_preview_nodes', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') $$,
  'no direct table privileges for either service, the web or a stranger');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app','ductus_worker','ductus_auth','ductus_evidence',
       'ductus_retention','ductus_test_stranger']) r
     CROSS JOIN unnest(ARRAY['collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[])',
       'collaboration.confirmed_import_nodes(text,uuid,text,bigint)']) f
     WHERE has_function_privilege(r,f,'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.prepare_import_with_nodes(text,uuid,text,text,text,uuid[])'),
            ('ductus_app collaboration.confirmed_import_nodes(text,uuid,text,bigint)') $$,
  'only the application calls either RPC');

SET LOCAL ROLE ductus_evidence;
WITH extra AS (
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES ('doc-extra', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), pg_temp.h('d'))
  RETURNING *
)
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
SELECT id, institution_id, 0, principal_id, current_content_hash FROM extra;
RESET ROLE;

CREATE FUNCTION pg_temp.key(i int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('0b5c2a7e-3f1d-4c8e-9a6b-00000000000' || i)::uuid
$$;
CREATE FUNCTION pg_temp.nodes() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT ARRAY[pg_temp.key(8),pg_temp.key(7)]
$$;
CREATE FUNCTION pg_temp.manifest(i int) RETURNS text LANGUAGE sql AS $$
  SELECT '{"contentSha256":"' || repeat('2',64) || '","documentId":"doc-a","fileFormat":"docx","importId":"'
    || pg_temp.key(i) || '","importKind":"file-upload","manifestSchema":"ductus-import-manifest-v1",'
    || '"rawByteLength":48213,"rawSha256":"' || repeat('1',64) || '","traces":[]}'
$$;
CREATE FUNCTION pg_temp.prepare(i int, ids uuid[] DEFAULT pg_temp.nodes(), who text DEFAULT 'ana',
  hash text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(who,format('SELECT outcome || base_revision FROM collaboration.prepare_import_with_nodes(%L,%L,%L,%L,NULL,%L)',
    'doc-a',pg_temp.key(i),pg_temp.manifest(i),coalesce(hash,pg_temp.sha(pg_temp.manifest(i))),ids))
$$;
CREATE FUNCTION pg_temp.confirm(i int) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana',format('SELECT outcome FROM collaboration.confirm_import(%L,%L,%L)',
    'doc-a',pg_temp.key(i),pg_temp.sha(pg_temp.manifest(i))))
$$;
CREATE FUNCTION pg_temp.lookup(i int, who text DEFAULT 'ana', doc text DEFAULT 'doc-a',
  rev bigint DEFAULT 0, hash text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(who,format(
    'SELECT preview_node_ids::text || content_sha256 FROM collaboration.confirmed_import_nodes(%L,%L,%L,%L)',
    doc,pg_temp.key(i),coalesce(hash,pg_temp.sha(pg_temp.manifest(i))),rev))
$$;

SELECT is(pg_temp.prepare(1,ids), 'ZD422: invalid input', 'invalid, empty or repeated IDs are refused')
FROM (VALUES (NULL::uuid[]), ('{}'::uuid[]), (ARRAY[NULL::uuid]), (ARRAY[pg_temp.key(7),pg_temp.key(7)]),
  (ARRAY[pg_temp.nodes()]), (ARRAY['00000000-0000-0000-0000-000000000000'::uuid])) x(ids);
SELECT is(pg_temp.prepare(1, hash => repeat('4',64)), 'ZD422: invalid input', 'a mismatched manifest fails');
SELECT is_empty('SELECT * FROM collaboration.import_event', 'invalid previews leave no event');
SELECT is(pg_temp.prepare(1, who => who), 'ZD403: forbidden', 'no preparation by ' || who)
FROM (VALUES ('vesna'),('dora'),('tomo')) x(who);
SELECT is(pg_temp.prepare(1), 'prepared0', 'the owner prepares the preview');
SELECT is((SELECT institution_id FROM collaboration.import_preview_nodes WHERE import_id = pg_temp.key(1)),
  pg_temp.id('fak_a'), 'the projection takes the institution of the authenticated owner');
SELECT is(pg_temp.lookup(1), NULL, 'unconfirmed IDs are unavailable');
SELECT is(pg_temp.prepare(1), 'prepared0', 'a retry returns the same preparation');
SELECT is(pg_temp.prepare(1,ARRAY[pg_temp.key(7),pg_temp.key(8)]), 'ZD409: conflict', 'order is immutable');
SELECT is(pg_temp.prepare(1,hash => repeat('3',64)), 'ZD409: conflict', 'the manifest cannot change on retry');
SELECT is(pg_temp.confirm(1), 'confirmed', 'the existing confirmation is required');
SELECT is(pg_temp.lookup(1), pg_temp.nodes()::text || repeat('2',64), 'only original ordered IDs and digest are returned');
SELECT is(pg_temp.lookup(1,doc => 'doc-extra'), NULL, 'same owner and assignment, different document');
SELECT is(pg_temp.lookup(1,rev => 1), NULL, 'different base');
SELECT is(pg_temp.lookup(1,hash => repeat('3',64)), NULL, 'different manifest');
SELECT is(pg_temp.lookup(1,'tomo','doc-b'), NULL, 'a different institution with its own document');
SELECT is(pg_temp.lookup(1,who), 'ZD403: forbidden', 'no projection for ' || who)
FROM (VALUES ('vesna'),('dora'),('tomo')) x(who);
SELECT matches(pg_temp.lookup(1,who),'^ZD401','live session required for ' || who)
FROM (VALUES ('closed'),('expired'),('anon')) x(who);

SELECT is(pg_temp.ask('ana',format('SELECT outcome FROM collaboration.prepare_import_once(%L,%L,%L,%L,NULL)',
  'doc-a',pg_temp.key(2),pg_temp.manifest(2),pg_temp.sha(pg_temp.manifest(2)))), 'prepared', 'legacy preparation');
-- A legacy event has no projection, so it cannot hide a bad foreign key behind a duplicate ID.
SELECT throws_ok($$ INSERT INTO collaboration.import_preview_nodes(import_id,institution_id,document_id,owner_id,node_ids)
  VALUES (pg_temp.key(2),pg_temp.id('fak_b'),'doc-a',pg_temp.id('ana'),pg_temp.nodes()) $$,
  '23503', NULL, 'the same import ID cannot bind the preview to a different institution');
SELECT is(pg_temp.confirm(2),'confirmed','legacy confirmation still works');
SELECT is(pg_temp.prepare(2),'prepared0','a legacy request retried after rollout still succeeds');
SELECT is(pg_temp.prepare(2,hash => repeat('3',64)),'ZD409: conflict','legacy retries must still match the manifest');
SELECT is(pg_temp.prepare(1,ARRAY[pg_temp.key(7),pg_temp.key(8)]),'ZD409: conflict','confirmed projections require the same order');
SELECT is(pg_temp.lookup(2),NULL,'no projection even after confirmation');
SELECT is((SELECT count(*) FROM collaboration.import_preview_nodes),1::bigint,'only one projection');
SELECT is(pg_temp.ask_as('ductus_identity','ana',statement),'ZD409: append only','owner cannot rewrite history')
FROM (VALUES ('UPDATE collaboration.import_preview_nodes SET node_ids = NULL'),
  ('DELETE FROM collaboration.import_preview_nodes'), ('TRUNCATE collaboration.import_preview_nodes')) x(statement);

SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('b'));
UPDATE evidence.document SET current_revision = 1, current_content_hash = pg_temp.h('b') WHERE id = 'doc-a';
RESET ROLE;
SELECT is(pg_temp.prepare(1),'prepared0','a retry never moves the base');
SELECT is(pg_temp.lookup(1),pg_temp.nodes()::text || repeat('2',64),'a lost answer can be checked after the head advances');
SELECT is(pg_temp.lookup(1,rev => 1),NULL,'the same receipt does not fit the new revision');
UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana') AND course_id = pg_temp.id('k1');
SELECT is(pg_temp.lookup(1),'ZD403: forbidden','a former member cannot look up a confirmed preview');
SELECT is(pg_temp.prepare(1),'ZD403: forbidden','a former member cannot repeat a preparation');

SELECT * FROM finish();
ROLLBACK;
