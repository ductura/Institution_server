-- SRV-OFFLINE-OZNAKA: the server derives the "offline" mark (PRODUCT §5 rule 10,
-- C-15) of a segment from its own receipt time and the descriptor's
-- observedEndedAt; nothing the client sends and no format changes. The view
-- evidence.segment_arrival adds no reader: it follows the RLS of
-- evidence.segment. Every person, document and segment below is invented.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.domain (id, institution_id, region) VALUES
  ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1'),
  ('00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'eu-central-1');
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-ana', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('project-dora', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora')),
  ('project-lea', pg_temp.id('fak_b'), pg_temp.id('z3'), pg_temp.id('lea'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-ana', pg_temp.id('fak_a'), 'project-ana', pg_temp.id('ana'), repeat('a', 64)),
  ('doc-dora', pg_temp.id('fak_a'), 'project-dora', pg_temp.id('dora'), repeat('a', 64)),
  ('doc-lea', pg_temp.id('fak_b'), 'project-lea', pg_temp.id('lea'), repeat('a', 64));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-ana', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64)),
  ('doc-dora', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), repeat('a', 64)),
  ('doc-lea', pg_temp.id('fak_b'), 0, pg_temp.id('lea'), repeat('a', 64));
INSERT INTO evidence.package (
  id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes
) VALUES
  ('pkg-ana', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-ana', 'project-ana',
   pg_temp.id('ana'), 'standard-v1', 2097152),
  ('pkg-dora', pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000000d1', 'doc-dora', 'project-dora',
   pg_temp.id('dora'), 'standard-v1', 2097152),
  ('pkg-lea', pg_temp.id('fak_b'), '00000000-0000-4000-8000-0000000000d2', 'doc-lea', 'project-lea',
   pg_temp.id('lea'), 'standard-v1', 2097152);
-- Recorded in the minute 10:00; accepted at the times below.
INSERT INTO evidence.segment (
  id, evidence_package_id, institution_id, document_id, principal_id, session_id, sequence_from, sequence_to,
  event_count, descriptor, segment_hash, payload_bytes, storage_ref, accepted_at
)
SELECT v.id, v.pkg, pg_temp.id(v.fak), v.doc, pg_temp.id(v.who), 'synthetic-session', v.seq, v.seq, 1,
       jsonb_build_object('segmentHash', repeat(v.h, 64), 'payloadBytes', 123,
                          'observedEndedAt', '2026-12-13T10:00:00.000Z'),
       repeat(v.h, 64), 123, 'synthetic://' || v.pkg || '/' || v.id, v.accepted::timestamptz
FROM (VALUES
  ('seg-online', 'pkg-ana', 'fak_a', 'doc-ana', 'ana', 1, 'b', '2026-12-13T10:01:10Z'),
  ('seg-at-threshold', 'pkg-ana', 'fak_a', 'doc-ana', 'ana', 2, 'c', '2026-12-13T10:05:00Z'),
  ('seg-above-threshold', 'pkg-ana', 'fak_a', 'doc-ana', 'ana', 5, '2', '2026-12-13T10:05:00.000001Z'),
  ('seg-offline', 'pkg-ana', 'fak_a', 'doc-ana', 'ana', 3, 'd', '2026-12-13T14:30:00Z'),
  ('seg-clock-ahead', 'pkg-ana', 'fak_a', 'doc-ana', 'ana', 4, 'e', '2026-12-13T09:00:00Z'),
  ('seg-dora', 'pkg-dora', 'fak_a', 'doc-dora', 'dora', 1, 'f', '2026-12-14T10:00:00Z'),
  ('seg-lea', 'pkg-lea', 'fak_b', 'doc-lea', 'lea', 1, '1', '2026-12-14T10:00:00Z')
) AS v (id, pkg, fak, doc, who, seq, h, accepted);
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;

-- The student owner reads the mark of each of their own segments.
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(segment_id || '=' || received_offline::text, ',' ORDER BY sequence_from)
  FROM evidence.segment_arrival $$),
  'seg-online=false,seg-at-threshold=false,seg-offline=true,seg-clock-ahead=false,seg-above-threshold=true',
  'the owner sees the derived mark: above five minutes only, never at it or for a clock ahead');
SELECT is(pg_temp.ask('ana', $$ SELECT accepted_at = '2026-12-13T14:30:00Z'::timestamptz
  FROM evidence.segment_arrival WHERE segment_id = 'seg-offline' $$),
  'true', 'the view carries the server''s receipt time unchanged');

-- Another's and another institution's segments do not exist for the reader.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM evidence.segment_arrival
  WHERE segment_id IN ('seg-dora', 'seg-lea') $$),
  '0', 'another student''s and another institution''s segments are not visible');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(segment_id, ',') FROM evidence.segment_arrival $$),
  'seg-lea', 'a student of another institution sees only their own segment');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM evidence.segment_arrival $$),
  '0', 'a teacher role alone gives no access to any segment (C-23)');

-- The view adds no right: read only, for ductus_app, and no delay column.
SELECT matches(pg_temp.ask('ana', $$ DELETE FROM evidence.segment_arrival RETURNING 'deleted' $$),
  '^42501:', 'the web role cannot write through the view');
SELECT ok(NOT has_table_privilege('ductus_app', 'evidence.segment_arrival', 'INSERT')
  AND NOT has_table_privilege('ductus_app', 'evidence.segment_arrival', 'UPDATE')
  AND NOT has_table_privilege('ductus_app', 'evidence.segment_arrival', 'DELETE'),
  'ductus_app may only select the view');
SELECT ok(NOT has_table_privilege('ductus_worker', 'evidence.segment_arrival', 'SELECT')
  AND NOT has_table_privilege('ductus_auth', 'evidence.segment_arrival', 'SELECT'),
  'no other role reads the view');
SELECT is((SELECT reloptions FROM pg_class WHERE oid = 'evidence.segment_arrival'::regclass),
  ARRAY['security_invoker=true', 'security_barrier=true'],
  'the view runs with the reader''s rights, so the RLS of evidence.segment applies');
SELECT is((SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
  WHERE attrelid = 'evidence.segment_arrival'::regclass AND attnum > 0 AND NOT attisdropped),
  ARRAY['segment_id', 'evidence_package_id', 'institution_id', 'document_id', 'principal_id',
        'sequence_from', 'sequence_to', 'accepted_at', 'received_offline'],
  'the view exposes the mark, never the delay or the descriptor');

-- R-132: replay uses the very same flag even within one acceptance minute.
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$
  SELECT string_agg(left(segment_hash, 1) || '=' || received_offline::text, ',' ORDER BY segment_hash)
    FROM app.replay_arrival_flags('doc-ana', ARRAY[repeat('c', 64), repeat('2', 64)]) $$),
  '2=true,c=false', 'the replay preserves the exact threshold and one microsecond above it');

SELECT * FROM finish();
ROLLBACK;
