-- SRV-8D dorada-zahtjev-rok (20261221210000): the due date of one revision
-- request. Who may set and read it, which values are refused, and that no
-- transition changes it. Every person, document and text below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();
\ir fixtures/one-join-method.inc

-- Ana's document has revisions up to 10, so the revisions named below exist.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT 'doc-a', pg_temp.id('fak_a'), n, n - 1, pg_temp.id('ana'), pg_temp.h('a') FROM generate_series(1, 10) AS n;
UPDATE evidence.document SET current_revision = 10 WHERE id = 'doc-a';
RESET ROLE;

INSERT INTO ref VALUES
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('anchor_b', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000002","quote":"odlomak","prefix":"","suffix":"","startHint":0,"endHint":7}'),
  -- A whole minute a day after the transaction's present.
  ('due', to_char(date_bin('1 minute', now() + interval '1 day', timestamptz '2000-01-01 00:00:00+00') AT TIME ZONE 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS"Z"'));

-- A create with a due date as one line: state|due_at in UTC, or the error.
CREATE FUNCTION pg_temp.create_due(
  p_actor text, p_due text, p_document text DEFAULT 'doc-a', p_anchor text DEFAULT '{anchor}'
) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT concat_ws('|', request_id, state, to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
        FROM collaboration.create_revision_request(%L, %s, 'Doradi ovaj odlomak.', 0, %s) $q$,
    p_document, p_anchor, p_due))
$$;
-- The due dates a reader sees on a document, one per row, in the list order.
CREATE FUNCTION pg_temp.dues(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(request_id || '=' || coalesce(to_char(due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'none'),
                               ';' ORDER BY ord), '')
      FROM collaboration.list_revision_requests_due(%L) WITH ORDINALITY AS l (request_id, a, b, c, d, e, f, g, h, i, j, k, m, n, o,
        p, q, r, s, t, due_at, ord) $q$, p_document))
$$;
CREATE FUNCTION pg_temp.request_rows() RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT count(*) FROM collaboration.revision_request
$$;
-- A transition as one line: outcome|state, or the error.
CREATE FUNCTION pg_temp.run(p_actor text, p_call text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT concat_ws('|', outcome, state) FROM collaboration.%s $q$, p_call))
$$;
CREATE FUNCTION pg_temp.seq(p_id uuid) RETURNS bigint LANGUAGE sql AS $$
  SELECT row_seq FROM collaboration.revision_request WHERE id = p_id
$$;
CREATE FUNCTION pg_temp.due_of(p_id uuid) RETURNS timestamptz LANGUAGE sql AS $$
  SELECT due_at FROM collaboration.revision_request WHERE id = p_id
$$;

-- Catalogue.
SELECT is(
  (SELECT format_type(atttypid, atttypmod) || ' ' || NOT attnotnull FROM pg_attribute
    WHERE attrelid = 'collaboration.revision_request'::regclass AND attname = 'due_at' AND NOT attisdropped),
  'timestamp with time zone true', 'the request has a nullable due_at column');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'collaboration.revision_request'::regclass),
  'the request table keeps forced RLS');
SELECT is_empty(
  $$ SELECT p.oid::regprocedure::text FROM pg_proc p
      WHERE p.oid IN ('collaboration.create_revision_request(text,jsonb,text,bigint,timestamp with time zone)'::regprocedure,
        'collaboration.list_revision_requests_due(text)'::regprocedure)
        AND (NOT p.prosecdef OR p.proowner <> 'ductus_identity'::regrole OR NOT 'search_path=""' = ANY (p.proconfig)) $$,
  'both new RPCs are SECURITY DEFINER functions of the identity role with an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
        'ductus_test_stranger']) AS r
      CROSS JOIN unnest(ARRAY['collaboration.create_revision_request(text,jsonb,text,bigint,timestamp with time zone)',
        'collaboration.list_revision_requests_due(text)']) AS f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('ductus_app collaboration.create_revision_request(text,jsonb,text,bigint,timestamp with time zone)'),
            ('ductus_app collaboration.list_revision_requests_due(text)') $$,
  'only the web role executes the two new RPCs');
SELECT is_empty(
  $$ SELECT r || ' ' || p FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence']) AS r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p
      WHERE has_column_privilege(r, 'collaboration.revision_request', 'due_at', p) $$,
  'no runtime role reads or writes due_at directly');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'after the migration the identity role keeps no CREATE on the schema');

-- The refusal does not depend on the plan (ARH-S9a): no request exists yet, so a join
-- that starts from the empty table would never ask who the caller is.
ANALYZE collaboration.revision_request;
SELECT is(pg_temp.request_rows(), 0::bigint, 'no request exists yet');
SELECT is(pg_temp.ask_by(method, who, 'SELECT count(*) FROM collaboration.list_revision_requests_due(''doc-a'')'),
          'ZD403: forbidden', who || ' is refused over an empty table by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method
 CROSS JOIN unnest(ARRAY['dora', 'petra', 'boris', 'tomo', 'nina']) who;
SELECT matches(pg_temp.ask_by(method, who, 'SELECT count(*) FROM collaboration.list_revision_requests_due(''doc-a'')'),
               '^ZD401', who || ' is not signed in over an empty table by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method
 CROSS JOIN unnest(ARRAY['anon', 'expired', 'closed', 'unknown']) who;
SELECT is(pg_temp.ask_by(method, who, 'SELECT count(*) FROM collaboration.list_revision_requests_due(''doc-a'')'),
          '0', who || ' reads an empty list by ' || method)
  FROM unnest(ARRAY['nestloop', 'hashjoin', 'mergejoin']) method CROSS JOIN unnest(ARRAY['ana', 'vesna']) who;

-- Setting: the teacher of the assignment, with a whole minute after now.
INSERT INTO ref SELECT 'r1', pg_temp.create_due('vesna', '{due}');
SELECT matches((SELECT val FROM ref WHERE name = 'r1'), '^[0-9a-f-]{36}\|open\|' || (SELECT val FROM ref WHERE name = 'due') || '$',
  'the teacher of K1 opens a request with a due date and gets it back');
UPDATE ref SET val = split_part(val, '|', 1) WHERE name = 'r1';
SELECT is(pg_temp.due_of(pg_temp.id('r1')), (SELECT val::timestamptz FROM ref WHERE name = 'due'),
  'the due date is stored on the request');
INSERT INTO ref SELECT 'r2', split_part(pg_temp.create_due('vesna', 'NULL'), '|', 1);
SELECT ok(pg_temp.due_of(pg_temp.id('r2')) IS NULL, 'a request without a due date keeps none');
SELECT matches(pg_temp.create_due('vesna', 'NULL'), '^[0-9a-f-]{36}\|open$',
  'without a due date the answer carries none');

-- Who may not: everybody but the teacher, before any due date is looked at.
SELECT is(pg_temp.create_due(a.name, '{due}'), 'ZD403: forbidden', a.name || ' cannot open a request with a due date')
FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT is(pg_temp.create_due(a.name, $$'2000-01-01T00:00:00Z'$$), 'ZD403: forbidden',
  a.name || ' with a past due date still gets only the forbidden answer')
FROM (VALUES ('ana'), ('dora'), ('petra'), ('nina')) AS a (name);
SELECT is(pg_temp.create_due('vesna', '{due}', 'doc-b', '{anchor_b}'), 'ZD403: forbidden',
  'a teacher cannot set a due date on a document of another institution');
SELECT is(pg_temp.create_due('vesna', '{due}', 'doc-nema'), 'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT matches(pg_temp.create_due(t.name, '{due}'), '^ZD401', 'a create with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);

-- Values: refused as invalid input, and nothing stays written.
CREATE TEMP TABLE before_rows AS SELECT pg_temp.request_rows() AS n;
SELECT is(pg_temp.create_due('vesna', d.due), 'ZD422: invalid input', 'a due date that is ' || d.what || ' is refused')
FROM (VALUES
  ($$'2000-01-01T00:00:00Z'$$, 'in the past'),
  ($$date_bin('1 minute', now(), timestamptz '2000-01-01 00:00:00+00')$$, 'not after the present'),
  ($$now() + interval '1 day 30 seconds'$$, 'not a whole minute'),
  ($$date_bin('1 minute', now() + interval '1 day', timestamptz '2000-01-01 00:00:00+00') + interval '1 millisecond'$$,
   'a millisecond off a whole minute'),
  ($$'infinity'::timestamptz$$, 'infinite'),
  ($$'10000-01-01T00:00:00Z'$$, 'past the year 9999')
) AS d (due, what);
SELECT is(pg_temp.request_rows(), (SELECT n FROM before_rows), 'a refused due date leaves no request behind');
SELECT is(pg_temp.create_due('vesna', '{due}', 'doc-a', $$'[]'::jsonb$$), 'ZD422: invalid input',
  'a malformed anchor with a valid due date is still refused');
SELECT throws_ok(
  $$ UPDATE collaboration.revision_request SET due_at = '2030-01-01T00:00:30Z' WHERE id = pg_temp.id('r1') $$,
  '23514', NULL, 'the column itself refuses a due date that is not a whole minute');

-- Reading: the student owner and the teacher see the same due dates; nobody else.
SELECT is(pg_temp.dues('ana'), pg_temp.dues('vesna'), 'the student owner and the teacher read the same due dates');
SELECT matches(pg_temp.dues('ana'), (SELECT val FROM ref WHERE name = 'r1') || '=' || (SELECT val FROM ref WHERE name = 'due'),
  'the student owner sees the due date of her request');
SELECT matches(pg_temp.dues('ana'), (SELECT val FROM ref WHERE name = 'r2') || '=none',
  'a request without a due date reads as none');
SELECT is(pg_temp.dues(a.name), 'ZD403: forbidden', a.name || ' cannot read the due dates of Ana''s document')
FROM (VALUES ('dora'), ('marko'), ('iva'), ('petra'), ('tomo'), ('boris'), ('nina')) AS a (name);
SELECT is(pg_temp.dues('ana', 'doc-nema'), 'ZD403: forbidden', 'a missing document reads as a forbidden one');
SELECT matches(pg_temp.dues(t.name), '^ZD401', 'a read with session ' || t.name || ' is not signed in')
FROM (VALUES ('anon'), ('expired'), ('closed'), ('unknown')) AS t (name);
SELECT is(
  pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.list_revision_requests_due('doc-a') $$),
  pg_temp.ask('ana', $$ SELECT count(*)::text FROM collaboration.list_revision_requests('doc-a') $$),
  'the reading with due dates has exactly the rows of list_revision_requests');

-- No transition changes the due date.
SELECT is(pg_temp.run('ana', format($$ respond_revision_request(%L, %s, 'done', 'Doradila sam odlomak.', 5) $$,
  pg_temp.id('r1'), pg_temp.seq(pg_temp.id('r1')))), 'applied|responded', 'the student answers the request');
SELECT is(pg_temp.run('vesna', format($$ accept_revision_request(%L, %s, 5, NULL, NULL) $$,
  pg_temp.id('r1'), pg_temp.seq(pg_temp.id('r1')))), 'applied|accepted', 'the teacher accepts it');
SELECT is(pg_temp.run('vesna', format($$ rereview_revision_request(%L, %s) $$,
  pg_temp.id('r1'), pg_temp.seq(pg_temp.id('r1')))), 'ZD409: transition not allowed',
  'a rereview of a request accepted without a range is refused (119 covers the applied one)');
SELECT is(pg_temp.run('vesna', format($$ reopen_revision_request(%L, %s, 'Još jedna izmišljena uputa.', 6) $$,
  pg_temp.id('r1'), pg_temp.seq(pg_temp.id('r1')))), 'applied|reopened', 'the teacher reopens it');
SELECT is(pg_temp.run('vesna', format($$ withdraw_revision_request(%L, %s) $$,
  pg_temp.id('r1'), pg_temp.seq(pg_temp.id('r1')))), 'applied|withdrawn', 'the teacher withdraws it');
SELECT is(pg_temp.due_of(pg_temp.id('r1')), (SELECT val::timestamptz FROM ref WHERE name = 'due'),
  'respond, accept, rereview, reopen and withdraw leave the due date as it was');
SELECT ok(pg_temp.dues('ana') ~ ((SELECT val FROM ref WHERE name = 'r1') || '=' || (SELECT val FROM ref WHERE name = 'due') || ';'
    || (SELECT val FROM ref WHERE name = 'r1') || '='),
  'every version row of the reopened request carries the same due date');

SELECT * FROM finish();
ROLLBACK;
