-- ARH-S9b: the stored answer of an import of versions from a cloud drive (20261227395100). A repeat
-- under the key reads what the first request kept, so it needs no second consent. Another content
-- under the key is refused, access is checked on a repeat too (C-23), and there is no stored answer
-- once the key is past its retention or the work is submitted. All data here is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

INSERT INTO ref SELECT 'key' || n, '00000000-0000-4000-8000-0000004520' || lpad(n::text, 2, '0')
  FROM generate_series(1, 9) n;
INSERT INTO ref VALUES
  ('ver1', '00000000-0000-4000-8000-000000452a01'), ('ver2', '00000000-0000-4000-8000-000000452a02'),
  ('ver3', '00000000-0000-4000-8000-000000452a03'), ('mile', '00000000-0000-4000-8000-000000452a05'),
  ('mile2', '00000000-0000-4000-8000-000000452a06');

-- 1. Catalogue.
SELECT results_eq($$
  SELECT f, pg_get_userbyid(p.proowner)::text COLLATE "default", p.prosecdef,
         p.proconfig = ARRAY['search_path=""'],
         (SELECT string_agg(r.rolname, ',' ORDER BY r.rolname) FROM pg_roles r
           WHERE r.rolname IN ('ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_retention', 'ductus_evidence', 'ductus_queue')
             AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) COLLATE "default",
         has_function_privilege('public', p.oid, 'EXECUTE')
    FROM unnest(ARRAY[
      'collaboration.keep_cloud_milestone_import_key(text, uuid, uuid, text)',
      'collaboration.read_cloud_milestone_import(text, uuid, uuid, text, uuid[])'
    ]) WITH ORDINALITY AS l(f, n) JOIN pg_proc p ON p.oid = l.f::regprocedure ORDER BY n $$,
  $$ VALUES ('collaboration.keep_cloud_milestone_import_key(text, uuid, uuid, text)', 'ductus_identity', true, true, 'ductus_app', false),
            ('collaboration.read_cloud_milestone_import(text, uuid, uuid, text, uuid[])', 'ductus_identity', true, true, 'ductus_app', false) $$,
  'both functions are open to the web role alone');

SET LOCAL ROLE ductus_identity;
INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
VALUES (pg_temp.id('mile'), pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt'),
       (pg_temp.id('mile2'), pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'Druga dionica');
RESET ROLE;

CREATE FUNCTION pg_temp.body(p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT '{"nodes":[{"children":[{"marks":[],"text":"' || p_text || '","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}'
$$;
CREATE FUNCTION pg_temp.keep(p_who text, p_key text DEFAULT 'key1', p_digest text DEFAULT repeat('a', 64), p_mile text DEFAULT 'mile') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT ''kept'' FROM collaboration.keep_cloud_milestone_import_key(''doc-a'', {%s}, {%s}, %L)', p_mile, p_key, p_digest))
$$;
CREATE FUNCTION pg_temp.cloud(p_who text, p_id text, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT outcome FROM collaboration.prepare_cloud_milestone_version_once(''doc-a'', {mile}, {%s}, ''docx'', 4821, %L, %L, ''google'', ''2026-11-20T21:03:00Z'', NULL)',
    p_id, pg_temp.body(p_text), pg_temp.sha(pg_temp.body(p_text))))
$$;
-- The ids of the versions answered, in their order; '-' when there is no stored answer.
CREATE FUNCTION pg_temp.replay(p_who text, p_key text DEFAULT 'key1', p_digest text DEFAULT repeat('a', 64),
  p_mile text DEFAULT 'mile', p_ids text DEFAULT '{ver2}, {ver1}') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_who, format('SELECT coalesce(string_agg(right(r.version_id::text, 2), '','' ORDER BY r.n), ''-'')
      FROM collaboration.read_cloud_milestone_import(''doc-a'', {%s}, {%s}, %L, ARRAY[%s]::uuid[]) WITH ORDINALITY
        AS r(version_id, file_format, raw_byte_length, content, content_sha256, provider, provider_saved_at, prepared_at, n)',
    p_mile, p_key, p_digest, p_ids))
$$;

-- 2. A new key has no stored answer; a kept one answers every version in the order asked.
SELECT is(pg_temp.replay('ana'), '-', 'a new key has no stored answer');
SELECT is((SELECT count(*) FROM institution.request_key WHERE request_key = pg_temp.id('key1')), 0::bigint, 'and asking leaves no trace of the key');
SELECT is(pg_temp.keep('ana'), 'kept', 'the key is remembered');
SELECT is(pg_temp.keep('ana'), 'kept', 'the same request again is no conflict');
SELECT is(pg_temp.replay('ana'), '-', 'no version kept: no stored answer');
SELECT is(pg_temp.cloud('ana', 'ver1', 'Prva'), 'prepared', 'the first version is kept');
SELECT is(pg_temp.replay('ana'), '-', 'a list kept in part is no stored answer');
SELECT is(pg_temp.cloud('ana', 'ver2', 'Druga'), 'prepared', 'the second version is kept');
SELECT is(pg_temp.replay('ana'), '02,01', 'a repeat answers every version, in the order asked');
SELECT is(pg_temp.ask('ana', $q$ SELECT concat_ws('|', file_format, raw_byte_length, content = $c$$q$ || pg_temp.body('Prva') || $q$$c$,
      content_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex'), provider, provider_saved_at = '2026-11-20T21:03:00Z', prepared_at IS NOT NULL)
    FROM collaboration.read_cloud_milestone_import('doc-a', {mile}, {key1}, repeat('a', 64), ARRAY[{ver1}]::uuid[]) $q$),
  'docx|4821|t|t|google|t|t', 'with everything the first answer had');
SELECT is((SELECT octet_length(content_digest) FROM institution.request_key WHERE request_key = pg_temp.id('key1')), 32,
  'the key keeps a digest alone');

-- 3. Another request under the key, and a request without its parts.
SELECT is(pg_temp.replay('ana', 'key1', repeat('b', 64)), 'ZD409: conflict', 'another request under the key is refused');
SELECT is(pg_temp.replay('ana', 'key1', repeat('a', 64), 'mile2'), 'ZD409: conflict', 'so is another milestone');
SELECT is(pg_temp.keep('ana', 'key1', repeat('b', 64)), 'ZD409: conflict', 'neither can be remembered over the first one');
SELECT is(pg_temp.keep('ana', 'key1', repeat('a', 64), 'mile2'), 'ZD409: conflict', 'nor under another milestone');
SELECT is(pg_temp.keep('ana', 'key2', 'nije sazetak'), 'ZD422: invalid', 'a request is known by its digest');
SELECT is(pg_temp.replay('ana', 'key1', 'nije sazetak'), 'ZD422: invalid', 'on a repeat too');
SELECT is(pg_temp.replay('ana', 'key1', repeat('a', 64), 'mile', ''), 'ZD422: invalid', 'no version is asked for');

-- 4. Access is checked on a repeat too.
SELECT is(pg_temp.replay(who), expected, 'a repeat of ' || who || ' is refused')
  FROM (VALUES ('boris', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS t(who, expected);
SELECT is(pg_temp.keep(who), expected, 'a key of ' || who || ' is not remembered')
  FROM (VALUES ('boris', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated')) AS t(who, expected);

-- 5. A version uploaded as a file is not one of the drive, so it is never answered here.
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.prepare_milestone_version_once(''doc-a'', {mile}, {ver3}, ''docx'', 4821, %L, %L)',
  pg_temp.body('Treca'), pg_temp.sha(pg_temp.body('Treca')))), 'prepared', 'a version from a file is kept');
SELECT is(pg_temp.replay('ana', 'key1', repeat('a', 64), 'mile', '{ver1}, {ver3}'), '-', 'and is no stored answer of this import');

-- 6. Past the retention of the key there is no stored answer.
UPDATE institution.request_key SET created_at = created_at - institution.request_key_retention() - interval '1 minute'
 WHERE request_key = pg_temp.id('key1');
SELECT is(pg_temp.replay('ana'), '-', 'past the retention there is no stored answer');
SELECT is(pg_temp.replay('ana', 'key1', repeat('b', 64)), '-', 'nor a conflict');
SELECT is(pg_temp.keep('ana'), 'kept', 'the key is remembered anew');
SELECT is(pg_temp.replay('ana'), '02,01', 'and answers again');

-- 7. Once the work is submitted there is no stored answer.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.replay('ana'), '02,01', 'a request alone does not take the stored answer away');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded',
  'fixture: the submission of revision 1 is recorded');
SELECT is(pg_temp.replay('ana'), '-', 'after the submission there is no stored answer');

SELECT * FROM finish();
ROLLBACK;
