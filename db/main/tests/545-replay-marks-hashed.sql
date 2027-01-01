-- REPRO-BRZINA-SRV (part 2): the marks beside the replay answer the same rows in
-- the same order and take each row of the record a fixed number of times
-- (20261229220000). Acceptance: (1) app.replay_resolution_marks,
-- app.replay_restore_marks and app.replay_steps_not_received_marks answer
-- exactly what their previous texts answer, on a random record, for every list,
-- document and actor below; (2) their plan hashes the list and reads a number of
-- rows in proportion to the record, none of its segments when the document has
-- no mark, and the check tells another shape of the query apart; (3) owner, rights and
-- settings are as they were. Every person, document and text is invented.
-- Another record: psql -v seed=0.42 (from -1 to 1).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();
\if :{?seed}
\else
  \set seed 0.2718
\endif

-- 0. The previous texts, in a schema of this transaction; the statement of steps
-- not received also names its cause since R-143.
CREATE SCHEMA replay_before;
GRANT USAGE ON SCHEMA replay_before TO ductus_evidence;
CREATE FUNCTION replay_before.resolutions_before(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, conflict_base_revision bigint)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT r.payload_sha256, x.conflict_base_revision
    FROM app.current_actor() a
    JOIN evidence.revision_resolution x ON x.institution_id = a.institution_id
    JOIN evidence.receipt r
      ON r.id = x.receipt_id AND r.evidence_package_id = x.evidence_package_id
     AND r.institution_id = x.institution_id
   WHERE x.document_id = p_document_id
     AND r.payload_sha256 = ANY (p_segment_hashes)
   ORDER BY x.revision
$$;
CREATE FUNCTION replay_before.restores_before(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, restored_from_revision bigint)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.segment_hash, x.revision, x.restored_from_revision
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt r
      ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
     AND r.institution_id = s.institution_id
    JOIN evidence.revision_restore x
      ON x.document_id = p.document_id AND x.institution_id = p.institution_id
     AND pg_catalog.jsonb_typeof(r.receipt_payload::jsonb -> 'revision') = 'number'
     AND (r.receipt_payload::jsonb ->> 'revision')::numeric = x.revision
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
CREATE FUNCTION replay_before.steps_before(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, stated_by text, interruption_cause text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.segment_hash, x.stated_by, x.interruption_cause
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
    JOIN evidence.receipt r
      ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
     AND r.institution_id = s.institution_id
    JOIN evidence.steps_not_received x
      ON x.receipt_id = r.id AND x.evidence_package_id = r.evidence_package_id
     AND x.institution_id = r.institution_id AND x.document_id = p.document_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;

-- 1. A random record of 300 segments, the last 30 in a second package. The first
-- is written through the RPC and signed; the others repeat its rows. A segment
-- has no, one or two receipts, and what a receipt names as its revision is
-- drawn from the kinds below, the segment's own number the most often. About a
-- third of the revisions is a restore, a third a resolution, and a third of the
-- receipts has the statement; some marks name the other document or package.
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64)), 'reserved', 'fixture: segment 1');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-1'), 'signed', 'fixture: receipt 1 is signed');

SET LOCAL session_replication_role = replica;
SELECT setseed(:seed);
INSERT INTO evidence.package SELECT (jsonb_populate_record(p, '{"id": "pkg-z"}')).* FROM evidence.package p WHERE id = 'pkg-a';
CREATE TEMP TABLE draw AS
SELECT n, CASE WHEN n > 270 THEN 'pkg-z' ELSE 'pkg-a' END AS package, copy, random() AS kind, random() AS stated,
       md5(random()::text || n || copy)::uuid AS receipt
  FROM generate_series(2, 300) n CROSS JOIN generate_series(1, 2) copy;
DELETE FROM draw WHERE random() < CASE copy WHEN 1 THEN 0.05 ELSE 0.8 END;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT r.document_id, r.institution_id, n, n - 1, r.principal_id, pg_temp.sha('revision ' || n)
  FROM evidence.document_revision r CROSS JOIN generate_series(2, 300) n
 WHERE r.document_id = 'doc-a' AND r.revision = 1;
INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id,
    sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at)
SELECT 'segment-a-' || n, CASE WHEN n > 270 THEN 'pkg-z' ELSE 'pkg-a' END, s.institution_id, s.document_id, s.principal_id,
       'session-' || n / 20, n, n, 1,
       s.descriptor || jsonb_build_object('segmentId', 'segment-a-' || n, 'segmentHash', pg_temp.sha('segment ' || n)),
       pg_temp.sha('segment ' || n), s.payload_bytes, s.storage_ref || n, s.accepted_at + n * interval '1 minute'
  FROM evidence.segment s CROSS JOIN generate_series(2, 300) n
 WHERE s.id = 'segment-a-1';
INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
    client_request_id, payload_sha256, descriptor, receipt_payload, status, signature, key_id)
SELECT d.receipt, d.package, c.institution_id, c.evidence_domain_id, 'segment-a-' || d.n, c.principal_id,
       'copy-' || d.n || '-' || d.copy, pg_temp.sha('segment ' || d.n), c.descriptor,
       ((c.receipt_payload::jsonb - 'revision') || CASE
          WHEN d.kind < 0.60 THEN jsonb_build_object('revision', d.n)
          WHEN d.kind < 0.65 THEN jsonb_build_object('revision', (d.n || '.0')::numeric)
          WHEN d.kind < 0.70 THEN jsonb_build_object('revision', d.n + 0.5)
          WHEN d.kind < 0.75 THEN jsonb_build_object('revision', d.n::text)
          WHEN d.kind < 0.80 THEN jsonb_build_object('revision', d.n / 2)
          WHEN d.kind < 0.84 THEN jsonb_build_object('revision', -d.n)
          WHEN d.kind < 0.88 THEN jsonb_build_object('revision', 1e30::numeric + d.n)
          WHEN d.kind < 0.92 THEN jsonb_build_object('revision', NULL)
          WHEN d.kind < 0.96 THEN jsonb_build_object('revision', jsonb_build_array(d.n))
          ELSE '{}'::jsonb END)::text, c.status, c.signature, c.key_id
  FROM evidence.receipt c CROSS JOIN draw d
 WHERE c.segment_id = 'segment-a-1' AND c.evidence_package_id = 'pkg-a';
INSERT INTO evidence.revision_restore (document_id, institution_id, revision, restored_from_revision, principal_id)
SELECT r.document_id, r.institution_id, r.revision, 1 + floor(random() * (r.revision - 1))::bigint, r.principal_id
  FROM evidence.document_revision r WHERE r.document_id = 'doc-a' AND r.revision > 1 AND random() < 0.35;
INSERT INTO evidence.revision_resolution
SELECT DISTINCT ON (d.n) d.receipt, CASE WHEN random() < 0.1 THEN 'pkg-b' ELSE d.package END, pg_temp.id('fak_a'), pg_temp.id('ana'),
       CASE WHEN random() < 0.1 THEN 'doc-b' ELSE 'doc-a' END, d.n, floor(random() * d.n)::bigint, 'keep_local', now()
  FROM draw d WHERE d.stated BETWEEN 0.2 AND 0.6 ORDER BY d.n, d.copy;
INSERT INTO evidence.steps_not_received
SELECT d.receipt, CASE WHEN random() < 0.1 THEN 'pkg-b' ELSE d.package END, pg_temp.id('fak_a'), pg_temp.id('ana'),
       CASE WHEN random() < 0.1 THEN 'doc-b' ELSE 'doc-a' END, d.n * 2 + d.copy, 'client', now(),
       CASE d.n % 3 WHEN 0 THEN 'offline' WHEN 1 THEN 'unclean_close' END
  FROM draw d WHERE d.stated < 0.35;
-- The record of another institution holds segments of the same ids and hashes.
INSERT INTO evidence.segment
SELECT (jsonb_populate_record(s, jsonb_build_object('evidence_package_id', 'pkg-b', 'institution_id', pg_temp.id('fak_b'),
         'document_id', 'doc-b', 'principal_id', pg_temp.id('tomo')))).*
  FROM evidence.segment s WHERE s.evidence_package_id = 'pkg-a' AND s.sequence_from % 10 = 0;
SET LOCAL session_replication_role = origin;
ANALYZE evidence.segment;
ANALYZE evidence.receipt;
ANALYZE evidence.revision_restore;
ANALYZE evidence.revision_resolution;
ANALYZE evidence.steps_not_received;

-- 2. The same rows in the same order, for every list, document and actor.
CREATE TEMP TABLE list (name text, hashes text[]);
INSERT INTO list
SELECT 'the whole record', array_agg(segment_hash ORDER BY sequence_from) FROM evidence.segment WHERE document_id = 'doc-a'
UNION ALL SELECT 'the record backwards', array_agg(segment_hash ORDER BY sequence_from DESC)
  FROM evidence.segment WHERE document_id = 'doc-a'
UNION ALL SELECT 'its first half', array_agg(segment_hash ORDER BY sequence_from)
  FROM evidence.segment WHERE document_id = 'doc-a' AND sequence_from <= 150
UNION ALL SELECT 'a random part, repeated, with an unknown and a missing hash',
  array_agg(h ORDER BY random()) || ARRAY[repeat('0', 64), NULL]
  FROM (SELECT segment_hash AS h FROM evidence.segment CROSS JOIN generate_series(1, 2)
         WHERE document_id = 'doc-a' AND random() < 0.4) r
UNION ALL SELECT 'an empty list', '{}'::text[]
UNION ALL SELECT 'no list', NULL;

-- "count:digest of the rows:digest of the hashes in the order given". The order
-- of two receipts of one segment was never set, so the rows are compared as a bag.
CREATE FUNCTION pg_temp.answer(p_actor text, p_fn text, p_document text, p_hashes text[]) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_evidence', p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(md5(string_agg((to_jsonb(t) - 'ordinality')::text, ';' ORDER BY (to_jsonb(t) - 'ordinality')::text)), '-')
               || ':' || coalesce(md5(string_agg(segment_hash, ';' ORDER BY ordinality)), '-')
          FROM %s(%L, %L::text[]) WITH ORDINALITY t $q$, p_fn, p_document, p_hashes))
$$;
CREATE TEMP TABLE pair (now_fn text, before_fn text, marks text);
INSERT INTO pair VALUES
  ('app.replay_resolution_marks', 'replay_before.resolutions_before', 'evidence.revision_resolution'),
  ('app.replay_restore_marks', 'replay_before.restores_before', 'evidence.revision_restore'),
  ('app.replay_steps_not_received_marks', 'replay_before.steps_before', 'evidence.steps_not_received');
SELECT is(pg_temp.answer(a.name, p.now_fn, d.id, l.hashes), pg_temp.answer(a.name, p.before_fn, d.id, l.hashes),
  format('%s, %s, %s, %s: as before', p.now_fn, a.name, d.id, l.name))
FROM pair p CROSS JOIN list l CROSS JOIN (VALUES ('ana'), ('tomo'), ('anon')) a (name)
CROSS JOIN (VALUES ('doc-a'), ('doc-b')) d (id);
-- The comparison is not of empty answers.
SELECT cmp_ok(split_part(pg_temp.answer('ana', p.now_fn, 'doc-a', l.hashes), ':', 1)::integer, '>', 30,
  p.now_fn || ' answers marks of the whole record')
FROM pair p JOIN list l ON l.name = 'the whole record';

-- 3. The plan. The text of the function runs as the function runs it, with its
-- arguments unknown to the planner. "list" says how the hashes are looked up;
-- "rows" is every row a scan returned or dropped, over all its loops.
-- A bitmap of one loop is left out: it also counts the dead rows of earlier
-- tests, and its heap scan counts the live ones.
-- A table of a few pages may be read whole instead of through its index, by the
-- statistics of the moment; enable_seqscan off leaves that choice out.
CREATE FUNCTION pg_temp.plan_of(p_fn regprocedure, p_most numeric DEFAULT 10 * 300) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_plan json;
  v_rows numeric;
BEGIN
  EXECUTE 'PREPARE probe (text, text[]) AS ' || (
    SELECT regexp_replace(replace(prosrc, 'p_document_id', '$1'), 'p_(segment_)?hashes', '$2', 'g')
      FROM pg_proc WHERE oid = p_fn);
  PERFORM set_config('plan_cache_mode', 'force_generic_plan', true),
          set_config('enable_seqscan', 'off', true),
          set_config('app.session_token', (SELECT token FROM tok WHERE name = 'ana'), true);
  EXECUTE format('EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) EXECUTE probe (%L, %L)', 'doc-a',
                 (SELECT hashes FROM list WHERE name = 'the whole record')) INTO v_plan;
  PERFORM set_config('app.session_token', '', true), set_config('enable_seqscan', 'on', true);
  DEALLOCATE probe;
  WITH RECURSIVE node AS (
    SELECT v_plan->0->'Plan' AS n
    UNION ALL SELECT c.value FROM node CROSS JOIN LATERAL json_array_elements(node.n->'Plans') c)
  SELECT sum(((n->>'Actual Rows')::numeric + coalesce((n->>'Rows Removed by Filter')::numeric, 0)
               + coalesce((n->>'Rows Removed by Index Recheck')::numeric, 0)) * (n->>'Actual Loops')::numeric)
    INTO v_rows FROM node
   WHERE n->>'Node Type' LIKE '%Scan'
     AND (n->>'Node Type' <> 'Bitmap Index Scan' OR (n->>'Actual Loops')::numeric > 1);
  RETURN format('list %s, rows %s',
    CASE WHEN v_plan::text LIKE '%= ANY ($2)%' THEN 'walked' WHEN v_plan::text LIKE '%hashed SubPlan%' THEN 'hashed'
         ELSE 'joined' END,
    CASE WHEN v_rows <= p_most THEN 'in proportion' ELSE 'out of proportion: ' || v_rows END);
END
$$;
SELECT is(pg_temp.plan_of((p.now_fn || '(text,text[])')::regprocedure), 'list hashed, rows in proportion',
  p.now_fn || ' hashes the list and reads the record a fixed number of times')
FROM pair p;
SELECT isnt(pg_temp.plan_of((p.before_fn || '(text,text[])')::regprocedure), 'list hashed, rows in proportion',
  'the check tells another shape apart: ' || p.before_fn)
FROM pair p;
-- The order of the resolutions is the revision's, not the table's or an index's: their rows are written
-- again from the last revision to the first and read as they lie.
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE turned AS SELECT * FROM evidence.revision_resolution;
DELETE FROM evidence.revision_resolution;
INSERT INTO evidence.revision_resolution SELECT * FROM turned ORDER BY revision DESC;
SET LOCAL enable_indexscan = off;
SET LOCAL enable_bitmapscan = off;
SELECT is(
  pg_temp.ask_as('ductus_evidence', 'ana', format(
    'SELECT string_agg(segment_hash, '';'' ORDER BY ordinality) FROM app.replay_resolution_marks(%L, %L::text[]) WITH ORDINALITY',
    'doc-a', (SELECT hashes FROM list WHERE name = 'the whole record'))),
  (SELECT string_agg(r.payload_sha256, ';' ORDER BY x.revision)
     FROM turned x JOIN evidence.receipt r ON r.id = x.receipt_id AND r.evidence_package_id = x.evidence_package_id
    WHERE x.document_id = 'doc-a'),
  'app.replay_resolution_marks answers by revision, whatever order the rows lie in');
RESET enable_indexscan;
RESET enable_bitmapscan;
DELETE FROM evidence.revision_resolution;
DELETE FROM evidence.revision_restore;
DELETE FROM evidence.steps_not_received;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.plan_of((p.now_fn || '(text,text[])')::regprocedure, 10), 'list hashed, rows in proportion',
  p.now_fn || ' reads no segment of a document without a mark')
FROM pair p;

-- 4. Owner, rights and settings.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, proconfig)
             FROM pg_proc WHERE oid = (p.now_fn || '(text,text[])')::regprocedure),
  'ductus_evidence|t|s|{"search_path=\"\""}', p.now_fn || ': evidence owner, SECURITY DEFINER, STABLE, empty search_path')
FROM pair p;
SELECT bag_eq(
  $$ SELECT p.now_fn || ' ' || r FROM pair p
       CROSS JOIN unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
                               'ductus_evidence', 'ductus_test_stranger', 'public']) r
      WHERE has_function_privilege(r, p.now_fn || '(text,text[])', 'EXECUTE') $$,
  $$ SELECT p.now_fn || ' ' || r FROM pair p CROSS JOIN unnest(ARRAY['ductus_identity', 'ductus_evidence']) r $$,
  'only the owners of the reads execute the helpers');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'), 'the migration leaves no schema right behind');

SELECT * FROM finish();
ROLLBACK;
