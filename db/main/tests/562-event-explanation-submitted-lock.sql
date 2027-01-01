-- R-4 (NF-STUDENT-OBJASNJENJE; 20261231120000): while a submission of the work
-- stands, its student adds no explanation and replaces none (ZD409
-- "submitted"), whatever the event; once the submission is withdrawn or
-- returned for revision they may again, until the next submission. Nobody else
-- learns the state: they get ZD403 before and after. The trail stays readable.
-- Every person, document and text below is invented (fixtures/institution.inc:
-- Vesna teaches K1, Ana and Dora study in it, Tomo is of another institution).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT plan(36);

-- The id of the added explanation, else the refusal ("SQLSTATE: message").
CREATE FUNCTION pg_temp.explain(p_actor text, p_event text, p_supersedes text DEFAULT NULL,
                                p_context text DEFAULT 'own_notes', p_doc text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT id::text FROM app.add_work_event_explanation(%L, %L, %L, ''Iz mojih bilježaka.'', %L::uuid)',
    p_doc, p_event, p_context, p_supersedes))
$$;
CREATE FUNCTION pg_temp.added(p_answer text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_answer ~ '^[0-9a-f-]{36}$'
$$;
CREATE FUNCTION pg_temp.trail(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT count(*)::text FROM app.work_event_explanations('doc-a') $q$)
$$;
CREATE FUNCTION pg_temp.submit(p_revision bigint, p_letter text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request WHERE revision = %s), %L)',
    p_revision, pg_temp.h(p_letter)))
$$;
CREATE TEMP TABLE kept (event text PRIMARY KEY, id text NOT NULL);

-- 1. Catalogue: the replaced function keeps its owner, definer, empty path and privileges.
SELECT ok(p.prosecdef AND p.proowner = 'ductus_identity'::regrole AND 'search_path=""' = ANY (p.proconfig),
  'the write stays a SECURITY DEFINER function of the identity role with an empty search_path')
FROM pg_proc p WHERE p.oid = 'app.add_work_event_explanation(text,text,text,text,uuid)'::regprocedure;
SELECT bag_eq(
  $$ SELECT r FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence', 'public']) AS r
      WHERE has_function_privilege(r, 'app.add_work_event_explanation(text,text,text,text,uuid)', 'EXECUTE') $$,
  $$ VALUES ('ductus_app') $$,
  'only the web role calls the write (besides its owner)');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'app', 'CREATE'),
  'after the migration the identity role keeps no CREATE on schema app');

-- 2. Before the submission: an event and a sign are explained; a request alone locks nothing.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
                       repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
INSERT INTO kept VALUES
  ('pastes/0', pg_temp.explain('ana', 'pastes/0')),
  ('paste-sign/0a000000-0000-4000-8000-000000000001',
   pg_temp.explain('ana', 'paste-sign/0a000000-0000-4000-8000-000000000001'));
SELECT ok(pg_temp.added(k.id), 'before the submission Ana explains ' || k.event) FROM kept k ORDER BY k.event;
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT ok(pg_temp.added(pg_temp.explain('ana', 'pastes/1')), 'a request that is not recorded yet locks nothing');
SELECT is(pg_temp.submit(1, 'd'), 'recorded', 'fixture: her submission is recorded');

-- 3. Submitted: nothing is added or replaced, and nothing is written.
SELECT is(pg_temp.explain('ana', e.event), 'ZD409: submitted', 'submitted: no explanation is added to ' || e.event)
FROM (VALUES ('pastes/2'), ('imports/0'), ('paste-sign/0a000000-0000-4000-8000-000000000002')) AS e (event);
SELECT is(pg_temp.explain('ana', k.event, k.id), 'ZD409: submitted',
  'submitted: the explanation of ' || k.event || ' is not replaced') FROM kept k ORDER BY k.event;
SELECT alike(pg_temp.explain('ana', 'pastes/2', NULL, 'nepoznato'), 'ZD422:%', 'invalid input is still ZD422');
SELECT is(pg_temp.trail(a.name), '3', a.name || ' still reads the whole trail, unchanged')
FROM (VALUES ('ana'), ('vesna')) AS a (name);
SELECT alike(pg_temp.explain(a.name, 'pastes/2'), 'ZD403:%', a.name || ' is refused as before, without the state')
FROM (VALUES ('vesna'), ('dora'), ('tomo')) AS a (name);
SELECT ok(pg_temp.added(pg_temp.explain('tomo', 'pastes/0', NULL, 'own_notes', 'doc-b')),
  'the submission of one work locks no other work');

-- 4. Withdrawn: open again.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-r4', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
  'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
  date_trunc('minute', now()) - interval '1 day');
SAVEPOINT withdrawn;
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id, withdrawn_at, due_at,
                                            key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), now() + interval '1 day',
       'key-r4', '1', now() + interval '1 second', 'withdrawn ' || s.id,
       encode(sha256(convert_to('withdrawn ' || s.id, 'UTF8')), 'hex')
  FROM evidence.submission s WHERE s.assignment_id = pg_temp.id('z1');
RESET ROLE;
SELECT ok(pg_temp.added(pg_temp.explain('ana', 'pastes/2')), 'withdrawn: an explanation is added');
SELECT ok(pg_temp.added(pg_temp.explain('ana', k.event, k.id)), 'withdrawn: the explanation of ' || k.event || ' is replaced')
FROM kept k ORDER BY k.event;
SELECT alike(pg_temp.explain(a.name, 'pastes/3'), 'ZD403:%', 'withdrawn: ' || a.name || ' is still refused')
FROM (VALUES ('vesna'), ('dora')) AS a (name);
ROLLBACK TO SAVEPOINT withdrawn;
RESET ROLE;
SELECT is(pg_temp.explain('ana', 'pastes/2'), 'ZD409: submitted', 'without the withdrawal the work is locked');

-- 5. Returned for revision: open again until the next submission.
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi uvod.', '2027-01-15T12:00:00Z') $$),
  'returned', 'fixture: Vesna returns the work');
SELECT ok(pg_temp.added(pg_temp.explain('ana', 'pastes/2')), 'returned: an explanation is added');
SELECT ok(pg_temp.added(pg_temp.explain('ana', k.event, k.id)), 'returned: the explanation of ' || k.event || ' is replaced')
FROM kept k ORDER BY k.event;
SELECT is(pg_temp.trail('vesna'), '6', 'the replaced explanations stay in the trail');

SELECT is(pg_temp.call('ana', 'pkg-a', 'request-2',
    pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                       p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
    1, repeat('d', 64), repeat('e', 64), repeat('c', 64)), 'reserved', 'fixture: Ana commits revision 2');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$), 'requested',
  'fixture: Ana requests revision 2');
SELECT is(pg_temp.submit(2, 'e'), 'recorded', 'fixture: the second submission is recorded');
SELECT is(pg_temp.explain('ana', 'pastes/3'), 'ZD409: submitted', 'submitted again: locked again');

SELECT * FROM finish();
ROLLBACK;
