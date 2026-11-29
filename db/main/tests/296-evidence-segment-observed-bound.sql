-- F4S-V4-SEGMENT (20261221050000): the observed end of a segment has an upper
-- bound in the database. Acceptance: (1) the descriptor validator refuses an
-- observedEndedAt more than two minutes past now(), the time of the
-- acceptance, and takes one up to that bound; (2) every acceptance that
-- validates through it (v2 with 9 arguments, v4 with 10, the resolution with
-- 11) answers such a segment 'invalid' and writes nothing; (3) the validator
-- keeps its owner, its empty search_path and its grants, and is STABLE because
-- it reads the clock. Every person, document and text below is invented; the
-- documents are those of the shared fixture.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT plan(22);

-- The minute n minutes after the current one, in the form the descriptor takes.
CREATE FUNCTION pg_temp.minute(p_minutes integer) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT to_char((date_trunc('minute', now()) + make_interval(mins => p_minutes)) AT TIME ZONE 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:00.000"Z"')
$$;
-- A descriptor observed from p_started to p_ended.
CREATE FUNCTION pg_temp.observed(p_descriptor jsonb, p_started text, p_ended text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_descriptor || jsonb_build_object('observedStartedAt', p_started, 'observedEndedAt', p_ended)
$$;
CREATE FUNCTION pg_temp.valid(p_descriptor jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM evidence.validate_segment_descriptor_v2(p_descriptor, repeat('b', 64)))
$$;
CREATE FUNCTION pg_temp.receipts() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask_as('ductus_evidence', 'ana', $q$ SELECT count(*)::text FROM evidence.receipt $q$)
$$;
CREATE FUNCTION pg_temp.revision() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask_as('ductus_evidence', 'ana',
    $q$ SELECT current_revision::text FROM evidence.document WHERE id = 'doc-a' $q$)
$$;
-- The 10-argument (v4) and 11-argument (resolution) acceptances.
CREATE FUNCTION pg_temp.call4(p_request text, p_descriptor jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, %L::jsonb)',
    'pkg-a', p_request, pg_temp.sha(repeat('a', 64)), pg_temp.sha(repeat('d', 64)),
    jsonb_set(p_descriptor, '{evidenceSchema}', '"ductus-evidence-segment-v4"')::text, repeat('b', 64),
    'synthetic://pkg-a/' || p_request, repeat('d', 64), '[]'))
$$;
CREATE FUNCTION pg_temp.call5(p_request text, p_descriptor jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', p_request, pg_temp.sha(repeat('a', 64)), pg_temp.sha(repeat('d', 64)), p_descriptor::text,
    repeat('b', 64), 'synthetic://pkg-a/' || p_request, repeat('d', 64)))
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'evidence.validate_segment_descriptor_v2(jsonb,text)'::regprocedure),
  'ductus_evidence|f|s|t', 'the validator: evidence owner, not SECURITY DEFINER, STABLE, empty search_path');
SELECT ok(has_function_privilege('ductus_evidence', 'evidence.validate_segment_descriptor_v2(jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('ductus_app', 'evidence.validate_segment_descriptor_v2(jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('ductus_identity', 'evidence.validate_segment_descriptor_v2(jsonb,text)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'evidence.validate_segment_descriptor_v2(jsonb,text)', 'EXECUTE'),
  'only its owner executes the validator');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_evidence', 'evidence', 'CREATE'),
  'the migration leaves no schema right behind');

-- 1. The validator.
SELECT ok(pg_temp.valid(pg_temp.descriptor()), 'a segment observed in the past is valid');
SELECT ok(pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(-5), pg_temp.minute(0))),
  'a segment that ends in the current minute is valid');
SELECT ok(pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(2), pg_temp.minute(2))),
  'a segment that ends two minutes ahead, at the bound, is valid');
SELECT ok(NOT pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(3))),
  'a segment that ends three minutes ahead is invalid');
SELECT ok(NOT pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(3), pg_temp.minute(3))),
  'also when it starts there');
SELECT ok(NOT pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), '2026-10-14T10:00:00.000Z', '2099-01-01T00:00:00.000Z')),
  'a segment that ends in a later year is invalid');
SELECT ok(NOT pg_temp.valid(pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(-1))),
  'an end before the start is still invalid');

-- 2. Every acceptance refuses a segment that ends too far ahead and writes nothing.
SELECT is(pg_temp.call('ana', 'pkg-a', 'ahead-2', pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(3)),
    0, repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'invalid', 'v2 through 9 arguments: invalid');
SELECT is(pg_temp.call4('ahead-4', pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(3))),
  'invalid', 'v4 through 10 arguments: invalid');
SELECT is(pg_temp.call5('ahead-5', pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(3))),
  'invalid', 'through 11 arguments: invalid');
SELECT is(pg_temp.call5('ahead-year', pg_temp.observed(pg_temp.descriptor(), '2026-10-14T10:00:00.000Z', '2099-01-01T00:00:00.000Z')),
  'invalid', 'an end in a later year: invalid');
SELECT is(pg_temp.receipts(), '0', 'the refused segments leave no receipt');
SELECT is(pg_temp.revision(), '0', 'nor a revision');
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$ SELECT count(*)::text FROM evidence.segment $$), '0',
  'nor a segment');

-- 3. The bound itself is accepted, so the refusal is the time and nothing else.
SELECT is(pg_temp.call5('at-bound', pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(2))),
  'reserved', 'a segment that ends at the bound is accepted');
SELECT is(pg_temp.receipts(), '1', 'with its receipt');
SELECT is(pg_temp.revision(), '1', 'and its revision');
SELECT is(pg_temp.ask_as('ductus_evidence', 'ana', $$ SELECT ((s.descriptor->>'observedEndedAt')::timestamptz - s.accepted_at <= interval '2 minutes')::text
    FROM evidence.segment s JOIN evidence.receipt r ON r.segment_id = s.id WHERE r.client_request_id = 'at-bound' $$),
  'true', 'its stored end lies at most two minutes past its acceptance');
SELECT is(pg_temp.call5('at-bound', pg_temp.observed(pg_temp.descriptor(), pg_temp.minute(0), pg_temp.minute(2))),
  'duplicate_pending', 'its retry in the same minute returns the receipt');

SELECT * FROM finish();
ROLLBACK;
