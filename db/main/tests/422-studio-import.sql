-- Synthetic actors, works and hashes only. Runtime access is through scoped RPCs.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
CREATE FUNCTION pg_temp.studio(p_actor text,p_doc text,p_hash text) RETURNS text
LANGUAGE sql AS $$
 SELECT pg_temp.ask(p_actor, format(
  'SELECT collaboration.confirm_studio_import(%L,%L::jsonb)::text',
  p_doc,jsonb_build_object('packageHash',repeat(p_hash,64),'exportedAt','2026-12-19T15:00:00.000Z',
  'blocks',jsonb_build_array(jsonb_build_object('blockId','blk_'||repeat('a',32),'kind','text','hash',repeat('c',64),'projectionHash',repeat('d',64),'history',null)))::text))
$$;
CREATE FUNCTION pg_temp.studio_get(p_actor text,p_doc text) RETURNS text
LANGUAGE sql AS $$
 SELECT pg_temp.ask(p_actor, format(
  'SELECT collaboration.read_studio_import(%L,%L)::text',p_doc,'blk_'||repeat('a',32)))
$$;
SELECT is((SELECT count(*)::int FROM pg_class WHERE oid IN (
 'collaboration.studio_import'::regclass,'collaboration.studio_import_block'::regclass)
 AND relrowsecurity AND relforcerowsecurity AND relowner='ductus_identity'::regrole),2,'both tables force owner RLS');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
      CROSS JOIN unnest(ARRAY['ductus_app','ductus_worker','ductus_retention','ductus_auth','ductus_evidence','ductus_test_stranger']) AS r
      WHERE has_table_privilege(r, 'collaboration.studio_import', p)
         OR has_table_privilege(r,'collaboration.studio_import_block',p) $$,
  'no direct access to either table');
SELECT matches(pg_temp.studio('anon','doc-a','a'),'^ZD401','login is required');
SELECT is(pg_temp.studio(name,'doc-a','a'),'ZD403: forbidden',name || ' cannot confirm')
FROM (VALUES ('vesna'),('dora'),('tomo'),('marko'),('iva'),('petra')) a(name);
CREATE TEMP TABLE first_import AS SELECT pg_temp.studio('ana','doc-a','a')::jsonb AS receipt;
SELECT is((SELECT receipt->>'repeated' FROM first_import),'false','first confirmation');
SELECT is(pg_temp.studio('ana','doc-a','a')::jsonb,(SELECT receipt||'{"repeated":true}'::jsonb FROM first_import),'retry returns stable receipt');
SELECT is(pg_temp.studio('ana','doc-a','b')::jsonb->'skippedIds',(SELECT receipt->'acceptedIds' FROM first_import),'new export skips same block');
SELECT is(pg_temp.studio_get('ana','doc-a')::jsonb->>'packageHash',repeat('a',64),'read the initial link');
SELECT is(pg_temp.studio_get(name,'doc-a'),'ZD403: forbidden',name || ' cannot read')
FROM (VALUES ('vesna'),('dora'),('tomo'),('marko'),('iva'),('petra')) a(name);
SELECT is(pg_temp.studio('tomo','doc-b','a')::jsonb->'acceptedIds',(SELECT receipt->'acceptedIds' FROM first_import),'another work can reuse the same block');
CREATE FUNCTION pg_temp.match_receipt(
  actor text DEFAULT 'ana', doc text DEFAULT 'doc-a', package text DEFAULT 'a',
  block text DEFAULT 'a', projection text DEFAULT 'd', exported text DEFAULT '2026-12-19T15:00:00.000Z'
) RETURNS text LANGUAGE sql AS $$
 SELECT pg_temp.ask(actor, format(
  'SELECT collaboration.studio_receipt_matches(%L,%L,%L,ARRAY[%L],%L,ARRAY[%L])::text',
  doc,receipt->>'importId',repeat(package,64),'blk_'||repeat(block,32),exported,repeat(projection,64)))
 FROM first_import
$$;
SELECT is(pg_temp.match_receipt(),'true','binding matches the owner and content');
SELECT is(pg_temp.match_receipt(package=>'b'),'false','different package');
SELECT is(pg_temp.match_receipt(projection=>'f'),'false','changed content');
SELECT is(pg_temp.match_receipt(block=>'e'),'false','unaccepted block');
SELECT is(pg_temp.match_receipt(exported=>'2026-12-19T15:00:00.001Z'),'false','changed export time');
SELECT is(pg_temp.match_receipt('tomo','doc-b'),'false','different document with identical package');
SELECT is(pg_temp.match_receipt('tomo'),'ZD403: forbidden','another account cannot verify a receipt');
SELECT is(pg_temp.ask('ana', format(
  'SELECT collaboration.studio_receipt_matches(%L,%L,%L,ARRAY[]::text[],%L,ARRAY[]::text[])::text',
  'doc-a',receipt->>'importId',repeat('a',64),'2026-12-19T15:00:00Z')),
  'false','empty selection cannot claim provenance') FROM first_import;
SELECT is(pg_temp.ask_as('ductus_identity','ana',statement),'ZD409: append only','owner cannot ' || statement)
FROM (VALUES ('UPDATE collaboration.studio_import SET accepted = skipped'),
             ('DELETE FROM collaboration.studio_import'),
             ('TRUNCATE collaboration.studio_import CASCADE'),
             ('UPDATE collaboration.studio_import_block SET projection_hash = block_hash'),
             ('DELETE FROM collaboration.studio_import_block'),
             ('TRUNCATE collaboration.studio_import_block')) AS x(statement);
SELECT * FROM finish();
ROLLBACK;
