-- SRV-PRILOZI-ISTR (Ductus#2071): the research attachments of a student's work
-- (migration 20261222220000). The student records the own files and their
-- descriptions; a reader of the work (teacher of the course, mentor) reads
-- them; nobody changes or removes a file or a description; while the work has
-- a live submission nothing is added or described, and the package of a
-- submission is the state at the time of its request. Every person, course,
-- hash, title and storage reference below is invented (fixtures/institution.inc,
-- fixtures/evidence-acceptance.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc

SELECT plan(96);

-- 'ok' (new), 'same' (the row already there) or the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.add(p_actor text, p_assignment text, p_sha text,
                            p_kind text DEFAULT 'dataset', p_name text DEFAULT 'anketa.csv',
                            p_type text DEFAULT 'text/csv', p_size integer DEFAULT 2048,
                            p_title text DEFAULT 'Izmišljena anketa', p_authors text DEFAULT 'ARRAY[''Horvat, A.'']',
                            p_year text DEFAULT '2026', p_included text DEFAULT 'true') RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r = 'true' THEN 'ok' WHEN r = 'false' THEN 'same' ELSE substr(r, 1, 5) END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT created::text FROM institution.add_research_attachment(%s, %L, %L, %L, %s, %L, %L, %L, %s, %s, NULL, NULL, NULL, %s)',
      p_assignment, p_kind, p_name, p_type, coalesce(p_size::text, 'NULL'), p_sha, 'prilozi/' || left(p_sha, 8),
      p_title, p_authors, p_year, p_included)) AS r) x
$$;
-- The next description: the new version or the SQLSTATE.
CREATE FUNCTION pg_temp.describe(p_actor text, p_attachment text, p_expected integer,
                                 p_title text DEFAULT 'Izmišljena anketa, druga verzija',
                                 p_included text DEFAULT 'true') RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT version::text FROM institution.describe_research_attachment(%s, %s, %L, ARRAY[''Horvat, A.'', ''Babić, D.''], 2026, %L, NULL, %L, %s)',
      p_attachment, p_expected, p_title, '1.1', 'CC BY 4.0', p_included)) AS r) x
$$;
-- The first five hex digits and the version of each file, oldest first, '-' for none, or the SQLSTATE.
CREATE FUNCTION pg_temp.files(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT coalesce(string_agg(left(sha256, 5) || ''v'' || version, ''|'' ORDER BY created_at, id), ''-'') FROM institution.research_attachments(%s, %s)',
      p_assignment, p_student)) AS r) x
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_attachment text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      'SELECT left(sha256, 5) || '' '' || kind || '' '' || file_name || '' v'' || version FROM institution.read_research_attachment(%s)',
      p_attachment)) AS r) x
$$;
-- The package as "state: hash-version|…" or the SQLSTATE.
CREATE FUNCTION pg_temp.pack(p_actor text, p_assignment text, p_student text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE r END
    FROM (SELECT pg_temp.ask(p_actor, format(
      $q$SELECT state || ': ' || coalesce((SELECT string_agg(left(e->>'sha256', 5) || 'v' || (e->>'version'), '|')
                                            FROM jsonb_array_elements(attachments) e), '-')
                 || CASE WHEN requested_at IS NULL THEN '' ELSE ' @' END
            FROM institution.research_attachment_package(%s, %s)$q$,
      p_assignment, p_student)) AS r) x
$$;

-- 1. Catalogue: the tables, their RLS, their triggers and who may call what.
SELECT table_owner_is('institution', t, 'ductus_identity', 'the owner role owns ' || t)
  FROM unnest(ARRAY['research_attachment', 'research_attachment_version']) t;
SELECT ok((SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class
            WHERE oid IN ('institution.research_attachment'::regclass, 'institution.research_attachment_version'::regclass)),
  'ENABLE and FORCE ROW LEVEL SECURITY on both tables');
SELECT bag_eq(
  $$ SELECT tablename || ': ' || policyname || ' ' || cmd || ' to ' || array_to_string(roles, ',') FROM pg_policies
      WHERE schemaname = 'institution' AND tablename LIKE 'research\_attachment%' $$,
  ARRAY['research_attachment: research_attachment_owner ALL to ductus_identity',
        'research_attachment_version: research_attachment_version_owner ALL to ductus_identity'],
  'only the owner''s policies: no role reads or writes the tables but through the RPCs'
);
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence', 'ductus_app')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY[
       'institution.add_research_attachment(uuid,text,text,text,integer,text,text,text,text[],integer,text,text,text,boolean)',
       'institution.describe_research_attachment(uuid,integer,text,text[],integer,text,text,text,boolean)',
       'institution.research_attachments(uuid,uuid)', 'institution.read_research_attachment(uuid)',
       'institution.research_attachment_package(uuid,uuid)', 'app.research_attachment_hold(uuid)',
       'app.research_attachment_live_request(uuid,uuid)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role and the owners execute the RPCs; nobody else, nor PUBLIC'
);
SELECT ok(NOT has_function_privilege('ductus_app', f, 'EXECUTE'), 'the web role does not execute ' || f)
  FROM unnest(ARRAY['institution.refuse_research_attachment_change()', 'app.research_attachment_hold(uuid)',
                    'app.research_attachment_live_request(uuid,uuid)',
                    'institution.research_attachment_locked(uuid,uuid)',
                    'institution.research_attachment_rows(uuid,uuid,uuid)',
                    'institution.research_attachment_description_ok(text,text[],integer,text,text,text)']) f;

-- 2. The input: checked before the relation, so a refusal says nothing of the assignment.
SELECT is(pg_temp.add('ana', '{z1}', t.sha, t.kind, t.name, t.typ, t.size, t.title, t.authors, t.yr), 'ZD422', t.label)
FROM (VALUES
  (repeat('a', 64), 'thesis', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'an unknown kind is refused'),
  (repeat('a', 64), 'dataset', 'a.html', 'text/html', 10, 'N', 'ARRAY[''A'']', '2026', 'HTML is refused'),
  (repeat('a', 64), 'dataset', 'a.svg', 'image/svg+xml', 10, 'N', 'ARRAY[''A'']', '2026', 'SVG is refused'),
  (repeat('a', 64), 'dataset', '../a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'a name with a path is refused'),
  (repeat('a', 64), 'dataset', '..', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'the name ".." is refused'),
  (repeat('a', 64), 'dataset', ' a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'an untrimmed name is refused'),
  (repeat('a', 64), 'dataset', repeat('n', 256), 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'a name over 255 is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 0, 'N', 'ARRAY[''A'']', '2026', 'an empty file is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10485761, 'N', 'ARRAY[''A'']', '2026', 'a file over 10 MiB is refused'),
  (repeat('A', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2026', 'a hash in capitals is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, '', 'ARRAY[''A'']', '2026', 'an empty title is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, repeat('t', 301), 'ARRAY[''A'']', '2026', 'a title over 300 is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[]::text[]', '2026', 'no author is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'NULL', '2026', 'a null author list is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'', NULL]', '2026', 'a null author is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'array_fill(''A''::text, ARRAY[21])', '2026', '21 authors are refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A' || chr(10) || 'B'']', '2026', 'a control character is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '1899', 'a year before 1900 is refused'),
  (repeat('a', 64), 'dataset', 'a.csv', 'text/csv', 10, 'N', 'ARRAY[''A'']', '2101', 'a year after 2100 is refused')
) AS t (sha, kind, name, typ, size, title, authors, yr, label);
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), p_included => 'NULL'), 'ZD422', 'no answer on the package is refused');
SELECT is(pg_temp.add('boris', '{z1}', repeat('a', 63)), 'ZD422',
  'the input is checked before the relation, so its refusal says nothing of the assignment');

-- 3. A new file, the same bytes again, the stored rows.
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), p_size => 10485760, p_year => 'NULL'), 'ok',
  'Ana records a data set of 10 MiB without a year');
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64), 'code', 'drugo.py', 'text/plain', 10), 'same',
  'the same bytes again answer the row already there');
SELECT is(pg_temp.add('ana', '{z1}', repeat('b', 64), 'questionnaire', 'upitnik.pdf', 'application/pdf', 4096,
                      p_included => 'false'), 'ok', 'Ana records a questionnaire she does not include');
SELECT results_eq(
  $$ SELECT p.name, a.institution_id, a.kind, a.file_name, a.byte_size, v.version, v.year, v.included
       FROM institution.research_attachment a JOIN person p ON p.id = a.student_id
       JOIN institution.research_attachment_version v ON v.attachment_id = a.id
      ORDER BY a.created_at, a.id $$,
  $$ VALUES ('ana', pg_temp.id('fak_a'), 'dataset', 'anketa.csv', 10485760, 1, NULL::integer, true),
            ('ana', pg_temp.id('fak_a'), 'questionnaire', 'upitnik.pdf', 4096, 1, 2026, false) $$,
  'two files with one description each, Ana''s, of her institution; the repeat changed nothing'
);
INSERT INTO ref SELECT 'ra_a', id::text FROM institution.research_attachment WHERE sha256 = repeat('a', 64);
INSERT INTO ref SELECT 'ra_b', id::text FROM institution.research_attachment WHERE sha256 = repeat('b', 64);
SELECT is(pg_temp.files('ana', '{z1}', 'NULL'), 'aaaaav1|bbbbbv1', 'Ana reads both, oldest first');
SELECT is(pg_temp.read('ana', '{ra_b}'), 'bbbbb questionnaire upitnik.pdf v1', 'and one by id');
SELECT is(pg_temp.pack('ana', '{z1}', 'NULL'), 'none: -', 'no submission: the package is empty');

-- 4. The next description: only the newest, only the student, append-only.
SELECT is(pg_temp.describe('ana', '{ra_b}', 1, p_included => 'true'), '2', 'Ana includes the questionnaire: version 2');
SELECT is(pg_temp.describe('ana', '{ra_b}', 1), 'ZD409', 'a description of version 1 again is a conflict');
SELECT is(pg_temp.describe('ana', '{ra_b}', 2, p_title => ''), 'ZD422', 'an empty title is refused');
SELECT is(pg_temp.describe('vesna', '{ra_b}', 2), 'ZD403', 'the teacher does not describe Ana''s file');
SELECT is(pg_temp.describe('dora', '{ra_b}', 2), 'ZD403', 'another student does not either');
SELECT is(pg_temp.describe('ana', 'NULL', 1), 'ZD422', 'no file is invalid input');
SELECT is(pg_temp.describe('ana', '''00000000-0000-4000-8000-00000000ffff''', 1), 'ZD403', 'an unknown file is ZD403');
SELECT is(pg_temp.files('ana', '{z1}', 'NULL'), 'aaaaav1|bbbbbv2', 'the list shows the newest description');
SELECT is((SELECT count(*) FROM institution.research_attachment_version), 3::bigint, 'the older description is kept');
SELECT throws_ok($$ UPDATE institution.research_attachment SET byte_size = 1 $$, 'ZD403', NULL, 'no file is changed');
SELECT throws_ok($$ DELETE FROM institution.research_attachment_version $$, 'ZD403', NULL, 'no description is removed');
SELECT throws_ok($$ TRUNCATE institution.research_attachment_version $$, 'ZD403', NULL, 'the descriptions are not truncated');
SELECT throws_ok($$ UPDATE institution.research_attachment_version SET included = false $$, 'ZD403', NULL,
  'no description is changed');

-- 5. The teacher has a relation, but draft files are still private.
SELECT is(pg_temp.files(c.actor, c.assignment, c.student), c.outcome,
  format('%s reads the files of %s on %s: %s', c.actor, c.student, c.assignment, c.outcome))
FROM (VALUES
  ('vesna', '{z1}', '{ana}', '-'), ('dora', '{z1}', '{ana}', 'ZD403'), ('marko', '{z1}', '{ana}', 'ZD403'),
  ('petra', '{z1}', '{ana}', 'ZD403'), ('tomo', '{z1}', '{ana}', 'ZD403'), ('vesna', '{z1}', '{nobody}', 'ZD403'),
  ('anon', '{z1}', '{ana}', 'ZD401')
) AS c (actor, assignment, student, outcome);
SELECT is(pg_temp.read(c.actor, c.att), c.outcome, format('%s reads %s by id: %s', c.actor, c.att, c.outcome))
FROM (VALUES
  ('vesna', '{ra_a}', 'ZD403'), ('dora', '{ra_a}', 'ZD403'), ('petra', '{ra_a}', 'ZD403'),
  ('anon', '{ra_a}', 'ZD401')
) AS c (actor, att, outcome);
SELECT is(pg_temp.add('vesna', '{z1}', repeat('e', 64)), 'ZD403', 'the teacher records no file in her own name');
SELECT is(pg_temp.add('tomo', '{z1}', repeat('e', 64)), 'ZD403', 'a student of another institution records none on Z1');
SELECT is(pg_temp.pack('dora', '{z1}', '{ana}'), 'ZD403', 'another student does not read Ana''s package');
SELECT is((SELECT count(*) FROM audit.access_log), 0::bigint, 'no read of the files writes the access log');

-- 6. The submission fixes the package. Ana's request is recorded; afterwards
-- the description is not changed and no file is added; the package is the
-- state at the request; the teacher sees it only once it is confirmed.
CREATE TEMP TABLE due AS
SELECT due_at AS z1_due FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('e'));
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
SELECT '00000000-0000-4000-8000-0000000000e3', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a', 'doc-a',
       pg_temp.id('ana'), 1, pg_temp.h('e'), clock_timestamp();
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
-- The click alone, before the submission is recorded, already fixes the package.
SELECT is(pg_temp.add('ana', '{z1}', repeat('c', 64)), 'ZD423', 'requested, not yet recorded: no new file');
SELECT is(pg_temp.describe('ana', '{ra_b}', 2), 'ZD423', 'requested, not yet recorded: no new description');
SELECT is(pg_temp.pack('ana', '{z1}', 'NULL'), 'ceka: aaaaav1|bbbbbv2 @', 'requested: Ana''s package is pending');
SELECT is(pg_temp.pack('vesna', '{z1}', '{ana}'), 'none: -', 'requested: the teacher sees no package');
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                 revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, (SELECT z1_due FROM due), q.requested_at
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-0000000000e3';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

SELECT is(pg_temp.pack('ana', '{z1}', 'NULL'), 'ceka: aaaaav1|bbbbbv2 @',
  'Ana''s package: both files with their newest descriptions');
SELECT is(pg_temp.pack('vesna', '{z1}', '{ana}'), 'none: -', 'before the receipt the teacher sees no package');
SELECT is(pg_temp.files('vesna', '{z1}', '{ana}'), '-', 'recorded without a receipt: the teacher lists no files');
SELECT is(pg_temp.read('vesna', '{ra_a}'), 'ZD403', 'recorded without a receipt: even a known file stays private');
SELECT is(pg_temp.add('ana', '{z1}', repeat('c', 64)), 'ZD423', 'submitted: no new file');
SELECT is(pg_temp.describe('ana', '{ra_b}', 2), 'ZD423', 'submitted: no new description');
SELECT is(pg_temp.add('ana', '{z1}', repeat('a', 64)), 'ZD423', 'submitted: not even the same bytes again');
SELECT is(pg_temp.add('dora', '{z1}', repeat('c', 64)), 'ok', 'Dora''s work is not submitted: she still adds');

-- The receipt (its signing chain is the evidence tests' concern; here only the row).
SET LOCAL session_replication_role = replica;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_receipt (submission_id, institution_id, principal_id, issuance_id, key_id, key_version,
                                         signed_at, receipt_payload, payload_digest_sha256, signature)
SELECT s.id, s.institution_id, s.principal_id, gen_random_uuid(), 'kljuc-izmisljeni', '1', clock_timestamp(), '{}',
       encode(sha256(convert_to('{}', 'UTF8')), 'hex'), '{"keyId":"kljuc-izmisljeni","keyVersion":"1"}'
  FROM evidence.submission s WHERE s.submission_request_id = '00000000-0000-4000-8000-0000000000e3';
RESET ROLE;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.pack('vesna', '{z1}', '{ana}'), 'potvrdeno: aaaaav1|bbbbbv2 @',
  'confirmed: the teacher reads the same package');
SELECT is(pg_temp.files('vesna', '{z1}', '{ana}'), 'aaaaav1|bbbbbv2', 'confirmed: the teacher lists the two submitted files');
SELECT is(pg_temp.read('vesna', '{ra_a}'), 'aaaaa dataset anketa.csv v1', 'confirmed: the teacher reads the submitted file by id');
SELECT is(pg_temp.pack('ana', '{z1}', 'NULL'), 'potvrdeno: aaaaav1|bbbbbv2 @', 'and so does Ana');
SELECT is(pg_temp.pack('marko', '{z1}', '{ana}'), 'ZD403', 'a teacher without a relation reads none');

-- Returned for revision (evidence.submission_return): the request is no
-- longer live (evidence.request_live), so the package is open again.
SET LOCAL session_replication_role = replica;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id,
                                        returned_by, comment)
SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', pg_temp.id('vesna'), 'Izmišljena dorada.'
  FROM evidence.submission s WHERE s.submission_request_id = '00000000-0000-4000-8000-0000000000e3';
RESET ROLE;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.pack('ana', '{z1}', 'NULL'), 'none: -', 'returned for revision: no live package');
SELECT is(pg_temp.pack('vesna', '{z1}', '{ana}'), 'none: -', 'returned for revision: the teacher sees none');
SELECT is(pg_temp.describe('ana', '{ra_b}', 2), '3', 'returned for revision: Ana describes again');
SELECT is(pg_temp.add('ana', '{z1}', repeat('c', 64)), 'ok', 'returned for revision: Ana adds again');

-- 7. At most 50 files and 200 MiB per work; the same bytes still pass.
INSERT INTO institution.research_attachment (institution_id, assignment_id, student_id, kind, file_name, media_type,
                                             byte_size, sha256, storage_ref)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'code', 'k.py', 'text/plain', 1,
       lpad(to_hex(n), 64, 'f'), 'x'
  FROM generate_series(1, 49) n;
INSERT INTO institution.research_attachment_version (attachment_id, version, institution_id, title, authors, included)
SELECT id, 1, institution_id, 'Kod', ARRAY['Babić, D.'], false
  FROM institution.research_attachment a WHERE a.student_id = pg_temp.id('dora') AND a.file_name = 'k.py';
SELECT is(pg_temp.add('dora', '{z1}', repeat('d', 64)), 'ZD422', 'the 51st file is refused');
SELECT is(pg_temp.add('dora', '{z1}', repeat('c', 64)), 'same', 'the same bytes as one of the 50 still answer it');
SELECT is(pg_temp.add('tomo', '{z3}', repeat('d', 64), p_size => 10485760), 'ok', 'Tomo''s work has its own bound');
INSERT INTO institution.research_attachment (institution_id, assignment_id, student_id, kind, file_name, media_type,
                                             byte_size, sha256, storage_ref)
SELECT pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('tomo'), 'dataset', 'p.csv', 'text/csv', 10485760,
       lpad(to_hex(n), 64, 'e'), 'x'
  FROM generate_series(1, 18) n;
INSERT INTO institution.research_attachment_version (attachment_id, version, institution_id, title, authors, included)
SELECT id, 1, institution_id, 'Podaci', ARRAY['Tomić, T.'], false
  FROM institution.research_attachment a WHERE a.student_id = pg_temp.id('tomo') AND a.file_name = 'p.csv';
SELECT is(pg_temp.add('tomo', '{z3}', repeat('6', 64), p_size => 10485760), 'ok',
  'a file that makes exactly 200 MiB together passes');
SELECT is(pg_temp.add('tomo', '{z3}', repeat('9', 64), p_size => 1), 'ZD422',
  'one more byte over 200 MiB together is refused');

-- 8. A mistaken grant to the web role still reaches no row.
GRANT SELECT, INSERT, UPDATE, DELETE ON institution.research_attachment, institution.research_attachment_version TO ductus_app;
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.research_attachment'), '0',
  'mistaken grant: SELECT sees 0 files');
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM institution.research_attachment_version'), '0',
  'mistaken grant: SELECT sees 0 descriptions');
SELECT is(substr(pg_temp.ask('dora', format(
  'INSERT INTO institution.research_attachment (institution_id, assignment_id, student_id, kind, file_name, media_type, byte_size, sha256, storage_ref) VALUES (%L, %L, %L, %L, %L, %L, 1, %L, %L)',
  pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'code', 'x.py', 'text/plain', repeat('7', 64), 'x')), 1, 5),
  '42501', 'mistaken grant: INSERT is refused by RLS');

SELECT * FROM finish();
ROLLBACK;
