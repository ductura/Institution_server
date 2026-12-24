-- HR-2 (20261227570000; attack plan Ductus#2085, its row numbers in brackets): the list of public
-- records of articles on Hrcak. Every article, person and journal is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.worker(p_sql text) RETURNS text LANGUAGE sql AS $$ SELECT pg_temp.ask_as('ductus_worker', 'anon', p_sql) $$;
CREATE FUNCTION pg_temp.store(p_records jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(format('SELECT app.worker_store_hrcak_records(%L)', p_records)) $$;
-- One article; p_with replaces or adds fields, a field set to null in it is left out.
CREATE FUNCTION pg_temp.article(p_number bigint, p_with jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('number', p_number, 'titles', '[{"text": "Izmišljeni članak", "language": "hr"}]'::jsonb,
    'authors', '["Primjer, Ana"]'::jsonb, 'changed_on', '2026-03-01') || p_with) $$;
CREATE FUNCTION pg_temp.with_field(p_with jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.store(jsonb_build_array(pg_temp.article(900199, p_with))) $$;

-- 1. Catalogue: the table, its owner and its columns.
SELECT is((SELECT format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole)
             FROM pg_class c WHERE c.oid = 'hrcak.record'::regclass),
  't|t|ductus_identity', 'the list belongs to the identity role, with RLS enabled and forced');
SELECT is((SELECT string_agg(policyname || ' ' || cmd || ' ' || array_to_string(roles, ','), ' | ')
             FROM pg_policies WHERE schemaname = 'hrcak'), 'record_owner ALL ductus_identity', 'its only policy is the owner''s');
SELECT is((SELECT string_agg(attname, ' ' ORDER BY attnum) FROM pg_attribute
            WHERE attrelid = 'hrcak.record'::regclass AND attnum > 0 AND NOT attisdropped),
  'number titles authors journal issn year volume issue doi changed_on received_at',
  'no abstract, keywords, licence or file (5.8), no institution and no person of Ductura (7.9)');
SELECT is_empty($$ SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid = 'hrcak.record'::regclass $$,
  'and it points to no other table');
SELECT is((SELECT string_agg(relname, ' ' ORDER BY relname) FROM pg_class WHERE relnamespace = 'hrcak'::regnamespace AND relkind <> 'i'),
  'record', 'the schema holds nothing else');

-- 2. The access matrix (7.3, 7.4): no role but the owner has a right, the login roles included.
CREATE TEMP TABLE runtime_role AS
  SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'ductus_queue',
    'ductus_problem_report_reader', 'ductus_migrator', 'ductus_app_local', 'ductus_worker_local', 'ductus_auth_local', 'ductus_test_stranger']) r;
SELECT is_empty($$ SELECT rolname FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND rolname <> 'ductus_identity'
                   EXCEPT SELECT r FROM runtime_role $$, 'the matrix leaves out no role');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM (SELECT r FROM runtime_role UNION ALL SELECT 'public') x
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
      WHERE has_table_privilege(r, 'hrcak.record', p) $$, 'no role but the owner holds a right on the list');
SELECT bag_eq(
  $$ SELECT x.r || ' ' || p.oid::regprocedure FROM (SELECT r FROM runtime_role UNION ALL SELECT 'public') x
      CROSS JOIN pg_proc p
      WHERE (p.pronamespace = 'hrcak'::regnamespace OR p.proname LIKE 'worker\_%hrcak%') AND has_function_privilege(x.r, p.oid, 'EXECUTE') $$,
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_worker', 'ductus_worker_local']) r
      CROSS JOIN unnest(ARRAY['app.worker_store_hrcak_records(jsonb)', 'app.worker_clear_hrcak_records()']) f $$,
  'only the worker stores and clears');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.proname LIKE 'worker\_%hrcak%'
       AND NOT (p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND p.proconfig = ARRAY['search_path=""']) $$,
  'both are SECURITY DEFINER of the identity role with an empty search_path');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_identity', 'hrcak', 'CREATE'),
  'no CREATE is left');

SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900001))), '1', 'the worker stores one article');
CREATE FUNCTION pg_temp.attempt(p_role text, p_op text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as(p_role, 'ana', CASE p_op
    WHEN 'SELECT' THEN 'SELECT ''rows='' || count(*) FROM hrcak.record'
    WHEN 'INSERT' THEN 'INSERT INTO hrcak.record (number, titles, authors, changed_on, received_at)
      VALUES (900002, ''[{"text": "Izmišljeni"}]'', ''{}'', ''2026-03-01'', now()) RETURNING ''stored'''
    WHEN 'UPDATE' THEN 'WITH w AS (UPDATE hrcak.record SET year = 1999 RETURNING 1) SELECT ''rows='' || count(*) FROM w'
    ELSE 'WITH w AS (DELETE FROM hrcak.record RETURNING 1) SELECT ''rows='' || count(*) FROM w' END) $$;
SELECT is_empty(
  $$ SELECT r || ' ' || op || ' ' || pg_temp.attempt(r, op) FROM runtime_role CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) op
      WHERE pg_temp.attempt(r, op) NOT IN ('42501: permission denied for schema hrcak', '42501: permission denied for table record') $$,
  'each of them is refused every statement');
-- With the grants given by mistake, RLS still refuses.
SAVEPOINT granted;
GRANT USAGE ON SCHEMA hrcak TO PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON hrcak.record TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hrcak TO PUBLIC;
SELECT is_empty(
  $$ SELECT r || ' ' || op || ' ' || pg_temp.attempt(r, op) FROM runtime_role CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) op
      WHERE pg_temp.attempt(r, op) <> CASE op WHEN 'INSERT' THEN '42501: new row violates row-level security policy for table "record"'
                                              ELSE 'rows=0' END $$,
  'with every grant given, RLS alone still shows and changes nothing');
ROLLBACK TO granted;
SAVEPOINT no_policy;
DROP POLICY record_owner ON hrcak.record;
SELECT is(pg_temp.attempt('ductus_identity', 'SELECT'), 'rows=0', 'the owner itself passes only through its policy (FORCE)');
ROLLBACK TO no_policy;
SELECT is(pg_temp.ask('ana', 'SELECT app.worker_store_hrcak_records(''[]'')'),
  '42501: permission denied for function worker_store_hrcak_records', 'a student''s request cannot store');
SELECT is(pg_temp.ask('iva', 'SELECT app.worker_clear_hrcak_records()'),
  '42501: permission denied for function worker_clear_hrcak_records', 'nor an administrator''s clear');

-- 3. What is stored (5.5, 5.6).
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900100, '{
    "titles": [{"text": "O <b>izmišljenom</b> & čudnom", "language": "hr"}, {"text": "On the invented", "language": "en"}, {"text": "Ohne Sprache"}],
    "authors": ["Primjer, Ana", "Izmišljeni zbor"], "journal": "Izmišljeni zbornik", "issn": "1234-567X", "year": 2024,
    "volume": "12", "issue": "1-2", "doi": "10.99999/izmisljeno.1"}'),
    pg_temp.article(900101, '{"authors": []}'))), '2', 'an article with every field and one with none of the optional ones');
SELECT is((SELECT concat_ws(' | ', titles, authors, journal, issn, year, volume, issue, doi, changed_on) FROM hrcak.record WHERE number = 900100),
  '[{"text": "O <b>izmišljenom</b> & čudnom", "language": "hr"}, {"text": "On the invented", "language": "en"}, {"text": "Ohne Sprache"}]'
  ' | {"Primjer, Ana","Izmišljeni zbor"} | Izmišljeni zbornik | 1234-567X | 2024 | 12 | 1-2 | 10.99999/izmisljeno.1 | 2026-03-01',
  'every field as it came, titles and authors in their order, markup as text (5.2)');
SELECT ok((SELECT authors = '{}' AND num_nulls(journal, issn, year, volume, issue, doi) = 6 FROM hrcak.record WHERE number = 900101),
  'what is missing stays empty');

-- 4. The same article again (6.5).
CREATE FUNCTION pg_temp.title(p_number bigint) RETURNS text LANGUAGE sql AS $$
  SELECT (titles -> 0 ->> 'text') || ' ' || coalesce(year::text, '-') || ' ' || changed_on FROM hrcak.record WHERE number = p_number $$;
UPDATE hrcak.record SET received_at = '2026-01-01' WHERE number = 900001;
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900001, '{"titles": [{"text": "Noviji"}], "year": 2025, "changed_on": "2026-04-01"}'))), '1', 'a newer copy');
SELECT is(pg_temp.title(900001), 'Noviji 2025 2026-04-01', 'replaces the row');
UPDATE hrcak.record SET received_at = '2026-01-01' WHERE number = 900001;
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900001))), '1', 'an older copy');
SELECT is(pg_temp.title(900001), 'Noviji 2025 2026-04-01', 'does not');
SELECT ok((SELECT received_at > '2026-01-02' FROM hrcak.record WHERE number = 900001), 'but the article was seen again');
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900001, '{"titles": [{"text": "Isti dan"}], "changed_on": "2026-04-01"}'))), '1', 'a copy of the same day');
SELECT is(pg_temp.title(900001), 'Isti dan - 2026-04-01', 'replaces it, and a field that is gone is emptied');
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900003, '{"titles": [{"text": "Noviji"}], "changed_on": "2026-04-01"}'), pg_temp.article(900003))),
  '1', 'one article twice on a page is one row');
SELECT is(pg_temp.title(900003), 'Noviji - 2026-04-01', 'the newer of the two');

-- 5. Refused pages (5.3, 5.7, 5.8): nothing is stored and the answer repeats nothing of the page.
CREATE TEMP TABLE refused (name text, fields jsonb);
INSERT INTO refused VALUES
  ('an address for a number', '{"number": "https://drugdje.example/1"}'), ('a number in text', '{"number": "900199"}'),
  ('number 0', '{"number": 0}'), ('a negative number', '{"number": -1}'), ('a fraction', '{"number": 1.5}'), ('11 digits', '{"number": 10000000000}'),
  ('an abstract', '{"abstract": "Izmišljeni sažetak"}'), ('keywords', '{"keywords": ["a"]}'), ('a file', '{"file": "x.pdf"}'),
  ('no title', '{"titles": []}'), ('a title in text', '{"titles": "Naslov"}'), ('a title without text', '{"titles": [{"language": "hr"}]}'),
  ('an empty title', '{"titles": [{"text": ""}]}'), ('a title of 1001', jsonb_build_object('titles', jsonb_build_array(jsonb_build_object('text', repeat('č', 1001))))),
  ('two Croatian titles', '{"titles": [{"text": "A", "language": "hr"}, {"text": "B", "language": "hr"}]}'),
  ('two without a language', '{"titles": [{"text": "A"}, {"text": "B"}]}'), ('a language in capitals', '{"titles": [{"text": "A", "language": "HR"}]}'),
  ('an extra key in a title', '{"titles": [{"text": "A", "note": "b"}]}'), ('a title that is a list', '{"titles": [["A"]]}'),
  ('11 titles', (SELECT jsonb_build_object('titles', jsonb_agg(jsonb_build_object('text', 'A', 'language', 'a' || chr(96 + i)))) FROM generate_series(1, 11) i)),
  ('51 authors', (SELECT jsonb_build_object('authors', jsonb_agg('Primjer, Ana'::text)) FROM generate_series(1, 51))),
  ('an author as an object', '{"authors": [{"name": "Primjer, Ana"}]}'), ('authors in text', '{"authors": "Primjer, Ana"}'),
  ('an empty author', '{"authors": [""]}'), ('a list in the authors', '{"authors": [["Primjer, Ana"]]}'),
  ('text turned right to left', jsonb_build_object('journal', 'Zbornik' || chr(8238) || 'fdp')), ('a line break', '{"journal": "Izmišljeni\nzbornik"}'),
  ('an invisible sign', jsonb_build_object('authors', jsonb_build_array('Primjer' || chr(8203)))), ('a space at the end', '{"volume": "12 "}'),
  ('an ISSN without a dash', '{"issn": "12345678"}'), ('a year of three digits', '{"year": 999}'), ('a year in text', '{"year": "2024"}'),
  ('year 10000', '{"year": 10000}'), ('a year with a fraction', '{"year": 2024.5}'), ('a DOI as an address', '{"doi": "https://doi.org/10.99999/a"}'),
  ('a DOI of 513', jsonb_build_object('doi', '10.99999/' || repeat('a', 504))), ('a DOI with a space', '{"doi": "10.99999/a b"}'),
  ('30 February', '{"changed_on": "2026-02-30"}'), ('a day in words', '{"changed_on": "today"}'), ('infinity', '{"changed_on": "infinity"}'),
  ('a time of day', '{"changed_on": "2026-03-01T10:00:00Z"}'), ('no day of change', '{"changed_on": null}'), ('no authors field', '{"authors": null}');
SELECT is(pg_temp.with_field(fields), 'ZD422: invalid input', name || ' is refused') FROM refused;
SELECT is(pg_temp.worker(format('SELECT app.worker_store_hrcak_records(%s)', v)), 'ZD422: invalid input', left(v, 30) || ' is not a page')
  FROM unnest(ARRAY['NULL', '''null''', '''{}''', '''[]''', '''[null]''', '''["a"]''', '''[{}]''']) v;
SELECT is(pg_temp.store((SELECT jsonb_agg(pg_temp.article(900100 + i)) FROM generate_series(1, 101) i)), 'ZD422: invalid input', '101 articles are refused');
SELECT is(pg_temp.store(jsonb_build_array(pg_temp.article(900198), pg_temp.article(900199, '{"year": 1}'))), 'ZD422: invalid input', 'one bad article');
SELECT is((SELECT count(*) FROM hrcak.record WHERE number >= 900102), 0::bigint, 'stores nothing of its page (4.6), nor did any refusal above');
SELECT is(pg_temp.with_field(jsonb_build_object('number', 9999999999, 'doi', '10.99999/' || repeat('a', 503),
    'titles', jsonb_build_array(jsonb_build_object('text', repeat('č', 1000))))), '1', 'the longest values are stored');
SELECT is(pg_temp.store((SELECT jsonb_agg(pg_temp.article(900100 + i)) FROM generate_series(1, 100) i)), '100', 'and a page of 100');

-- 6. The whole list goes (3.6).
SELECT count(*) AS stored FROM hrcak.record \gset
SELECT is(pg_temp.worker('SELECT app.worker_clear_hrcak_records()'), :'stored', 'the worker empties the list and says how much there was');
SELECT is((SELECT count(*) FROM hrcak.record), 0::bigint, 'nothing is left');
SELECT is(pg_temp.worker('SELECT app.worker_clear_hrcak_records()'), '0', 'once more is no error');

SELECT * FROM finish();
ROLLBACK;
