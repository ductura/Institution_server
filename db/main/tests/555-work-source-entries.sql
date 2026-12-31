-- ED-FAK-04-SRV, ED-FAK-05-SRV (docs/contracts/document-schema-v5.md 2.12): the source list of a
-- work with the eleven types added beside book, article, chapter and web. They are read and saved
-- through the three new RPCs alone; the functions from before leave such a source out and do not
-- write over it. One cell per actor is in 030, the guidance of a teacher in 205. Every person and text below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT plan(42);

CREATE FUNCTION pg_temp.rec(p_type text, p_extra jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'type', p_type, 'title', 'Kućno kompostiranje') || p_extra
$$;
CREATE FUNCTION pg_temp.whole() RETURNS jsonb
LANGUAGE sql AS $$
  SELECT pg_temp.rec('book', '{"year": 2024, "authors": [{"kind": "person", "family": "Izmišljenić", "given": "Mara"}],
                               "place": "Zagreb", "publisher": "Izmišljena naklada"}')
$$;
-- 'ok' for a source saved through the named RPC, else the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.save(p_rpc text, p_record jsonb, p_extended boolean DEFAULT true, p_actor text DEFAULT 'ana') RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.%I({z1}, %L::jsonb, NULL, NULL, %L::boolean, %L::boolean)',
    p_rpc, p_record, p_extended, p_extended)), 1, 5)
$$;
CREATE FUNCTION pg_temp.types(p_call text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT coalesce(string_agg(record->>''type'', ''|'' ORDER BY created_at, id), ''-'') FROM institution.%s', p_call))
$$;

-- 1. Every new type is saved through the new RPC, and through it alone.
SELECT is(pg_temp.save('save_work_source_record', pg_temp.rec(t.type)), 'ZD422', t.type || ' is refused by the RPC from before')
FROM unnest(ARRAY['thesis', 'legislation', 'caseLaw', 'archival', 'standard', 'patent', 'dataset', 'software',
                  'interview', 'artwork', 'audiovisual']) AS t (type);
SELECT is(pg_temp.save('save_work_source_entry', pg_temp.rec(t.type)), 'ok', t.type || ' is saved by the new one')
FROM unnest(ARRAY['book', 'article', 'chapter', 'web', 'thesis', 'legislation', 'caseLaw', 'archival', 'standard',
                  'patent', 'dataset', 'software', 'interview', 'artwork', 'audiovisual']) AS t (type);

-- 2. The checks of the record are the same.
SELECT is(pg_temp.save('save_work_source_entry', t.r, t.extended), 'ZD422', t.label)
FROM (VALUES
  (pg_temp.rec('thesis') - 'title', true, 'a thesis without a title is refused'),
  (pg_temp.rec('podcast'), true, 'an unknown type is refused'),
  (pg_temp.rec('caselaw'), true, 'the type is spelled in one way'),
  (pg_temp.rec('book') - 'type', true, 'a source without a type is refused'),
  (pg_temp.rec('thesis'), false, 'a thesis not marked extended is refused')
) AS t (r, extended, label);

-- 3. The callers from before neither meet the source nor write over it.
DELETE FROM institution.work_source;
SELECT is(pg_temp.save('save_work_source_entry', pg_temp.rec('thesis', '{"institution": "Izmišljeno učilište"}')), 'ok',
  'Ana keeps a thesis');
SELECT is(pg_temp.types('work_source_entries({z1})'), 'thesis', 'she reads it back');
SELECT is(pg_temp.types('work_source_records({z1})'), '-', 'the list from before leaves it out');
SELECT is(pg_temp.types('work_sources({z1}, NULL)'), '-', 'so does the v2 list');
SELECT is(pg_temp.save('save_work_source_record', pg_temp.rec('book')), 'ZD403', 'the save from before does not write over it');
SELECT is(pg_temp.save('save_work_source_record', pg_temp.whole(), false), 'ZD403', 'not with a complete book either');
SELECT is(substr(pg_temp.ask('ana', format('SELECT ''ok'' FROM institution.save_work_source({z1}, %L::jsonb)', pg_temp.whole())), 1, 5),
  'ZD403', 'nor does the v2 save');
SELECT results_eq(
  $$ SELECT record, extended, undated FROM institution.work_source $$,
  $$ VALUES (pg_temp.rec('thesis', '{"institution": "Izmišljeno učilište"}'), true, true) $$,
  'and it is as it was sent');

-- 4. A source changed to one of the first four types is again everybody's.
SELECT is(pg_temp.save('save_work_source_entry', pg_temp.whole(), false), 'ok', 'Ana makes a book of it');
SELECT is(pg_temp.types('work_source_records({z1})') || pg_temp.types('work_sources({z1}, NULL)'), 'bookbook',
  'both lists from before have it');
SELECT is(pg_temp.save('save_work_source_record', pg_temp.whole(), false), 'ok', 'and the save from before changes it');

SELECT * FROM finish();
ROLLBACK;
