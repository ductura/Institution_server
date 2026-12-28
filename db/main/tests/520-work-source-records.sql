-- ED-POB-26-SRV (docs/contracts/document-schema-v5.md 2.12): the source list of a work with
-- records only document v5 can hold. Such a source is kept and read through the two new RPCs;
-- the v2 list and a teacher's guidance leave it out, and the v2 save does not write over it.
-- One cell per actor is in 030. Every person and text below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';

SELECT plan(33);

CREATE FUNCTION pg_temp.rec(p_extra jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'type', 'book', 'title', 'Kućno kompostiranje') || p_extra
$$;
CREATE FUNCTION pg_temp.whole(p_extra jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT pg_temp.rec('{"year": 2024, "authors": [{"kind": "person", "family": "Izmišljenić", "given": "Mara"}],
                       "place": "Zagreb", "publisher": "Izmišljena naklada"}') || p_extra
$$;
-- 'ok' for a saved source, else the SQLSTATE of the refusal.
CREATE FUNCTION pg_temp.save5(p_actor text, p_record jsonb, p_extended boolean DEFAULT true, p_doi text DEFAULT NULL,
                              p_isbn text DEFAULT NULL, p_undated boolean DEFAULT true) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask(p_actor, format(
    'SELECT ''ok'' FROM institution.save_work_source_record({z1}, %L::jsonb, %L, %L, %L::boolean, %L::boolean)',
    p_record, p_doi, p_isbn, p_undated, p_extended)), 1, 5)
$$;
CREATE FUNCTION pg_temp.save2(p_record jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT substr(pg_temp.ask('ana', format('SELECT ''ok'' FROM institution.save_work_source({z1}, %L::jsonb)', p_record)), 1, 5)
$$;
CREATE FUNCTION pg_temp.titles(p_call text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT coalesce(string_agg(record->>''title'', ''|'' ORDER BY created_at, id), ''-'') FROM institution.%s', p_call))
$$;
INSERT INTO ref VALUES ('s1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

-- 1. The shape of an extended record.
SELECT is(pg_temp.save5('ana', t.r), 'ZD422', t.label)
FROM (VALUES
  (pg_temp.rec() - 'title', 'a source without a title is refused'),
  (pg_temp.rec() - 'id', 'a source without an id is refused'),
  (pg_temp.rec() - 'type', 'a source without a type is refused'),
  (pg_temp.rec('{"type": "thesis"}'), 'an unknown type is refused'),
  (pg_temp.rec('{"title": ""}'), 'an empty title is refused'),
  (pg_temp.rec('{"title": null}'), 'a null title is refused'),
  (pg_temp.rec('{"year": "2024"}'), 'a year as text is refused'),
  (pg_temp.rec('{"year": null}'), 'a null year is refused'),
  (pg_temp.rec('{"year": 999}'), 'a year before 1000 is refused'),
  (pg_temp.rec('{"authors": []}'), 'an empty author list is refused'),
  (pg_temp.rec('{"authors": {}}'), 'authors that are no list are refused'),
  (pg_temp.rec('{"doi": "10.1000/x"}'), 'a DOI in the record is refused: it has its column'),
  (pg_temp.rec('{"isbn": "9789530000000"}'), 'an ISBN in the record is refused: it has its column'),
  ('[]'::jsonb, 'a record that is no object is refused')
) AS t (r, label);
SELECT is(pg_temp.save5('ana', pg_temp.rec(), false), 'ZD422', 'an incomplete record not marked extended is refused');
SELECT is(pg_temp.save5('ana', pg_temp.rec(), NULL), 'ZD422', 'no answer to "extended" is refused');
SELECT is(pg_temp.save5('ana', pg_temp.rec(), true, '10.1000/Veliko'), 'ZD422', 'a DOI with capitals is refused');
SELECT is(pg_temp.save5('ana', pg_temp.rec(), true, NULL, '123'), 'ZD422', 'an ISBN of three digits is refused');
SELECT is(pg_temp.save5('vesna', '{}'::jsonb), 'ZD422', 'the record is checked before the relation');

-- 2. An incomplete source is kept; callers that know v2 alone neither meet it nor write over it.
SELECT is(pg_temp.save5('ana', pg_temp.rec('{"series": "Vrt"}'), true, '10.1000/x'), 'ok', 'Ana keeps a source without author, year and publisher');
SELECT results_eq(
  $$ SELECT record, doi, undated, extended, requirement FROM institution.work_source $$,
  $$ VALUES (pg_temp.rec('{"series": "Vrt"}'), '10.1000/x', true, true, NULL::text) $$,
  'as it was sent, marked extended');
SELECT is(pg_temp.titles('work_source_records({z1})'), 'Kućno kompostiranje', 'she reads it back');
SELECT is(pg_temp.titles('work_sources({z1}, NULL)'), '-', 'the v2 list leaves it out');
SELECT is(pg_temp.save2(pg_temp.whole()), 'ZD403', 'the v2 save does not write over it');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM institution.work_sources({z1}, {ana}) $$), '0',
  'nor does the teacher''s v2 list show it');

-- 3. The same source filled in, then changed by either save.
SELECT is(pg_temp.save5('ana', pg_temp.whole(), false, NULL, NULL, false), 'ok', 'Ana fills it in');
SELECT is(pg_temp.titles('work_sources({z1}, NULL)'), 'Kućno kompostiranje', 'now the v2 list has it');
SELECT is(pg_temp.save2(pg_temp.whole('{"title": "Kompost"}')), 'ok', 'and the v2 save changes it');
SELECT is(pg_temp.titles('work_source_records({z1})'), 'Kompost', 'and the v5 list reads the change');

-- 4. A teacher's source, the bound and the table itself.
UPDATE institution.work_source SET requirement = 'required', added_by = pg_temp.id('vesna');
SELECT is(pg_temp.save5('ana', pg_temp.whole(), false), 'ZD403', 'a source with a requirement is not the student''s to change');
INSERT INTO institution.work_source (institution_id, assignment_id, student_id, id, record, extended, undated, added_by)
SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), x.id, pg_temp.rec(jsonb_build_object('id', x.id)), true, true, pg_temp.id('ana')
  FROM (SELECT ('bbbbbbbb-bbbb-4bbb-8bbb-' || lpad(n::text, 12, '0'))::uuid AS id FROM generate_series(1, 499) n) x;
SELECT is(pg_temp.save5('ana', pg_temp.rec('{"id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"}')), 'ZD422',
  'extended sources count in the bound of 500');
SELECT is(substr(pg_temp.ask('ana', $$ SELECT institution.delete_work_source({z1}, 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001')::text $$), 1, 5),
  'true', 'an extended source is removed as any other');
SELECT throws_ok(
  $$ UPDATE institution.work_source SET extended = false WHERE id = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002' $$,
  '23514', NULL, 'the table refuses an incomplete record that is not marked');

SELECT * FROM finish();
ROLLBACK;
