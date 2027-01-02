-- OS-2 (1): the client's statement of a segment, for the process summary
-- (20261229180000). Acceptance: (1) app.read_process_summary_steps_not_received
-- answers the very rows of app.read_replay_steps_not_received, for the owner and
-- the teacher of the work and up to the submitted revision, and nothing for
-- anyone else, as for a missing document; (2) a teacher's read is logged in
-- audit.access_log as the surface named, process_summary or fast_path, once with
-- the summary it belongs to and never as replay; the owner's and a refused read
-- are not logged; (3) only the web role executes it and no table right changes.
-- Every person, document, text and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- What a reader gets: "first letter of the segment hash:who stated it", in order, or "-".
CREATE FUNCTION pg_temp.stated(p_actor text, p_document text DEFAULT 'doc-a', p_surface text DEFAULT 'process_summary')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(string_agg(left(segment_hash, 1) || ':' || stated_by,
      ',' ORDER BY ordinality), '-')
      FROM app.read_process_summary_steps_not_received(%L, %L) WITH ORDINALITY $q$, p_document, p_surface))
$$;
CREATE FUNCTION pg_temp.openings() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(format('%s|%s|%s|%s|%s', l.document_id, o.name, r.name, l.reader_role, l.surface)
                             ORDER BY l.document_id, r.name, l.surface), '{}')
    FROM audit.access_log l
    JOIN ref o ON o.val = l.owner_id::text
    JOIN ref r ON r.val = l.reader_id::text
$$;
-- Ana commits revision p_revision from text p_from to text p_to (letters), with or without the statement.
CREATE FUNCTION pg_temp.commit(p_revision bigint, p_from text, p_to text, p_segment_hash text,
                               p_predecessor text, p_mark boolean, p_cause text DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb, %L::boolean, %L::text)',
    'pkg-a', 'request-' || p_revision, p_revision - 1, pg_temp.sha(repeat(p_from, 64)), pg_temp.sha(repeat(p_to, 64)),
    pg_temp.descriptor(p_segment => 'segment-a-' || p_revision, p_sequence_from => p_revision,
                       p_sequence_to => p_revision, p_hash => repeat(p_segment_hash, 64),
                       p_predecessor => CASE WHEN p_predecessor IS NOT NULL THEN repeat(p_predecessor, 64) END)::text,
    repeat(p_segment_hash, 64), 'synthetic://pkg-a/request-' || p_revision, repeat(p_to, 64), p_mark, p_cause))
$$;

-- 0. Catalogue.
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.read_process_summary_steps_not_received(text,text)'::regprocedure),
  'ductus_identity|t|v|t', 'the read: identity owner, SECURITY DEFINER, VOLATILE, empty search_path');
SELECT is(pg_get_function_result('app.read_process_summary_steps_not_received(text,text)'::regprocedure),
  'TABLE(segment_hash text, stated_by text, interruption_cause text)',
  'the read answers the segment, who stated it and the cause they stated, nothing more');
SELECT set_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth',
                                'ductus_identity', 'ductus_evidence', 'ductus_test_stranger', 'public']) AS r
      WHERE has_function_privilege(r, 'app.read_process_summary_steps_not_received(text,text)', 'EXECUTE') $$,
  ARRAY['ductus_app', 'ductus_identity'], 'the web role executes the read; its owner besides');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'the migration leaves no schema right behind');
SELECT is_empty(
  $$ SELECT r || ' ' || p
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_identity',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      WHERE has_table_privilege(r, 'evidence.steps_not_received', p) $$,
  'no runtime role reads or writes the table directly; the read adds no right');

-- 1. A record of no segment, then one whose commit carries no statement.
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no statement of a work without segments')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT is(pg_temp.commit(1, 'a', 'd', 'b', NULL, false), 'reserved', 'fixture: revision 1 without the statement');
SELECT is(pg_temp.stated(a.name), '-', a.name || ' reads no statement of a record without one')
FROM (VALUES ('ana'), ('vesna')) AS a (name);

-- 2. Revisions 2 and 4 carry the statement, revision 3 does not.
SELECT is(pg_temp.commit(2, 'd', 'e', 'c', 'b', true), 'reserved', 'fixture: revision 2 with the statement');
SELECT is(pg_temp.commit(3, 'e', 'f', '7', 'c', false), 'reserved', 'fixture: revision 3 without it');
-- The submission of revision 3 is asked for before revision 4; it is recorded in 5.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'requested',
  'fixture: the submission of revision 3 is requested');
SELECT is(pg_temp.commit(4, 'f', 'e', '8', '7', true, 'offline'), 'reserved',
  'fixture: revision 4 with the statement and its cause (R-143)');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$),
  'not_found', 'an unrecorded submission keeps the process summary private');
SELECT is(pg_temp.stated('vesna'), '-', 'an unrecorded submission keeps statement rows private');
-- From here on the log holds only what the reads below write.
CREATE TEMP TABLE logged_before AS SELECT pg_temp.openings() AS rows;
SELECT is((SELECT rows FROM logged_before), ARRAY['doc-a|ana|vesna|teacher|process_summary'],
  'the teacher''s reads so far are one opening of the summary');

-- 3. The read: the owner and the teacher, nobody else, on either surface.
SELECT is(pg_temp.stated(a.name, 'doc-a', s.surface), '-',
  format('%s reads no statement of doc-a on %s, as for a missing document', a.name, s.surface))
FROM (VALUES ('dora'), ('marko'), ('iva'), ('boris'), ('nina'), ('petra'), ('tomo')) AS a (name)
CROSS JOIN (VALUES ('process_summary'), ('fast_path')) AS s (surface);
SELECT is(pg_temp.stated('ana', 'doc-a', s.surface), 'c:client,8:client', 'the owner reads each statement, in order, on ' || s.surface)
FROM (VALUES ('process_summary'), ('fast_path')) AS s (surface);
SELECT is(pg_temp.openings(), (SELECT rows FROM logged_before),
  'neither the refused reads nor the owner''s are logged');
SELECT is(pg_temp.ask('ana', $$ SELECT string_agg(left(segment_hash, 1) || ':' || coalesce(interruption_cause, '-'), ',')
    FROM app.read_process_summary_steps_not_received('doc-a', 'process_summary') $$), 'c:-,8:offline',
  'Ana reads the cause where she stated one, NULL elsewhere (R-143)');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'),
  pg_temp.sha(repeat('f', 64)))), 'recorded', 'fixture: the submission of revision 3 is recorded');
SELECT is(pg_temp.stated('vesna'), 'c:client', 'the teacher reads statements up to P1 for the summary');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$), 'found',
  'the teacher reads the summary itself');
SELECT is(pg_temp.openings(), ARRAY['doc-a|ana|vesna|teacher|process_summary'],
  'the summary and its statements are one opening, of the process summary and never of the replay');
SELECT is(pg_temp.stated('vesna', 'doc-a', 'fast_path'), 'c:client', 'the teacher reads statements up to P1 for the fast path');
SELECT is(pg_temp.openings(), ARRAY['doc-a|ana|vesna|teacher|fast_path', 'doc-a|ana|vesna|teacher|process_summary'],
  'the read of the fast path is logged as fast_path');
SELECT is(pg_temp.stated('tomo', 'doc-b'), '-', 'Tomo''s own work without segments has no statement');
SELECT is(pg_temp.stated('vesna', d.id), '-', 'Vesna reads nothing for ' || d.label)
FROM (VALUES ('doc-nema', 'a missing document'), ('', 'an empty id'), (' doc-a', 'an id with a blank at its edge'),
             ('doc-a' || chr(1), 'an id with a control character'), (repeat('x', 257), 'an id over 256 characters'))
  AS d (id, label);

-- 4. No session, and a surface this read does not have.
SELECT is(pg_temp.stated(a.name, 'doc-a', s.surface), 'ZD401: not authenticated',
  format('%s is not signed in, whatever surface is named (%s)', a.name, coalesce(s.surface, 'none')))
FROM (VALUES ('anon'), ('expired')) AS a (name)
CROSS JOIN (VALUES ('process_summary'), ('replay'), (NULL)) AS s (surface);
SELECT is(pg_temp.stated(a.name, a.document, s.surface), 'ZD422: invalid input',
  format('%s names the surface %s for %s: refused, the same for a missing document', a.name, coalesce(s.surface, 'none'), a.document))
FROM (VALUES ('ana', 'doc-a'), ('vesna', 'doc-a'), ('marko', 'doc-a'), ('marko', 'doc-nema')) AS a (name, document)
CROSS JOIN (VALUES ('replay'), ('live_view'), (''), (NULL)) AS s (surface);
SELECT is(pg_temp.openings(), ARRAY['doc-a|ana|vesna|teacher|fast_path', 'doc-a|ana|vesna|teacher|process_summary'],
  'a refused surface logs nothing');

-- 5. P1 is the cut on either surface. P2 discloses the newly published cause.
SELECT is(pg_temp.stated(a.name, 'doc-a', s.surface), 'c:client',
  format('%s reads only the statements up to the submitted revision on %s', a.name, s.surface))
FROM (VALUES ('ana'), ('vesna')) AS a (name)
CROSS JOIN (VALUES ('process_summary'), ('fast_path')) AS s (surface);

SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', NULL) $$),
  'returned', 'fixture: P1 is returned for revision');
SELECT is(pg_temp.stated('vesna'), 'c:client', 'returning P1 does not disclose the private revision 4');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 4) $$),
  'requested', 'fixture: Ana requests P2 for revision 4');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 4),
  pg_temp.sha(repeat('e', 64)))), 'recorded', 'fixture: P2 is recorded');
SELECT is(pg_temp.stated('vesna', 'doc-a', s.surface), 'c:client,8:client',
  'the teacher reads both statements once P2 is recorded on ' || s.surface)
FROM (VALUES ('process_summary'), ('fast_path')) AS s (surface);
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(left(segment_hash, 1) || ':' || coalesce(interruption_cause, '-'), ',')
    FROM app.read_process_summary_steps_not_received('doc-a', 'process_summary') $$), 'c:-,8:offline',
  'Vesna reads the cause where Ana stated one, NULL elsewhere (R-143)');

SELECT * FROM finish();
ROLLBACK;
