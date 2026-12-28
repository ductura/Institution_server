-- REPRO-BRZINA-SRV: the helpers of the reads beside the replay answer the same
-- rows in the same order and take each row of the record a fixed number of
-- times (20261229210000). Acceptance: (1) app.replay_segment_sessions,
-- app.replay_segment_revisions and app.replay_arrival_flags answer exactly what
-- their previous texts answer, for every kind of receipt and of list below and
-- for every actor; (2) the arrival flag is the one of evidence.segment_arrival;
-- (3) their plan hashes the list and reads a number of rows in proportion to
-- the record, and the same check refuses the previous texts; (4) owner, rights
-- and settings are as they were. Every person, document and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

-- 0. The previous texts, in a schema of this transaction.
CREATE SCHEMA replay_before;
GRANT USAGE ON SCHEMA replay_before TO ductus_evidence;
CREATE FUNCTION replay_before.sessions_before(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, session_id text, accepted_at text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.segment_hash, s.session_id,
         pg_catalog.to_char(s.accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
   ORDER BY s.sequence_from
$$;
CREATE FUNCTION replay_before.revisions_before(p_document_id text, p_segment_hashes text[])
RETURNS TABLE (segment_hash text, revision bigint, base_hash text, result_hash text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.segment_hash, r.revision, b.content_hash, r.content_hash
    FROM app.current_actor() a
    JOIN evidence.package p ON p.institution_id = a.institution_id
    JOIN evidence.segment s ON s.evidence_package_id = p.id AND s.institution_id = p.institution_id
     AND s.document_id = p.document_id AND s.principal_id = p.principal_id
    JOIN evidence.receipt c ON c.segment_id = s.id AND c.evidence_package_id = s.evidence_package_id
     AND c.institution_id = s.institution_id AND c.principal_id = s.principal_id
    JOIN evidence.document_revision r ON r.document_id = p.document_id
     AND r.institution_id = p.institution_id AND r.principal_id = p.principal_id
     AND r.revision::text = (c.receipt_payload::jsonb->>'revision')
     AND (c.receipt_payload::jsonb->>'documentId') = p.document_id
    JOIN evidence.document_revision b ON b.document_id = r.document_id
     AND b.institution_id = r.institution_id AND b.revision = r.revision - 1
     AND b.principal_id = r.principal_id
   WHERE p.document_id = p_document_id
     AND s.segment_hash = ANY (p_segment_hashes)
     AND c.status = 'signed'
     AND c.receipt_payload::jsonb->>'evidencePackageId' = p.id
     AND c.receipt_payload::jsonb->>'segmentId' = s.id
     AND c.receipt_payload::jsonb->>'segmentHash' = s.segment_hash
     AND s.descriptor->>'evidenceSchema' IN (
       'ductus-evidence-segment-v2', 'ductus-evidence-segment-v3', 'ductus-evidence-segment-v4')
     AND c.receipt_payload::jsonb->>'evidenceSchema' = s.descriptor->>'evidenceSchema'
   ORDER BY s.sequence_from
$$;
CREATE FUNCTION replay_before.arrivals_before(p_document_id text, p_hashes text[])
RETURNS TABLE (segment_hash text, received_offline boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT s.segment_hash, a.received_offline
    FROM app.current_actor() actor
    JOIN evidence.segment s ON s.institution_id = actor.institution_id
    JOIN evidence.segment_arrival a
      ON a.evidence_package_id = s.evidence_package_id AND a.segment_id = s.id
     AND a.institution_id = s.institution_id AND a.document_id = s.document_id
   WHERE s.document_id = p_document_id AND s.segment_hash = ANY (p_hashes)
$$;

-- 1. A record of 150 segments. The first is written through the RPC and signed;
-- the others repeat its rows, each with its own revision, and every tenth is of
-- the same kind (n % 10): 0 and 6 a plain signed receipt (6 with the revision as
-- a text), 1 awaiting signature, 2 a revision with a leading zero, 3 no
-- revision, 4 another segment hash, 5 an unknown schema, 7 two signed receipts,
-- 8 a revision with a decimal point, 9 another document. Every third segment
-- arrived ten minutes after it was written.
SELECT is(pg_temp.call('ana', 'pkg-a', 'r-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
    repeat('b', 64)), 'reserved', 'fixture: segment 1');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-1'), 'signed', 'fixture: receipt 1 is signed');

SET LOCAL session_replication_role = replica;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT r.document_id, r.institution_id, n, n - 1, r.principal_id, pg_temp.sha('revision ' || n)
  FROM evidence.document_revision r CROSS JOIN generate_series(2, 150) n
 WHERE r.document_id = 'doc-a' AND r.revision = 1;
INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id,
    sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at)
SELECT 'segment-a-' || n, s.evidence_package_id, s.institution_id, s.document_id, s.principal_id, 'session-' || n / 20,
       n, n, 1,
       s.descriptor || jsonb_build_object('segmentId', 'segment-a-' || n, 'segmentHash', pg_temp.sha('segment ' || n),
         'evidenceSchema', CASE WHEN n % 10 = 5 THEN 'ductus-evidence-segment-v0' ELSE 'ductus-evidence-segment-v2' END,
         'observedEndedAt', to_char((s.accepted_at + n * interval '1 minute'
            - CASE WHEN n % 3 = 0 THEN interval '10 minutes' ELSE interval '0' END) AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
       pg_temp.sha('segment ' || n), s.payload_bytes, s.storage_ref || n, s.accepted_at + n * interval '1 minute'
  FROM evidence.segment s CROSS JOIN generate_series(2, 150) n
 WHERE s.id = 'segment-a-1';
INSERT INTO evidence.receipt (id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
    client_request_id, payload_sha256, descriptor, receipt_payload, status, signature, key_id)
SELECT md5(n || '/' || copy)::uuid, c.evidence_package_id, c.institution_id, c.evidence_domain_id, 'segment-a-' || n,
       c.principal_id, 'copy-' || n || '-' || copy, c.payload_sha256, c.descriptor,
       ((c.receipt_payload::jsonb - 'revision') || jsonb_build_object('segmentId', 'segment-a-' || n,
           'segmentHash', pg_temp.sha('segment ' || CASE WHEN n % 10 = 4 THEN n + 1 ELSE n END),
           'evidenceSchema', CASE WHEN n % 10 = 5 THEN 'ductus-evidence-segment-v0' ELSE 'ductus-evidence-segment-v2' END,
           'documentId', CASE WHEN n % 10 = 9 THEN 'doc-b' ELSE 'doc-a' END)
         || CASE n % 10 WHEN 2 THEN jsonb_build_object('revision', '0' || n)
                        WHEN 3 THEN '{}'::jsonb
                        WHEN 6 THEN jsonb_build_object('revision', n::text)
                        WHEN 8 THEN jsonb_build_object('revision', (n || '.0')::numeric)
                        ELSE jsonb_build_object('revision', n) END)::text,
       CASE WHEN n % 10 = 1 THEN 'pending_signature' ELSE c.status END,
       CASE WHEN n % 10 = 1 THEN NULL ELSE c.signature END, CASE WHEN n % 10 = 1 THEN NULL ELSE c.key_id END
  FROM evidence.receipt c CROSS JOIN generate_series(2, 150) n
  CROSS JOIN LATERAL generate_series(1, CASE WHEN n % 10 = 7 THEN 2 ELSE 1 END) copy
 WHERE c.segment_id = 'segment-a-1' AND c.evidence_package_id = 'pkg-a';
-- The record of another institution holds a segment of the same hash.
INSERT INTO evidence.segment (id, evidence_package_id, institution_id, document_id, principal_id, session_id,
    sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at)
SELECT s.id, 'pkg-b', pg_temp.id('fak_b'), 'doc-b', pg_temp.id('tomo'), 'session-b', 1, 1, 1, s.descriptor,
       s.segment_hash, s.payload_bytes, s.storage_ref, s.accepted_at
  FROM evidence.segment s WHERE s.id = 'segment-a-10';
SET LOCAL session_replication_role = origin;
ANALYZE evidence.segment;
ANALYZE evidence.receipt;
ANALYZE evidence.document_revision;

-- 2. The same rows in the same order, for every list, document and actor.
CREATE TEMP TABLE list (name text, hashes text[]);
INSERT INTO list
SELECT 'the whole record', array_agg(segment_hash ORDER BY sequence_from) FROM evidence.segment WHERE document_id = 'doc-a'
UNION ALL SELECT 'the record backwards', array_agg(segment_hash ORDER BY sequence_from DESC)
  FROM evidence.segment WHERE document_id = 'doc-a'
UNION ALL SELECT 'its first half', array_agg(segment_hash ORDER BY sequence_from)
  FROM evidence.segment WHERE document_id = 'doc-a' AND sequence_from <= 75
UNION ALL SELECT 'a repeated, an unknown and a missing hash',
  ARRAY[pg_temp.sha('segment 10'), pg_temp.sha('segment 10'), repeat('0', 64), NULL, pg_temp.sha('segment 6')]
UNION ALL SELECT 'an empty list', '{}'::text[]
UNION ALL SELECT 'no list', NULL;

-- "count:digest of the rows in the order given"; the flags have no order of their own.
CREATE FUNCTION pg_temp.answer(p_actor text, p_fn text, p_document text, p_hashes text[]) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_evidence', p_actor, format(
    $q$ SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, ';' ORDER BY %s)), '-')
          FROM %s(%L, %L::text[]) WITH ORDINALITY t $q$,
    CASE WHEN p_fn LIKE '%arrival%' THEN 'segment_hash' ELSE 'ordinality' END, p_fn, p_document, p_hashes))
$$;
CREATE TEMP TABLE pair (now_fn text, before_fn text);
INSERT INTO pair VALUES
  ('app.replay_segment_sessions', 'replay_before.sessions_before'),
  ('app.replay_segment_revisions', 'replay_before.revisions_before'),
  ('app.replay_arrival_flags', 'replay_before.arrivals_before');
SELECT is(pg_temp.answer(a.name, p.now_fn, d.id, l.hashes), pg_temp.answer(a.name, p.before_fn, d.id, l.hashes),
  format('%s, %s, %s, %s: as before', p.now_fn, a.name, d.id, l.name))
FROM pair p CROSS JOIN list l CROSS JOIN (VALUES ('ana'), ('tomo'), ('anon')) a (name)
CROSS JOIN (VALUES ('doc-a'), ('doc-b')) d (id);

-- The comparison is not of empty answers: kinds 0 and 6 once, 7 twice, and segment 1.
SELECT is(split_part(pg_temp.answer('ana', p.now_fn, 'doc-a', l.hashes), ':', 1), n.rows,
  format('%s answers %s rows for the whole record', p.now_fn, n.rows))
FROM pair p JOIN list l ON l.name = 'the whole record'
JOIN (VALUES ('app.replay_segment_sessions', '150'), ('app.replay_segment_revisions', '61'),
             ('app.replay_arrival_flags', '150')) n (fn, rows) ON n.fn = p.now_fn;

-- The flag of the view, and both of its values.
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', format($q$
    SELECT count(*) || '|' || count(*) FILTER (WHERE f.received_offline) || '|'
           || count(*) FILTER (WHERE f.received_offline IS DISTINCT FROM v.received_offline)
      FROM app.replay_arrival_flags('doc-a', %L::text[]) f
      JOIN evidence.segment s ON s.segment_hash = f.segment_hash AND s.document_id = 'doc-a'
      JOIN evidence.segment_arrival v ON v.segment_id = s.id AND v.evidence_package_id = s.evidence_package_id
     WHERE s.sequence_from > 1 $q$, l.hashes)), '149|50|0',
  'the flag is the one of evidence.segment_arrival')
FROM list l WHERE l.name = 'the whole record';

-- 3. The plan. The text of the function runs as the function runs it, with its
-- arguments unknown to the planner. "list" says how the hashes are looked up;
-- "rows" is every row a scan returned or dropped, over all its loops.
-- A bitmap of one loop is left out: it also counts the dead rows of earlier
-- tests, and its heap scan counts the live ones.
-- A table of a few pages may be read whole instead of through its index, by the
-- statistics of the moment; enable_seqscan off leaves that choice out.
CREATE FUNCTION pg_temp.plan_of(p_fn regprocedure) RETURNS text LANGUAGE plpgsql AS $$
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
    CASE WHEN v_rows <= 10 * 150 THEN 'in proportion' ELSE 'out of proportion: ' || v_rows END);
END
$$;
SELECT is(pg_temp.plan_of((p.now_fn || '(text,text[])')::regprocedure), 'list hashed, rows in proportion',
  p.now_fn || ' hashes the list and reads the record once')
FROM pair p;
SELECT isnt(pg_temp.plan_of((p.before_fn || '(text,text[])')::regprocedure), 'list hashed, rows in proportion',
  'the check refuses the previous text: ' || p.before_fn)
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
