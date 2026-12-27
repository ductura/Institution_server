-- ED-POB-37 (20261229140000): a range of origin may belong to a note of a block, the text of the notes
-- then counts in the shares, and the shares say how their revision was counted. Rows from before are
-- read as they were. All people and texts are the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Saved revisions 1 to 12 of Ana's work.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h(chr(100 + r)) FROM generate_series(1, 12) r;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
UPDATE evidence.document SET current_revision = 12, current_content_hash = pg_temp.h(chr(112)) WHERE id = 'doc-a';

CREATE FUNCTION pg_temp.seg(p_block text, p_start integer, p_end integer, p_kind text, p_extra jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('blockId', p_block, 'start', p_start, 'end', p_end, 'kind', p_kind) || p_extra
$$;
CREATE FUNCTION pg_temp.note(p_note jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT jsonb_build_object('note', p_note) $$;
CREATE FUNCTION pg_temp.record(p_actor text, p_revision bigint, p_segments jsonb, p_blocks jsonb, p_notes jsonb,
                               p_doc text DEFAULT 'doc-a', p_bound text DEFAULT 'NULL')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.work_origin_segments_record_notes(%L, %s, %L::jsonb, %s, %s, %L::jsonb, %L::jsonb, %L::jsonb)',
                                     p_doc, p_revision, p_segments, p_bound, p_bound, '[]', p_blocks, p_notes))
$$;
CREATE FUNCTION pg_temp.record_before(p_revision bigint, p_segments jsonb, p_blocks jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT app.work_origin_segments_record_text(%L, %s, %L::jsonb, NULL, NULL, %L::jsonb, %L::jsonb)',
                                   'doc-a', p_revision, p_segments, '[]', p_blocks))
$$;
-- state shown/revision basis/text vN: the kinds that have characters.
CREATE FUNCTION pg_temp.read(p_actor text, p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT concat(min(state), ' ', min(shown_revision), '/', coalesce(min(revision)::text, '-'),
      ' ', min(basis_characters), '/', coalesce(min(text_characters)::text, '-'), ' v', coalesce(min(count_version)::text, '-'), ': ',
      string_agg(kind || '=' || characters || '/' || percent, ',') FILTER (WHERE characters > 0 OR percent > 0))
    FROM app.work_origin_shares_counted('doc-a', %s) $q$, p_revision))
$$;
CREATE FUNCTION pg_temp.ranges(p_actor text, p_revision bigint) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT string_agg(concat(coalesce(note::text, '-'), ':', start_at, '-', end_at, ':', kind), ',')
    FROM app.work_origin_segments_notes('doc-a', %s) $q$, p_revision))
$$;
CREATE TEMP TABLE b (a text, c text);
INSERT INTO b VALUES ('1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51', '2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62');
GRANT SELECT ON b TO PUBLIC;

-- 1. Catalogue: definers with an empty search_path, only the web role calls the RPCs, no CREATE is left.
CREATE TEMP TABLE f (name text, owner text, may text[]);
INSERT INTO f VALUES
  ('app.work_origin_segments_record_notes(text,bigint,jsonb,integer,integer,jsonb,jsonb,jsonb)', 'ductus_identity', '{ductus_app,ductus_identity}'),
  ('app.work_origin_segments_notes(text,bigint)', 'ductus_identity', '{ductus_app,ductus_identity}'),
  ('app.work_origin_shares_counted(text,bigint)', 'ductus_identity', '{ductus_app,ductus_identity}'),
  ('app.origin_segments_add(text,bigint,uuid,uuid,jsonb,integer,integer,jsonb,jsonb,integer)', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.origin_segments_add(text,bigint,uuid,uuid,jsonb,integer,integer,jsonb)', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.origin_segments_of(text,bigint,uuid,uuid)', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.origin_segments_notes_of(text,bigint,uuid,uuid)', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.origin_shares_of(text,bigint,uuid,uuid)', 'ductus_evidence', '{ductus_evidence,ductus_identity}'),
  ('app.origin_shares_counted_of(text,bigint,uuid,uuid)', 'ductus_evidence', '{ductus_evidence,ductus_identity}');
SELECT ok(p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proowner = f.owner::regrole,
  p.oid::regprocedure::text || ' is SECURITY DEFINER with an empty search_path, owned by ' || f.owner)
  FROM f JOIN pg_proc p ON p.oid = f.name::regprocedure;
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f.name
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') AS r CROSS JOIN f
     WHERE r.rolname <> ALL (f.may) AND has_function_privilege(r.rolname, f.name, 'EXECUTE') $$,
  'only the web role executes the RPCs, only the identity their workers');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
    AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'after the migration no role keeps CREATE on app');

-- 2. Accepted: a block of 50 with notes of 30 and 20, and the characters of the notes count.
SELECT is(pg_temp.record('ana', 1, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed'), pg_temp.seg(a, 0, 30, 'imported_file', pg_temp.note('0')),
    pg_temp.seg(a, 0, 20, 'unknown_input', pg_temp.note('1'))) FROM b), (SELECT jsonb_build_object(a, 50) FROM b),
    (SELECT jsonb_build_object(a, '[30, 20]'::jsonb) FROM b)), '3', 'Ana records a block and its two notes');
SELECT is(pg_temp.ranges('ana', 1), '-:0-50:typed,0:0-30:imported_file,1:0-20:unknown_input', 'the ranges come back with their note, in the order sent');
SELECT is(pg_temp.read('ana', 1), 'complete 1/1 100/100 v2: typed=50/50.0,imported_file=30/30.0,unknown_input=20/20.0',
  'the text of the notes is in the characters and in the basis');
SELECT is(pg_temp.record('ana', 2, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50) FROM b), (SELECT jsonb_build_object(a, '[30, 20]'::jsonb) FROM b)), '1', 'Ana records the block alone');
SELECT is(pg_temp.read('ana', 2), 'partial 2/2 100/100 v2: typed=50/50.0', 'a note without a range stays visible as text without one');
SELECT is(pg_temp.record('ana', 3, (SELECT jsonb_build_array(pg_temp.seg(upper(a), 0, 20, 'typed', pg_temp.note('1'))) FROM b), NULL, NULL),
  '1', 'recorded without the text of the revision');
SELECT is(pg_temp.read('ana', 3), 'unknown_length 3/3 20/- v2: typed=20/100.0', 'the length stays unknown, as for a block');

-- 3. Overlap: a range overlaps only one of the same text, the block or one note.
SELECT is(pg_temp.record('ana', 4, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 10, 'typed'), pg_temp.seg(a, 5, 9, 'typed', pg_temp.note('0')),
    pg_temp.seg(a, 5, 9, 'typed', pg_temp.note('1')), pg_temp.seg(c, 5, 9, 'typed', pg_temp.note('0'))) FROM b), NULL, NULL),
  '4', 'the same places in the block, in two notes and in another block do not overlap');
SELECT matches(pg_temp.record('ana', 5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 10, 'typed', pg_temp.note('0')),
    pg_temp.seg(a, 9, 12, 'typed', pg_temp.note('0'))) FROM b), NULL, NULL), '^ZD422', 'two ranges of one note overlap: refused');
SELECT matches(pg_temp.record('ana', 5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 10, 'typed'), pg_temp.seg(a, 0, 5, 'typed', pg_temp.note('0')),
    pg_temp.seg(a, 9, 12, 'typed')) FROM b), NULL, NULL), '^ZD422', 'two ranges of the block still overlap with a note between them');

-- 4. Refused: a note that is not a whole number from 0, with and without the text; nothing is stored.
SELECT matches(pg_temp.record('ana', 5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed', pg_temp.note(n))) FROM b),
    CASE WHEN t THEN (SELECT jsonb_build_object(a, 50) FROM b) END, CASE WHEN t THEN (SELECT jsonb_build_object(a, '[30]'::jsonb) FROM b) END),
  '^ZD422', 'the note ' || n::text || CASE WHEN t THEN ' with' ELSE ' without' END || ' the text is refused')
  FROM unnest(ARRAY['-1', '1.5', '"0"', 'null', 'true', '1000000', '[0]']::jsonb[]) n CROSS JOIN unnest(ARRAY[true, false]) t;
SELECT matches(pg_temp.record_before(5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed', pg_temp.note('0'))) FROM b), NULL),
  '^ZD422', 'the RPC of before knows no note');
SELECT matches(pg_temp.record('ana', 5, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed')) FROM b),
    (SELECT jsonb_build_object(a, 50) FROM b), NULL), '^ZD422', 'the blocks are not counted without the notes');
SELECT is((SELECT count(*) FROM evidence.origin_segment WHERE document_id = 'doc-a' AND revision = 5), 0::bigint, 'a refused recording stores nothing');
SELECT matches(pg_temp.record('ana', 1, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed')) FROM b), NULL, NULL), '^ZD409', 'a revision is recorded once');

-- 5. A note the revision does not have, or an end past its text: recorded, and no share is given, as for a block.
SELECT is(pg_temp.record('ana', x.r, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed'), pg_temp.seg(CASE WHEN x.other THEN c ELSE a END, 0, x.e, 'typed', pg_temp.note(x.n))) FROM b),
    (SELECT jsonb_build_object(a, 50, c, 40) FROM b), (SELECT jsonb_build_object(a, '[30, 20]'::jsonb) FROM b)) || ' ' || pg_temp.read('ana', x.r),
  '2 mismatch ' || x.r || '/' || x.r || ' 0/140 v2: ', x.what)
  FROM (VALUES (5, 10, '2'::jsonb, false, 'a note the block does not have'), (6, 21, '1', false, 'an end past the note, though the block is longer'),
               (7, 10, '0', true, 'a note of a block that has none')) AS x (r, e, n, other, what);

-- 6. Rows from before keep their answer and say they were counted the first way.
SELECT is(pg_temp.record_before(8, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 50, 'typed')) FROM b), (SELECT jsonb_build_object(a, 50) FROM b)), '1', 'a recording as before');
SELECT is(pg_temp.read('ana', 8), 'complete 8/8 50/50 v1: typed=50/100.0', 'is counted without the notes, and says so');
SELECT is(pg_temp.ranges('ana', 8), '-:0-50:typed', 'its range has no note');
SELECT is((SELECT count(*) FROM evidence.origin_segment WHERE revision = 8 AND note IS NULL AND count_version IS NULL), 1::bigint, 'stored like the rows from before');
SELECT is(pg_temp.ask('ana', $$ SELECT concat(min(state), ' ', min(basis_characters)) FROM app.work_origin_shares('doc-a', 8) $$), 'complete 50', 'the shares of before are the same');
SELECT is(pg_temp.ask('ana', $$ SELECT concat(min(state), ' ', min(basis_characters), ' ', string_agg(kind, ',')) FROM app.work_origin_shares('doc-a', 1) $$),
  'complete 100 typed,assistant_inserted,assistant_match,imported_file,pasted_known,pasted_unknown,unknown_input', 'the RPC of before keeps the order of the kinds');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(start_at || '-' || end_at || ':' || kind, ',') FROM app.work_origin_segments('doc-a', 1) $$),
  '0-50:typed', 'the RPC of before leaves the ranges of notes out: it cannot say where they stand');
SELECT is(pg_temp.read('ana', 0), 'none 0/- 0/- v-: ', 'without a recorded revision there is no way of counting');
SELECT is(pg_temp.read('ana', 9), 'older_revision 9/8 50/- v1: typed=50/100.0', 'a newer revision says how the recorded one was counted');
SELECT throws_ok(format($$ INSERT INTO evidence.origin_segment (document_id, institution_id, revision, ord, block_id, start_at, end_at, kind, note, count_version)
    VALUES ('doc-a', %L, 9, 1, (SELECT a FROM b), 0, 5, 'typed', %s, %s) $$, pg_temp.id('fak_a'), x.n, x.v), '23514', NULL, x.what)
  FROM (VALUES ('0', 'NULL', 'a note counted the first way is not stored'), ('-1', '2', 'nor a negative note'), ('NULL', '3', 'nor an unknown way of counting'),
               ('NULL', '1', 'nor the first way as a number')) AS x (n, v, what);

-- 7. The bound of typed text counts the text of notes too: 1 a second and a reserve of 1.
SELECT is(pg_temp.record('ana', 10, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 1, 'typed'), pg_temp.seg(a, 0, 900000, 'typed', pg_temp.note('0'))) FROM b), NULL, NULL, 'doc-a', '1'),
  '2', 'recorded with the bound');
SELECT is(pg_temp.ranges('ana', 10), '-:0-1:unknown_input,0:0-900000:unknown_input', 'typed text the time cannot explain is unknown input, in a note as in a block');

-- 8. Access is that of the ranges: the owner writes, she and the readers of the work read.
SELECT is(pg_temp.ranges('vesna', 1), pg_temp.ranges('ana', 1), 'the teacher reads the ranges the student does');
SELECT is(pg_temp.read('vesna', 1), pg_temp.read('ana', 1), 'and the shares');
SELECT matches(pg_temp.record('vesna', 11, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed')) FROM b), NULL, NULL), '^ZD403', 'the teacher does not record');
SELECT matches(pg_temp.record('dora', 11, (SELECT jsonb_build_array(pg_temp.seg(a, 0, 5, 'typed')) FROM b), NULL, NULL), '^ZD403', 'nor another student');
SELECT matches(pg_temp.ranges('dora', 1), '^ZD403', 'another student does not read the ranges');
SELECT matches(pg_temp.read('dora', 1), '^ZD403', 'nor the shares');
SELECT matches(pg_temp.ranges('ana', -1), '^ZD422', 'a revision below 0 is refused for the ranges');
SELECT matches(pg_temp.read('ana', -1), '^ZD422', 'and for the shares');

-- 9. A range of a note is not excluded from the report: a clear refusal, never the range of the block.
CREATE FUNCTION pg_temp.exclude(p_start integer, p_end integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', format($q$ SELECT app.exclude_from_report('doc-a', 'origin_segment', 1, %L, %s, %s, NULL, NULL, 'other', 'Tekst.') IS NOT NULL $q$,
                                     (SELECT a FROM b), p_start, p_end))
$$;
SELECT matches(pg_temp.exclude(0, 30), '^ZD422', 'a range of a note is refused as an input');
SELECT matches(pg_temp.exclude(0, 31), '^ZD403', 'a range that is not there stays not found');
SELECT is((SELECT count(*) FROM evidence.report_exclusion WHERE document_id = 'doc-a'), 0::bigint, 'nothing is excluded by either');
SELECT is(pg_temp.exclude(0, 50), 'true', 'a range of the block is excluded as before');

SELECT * FROM finish();
ROLLBACK;
