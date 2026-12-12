-- ED-NEMOGUC-UNOS-SRV (20261223020000): the coarse bound on the ranges a client
-- declares as typed. The bound (10 code points a second) and the reserve (50)
-- are invented for the test; real values are set by the operator and never
-- stored. One work of Ana's, its saved revisions at chosen times of the server
-- clock, so each step reads in the order it happened. All people and texts are
-- the invented ones of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Saved revisions 1 to 22 of Ana's work, at T0 plus the given seconds.
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash,
                                        created_at)
SELECT 'doc-a', pg_temp.id('fak_a'), r, r - 1, pg_temp.id('ana'), pg_temp.h('t' || r),
       timestamptz '2026-12-01 10:00:00+00' + make_interval(secs => s)
  FROM (VALUES (1, 0), (2, 10), (3, 12), (4, 13), (5, 1000), (6, 5000), (7, 5001), (8, 5002), (9, 5100), (10, 5110),
               (11, 5111), (12, 5112), (13, 5113), (14, 5114), (15, 20000), (16, 20010), (17, 20011), (18, 20100),
               (19, 20200), (20, 20201), (21, 20202), (22, 20300)) AS t (r, s);
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;

CREATE TEMP TABLE b (a text, c text);
INSERT INTO b VALUES ('1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51', '2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62');
GRANT SELECT ON b TO PUBLIC;

-- One typed range of the given length in block a, or the given ranges.
CREATE FUNCTION pg_temp.typed(p_length integer, p_block text DEFAULT NULL, p_start integer DEFAULT 0)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('blockId', coalesce(p_block, (SELECT a FROM b)), 'start', p_start,
                            'end', p_start + p_length, 'kind', 'typed')
$$;
CREATE FUNCTION pg_temp.record(p_revision bigint, p_segments jsonb, p_bound text DEFAULT '10',
                               p_reserve text DEFAULT '50')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format('SELECT app.work_origin_segments_record(%L, %s, %L::jsonb, %s, %s)',
                                   'doc-a', p_revision, p_segments, p_bound, p_reserve))
$$;
-- The stored kinds of a revision, as the evidence owner keeps them.
CREATE FUNCTION pg_temp.mark(p_revision bigint)
RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(DISTINCT s.kind, ',' ORDER BY s.kind), '-')
    FROM evidence.origin_segment s WHERE s.document_id = 'doc-a' AND s.revision = p_revision
$$;

-- 0. The check stores no result of its own: the table has no column for it.
SELECT hasnt_column('evidence', 'origin_segment', 'typed_check', 'no column keeps a result of the check');

-- 1. The settings travel together and within their range.
SELECT matches(pg_temp.record(1, jsonb_build_array(pg_temp.typed(100)), '10', 'NULL'), '^ZD422',
  'a bound without a reserve is refused');
SELECT matches(pg_temp.record(1, jsonb_build_array(pg_temp.typed(100)), 'NULL', '50'), '^ZD422',
  'a reserve without a bound is refused');
SELECT matches(pg_temp.record(1, jsonb_build_array(pg_temp.typed(100)), '0', '50'), '^ZD422', 'a bound of 0 is refused');
SELECT matches(pg_temp.record(1, jsonb_build_array(pg_temp.typed(100)), '10', '0'), '^ZD422', 'a reserve of 0 is refused');
SELECT matches(pg_temp.record(1, jsonb_build_array(pg_temp.typed(100)), '100001', '50'), '^ZD422',
  'a bound above its range is refused');
SELECT is(pg_temp.mark(1), '-', 'a refused call records nothing');

-- 2. Without a recorded revision before it, the baseline is the earliest saved
-- revision of the work with nothing typed: a changed client that records only a
-- later revision is still checked.
SAVEPOINT first_late;
SELECT is(pg_temp.record(3, jsonb_build_array(pg_temp.typed(1000))), '1', 'revision 3 recorded first gets the same answer');
SELECT is(pg_temp.mark(3), 'unknown_input',
  '1000 in 12 seconds since the first saved revision, nothing recorded before, is unknown input');
ROLLBACK TO SAVEPOINT first_late;
SELECT is(pg_temp.mark(3), '-', 'the try is undone');
SELECT is(pg_temp.record(1, jsonb_build_array(pg_temp.typed(40))), '1', 'revision 1 is recorded');
SELECT is(pg_temp.mark(1), 'typed', 'the first recorded revision within the reserve stays typed');

-- 3. Typing within the bound.
SELECT is(pg_temp.record(2, jsonb_build_array(pg_temp.typed(180))), '1', 'revision 2 is recorded');
SELECT is(pg_temp.mark(2), 'typed', '140 more in 10 seconds is consistent');

-- 4. A changed client: 1000 more in 2 seconds. Same answer, the ranges are unknown input.
SELECT is(pg_temp.record(3, jsonb_build_array(pg_temp.typed(1180))), '1', 'revision 3 gets the same answer');
SELECT is(pg_temp.mark(3), 'unknown_input', 'a burst beyond the bound is stored as unknown input');
SELECT is(pg_temp.mark(2), 'typed', 'the earlier revision does not change');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind, ',') FROM app.work_origin_segments('doc-a', 3) $$),
  'unknown_input', 'the reader returns the stored kind');
-- A range linked to a typed change of the work: the link does not make it typed again.
SAVEPOINT linked;
CREATE TEMP TABLE ch AS SELECT pg_temp.ask('ana', $$ SELECT app.work_origin_record('doc-a', 'typed', 600) $$) AS id;
SELECT matches((SELECT id FROM ch), '^[0-9a-f-]{36}$', 'Ana records a typed change');
SELECT is(pg_temp.record(4, jsonb_build_array(pg_temp.typed(1180) || jsonb_build_object('changeId', (SELECT id FROM ch)))),
  '1', 'revision 4 with a range linked to the typed change gets the same answer');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(kind, ',') FROM app.work_origin_segments('doc-a', 4) $$),
  'unknown_input', 'the reader returns unknown input, not the kind of the linked change');
SELECT is((SELECT count(*) FROM evidence.origin_segment s
            WHERE s.document_id = 'doc-a' AND s.revision = 4 AND s.change_id IS NOT NULL),
  0::bigint, 'the range stored as unknown input keeps no link to the typed change');
ROLLBACK TO SAVEPOINT linked;
SELECT is(pg_temp.mark(4), '-', 'the try is undone');
SELECT is(pg_temp.record(4, jsonb_build_array(pg_temp.typed(1180))), '1', 'revision 4 is recorded');
SELECT is(pg_temp.mark(4), 'unknown_input',
  'the next revision, still above the bound, is unknown input too: converted ranges never raise the highest total');

-- 5. Work goes on later: the bound counts the whole time since the baseline.
SELECT is(pg_temp.record(5, jsonb_build_array(pg_temp.typed(300))), '1', 'revision 5 is recorded');
SELECT is(pg_temp.mark(5), 'typed', 'after a long pause the work is consistent again');

-- 6. Offline: revisions written over an hour, sent within seconds.
SELECT is(pg_temp.record(6, jsonb_build_array(pg_temp.typed(400))), '1', 'revision 6 is recorded');
SELECT is(pg_temp.mark(6), 'typed', 'the first one sent is consistent');
SELECT is(pg_temp.record(7, jsonb_build_array(pg_temp.typed(5000))), '1', 'revision 7 is recorded');
SELECT is(pg_temp.mark(7), 'typed', 'the next, a second later, passes against the baseline before the run');
SELECT is(pg_temp.record(8, jsonb_build_array(pg_temp.typed(9000))), '1', 'revision 8 is recorded');
SELECT is(pg_temp.mark(8), 'typed', 'and so does the one after it');

-- 7. Small steps close together share one reserve.
SELECT is(pg_temp.record(9, jsonb_build_array(pg_temp.typed(9000))), '1', 'revision 9 is recorded');
SELECT is(pg_temp.record(10, jsonb_build_array(pg_temp.typed(9000))), '1', 'revision 10 is recorded');
SELECT is(pg_temp.record(11, jsonb_build_array(pg_temp.typed(9055))), '1', 'revision 11 is recorded');
SELECT is(pg_temp.record(12, jsonb_build_array(pg_temp.typed(9110))), '1', 'revision 12 is recorded');
SELECT is(pg_temp.record(13, jsonb_build_array(pg_temp.typed(9165))), '1', 'revision 13 is recorded');
SELECT is(pg_temp.mark(13), 'typed', '165 in 13 seconds since the baseline is within bound and reserve');
SELECT is(pg_temp.record(14, jsonb_build_array(pg_temp.typed(9220))), '1', 'revision 14 is recorded');
SELECT is(pg_temp.mark(14), 'unknown_input',
  '55 a second, each step within one reserve, is beyond the bound over the run');

-- 8. Deleting, then restoring a version and typing it again.
SELECT is(pg_temp.record(15, jsonb_build_array(pg_temp.typed(9000))), '1', 'revision 15 is recorded');
SELECT is(pg_temp.record(16, jsonb_build_array(pg_temp.typed(2000))), '1', 'revision 16, most text deleted');
SELECT is(pg_temp.mark(16), 'typed', 'deleting is consistent');
SELECT is(pg_temp.record(17, jsonb_build_array(pg_temp.typed(9000))), '1', 'revision 17, the earlier version restored');
SELECT is(pg_temp.mark(17), 'typed', 'restoring a version is never above the highest total');
SELECT is(pg_temp.record(18, jsonb_build_array(pg_temp.typed(9200))), '1', 'revision 18, a little typed again');
SELECT is(pg_temp.mark(18), 'typed', 'typing on after a restore is consistent');

-- 9. Moving and splitting a paragraph changes blocks, not the total.
SELECT is(pg_temp.record(19, jsonb_build_array(pg_temp.typed(5000), pg_temp.typed(4200, (SELECT c FROM b)))), '2',
  'revision 19, the paragraph split into two blocks');
SELECT is(pg_temp.mark(19), 'typed', 'the same text in other blocks is consistent');

-- 10. Dictation or an input method: a short burst within the reserve.
SELECT is(pg_temp.record(20, jsonb_build_array(pg_temp.typed(5045), pg_temp.typed(4200, (SELECT c FROM b)))), '2',
  'revision 20, 45 in one second');
SELECT is(pg_temp.mark(20), 'typed', 'a burst within the reserve is consistent');

-- 11. The check off: recorded as declared, and counted afterwards.
SELECT is(pg_temp.record(21, jsonb_build_array(pg_temp.typed(99999)), 'NULL', 'NULL'), '1',
  'revision 21, without bound and reserve');
SELECT is(pg_temp.mark(21), 'typed', 'without the settings the ranges stay typed');
SELECT is(pg_temp.record(22, jsonb_build_array(pg_temp.typed(99999))), '1', 'revision 22, the check on again');
SELECT is(pg_temp.mark(22), 'typed', 'a revision recorded without the check counts toward the highest total');

-- 12. Earlier revisions never change.
SELECT is(pg_temp.mark(2) || ' ' || pg_temp.mark(3) || ' ' || pg_temp.mark(7),
  'typed unknown_input typed', 'every revision keeps its kinds as recorded');

SELECT * FROM finish();
ROLLBACK;
