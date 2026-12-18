-- PODRIJETLO-LEKTA-SRV (20261224500000): the Lekta changes standing in a saved
-- revision of a work, each a range of code points of a block and the text Lekta
-- replaced there, recorded with the ranges of origin of the same revision. The
-- access matrix: the student owner records them once with the ranges and reads
-- them; a reader of the work reads the same and writes nothing; the rest
-- (another student, a teacher of another course, another institution, an
-- unknown document, no session) get ZD403 or ZD401. All people and texts are
-- the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Saved revisions 1 to 6 of Ana's work (stand-in hashes).
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h(chr(100 + r)) FROM generate_series(1, 6) r;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

CREATE TEMP TABLE b (a text, c text);
INSERT INTO b VALUES ('1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51', '2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62');
GRANT SELECT ON b TO PUBLIC;

CREATE FUNCTION pg_temp.segs() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object('blockId', (SELECT a FROM b), 'start', 0, 'end', 40, 'kind', 'typed'))
$$;
CREATE FUNCTION pg_temp.ed(p_block text, p_start integer, p_end integer, p_before text, p_extra jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('blockId', p_block, 'start', p_start, 'end', p_end, 'before', p_before) || p_extra
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_revision bigint, p_lekta jsonb, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.work_origin_segments_record_lekta(%L, %s, %L::jsonb, NULL, NULL, %L::jsonb)',
    p_doc, p_revision, pg_temp.segs(), p_lekta))
$$;
CREATE FUNCTION pg_temp.read(p_actor text, p_revision text, p_doc text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(concat_ws(':', block_id, start_at, end_at, before_text), ','), '-')
      FROM app.work_lekta_edits(%L, %s) $q$, p_doc, p_revision))
$$;

-- 1. Catalogue: one table, forced RLS, the owner's only policy, no other privilege.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_evidence'::regrole
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.rolname <> 'ductus_evidence'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'lekta_edit has forced RLS, the evidence owner and no privilege for another role')
FROM pg_class c WHERE c.oid = 'evidence.lekta_edit'::regclass;
SELECT bag_eq(
  $$ SELECT policyname::text FROM pg_policies WHERE schemaname = 'evidence' AND tablename = 'lekta_edit' $$,
  ARRAY['lekta_edit_owner'], 'only the owner''s policy');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_app', 'ductus_identity')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.work_origin_segments_record_lekta(text,bigint,jsonb,integer,integer,jsonb)',
       'app.work_lekta_edits(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'only the web role (and the owner) execute the RPCs');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles
           WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin AND rolname NOT IN ('ductus_identity', 'ductus_evidence')
           UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['app.lekta_edits_add(text,bigint,jsonb)', 'app.lekta_edits_of(text,bigint)']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the workers belong to the evidence and identity roles only');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE') AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'after the migration no role keeps CREATE on the schemas');
SELECT bag_eq(
  $$ SELECT column_name::text FROM information_schema.columns WHERE table_schema = 'evidence' AND table_name = 'lekta_edit' $$,
  ARRAY['document_id', 'institution_id', 'revision', 'ord', 'block_id', 'start_at', 'end_at', 'before_text', 'recorded_at'],
  'a Lekta change has a place, the replaced text and its bookkeeping');

-- 2. Nothing recorded: no changes, for the owner and a reader.
SELECT is(pg_temp.read('ana', '2'), '-', 'Ana reads no Lekta changes while none is recorded');
SELECT is(pg_temp.read('vesna', '2'), '-', 'the teacher reads none either');

-- 3. The owner records the ranges and the Lekta changes of revision 2, once.
-- A replacement, a deletion (empty range) and an insertion (empty replaced
-- text); the range counts code points, so a character outside the BMP is one.
SELECT is(pg_temp.record('ana', 2, jsonb_build_array(
    pg_temp.ed((SELECT a FROM b), 4, 9, 'kuca'),
    pg_temp.ed((SELECT a FROM b), 12, 12, 'je je'),
    pg_temp.ed((SELECT a FROM b), 20, 21, ''),
    pg_temp.ed((SELECT c FROM b), 0, 2, U&'\+01F600x'))),
  '1', 'Ana records the ranges (one) and four Lekta changes of revision 2');
SELECT is((SELECT count(*) FROM evidence.lekta_edit WHERE revision = 2), 4::bigint, 'four changes are stored');
SELECT is((SELECT char_length(before_text) FROM evidence.lekta_edit WHERE revision = 2 AND ord = 4), 2,
  'a character outside the BMP counts as one code point');
SELECT is(pg_temp.record('ana', 2, '[]'), 'ZD409: already recorded', 'a revision is recorded once');
SELECT is(pg_temp.record('ana', 1, '[]'), '1', 'revision 1 records ranges and no Lekta change');

-- 4. Reading: exactly the revision asked; the same for the owner and the reader.
SELECT is(pg_temp.read('ana', '2'),
  format('%1$s:4:9:kuca,%1$s:12:12:je je,%1$s:20:21:,%2$s:0:2:%3$s', (SELECT a FROM b), (SELECT c FROM b),
         U&'\+01F600x'),
  'Ana reads the changes of revision 2 in the order recorded, the replaced text verbatim');
SELECT is(pg_temp.read('vesna', '2'), pg_temp.read('ana', '2'), 'the teacher reads the same answer');
SELECT is(pg_temp.read('ana', '1'), '-', 'revision 1 has none');
SELECT is(pg_temp.read('ana', '3'), '-', 'a revision without a record has none');
SELECT matches(pg_temp.read('ana', '-1'), '^ZD422', 'a negative revision is refused');
SELECT matches(pg_temp.read('ana', 'NULL'), '^ZD422', 'no revision is refused');

-- 5. Who else: nothing but ZD403 (ZD401 without a session).
SELECT matches(pg_temp.read(a.name, '2'), '^ZD403', a.name || ' does not read the Lekta changes of Ana''s work')
FROM (VALUES ('dora'), ('boris'), ('lea'), ('petra'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read('vesna', '2', 'doc-nema'), '^ZD403', 'an unknown document: ZD403');
SELECT matches(pg_temp.read('vesna', '2', 'doc-b'), '^ZD403', 'another institution''s document: ZD403');
SELECT matches(pg_temp.record(a.name, 3, jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, 'a'))), '^ZD403',
  a.name || ' records nothing in Ana''s work')
FROM (VALUES ('vesna'), ('dora'), ('tomo')) AS a (name);
SELECT matches(pg_temp.read(t.name, '2'), '^ZD401', 'session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- 6. Invalid input: ZD422, and neither the ranges nor the changes are recorded.
SELECT matches(pg_temp.record('ana', 3, v.lekta), '^ZD422', v.what)
FROM (VALUES
  ('not an array', '{}'::jsonb),
  ('nothing replaced by nothing', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 5, 5, ''))),
  ('an end before the start', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 5, 4, 'a'))),
  ('a negative start', jsonb_build_array(pg_temp.ed((SELECT a FROM b), -1, 4, 'a'))),
  ('a fractional end', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 4, 'a') || '{"end": 4.5}')),
  ('an end past the bound', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 10000001, 'a'))),
  ('a replaced text over 2000 code points', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, repeat('a', 2001)))),
  ('a control character in the replaced text', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, E'a\x07b'))),
  ('a block that is not a node id', jsonb_build_array(pg_temp.ed('odlomak-1', 0, 1, 'a'))),
  ('a block id in capitals', jsonb_build_array(pg_temp.ed(upper((SELECT a FROM b)), 0, 1, 'a'))),
  ('a missing replaced text', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, 'a') - 'before')),
  ('a replaced text that is not a string', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, 'a') || '{"before": 1}')),
  ('a key outside the closed set', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 1, 'a', '{"after": "b"}'))),
  ('two changes that overlap in a block', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 10, 'a'),
     pg_temp.ed((SELECT a FROM b), 9, 20, 'b'))),
  ('two changes at one point', jsonb_build_array(pg_temp.ed((SELECT a FROM b), 5, 5, 'a'),
     pg_temp.ed((SELECT a FROM b), 5, 8, 'b')))
) AS v (what, lekta);
SELECT is((SELECT count(*) FROM evidence.origin_segment WHERE revision = 3)
        + (SELECT count(*) FROM evidence.lekta_edit WHERE revision = 3), 0::bigint,
  'nothing of revision 3 was recorded');
SELECT matches(pg_temp.record('ana', 9, '[]'), '^ZD422', 'a revision that is not saved');
SELECT is(pg_temp.record('ana', 3, jsonb_build_array(pg_temp.ed((SELECT a FROM b), 0, 10, 'a'),
    pg_temp.ed((SELECT a FROM b), 10, 20, E'b\n\tb'), pg_temp.ed((SELECT a FROM b), 20, 20, 'c'),
    pg_temp.ed((SELECT c FROM b), 0, 10, 'd'))),
  '1', 'changes that touch, a deletion at the end of another, another block at the same place and a line break or tab of a code block are fine');
SELECT is((SELECT count(*) FROM evidence.lekta_edit WHERE revision = 3), 4::bigint, 'and all four are stored');

-- 7. The table refuses a row the RPC would never write, also from its owner.
SELECT matches(pg_temp.ask_as('ductus_evidence', 'anon', v.statement), '^23514', v.what)
FROM (VALUES
  ('nothing replaced by nothing', $$ INSERT INTO evidence.lekta_edit (document_id, institution_id, revision, ord, block_id,
      start_at, end_at, before_text) SELECT 'doc-a', institution_id, 4, 1, block_id, 3, 3, '' FROM evidence.lekta_edit LIMIT 1 $$),
  ('an end before the start', $$ INSERT INTO evidence.lekta_edit (document_id, institution_id, revision, ord, block_id,
      start_at, end_at, before_text) SELECT 'doc-a', institution_id, 4, 1, block_id, 3, 2, 'a' FROM evidence.lekta_edit LIMIT 1 $$)
) AS v (what, statement);

-- 8. A Lekta change is never rewritten or removed, not even by the owner of the table.
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', v.statement), 'ZD403: lekta edit is append-only', v.what)
FROM (VALUES
  ('no change is deleted', $$ DELETE FROM evidence.lekta_edit $$),
  ('no replaced text is rewritten', $$ UPDATE evidence.lekta_edit SET before_text = 'x' $$),
  ('the table is not truncated', $$ TRUNCATE evidence.lekta_edit $$)
) AS v (what, statement);

SELECT * FROM finish();
ROLLBACK;
