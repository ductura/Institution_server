-- R-194 (20270102190000): an impossible transition of the record of origin
-- leaves one row of fault, and nothing else: the work, its package and its
-- submission stay as they were, and no role of the application reads the row.
-- Synthetic rows only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- Revision 1 of doc-a: head b, last sequence 1, document d.
CREATE FUNCTION pg_temp.refuse(
  p_actor text, p_base bigint DEFAULT 1, p_predecessor text DEFAULT repeat('b', 64), p_from bigint DEFAULT 2,
  p_initial text DEFAULT pg_temp.h('d'), p_request text DEFAULT 'request-x', p_document text DEFAULT 'doc-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT app.record_refused_transition(%L, %L, %L, %L, %L, %L)',
    p_document, p_request, p_base, p_predecessor, p_from, p_initial))
$$;
CREATE FUNCTION pg_temp.faults() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(concat_ws(' ', document_id, revision, kind), '; ' ORDER BY document_id, revision, kind), '-')
    FROM evidence.refused_transition
$$;
CREATE FUNCTION pg_temp.work() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' ', d.current_revision, left(d.current_content_hash, 8), left(k.head_segment_hash, 1),
           k.last_sequence_to, k.accepts_evidence, (SELECT count(*) FROM evidence.segment), (SELECT count(*) FROM evidence.receipt))
    FROM evidence.document d JOIN evidence.package k ON k.document_id = d.id WHERE d.id = 'doc-a'
$$;

-- Catalogue.
SELECT is(
  (SELECT format('%s %s %s %s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
     FROM pg_proc WHERE proname = 'record_refused_transition'),
  'ductus_evidence t v t', 'the function is SECURITY DEFINER of the evidence owner with an empty search_path');
SELECT bag_eq(
  $$ SELECT r::text FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
              'ductus_identity', 'ductus_test_stranger']) AS r
      WHERE has_function_privilege(r, 'app.record_refused_transition(text,text,bigint,text,bigint,text)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$, 'only the web role calls it');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity
    AND (SELECT array_agg(p.polname::text) FROM pg_policy p WHERE p.polrelid = c.oid) = ARRAY['evidence_refused_transition_owner'],
  'the table has forced RLS and the policy of its owner only')
  FROM pg_class c WHERE c.oid = 'evidence.refused_transition'::regclass;
SELECT is_empty(
  $$ SELECT r, p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity',
              'ductus_test_stranger']) AS r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
      WHERE has_table_privilege(r, 'evidence.refused_transition', p) $$,
  'no role of the application reads or writes it directly');
SELECT is(
  (SELECT string_agg(attname, ' ' ORDER BY attnum) FROM pg_attribute
    WHERE attrelid = 'evidence.refused_transition'::regclass AND attnum > 0 AND NOT attisdropped),
  'document_id institution_id revision kind refused_at', 'a row holds no person, no text and no hash');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'the migration leaves no schema right behind');

SELECT is(pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,repeat('a',64),repeat('d',64),repeat('b',64)),
  'reserved', 'fixture: Ana commits revision 1');
CREATE TEMP TABLE before AS SELECT pg_temp.work() AS work;

-- What the table allows, and an ordinary conflict, leave nothing.
SELECT is(pg_temp.refuse('ana'), 'allowed', 'the next segment of the record is allowed');
SELECT is(pg_temp.refuse('ana', p_base => 0, p_predecessor => NULL, p_from => 1, p_initial => pg_temp.h('a')),
  'allowed', 'a stale base is a conflict of two devices, whatever else differs');
SELECT is(pg_temp.refuse('ana', p_base => 9), 'allowed', 'and so is a base this work has not reached');
SELECT is(pg_temp.refuse('ana', p_from => 1, p_request => 'request-1'), 'allowed', 'a retry of a known key is no transition');
SELECT is(pg_temp.faults(), '-', 'none of them is a fault');

-- Each impossible transition leaves its row, in the order of the table.
SELECT is(pg_temp.refuse('ana', p_predecessor => repeat('c', 64), p_from => 1, p_initial => pg_temp.h('e')),
  'chain_conflict', 'another predecessor comes first');
SELECT is(pg_temp.refuse('ana', p_predecessor => NULL), 'chain_conflict', 'no predecessor in a record that has one is the same');
SELECT is(pg_temp.faults(), 'doc-a 1 chain_conflict', 'a repeated refusal adds no row');
SELECT is(pg_temp.refuse('ana', p_from => 1, p_initial => pg_temp.h('e')), 'sequence_back', 'then a sequence that goes back');
SELECT is(pg_temp.refuse('ana', p_from => 3), 'not_continuous', 'then a skipped step');
SELECT is(pg_temp.refuse('ana', p_initial => pg_temp.h('e')), 'not_continuous', 'or another text');
SELECT is(pg_temp.faults(), 'doc-a 1 chain_conflict; doc-a 1 not_continuous; doc-a 1 sequence_back', 'one row of each kind');
SELECT is(pg_temp.work(), (SELECT work FROM before), 'the work and its record stay as they were');

-- Only from the relation to the work, and never with less than all facts.
SELECT is(pg_temp.refuse(a.name, p_from => 5), a.answer, a.why)
  FROM (VALUES ('dora', 'not_found', 'a classmate does not write a fault of Ana''s work'),
               ('vesna', 'not_found', 'nor does her teacher'),
               ('marko', 'not_found', 'nor a teacher of another course'),
               ('iva', 'not_found', 'nor the administrator'),
               ('petra', 'not_found', 'nor a teacher of another institution'),
               ('tomo', 'not_found', 'nor a student of another institution'),
               ('anon', 'unauthenticated', 'nor anyone not signed in'),
               ('expired', 'unauthenticated', 'nor an expired session')) AS a (name, answer, why);
SELECT is(pg_temp.refuse('ana', p_document => 'no-such-work'), 'not_found', 'a work that does not exist reads the same');
SELECT is(pg_temp.refuse('ana', p_from => NULL), 'invalid', 'a missing fact writes nothing');
SELECT is(pg_temp.refuse('ana', p_initial => NULL), 'invalid', 'nor does a missing text');
SELECT is((SELECT count(*)::int FROM evidence.refused_transition), 3, 'so nothing was added');

-- The record goes on after a refusal: the allowed transition is accepted.
SELECT is(pg_temp.call('ana','pkg-a','request-2',
    pg_temp.descriptor(p_segment=>'segment-a-2',p_sequence_from=>2,p_sequence_to=>2,p_hash=>repeat('c',64),
      p_predecessor=>repeat('b',64)),1,repeat('d',64),repeat('e',64),repeat('c',64)),
  'reserved', 'the next segment is accepted after the faults');
SELECT is(pg_temp.refuse('ana', p_base => 2, p_predecessor => repeat('c', 64), p_from => 2), 'sequence_back',
  'a fault at the new revision');
SELECT is((SELECT count(*)::int FROM evidence.refused_transition), 4, 'has a row of its own');

-- Append only, and part of what the institution takes with it.
SELECT throws_ok($$ UPDATE evidence.refused_transition SET kind = 'not_continuous' $$, NULL, NULL, 'a row does not change');
SELECT throws_ok($$ DELETE FROM evidence.refused_transition $$, NULL, NULL, 'nor is it deleted');
SELECT throws_ok($$ TRUNCATE evidence.refused_transition $$, NULL, NULL, 'nor truncated');
SELECT ok(pg_get_functiondef('app.institution_exit_sources()'::regprocedure) LIKE '%''evidence.refused_transition''%',
  'the rows leave with the institution');
SELECT * FROM finish();
ROLLBACK;
