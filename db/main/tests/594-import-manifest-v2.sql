-- ED-POB-62-SRV (20270102140000): which manifest v2 a stored import may hold. Invented values only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.key(i int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('0b5c2a7e-3f1d-4c8e-9a6b-00000000000' || i)::uuid
$$;
-- The manifest v2 of a DOCX as document v5, with what `change` sets; a null value removes the key.
CREATE FUNCTION pg_temp.manifest(i int, change jsonb DEFAULT '{}') RETURNS text LANGUAGE sql AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'manifestSchema', 'ductus-import-manifest-v2', 'importId', pg_temp.key(i), 'documentId', 'doc-a',
    'importKind', 'file-upload', 'fileFormat', 'docx', 'contentSchemaVersion', 5, 'rawByteLength', 48213,
    'rawSha256', repeat('1', 64), 'contentSha256', repeat('2', 64),
    'traces', '[{"traceKind":"comment","count":1}]'::jsonb, 'omitted', '[]'::jsonb) || change)::text
$$;
CREATE FUNCTION pg_temp.prepare(i int, change jsonb DEFAULT '{}', who text DEFAULT 'ana') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(who, format('SELECT outcome || base_revision FROM collaboration.prepare_import(%L,%L,%L,%L,NULL)',
    'doc-a', pg_temp.key(i), pg_temp.manifest(i, change), pg_temp.sha(pg_temp.manifest(i, change))))
$$;
CREATE FUNCTION pg_temp.confirm(i int, who text DEFAULT 'ana') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(who, format('SELECT outcome FROM collaboration.confirm_import(%L,%L,%L)',
    'doc-a', pg_temp.key(i), pg_temp.sha(pg_temp.manifest(i))))
$$;

SELECT is(pg_temp.prepare(1, change), 'ZD422: invalid input', label) FROM (VALUES
  ('{"fileFormat":"pdf"}'::jsonb, 'a PDF with a manifest v2 is refused'),
  ('{"fileFormat":"odt"}', 'an ODT is refused'),
  ('{"importKind":"cloud-version"}', 'a cloud version with a manifest v2 is refused'),
  ('{"contentSchemaVersion":4}', 'content as document v4 is refused'),
  ('{"contentSchemaVersion":"5"}', 'a version as text is refused'),
  ('{"contentSchemaVersion":null}', 'a manifest v2 without the version of its content is refused'),
  ('{"traces":null}', 'a manifest v2 without traces is refused'),
  ('{"omitted":null}', 'a manifest v2 without what was left out is refused'),
  ('{"omitted":{}}', 'what was left out is a list'),
  ('{"fileName":"Seminar.docx"}', 'the name of the file is never in a manifest (D-292)'),
  ('{"author":"Izmišljena osoba"}', 'no other key is taken'),
  ('{"manifestSchema":"ductus-import-manifest-v3"}', 'an unknown schema is refused'),
  ('{"documentId":"doc-b"}', 'a manifest of another work is refused')
) AS refused(change, label);
SELECT is_empty($$ SELECT FROM collaboration.import_event WHERE import_id = pg_temp.key(1) $$,
  'a refused manifest stores nothing');

SELECT is(pg_temp.prepare(1), 'prepared0', 'the student prepares a DOCX as document v5');
SELECT isnt(pg_temp.prepare(2, who => 'dora'), 'prepared0', 'another student does not');
SELECT isnt(pg_temp.prepare(2, who => 'vesna'), 'prepared0', 'nor does the teacher');
SELECT isnt(pg_temp.confirm(1, 'dora'), 'confirmed', 'another student cannot confirm it');
SELECT is(pg_temp.confirm(1), 'confirmed', 'the student confirms it');
SELECT is(pg_temp.confirm(1), 'already-confirmed', 'a repeat is the same confirmation');
SELECT is((SELECT count(*)::integer FROM collaboration.import_confirmation WHERE import_id = pg_temp.key(1)), 1,
  'and one event');

SELECT * FROM finish();
ROLLBACK;
